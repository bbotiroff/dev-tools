// dev-tools bruno-client: the engine process. Runs the Bruno extension's
// backend (engine.cjs), keeps the collections it reports (model.cjs) and
// serves the Herdr panel over HTTP on 127.0.0.1: every request needs the
// token from engine.json (0600) and Host 127.0.0.1:<port>. A send is a job:
// it starts at once, and the panel polls its events (script logs, tests,
// the response) while it runs. Quits after 30 minutes without requests.
// The log never holds variables, headers, bodies or tokens.
"use strict";
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const TESTED = "6.1.0"; // the extension version this engine was tested with
const MAX_BODY = 5 * 1024 * 1024;
const MAX_DATA = 4 * 1024 * 1024; // response text handed to the panel

const stateDir = () => process.env.BRUNO_CLIENT_STATE || path.join(os.homedir(), ".config", "herdr-app", "data", "bruno-client");

// ------------------------------------------------------------ what the panel is given

// A response without its base64 copy, its text capped.
function slimResponse(r) {
  if (!r || typeof r !== "object") return r;
  const { dataBuffer: _dropped, ...rest } = r;
  let data = rest.data, truncated = false;
  const text = typeof data === "string" ? data : data === undefined ? "" : JSON.stringify(data);
  if (text.length > MAX_DATA) { data = text.slice(0, MAX_DATA); truncated = true; }
  return { ...rest, data, truncated };
}

// One extension event as a job keeps it, or null for the ones the panel has no use for.
function jobEvent(channel, args) {
  const a = args?.[0] ?? {};
  switch (channel) {
    case "main:run-request-event":
      if (a.type === "response-received") return { kind: "response-received", response: slimResponse(a.response ?? a.responseReceived), error: a.error ?? null };
      if (a.type === "request-sent") { const { data: _d, ...sent } = a.requestSent ?? {}; return { kind: "request-sent", requestSent: sent }; }
      return { kind: a.type, error: a.errorMessage ?? a.error ?? null, errorContext: a.errorContext ?? null };
    case "main:console-log": return { kind: "console", type: a.type, args: a.args ?? [] };
    case "main:test-results": return { kind: "tests", results: a.results ?? [] };
    case "main:pre-request-test-results": return { kind: "tests", phase: "pre-request", results: a.results ?? [] };
    case "main:post-response-test-results": return { kind: "tests", phase: "post-response", results: a.results ?? [] };
    case "main:assertion-results": return { kind: "assertions", results: a.results ?? [] };
    case "main:runtime-variables-update": return { kind: "runtime-variables", names: Object.keys(a.runtimeVariables ?? {}) };
    case "main:persistent-env-variables-update": return { kind: "environment-changed" };
    case "main:display-error": return { kind: "error", error: a.error ?? null };
    default: return null;
  }
}

// The hash of a file's bytes, or null when it is gone: a draft remembers the
// one its request was loaded from, so a save never overwrites someone else's
// change unless asked to.
function fileHash(p) {
  try { return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex"); } catch { return null; }
}

// Bruno's own rules for a file or folder name (its sanitizeName and
// validateName); a name starting with a dot is refused too (hidden).
function sanitizeName(name) {
  return String(name ?? "").replace(/[<>:"/\\|?*\x00-\x1F]/g, "-").replace(/^[\s-]+/, "").replace(/[.\s]+$/, "");
}
function validName(name) {
  if (!name || name.length > 255 || name.startsWith(".") || /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])$/i.test(name)) return false;
  return /^[^\s\-<>:"/\\|?*\x00-\x1F]/.test(name) && /^[^<>:"/\\|?*\x00-\x1F]*$/.test(name) && /[^.\s<>:"/\\|?*\x00-\x1F]$/.test(name);
}

// A new request's query rows, from its URL (as Bruno makes them).
function queryParams(url) {
  const at = String(url).indexOf("?");
  if (at < 0) return [];
  return String(url).slice(at + 1).split("&").filter(Boolean).map((part) => {
    const eq = part.indexOf("=");
    return { name: eq < 0 ? part : part.slice(0, eq), value: eq < 0 ? "" : part.slice(eq + 1), type: "query", enabled: true };
  });
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

// ------------------------------------------------------------ the server

async function main() {
  const { findExtension, startEngine } = require("./engine.cjs");
  const { createModel } = require("./model.cjs");
  const build = require("./build.cjs").buildId();
  const dir = stateDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const logFile = path.join(dir, "engine.log");
  try { if (fs.statSync(logFile).size > 1024 * 1024) fs.renameSync(logFile, `${logFile}.1`); } catch { /* none yet */ }
  const log = (m) => { try { fs.appendFileSync(logFile, `${new Date().toISOString()} ${m}\n`, { mode: 0o600 }); } catch { /* not kept */ } };

  const extensionDir = process.env.BRUNO_CLIENT_EXTENSION || findExtension();
  if (!extensionDir) { log("no Bruno extension installed"); process.exit(3); }
  const engine = await startEngine({ extensionDir, stateDir: path.join(dir, "engine-state"), log });
  log(`engine started: extension ${engine.version} (tested ${TESTED}), pid ${process.pid}`);

  const model = createModel();
  const jobs = new Map();             // id -> job
  const running = new Map();          // collection uid -> job (one send at a time per collection)
  const byRequest = new Map();        // the extension's requestUid -> job (a cancelled send's late events stay its own)
  const waiters = new Set();          // re-checked after every event
  // A file gone whose folder is gone too (an agent or git moved or removed
  // the folder): the folder leaves the tree as well. Bruno says unlinkDir only
  // for what its own rename and delete do.
  const dropGoneFolders = (meta) => {
    const c = model.get(meta?.collectionUid), p = meta?.pathname;
    if (!c || !p) return;
    let gone = null;
    for (let d = path.dirname(p); d !== c.pathname && d.startsWith(`${c.pathname}/`); d = path.dirname(d)) if (!fs.existsSync(d)) gone = d;
    if (gone) model.apply("main:collection-tree-updated", ["unlinkDir", { directory: { pathname: gone }, meta: { collectionUid: c.uid, pathname: gone, name: path.basename(gone) } }]);
  };
  engine.onEvent((channel, args) => {
    model.apply(channel, args);
    if (channel === "main:collection-tree-updated" && args?.[0] === "unlink") dropGoneFolders(args[1]?.meta);
    const a = args?.[0] ?? {};
    let targets = [];
    if (a.requestUid) targets = [byRequest.get(a.requestUid)].filter(Boolean);
    else if (a.collectionUid) targets = [running.get(a.collectionUid)].filter(Boolean);
    else if (channel === "main:global-environment-variables-update") targets = [...running.values()];
    for (const job of targets) {
      if (channel === "main:run-request-event" && a.type === "request-queued") job.cancelTokenUid = a.cancelTokenUid ?? null;
      // The extension can stop a request only once it has gone out (the token
      // is registered then): a cancel asked for earlier waits for that moment.
      if (channel === "main:run-request-event" && args[0]?.type === "request-sent") {
        job.sent = true;
        // It is announced just before the token is registered: cancel a tick later.
        if (job.cancelWanted && job.cancelTokenUid) setImmediate(() => engine.invoke("cancel-http-request", [job.cancelTokenUid]).catch(() => null));
      }
      const e = jobEvent(channel, args);
      if (e && !job.closed) job.events.push(e);
    }
    for (const w of [...waiters]) w();
  });
  const until = (test, ms) => new Promise((resolve) => {
    if (test()) return resolve(true);
    const w = () => { if (test()) { waiters.delete(w); clearTimeout(timer); resolve(true); } };
    const timer = setTimeout(() => { waiters.delete(w); resolve(test()); }, ms);
    waiters.add(w);
  });

  const fail = (status, message) => Object.assign(new Error(message), { status });
  // A name as Bruno will write it on disk, or 400.
  const fileName = (raw) => {
    const base = sanitizeName(raw);
    if (!validName(base)) throw fail(400, `"${String(raw ?? "").trim()}" can't be a file name`);
    return base;
  };
  const taken = (from, to) => {
    if (to === from || !fs.existsSync(to)) return false;
    try { return fs.statSync(from).ino !== fs.statSync(to).ino; } catch { return true; } // a change of case only is the same file
  };
  // A request or folder the collection has (never anything else), or 404.
  const known = (uid, p) => {
    const isItem = Boolean(model.item(uid, p)), isFolder = model.hasFolder(uid, p);
    if (!isItem && !isFolder) throw fail(404, "no such request or folder in this collection");
    return { isItem, isFolder };
  };
  const folderOrRoot = (c, dir) => {
    const d = String(dir || c.pathname);
    if (d !== c.pathname && !model.hasFolder(c.uid, d)) throw fail(404, "no such folder in this collection");
    return d;
  };
  const bruno = (what) => (e) => { throw fail(422, `Bruno could not ${what}: ${e.message}`); };
  // Environments for the panel: secrets as null, each with its file's hash.
  const envViews = (uid) => model.environments(uid).map(({ pathname, ...e }) => ({ ...e, hash: pathname ? fileHash(pathname) : null }));
  const collection = (uid) => { const c = model.get(uid); if (!c) throw fail(404, "this collection is not open"); return c; };

  async function load(uid, p) {
    collection(uid);
    if (!model.item(uid, p)) throw fail(404, "no such request");
    if (model.isPartial(uid, p)) {
      await engine.invoke("renderer:load-request", [{ collectionUid: uid, pathname: p }]).catch((e) => { throw fail(422, `Bruno can't read this request: ${e.message}`); });
      await until(() => !model.isPartial(uid, p), 10000);
    }
    const it = model.item(uid, p);
    if (it.partial) throw fail(422, it.error?.message ? `Bruno can't read this request: ${it.error.message}` : "the request did not load");
    return it;
  }

  async function security(c) {
    const s = await engine.invoke("renderer:get-collection-security-config", [c.pathname]).catch(() => null);
    return { jsSandboxMode: s?.jsSandboxMode === "developer" ? "developer" : "safe" };
  }

  const routes = {
    "GET /health": async () => ({ ok: true, version: engine.version, tested: TESTED, pid: process.pid, build }),

    "POST /open": async (_q, body) => {
      const wanted = String(body.path ?? "");
      if (!path.isAbsolute(wanted)) throw fail(400, "the path must be absolute");
      let real;
      try { real = fs.realpathSync(wanted); } catch { throw fail(404, "no such folder"); }
      if (!fs.existsSync(path.join(real, "bruno.json")) && !fs.existsSync(path.join(real, "opencollection.yml"))) throw fail(422, "not a Bruno collection: no bruno.json or opencollection.yml");
      let uid = model.byPath(real);
      if (!uid) {
        await engine.invoke("renderer:open-collection-by-path", [[real]]);
        await until(() => { uid = model.byPath(real); return Boolean(uid) && !model.get(uid).loading; }, 60000);
        if (!uid) throw fail(500, "Bruno did not open the collection (see engine.log)");
        await new Promise((r) => setTimeout(r, 300)); // the environments come from the watcher just after
      }
      return { uid, ...model.tree(uid) };
    },

    "POST /close": async (_q, body) => {
      const c = collection(String(body.uid));
      await engine.invoke("renderer:close-collection", [c.pathname]).catch(() => null);
      model.apply("main:collection-closed", [c.uid]);
      return { ok: true };
    },

    "GET /tree": async (q) => {
      const t = model.tree(String(q.get("uid")));
      if (!t) throw fail(404, "this collection is not open");
      return Number(q.get("since")) === t.version ? { unchanged: true, version: t.version } : t;
    },

    "GET /item": async (q) => {
      const p = String(q.get("path"));
      const it = await load(String(q.get("uid")), p);
      const { fileContent: _f, ...rest } = it;
      return { ...rest, hash: fileHash(p) };
    },

    // Writes a request's draft through Bruno (renderer:save-request), in the
    // collection's format. Only a request the collection has; refused (409)
    // when its file changed since `base` (the hash its draft began from)
    // unless `force`. Answers the request as Bruno reads it back.
    "POST /save": async (_q, body) => {
      const uid = String(body.uid), p = String(body.path);
      const c = collection(uid);
      if (!body.draft || typeof body.draft !== "object" || !body.draft.request) throw fail(400, "nothing to save: no draft");
      if (!p.startsWith(`${c.pathname}/`)) throw fail(404, "no such request");
      if ((await load(uid, p)).type !== "http-request") throw fail(422, "only HTTP requests are saved for now");
      const was = fileHash(p);
      if (was === null) throw fail(404, "the request's file is gone");
      if (body.base && was !== body.base && !body.force) throw fail(409, "The file changed on disk since you started editing.");
      const before = model.item(uid, p);
      await engine.invoke("renderer:save-request", [p, model.forSave(uid, p, body.draft), model.formatOf(uid)])
        .catch((e) => { throw fail(422, `Bruno could not save the request: ${e.message}`); });
      const hash = fileHash(p);
      if (hash !== was) await until(() => model.item(uid, p) !== before, 5000); // the watcher reads it back
      log("a request was saved");
      const { fileContent: _f, ...rest } = await load(uid, p);
      return { item: { ...rest, hash }, hash };
    },

    "GET /envs": async (q) => { collection(String(q.get("uid"))); return { environments: envViews(String(q.get("uid"))) }; },

    // ---------------------------------------------------------- environments
    // Secret values stay here: the panel gets null for them (and hasValue),
    // and a save that sends null for a variable keeps the value it had.

    "POST /env/new": async (_q, body) => {
      const uid = String(body.uid), c = collection(uid), name = fileName(body.name);
      if (model.environment(uid, name)) throw fail(409, `there is an environment ${name} already`);
      const r = await engine.invoke("renderer:create-environment", [c.pathname, name, []]).catch(bruno("make the environment"));
      const made = r?.name ?? name;
      await until(() => Boolean(model.environment(uid, made)), 5000);
      log("an environment was made");
      return { name: made };
    },

    "POST /env/save": async (_q, body) => {
      const uid = String(body.uid), c = collection(uid), name = String(body.name);
      const env = model.environment(uid, name);
      if (!env) throw fail(404, "no such environment");
      if (!Array.isArray(body.variables)) throw fail(400, "no variables");
      const was = env.pathname ? fileHash(env.pathname) : null;
      if (body.base && was && was !== body.base && !body.force) throw fail(409, "The environment's file changed on disk since you started editing.");
      const variables = body.variables.filter((v) => v && String(v.name ?? "") !== "").map((v) => {
        const old = (env.variables ?? []).find((o) => o.name === v.name);
        const keep = v.value === null || v.value === undefined;
        return { ...(old ?? {}), name: String(v.name), value: keep ? old?.value ?? "" : v.value, enabled: v.enabled !== false, secret: Boolean(v.secret) };
      });
      await engine.invoke("renderer:save-environment", [c.pathname, { name, variables }]).catch(bruno("save the environment"));
      if (fileHash(env.pathname) !== was) await until(() => model.environment(uid, name) !== env, 5000);
      log("an environment was saved");
      return { environment: envViews(uid).find((e) => e.name === name) ?? null };
    },

    "POST /env/rename": async (_q, body) => {
      const uid = String(body.uid), c = collection(uid), name = String(body.name);
      if (!model.environment(uid, name)) throw fail(404, "no such environment");
      const to = fileName(body.to);
      if (to === name) return { name };
      if (model.environment(uid, to) || fs.existsSync(path.join(c.pathname, "environments", `${to}.${model.formatOf(uid)}`))) throw fail(409, `there is an environment ${to} already`);
      await engine.invoke("renderer:rename-environment", [c.pathname, name, to]).catch(bruno("rename the environment"));
      await until(() => Boolean(model.environment(uid, to)) && !model.environment(uid, name), 5000);
      log("an environment was renamed");
      return { name: to };
    },

    "POST /env/delete": async (_q, body) => {
      const uid = String(body.uid), c = collection(uid), name = String(body.name);
      if (!model.environment(uid, name)) throw fail(404, "no such environment");
      await engine.invoke("renderer:delete-environment", [c.pathname, name]).catch(bruno("delete the environment"));
      await until(() => !model.environment(uid, name), 5000);
      log("an environment was deleted");
      return { ok: true };
    },

    "GET /vars": async (q) => { collection(String(q.get("uid"))); return { variables: model.runtimeVariables(String(q.get("uid"))) }; },

    "GET /security": async (q) => security(collection(String(q.get("uid")))),

    "POST /security": async (_q, body) => {
      const c = collection(String(body.uid));
      if (body.mode !== "safe" && body.mode !== "developer") throw fail(400, "mode is safe or developer");
      await engine.invoke("renderer:save-collection-security-config", [c.pathname, { jsSandboxMode: body.mode }]);
      return { jsSandboxMode: body.mode };
    },

    "POST /send": async (_q, body) => {
      const uid = String(body.uid), p = String(body.path);
      const c = collection(uid);
      if (running.has(uid)) throw fail(409, "a request of this collection is being sent");
      await load(uid, p);
      const { collection: whole, item, environment } = model.forSend(uid, p, { draft: body.draft ?? null, environment: body.environment ?? null, securityConfig: await security(c) });
      // Each send its own requestUid, as Bruno's screens give it (else it is the
      // item's uid, the same for every send of the request): its events are its own.
      const job = { id: crypto.randomUUID(), uid, path: p, requestUid: crypto.randomUUID(), events: [], done: false, closed: false, result: null, error: null, cancelTokenUid: null, sent: false, cancelWanted: false, startedAt: Date.now() };
      item.requestUid = job.requestUid;
      jobs.set(job.id, job);
      byRequest.set(job.requestUid, job);
      running.set(uid, job);
      engine.invoke("send-http-request", [item, whole, environment])
        .then((r) => { if (!job.closed) job.result = slimResponse(r); })
        .catch((e) => { if (!job.closed) job.error = String(e?.message ?? e); log("a send failed"); })
        .finally(() => {
          if (!job.closed) { job.done = true; job.endedAt = Date.now(); }
          if (running.get(uid) === job) running.delete(uid);
          setTimeout(() => byRequest.delete(job.requestUid), 60000).unref();
        });
      return { job: job.id };
    },

    // ---------------------------------------------------------- new, rename, clone, delete
    // Each takes a request or folder the collection has and a name; the path
    // on disk is made here, inside the collection, as Bruno would make it.

    "POST /new-request": async (_q, body) => {
      const uid = String(body.uid), c = collection(uid), dir = folderOrRoot(c, body.folder);
      const name = String(body.name ?? "").trim(), base = fileName(name), format = model.formatOf(uid);
      const file = path.join(dir, `${base}.${format}`);
      if (fs.existsSync(file)) throw fail(409, `${base}.${format} is already there`);
      const method = METHODS.includes(String(body.method).toUpperCase()) ? String(body.method).toUpperCase() : "GET";
      const url = String(body.url ?? "");
      const item = {
        type: "http-request", name, seq: model.nextSeq(uid, dir), filename: `${base}.${format}`, settings: { encodeUrl: true }, examples: [],
        request: { method, url, params: queryParams(url), headers: [], auth: { mode: "inherit" }, body: { mode: "none" } },
      };
      await engine.invoke("renderer:new-request", [file, item]).catch(bruno("make the request"));
      await until(() => Boolean(model.item(uid, file)), 5000);
      log("a request was made");
      return { path: file };
    },

    "POST /new-folder": async (_q, body) => {
      const uid = String(body.uid), c = collection(uid), parent = folderOrRoot(c, body.parent);
      const dir = path.join(parent, fileName(body.name));
      if (fs.existsSync(dir)) throw fail(409, `${path.basename(dir)} is already there`);
      await engine.invoke("renderer:new-folder", [dir, c.pathname]).catch(bruno("make the folder"));
      await until(() => model.hasFolder(uid, dir), 5000);
      log("a folder was made");
      return { path: dir };
    },

    "POST /rename": async (_q, body) => {
      const uid = String(body.uid), p = String(body.path);
      collection(uid);
      const { isItem } = known(uid, p);
      const name = String(body.name ?? "").trim(), base = fileName(name);
      const to = path.join(path.dirname(p), isItem ? `${base}.${model.formatOf(uid)}` : base);
      if (taken(p, to)) throw fail(409, `${path.basename(to)} is already there`);
      await engine.invoke("renderer:rename-item", [p, to, name]).catch(bruno("rename it"));
      const has = (x) => (isItem ? Boolean(model.item(uid, x)) : model.hasFolder(uid, x));
      await until(() => has(to) && (to === p || !has(p)), 5000);
      log("a request or folder was renamed");
      return { path: to };
    },

    "POST /clone": async (_q, body) => {
      const uid = String(body.uid), p = String(body.path), c = collection(uid);
      const { isItem } = known(uid, p);
      const name = String(body.name ?? "").trim(), base = fileName(name), dir = path.dirname(p);
      const to = path.join(dir, isItem ? `${base}.${model.formatOf(uid)}` : base);
      if (fs.existsSync(to)) throw fail(409, `${path.basename(to)} is already there`);
      if (isItem) {
        await engine.invoke("renderer:clone-request", [p, to, name, model.nextSeq(uid, dir)]).catch(bruno("clone the request"));
        await until(() => Boolean(model.item(uid, to)), 5000);
      } else {
        const f = model.folderForClone(uid, p);
        Object.assign(f, { name, filename: base });
        if (f.root) { f.root.meta = { ...(f.root.meta ?? {}), name }; delete f.root.meta.seq; }
        const count = model.requestsUnder(uid, p);
        await engine.invoke("renderer:clone-folder", [f, to, c.pathname]).catch(bruno("clone the folder"));
        await until(() => model.hasFolder(uid, to) && model.requestsUnder(uid, to) >= count, 8000);
      }
      log("a request or folder was cloned");
      return { path: to };
    },

    "POST /delete": async (_q, body) => {
      const uid = String(body.uid), p = String(body.path), c = collection(uid);
      if (p === c.pathname) throw fail(400, "the collection itself can't be deleted from here");
      const { isItem } = known(uid, p);
      const removed = isItem ? 1 : model.requestsUnder(uid, p);
      await engine.invoke("renderer:delete-item", [p, c.pathname]).catch(bruno("delete it"));
      await until(() => !model.item(uid, p) && !model.hasFolder(uid, p), 5000);
      log("a request or folder was deleted");
      return { ok: true, removed };
    },

    "POST /cancel": async (_q, body) => {
      const job = jobs.get(String(body.job));
      if (!job) throw fail(404, "no such job");
      if (job.done) return { cancelled: false, reason: "already done" };
      job.cancelWanted = true;
      if (job.sent && job.cancelTokenUid) { await engine.invoke("cancel-http-request", [job.cancelTokenUid]).catch(() => null); return { cancelled: true }; }
      // Not sent yet (its pre-request script still running, maybe waiting on
      // the network): the job ends now and the collection is free; the
      // request is stopped if it ever goes out, and its late events stay its own.
      Object.assign(job, { done: true, closed: true, error: "Cancelled before the request went out (a pre-request script was still running).", endedAt: Date.now() });
      if (running.get(job.uid) === job) running.delete(job.uid);
      return { cancelled: true };
    },

    "GET /job": async (q) => {
      const job = jobs.get(String(q.get("id")));
      if (!job) throw fail(404, "no such job");
      const after = Math.max(0, Number(q.get("after")) || 0);
      return { events: job.events.slice(after), next: job.events.length, done: job.done, result: job.done ? job.result : null, error: job.error, ms: (job.endedAt ?? Date.now()) - job.startedAt };
    },
  };

  const token = crypto.randomBytes(32).toString("hex");
  const expected = Buffer.from(`Bearer ${token}`);
  let port = 0, lastUse = Date.now();
  const reply = (res, status, value) => { const text = JSON.stringify(value); res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(text); };
  const readJson = (req) => new Promise((resolve, reject) => {
    let size = 0; const parts = [];
    req.on("data", (c) => { size += c.length; if (size > MAX_BODY) { reject(fail(413, "too large")); req.destroy(); } else parts.push(c); });
    req.on("end", () => { try { resolve(parts.length ? JSON.parse(Buffer.concat(parts).toString("utf8")) : {}); } catch { reject(fail(400, "not JSON")); } });
    req.on("error", reject);
  });
  const server = http.createServer(async (req, res) => {
    lastUse = Date.now();
    try {
      if (req.headers.host !== `127.0.0.1:${port}`) return reply(res, 403, { error: "wrong host" });
      const given = Buffer.from(String(req.headers.authorization ?? ""));
      if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return reply(res, 401, { error: "unauthorized" });
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      const route = routes[`${req.method} ${url.pathname}`];
      if (!route) return reply(res, 404, { error: "no such route" });
      const body = req.method === "POST" ? await readJson(req) : {};
      reply(res, 200, await route(url.searchParams, body));
    } catch (e) {
      if (!e.status) log(`error: ${String(e?.message ?? e).split("\n")[0]}`);
      reply(res, e.status ?? 500, { error: String(e?.message ?? e) });
    }
  });

  const infoFile = path.join(dir, "engine.json");
  const quit = (why) => {
    log(`engine stopped: ${why}`);
    try { if (JSON.parse(fs.readFileSync(infoFile, "utf8")).pid === process.pid) fs.unlinkSync(infoFile); } catch { /* not ours */ }
    process.exit(0);
  };
  process.on("SIGTERM", () => quit("SIGTERM"));
  process.on("SIGINT", () => quit("SIGINT"));
  const idle = Number(process.env.BRUNO_CLIENT_IDLE_MS) || 30 * 60 * 1000;
  setInterval(() => {
    if (Date.now() - lastUse > idle && running.size === 0) quit("idle");
    for (const [id, job] of jobs) if (job.done && Date.now() - job.endedAt > 10 * 60 * 1000) jobs.delete(id);
  }, Math.min(60000, idle)).unref();

  server.listen(0, "127.0.0.1", () => {
    port = server.address().port;
    const tmp = `${infoFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ port, token, pid: process.pid, version: engine.version, tested: TESTED, extension: extensionDir }), { mode: 0o600 });
    fs.renameSync(tmp, infoFile);
    log(`listening on 127.0.0.1:${port}`);
  });
}

if (require.main === module) main().catch((e) => {
  try { fs.appendFileSync(path.join(stateDir(), "engine.log"), `${new Date().toISOString()} failed to start: ${String(e?.stack ?? e).split("\n").slice(0, 3).join(" | ")}\n`); } catch { /* not kept */ }
  process.exit(1);
});

module.exports = { slimResponse, jobEvent, fileHash, sanitizeName, validName, queryParams, TESTED };
