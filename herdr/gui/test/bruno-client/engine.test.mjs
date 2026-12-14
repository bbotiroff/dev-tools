// The bruno-client engine end to end: the installed Bruno VS Code extension run headless by
// engine/start.cjs under VS Code's own runtime, driven over HTTP the way the panel drives it, against
// the YAML and .bru fixture collections and a local echo server. Skipped when VS Code or the
// extension isn't installed. Everything it writes goes to a temporary folder.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const START = path.join(HERE, "..", "..", "mods", "bruno-client", "engine", "start.cjs");
const { buildId } = createRequire(import.meta.url)("../../mods/bruno-client/engine/build.cjs");
const IDLE_MS = 4000; // short, so a failed run can't leave an engine behind for long
const CODE = "/Applications/Visual Studio Code.app/Contents/MacOS/Code";
const EXT = fs.existsSync(path.join(os.homedir(), ".vscode", "extensions")) && fs.readdirSync(path.join(os.homedir(), ".vscode", "extensions")).some((n) => n.startsWith("bruno-api-client.bruno-"));
const skip = !fs.existsSync(CODE) || !EXT ? "VS Code or its Bruno extension is not installed" : false;

let tmp, state, server, port, info;
const work = (kind) => path.join(tmp, "collections", kind);
const saveWork = (kind) => path.join(tmp, "collections", `save-${kind}`); // the copies the save tests write to
const crudWork = (kind) => path.join(tmp, "collections", `crud-${kind}`); // and the new/rename/clone/delete tests
const envWork = (kind) => path.join(tmp, "collections", `env-${kind}`); // and the environment tests
const names = (items) => items.map((i) => (i.type === "folder" ? `[${i.name}](${names(i.items).join(",")})` : i.name));
const enc = encodeURIComponent;
const start = () => {
  const r = spawnSync(CODE, [START], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", BRUNO_CLIENT_STATE: state, BRUNO_CLIENT_IDLE_MS: String(IDLE_MS) }, encoding: "utf8", timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim());
};
const call = async (method, route, body) => {
  const r = await fetch(`http://127.0.0.1:${info.port}${route}`, { method, headers: { authorization: `Bearer ${info.token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const json = await r.json();
  if (!r.ok) throw Object.assign(new Error(json.error), { status: r.status });
  return json;
};
const finish = async (job) => {
  let all = [], after = 0;
  for (let i = 0; i < 200; i++) {
    const j = await call("GET", `/job?id=${job}&after=${after}`);
    all = all.concat(j.events); after = j.next;
    if (j.done) return { ...j, events: all };
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("the job did not finish");
};
const findPath = (items, name) => { for (const i of items) { if (i.name === name && i.type !== "folder") return i.path; const deeper = i.items && findPath(i.items, name); if (deeper) return deeper; } return null; };

before(async () => {
  if (skip) return;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bruno-client-"));
  state = path.join(tmp, "state");
  server = http.createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => {
      const answer = () => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body })); };
      if (req.url.startsWith("/slow")) setTimeout(answer, 4000); else answer();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  port = server.address().port;
  for (const kind of ["yml", "bru"]) for (const dest of [work(kind), saveWork(kind), crudWork(kind), envWork(kind)]) {
    fs.cpSync(path.join(HERE, "fixtures", kind), dest, { recursive: true });
    for (const f of fs.readdirSync(path.join(dest, "environments"))) {
      const p = path.join(dest, "environments", f);
      fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace("__PORT__", String(port)));
    }
  }
  info = start();
});

after(() => {
  if (skip) return;
  try { process.kill(info.pid, "SIGTERM"); } catch { /* gone */ }
  server?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("start.cjs reuses a running engine of the same build; its info file is only the user's to read", { skip }, async () => {
  assert.equal(start().pid, info.pid);
  assert.equal(fs.statSync(path.join(state, "engine.json")).mode & 0o777, 0o600);
  assert.equal((await call("GET", "/health")).build, buildId());
});

test("the engine answers only with its token and only to Host 127.0.0.1:<port>", { skip }, async () => {
  const r = await fetch(`http://127.0.0.1:${info.port}/health`);
  assert.equal(r.status, 401);
  const wrongHost = await new Promise((resolve) => http.get({ host: "127.0.0.1", port: info.port, path: "/health", headers: { host: "evil.example", authorization: `Bearer ${info.token}` } }, (res) => resolve(res.statusCode)));
  assert.equal(wrongHost, 403);
  assert.equal((await call("GET", "/health")).ok, true);
});

for (const kind of ["yml", "bru"]) {
  test(`${kind}: open, tree, environments, then a send runs the scripts, tests and assertions as Bruno does`, { skip }, async () => {
    const opened = await call("POST", "/open", { path: work(kind) });
    assert.equal(opened.format, kind);
    assert.deepEqual(opened.items.map((i) => `${i.type}:${i.name}`), ["folder:users"]);
    assert.deepEqual(opened.items[0].items.map((i) => `${i.method} ${i.name}`), ["POST Echo", "GET Slow", "GET Hang"]);
    const { environments } = await call("GET", `/envs?uid=${opened.uid}`);
    assert.deepEqual(environments.map((e) => e.name), ["local"]);
    const echo = findPath(opened.items, "Echo");
    const item = await call("GET", `/item?uid=${opened.uid}&path=${encodeURIComponent(echo)}`);
    assert.equal(item.request.url, "{{baseUrl}}/echo?q={{collVar}}");

    const { job } = await call("POST", "/send", { uid: opened.uid, path: echo, environment: "local" });
    const done = await finish(job);
    assert.equal(done.error, null);
    assert.equal(done.result.status, 200);
    const seen = done.result.data;
    assert.equal(seen.url, "/echo?q=collection-value");
    assert.equal(seen.headers["x-request"], "pre-env-value");      // the request's pre-request script
    assert.equal(seen.headers["x-folder"], "from-folder");          // the folder's header
    assert.equal(seen.headers["x-collection"], "from-collection");  // the collection's header
    assert.equal(done.result.dataBuffer, undefined);
    assert.deepEqual(done.events.filter((e) => e.kind === "tests").flatMap((e) => e.results.map((t) => [t.description, t.status])), [["echoes the script header", "pass"]]);
    assert.deepEqual(done.events.filter((e) => e.kind === "assertions").flatMap((e) => e.results.map((t) => t.status)), ["pass"]);
    assert.deepEqual(done.events.filter((e) => e.kind === "console").map((e) => e.args), [["pre-request ran"], ["status", 200]]);
    assert.equal((await call("GET", `/vars?uid=${opened.uid}`)).variables.echoedMethod, "POST"); // post-response var
  });

  test(`${kind}: a draft is what gets sent; developer mode runs the scripts in Node`, { skip }, async () => {
    const { uid, items } = await call("POST", "/open", { path: work(kind) });
    const echo = findPath(items, "Echo");
    const item = await call("GET", `/item?uid=${uid}&path=${encodeURIComponent(echo)}`);
    const draft = { request: { ...item.request, url: "{{baseUrl}}/drafted", headers: [...item.request.headers, { name: "x-draft", value: "yes", enabled: true }] } };
    assert.deepEqual(await call("POST", "/security", { uid, mode: "developer" }), { jsSandboxMode: "developer" });
    const done = await finish((await call("POST", "/send", { uid, path: echo, environment: "local", draft })).job);
    assert.equal(done.result.data.url, "/drafted");
    assert.equal(done.result.data.headers["x-draft"], "yes");
    assert.equal(done.result.data.headers["x-request"], "pre-env-value");
    assert.deepEqual(await call("GET", `/security?uid=${uid}`), { jsSandboxMode: "developer" });
    await call("POST", "/security", { uid, mode: "safe" });
  });

  test(`${kind}: a request being sent can be cancelled; a second send of the collection waits its turn`, { skip }, async () => {
    const { uid, items } = await call("POST", "/open", { path: work(kind) });
    const slow = findPath(items, "Slow");
    const { job } = await call("POST", "/send", { uid, path: slow, environment: "local" });
    await assert.rejects(call("POST", "/send", { uid, path: slow, environment: "local" }), (e) => e.status === 409);
    for (let i = 0; i < 40; i++) { const r = await call("POST", "/cancel", { job }); if (r.cancelled) break; await new Promise((r) => setTimeout(r, 50)); }
    const done = await finish(job);
    assert.notEqual(done.result?.status, 200);
    assert.ok(done.ms < 3500, `cancelled after ${done.ms} ms`);
  });
}

for (const kind of ["yml", "bru"]) {
  test(`${kind}: a send stuck in its pre-request script is cancelled at once, frees the collection, and keeps its late events to itself`, { skip }, async () => {
    const { uid, items } = await call("POST", "/open", { path: work(kind) });
    const hang = (await call("POST", "/send", { uid, path: findPath(items, "Hang"), environment: "local" })).job;
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(await call("POST", "/cancel", { job: hang }), { cancelled: true });
    const stopped = await finish(hang);
    assert.match(stopped.error, /Cancelled before the request went out/);
    assert.ok(stopped.ms < 1500, `ended after ${stopped.ms} ms`);
    const echo = await finish((await call("POST", "/send", { uid, path: findPath(items, "Echo"), environment: "local" })).job);
    assert.equal(echo.result.status, 200);
    assert.deepEqual(echo.events.filter((e) => e.kind === "console").map((e) => e.args), [["pre-request ran"], ["status", 200]]);
  });
}

for (const kind of ["yml", "bru"]) {
  test(`${kind}: save writes the draft the way Bruno writes it, reads it back, and the saved request is what gets sent`, { skip }, async () => {
    const { uid, items } = await call("POST", "/open", { path: saveWork(kind) });
    const echo = findPath(items, "Echo");
    const item = await call("GET", `/item?uid=${uid}&path=${enc(echo)}`);
    assert.match(item.hash, /^[0-9a-f]{64}$/);
    const draft = { request: { ...item.request, url: "{{baseUrl}}/saved", headers: [...item.request.headers, { name: "x-saved", value: "yes", enabled: true }] }, settings: item.settings };
    const saved = await call("POST", "/save", { uid, path: echo, draft, base: item.hash });
    assert.equal(saved.item.request.url, "{{baseUrl}}/saved");
    assert.notEqual(saved.hash, item.hash);
    assert.equal(saved.item.hash, saved.hash);
    const text = fs.readFileSync(echo, "utf8");
    assert.match(text, /\{\{baseUrl\}\}\/saved/);
    assert.match(text, /x-saved/);
    assert.match(text, /pre-request ran/); // the scripts are still there
    assert.equal((await call("GET", `/item?uid=${uid}&path=${enc(echo)}`)).hash, saved.hash);
    const done = await finish((await call("POST", "/send", { uid, path: echo, environment: "local" })).job);
    assert.equal(done.result.data.url, "/saved");
    assert.equal(done.result.data.headers["x-saved"], "yes");
    assert.deepEqual(done.events.filter((e) => e.kind === "tests").flatMap((e) => e.results.map((t) => t.status)), ["pass"]);
  });

  test(`${kind}: a file changed on disk since its draft began is not overwritten unless asked; paths outside the collection and empty saves are refused`, { skip }, async () => {
    const { uid, items } = await call("POST", "/open", { path: saveWork(kind) });
    const slow = findPath(items, "Slow");
    const item = await call("GET", `/item?uid=${uid}&path=${enc(slow)}`);
    const draft = { request: { ...item.request, url: "{{baseUrl}}/mine" }, settings: item.settings };
    fs.writeFileSync(slow, fs.readFileSync(slow, "utf8").replace("/slow", "/theirs")); // an agent edits the file
    for (let i = 0; i < 100 && (await call("GET", `/item?uid=${uid}&path=${enc(slow)}`)).request.url.indexOf("/theirs") < 0; i++) await new Promise((r) => setTimeout(r, 50));
    await assert.rejects(call("POST", "/save", { uid, path: slow, draft, base: item.hash }), (e) => e.status === 409 && /changed on disk/.test(e.message));
    assert.match(fs.readFileSync(slow, "utf8"), /\/theirs/);
    const forced = await call("POST", "/save", { uid, path: slow, draft, base: item.hash, force: true });
    assert.equal(forced.item.request.url, "{{baseUrl}}/mine");
    assert.match(fs.readFileSync(slow, "utf8"), /\/mine/);
    await assert.rejects(call("POST", "/save", { uid, path: path.join(work(kind), "users", path.basename(slow)), draft }), (e) => e.status === 404);
    await assert.rejects(call("POST", "/save", { uid, path: path.join(saveWork(kind), "opencollection.yml"), draft }), (e) => e.status === 404);
    await assert.rejects(call("POST", "/save", { uid, path: slow }), (e) => e.status === 400);
  });
}

for (const kind of ["yml", "bru"]) {
  test(`${kind}: auth (basic, API key, OAuth 2), settings, docs and a multipart body are saved as Bruno keeps them`, { skip }, async () => {
    const { uid, items } = await call("POST", "/open", { path: saveWork(kind) });
    const hang = findPath(items, "Hang");
    const item = await call("GET", `/item?uid=${uid}&path=${enc(hang)}`);
    const save = async (request, settings = item.settings) => (await call("POST", "/save", { uid, path: hang, draft: { request: { ...item.request, ...request }, settings } })).item;
    let it = await save({
      auth: { mode: "basic", basic: { username: "me", password: "{{pw}}" } }, docs: "# Hang\n\nWaits a while.",
      body: { mode: "multipartForm", multipartForm: [{ type: "text", name: "a", value: "1", enabled: true }, { type: "file", name: "f", value: ["files/x.txt"], enabled: true }] },
    }, { ...item.settings, timeout: 1234, followRedirects: false, maxRedirects: 2 });
    assert.deepEqual({ mode: it.request.auth.mode, ...it.request.auth.basic }, { mode: "basic", username: "me", password: "{{pw}}" });
    assert.equal(it.request.docs.trim(), "# Hang\n\nWaits a while.");
    assert.deepEqual([it.settings.timeout, it.settings.followRedirects, it.settings.maxRedirects], [1234, false, 2]);
    assert.deepEqual(it.request.body.multipartForm.map((f) => [f.type, f.name, f.value, f.enabled]), [["text", "a", "1", true], ["file", "f", ["files/x.txt"], true]]);
    assert.match(it.request.script.req, /bru\.sleep/); // the script is untouched
    it = await save({ auth: { mode: "apikey", apikey: { key: "x-api-key", value: "{{key}}", placement: "queryparams" } } });
    assert.deepEqual(it.request.auth.apikey, { key: "x-api-key", value: "{{key}}", placement: "queryparams" });
    it = await save({ auth: { mode: "oauth2", oauth2: { grantType: "client_credentials", accessTokenUrl: "{{baseUrl}}/token", clientId: "cid", clientSecret: "{{secret}}", scope: "read", credentialsPlacement: "basic_auth_header", credentialsId: "credentials", tokenPlacement: "url", tokenQueryKey: "access_token", tokenSource: "access_token", autoFetchToken: true, autoRefreshToken: true } } });
    const o = it.request.auth.oauth2;
    assert.deepEqual([o.grantType, o.accessTokenUrl, o.clientId, o.clientSecret, o.scope, o.credentialsPlacement, o.tokenPlacement, o.tokenQueryKey, o.autoFetchToken, o.autoRefreshToken],
      ["client_credentials", "{{baseUrl}}/token", "cid", "{{secret}}", "read", "basic_auth_header", "url", "access_token", true, true]);
  });
}

for (const kind of ["yml", "bru"]) {
  test(`${kind}: new requests and folders, rename, clone and delete go through Bruno, and the tree follows each`, { skip }, async () => {
    const { uid, pathname: dir } = await call("POST", "/open", { path: crudWork(kind) }); // its real path (/private/var/…)
    const tree = async () => names((await call("GET", `/tree?uid=${uid}`)).items);
    const users = path.join(dir, "users");
    const made = await call("POST", "/new-request", { uid, folder: users, name: "Get user" });
    assert.equal(made.path, path.join(users, `Get user.${kind}`));
    assert.ok(fs.existsSync(made.path));
    assert.deepEqual(await tree(), ["[users](Echo,Slow,Hang,Get user)"]);
    const item = await call("GET", `/item?uid=${uid}&path=${enc(made.path)}`);
    assert.deepEqual([item.name, item.request.method, item.seq, item.request.auth.mode], ["Get user", "GET", 4, "inherit"]);

    const admin = await call("POST", "/new-folder", { uid, parent: dir, name: "admin" });
    assert.equal(admin.path, path.join(dir, "admin"));
    const ban = await call("POST", "/new-request", { uid, folder: admin.path, name: "Ban", method: "POST", url: "{{baseUrl}}/ban" });
    assert.equal((await call("GET", `/item?uid=${uid}&path=${enc(ban.path)}`)).request.url, "{{baseUrl}}/ban");
    assert.deepEqual(await tree(), ["[users](Echo,Slow,Hang,Get user)", "[admin](Ban)"]);

    const renamed = await call("POST", "/rename", { uid, path: made.path, name: "Fetch user" });
    assert.equal(renamed.path, path.join(users, `Fetch user.${kind}`));
    assert.equal(fs.existsSync(made.path), false);
    const people = await call("POST", "/rename", { uid, path: users, name: "people" });
    assert.equal(people.path, path.join(dir, "people"));
    assert.equal(fs.existsSync(users), false);
    assert.deepEqual(await tree(), ["[people](Echo,Slow,Hang,Fetch user)", "[admin](Ban)"]);

    const copy = await call("POST", "/clone", { uid, path: path.join(people.path, `Echo.${kind}`), name: "Echo again" });
    const copied = await call("GET", `/item?uid=${uid}&path=${enc(copy.path)}`);
    assert.deepEqual([copied.name, copied.seq, copied.request.url], ["Echo again", 5, "{{baseUrl}}/echo?q={{collVar}}"]);
    const admins = await call("POST", "/clone", { uid, path: admin.path, name: "admin copy" });
    assert.deepEqual(await tree(), ["[people](Echo,Slow,Hang,Fetch user,Echo again)", "[admin](Ban)", "[admin copy](Ban)"]);

    assert.deepEqual(await call("POST", "/delete", { uid, path: copy.path }), { ok: true, removed: 1 });
    assert.deepEqual(await call("POST", "/delete", { uid, path: admins.path }), { ok: true, removed: 1 });
    assert.deepEqual(await tree(), ["[people](Echo,Slow,Hang,Fetch user)", "[admin](Ban)"]);
    assert.equal(fs.existsSync(admins.path), false);
  });

  test(`${kind}: names Bruno can't take, names already there, and paths that must not be touched are refused`, { skip }, async () => {
    const { uid, pathname: dir } = await call("POST", "/open", { path: crudWork(kind) });
    const people = path.join(dir, "people");
    await assert.rejects(call("POST", "/new-request", { uid, folder: people, name: "Echo" }), (e) => e.status === 409);
    await assert.rejects(call("POST", "/new-request", { uid, folder: people, name: "  " }), (e) => e.status === 400);
    await assert.rejects(call("POST", "/new-folder", { uid, parent: path.join(dir, "nowhere"), name: "x" }), (e) => e.status === 404);
    await assert.rejects(call("POST", "/new-folder", { uid, parent: dir, name: "../outside" }), (e) => e.status === 400 || e.status === 409);
    await assert.rejects(call("POST", "/rename", { uid, path: people, name: "admin" }), (e) => e.status === 409);
    await assert.rejects(call("POST", "/delete", { uid, path: dir }), (e) => e.status === 400);
    await assert.rejects(call("POST", "/delete", { uid, path: path.join(dir, "environments") }), (e) => e.status === 404);
    await assert.rejects(call("POST", "/delete", { uid, path: path.join(work(kind), "users") }), (e) => e.status === 404);
    assert.ok(fs.existsSync(path.join(dir, "environments")));
    assert.equal(fs.existsSync(path.join(path.dirname(dir), "outside")), false);
  });
}

for (const kind of ["yml", "bru"]) {
  test(`${kind}: after its folder is renamed, a request saves at once and an outside edit to it is seen`, { skip }, async () => {
    const { uid, pathname: dir } = await call("POST", "/open", { path: crudWork(kind) });
    const team = (await call("POST", "/rename", { uid, path: path.join(dir, "people"), name: "team" })).path;
    const echo = path.join(team, `Echo.${kind}`), slow = path.join(team, `Slow.${kind}`);
    const item = await call("GET", `/item?uid=${uid}&path=${enc(echo)}`);
    const started = Date.now();
    const saved = await call("POST", "/save", { uid, path: echo, draft: { request: { ...item.request, url: "{{baseUrl}}/after-move" }, settings: item.settings }, base: item.hash });
    assert.equal(saved.item.request.url, "{{baseUrl}}/after-move");
    assert.ok(Date.now() - started < 3000, `the save took ${Date.now() - started} ms`);
    assert.equal((await call("GET", `/item?uid=${uid}&path=${enc(echo)}`)).request.url, "{{baseUrl}}/after-move");
    fs.writeFileSync(slow, fs.readFileSync(slow, "utf8").replace("/slow", "/edited-outside"));
    let url = "";
    for (let i = 0; i < 60 && !url.includes("/edited-outside"); i++) { await new Promise((r) => setTimeout(r, 50)); url = (await call("GET", `/item?uid=${uid}&path=${enc(slow)}`)).request.url; }
    assert.equal(url, "{{baseUrl}}/edited-outside");
  });
}

for (const kind of ["yml", "bru"]) {
  test(`${kind}: a folder renamed outside the panel moves in the tree (none left behind); a rename of letter case only leaves one request`, { skip }, async () => {
    const { uid, pathname: dir } = await call("POST", "/open", { path: crudWork(kind) });
    const folders = async () => (await call("GET", `/tree?uid=${uid}`)).items.map((i) => `${path.basename(i.path)}:${i.items.map((r) => r.name).join(",")}`);
    fs.renameSync(path.join(dir, "admin"), path.join(dir, "moderators")); // as an agent or git would
    const want = ["team:Echo,Slow,Hang,Fetch user", "moderators:Ban"];
    let seen = [];
    for (let i = 0; i < 60 && seen.join("|") !== want.join("|"); i++) { await new Promise((r) => setTimeout(r, 50)); seen = await folders(); }
    assert.deepEqual(seen, want);
    const team = path.join(dir, "team");
    const r = await call("POST", "/rename", { uid, path: path.join(team, `Hang.${kind}`), name: "hang" });
    assert.equal(r.path, path.join(team, `hang.${kind}`));
    await new Promise((res) => setTimeout(res, 300));
    assert.deepEqual(await folders(), ["team:Echo,Slow,hang,Fetch user", "moderators:Ban"]);
    assert.deepEqual(fs.readdirSync(team).filter((f) => /^hang\./i.test(f)), [`hang.${kind}`]);
  });
}

for (const kind of ["yml", "bru"]) {
  test(`${kind}: environments are made, edited, renamed and deleted through Bruno; a secret's value never leaves the engine or reaches the file`, { skip }, async () => {
    const { uid, pathname: dir, items } = await call("POST", "/open", { path: envWork(kind) });
    const envs = async () => (await call("GET", `/envs?uid=${uid}`)).environments;
    const file = (name) => path.join(dir, "environments", `${name}.${kind}`);
    const made = await call("POST", "/env/new", { uid, name: "staging" });
    assert.equal(made.name, "staging");
    assert.ok(fs.existsSync(file("staging")));
    let staging = (await envs()).find((e) => e.name === "staging");
    assert.deepEqual(staging.variables, []);
    assert.match(staging.hash, /^[0-9a-f]{64}$/);

    const local = (await envs()).find((e) => e.name === "local");
    const baseUrl = local.variables.find((v) => v.name === "baseUrl").value;
    let saved = await call("POST", "/env/save", { uid, name: "staging", base: staging.hash, variables: [
      { name: "baseUrl", value: baseUrl, enabled: true, secret: false },
      { name: "envVar", value: "staging-value", enabled: true, secret: false },
      { name: "token", value: "s3cret-staging", enabled: true, secret: true },
    ] });
    staging = saved.environment;
    assert.deepEqual(staging.variables.map((v) => [v.name, v.value, v.secret, v.hasValue ?? null]), [["baseUrl", baseUrl, false, null], ["envVar", "staging-value", false, null], ["token", null, true, true]]);
    assert.match(fs.readFileSync(file("staging"), "utf8"), /token/);
    assert.doesNotMatch(fs.readFileSync(file("staging"), "utf8"), /s3cret/);

    // An edit that leaves the secret alone (null) keeps it; the request sees it when sent.
    saved = await call("POST", "/env/save", { uid, name: "staging", base: staging.hash, variables: staging.variables.map((v) => (v.name === "envVar" ? { ...v, value: "changed" } : v)) });
    assert.equal(saved.environment.variables.find((v) => v.name === "envVar").value, "changed");
    assert.equal(saved.environment.variables.find((v) => v.name === "token").hasValue, true);
    const echo = findPath(items, "Echo");
    const item = await call("GET", `/item?uid=${uid}&path=${enc(echo)}`);
    const draft = { request: { ...item.request, headers: [...item.request.headers, { name: "x-token", value: "{{token}}", enabled: true }] } };
    const done = await finish((await call("POST", "/send", { uid, path: echo, environment: "staging", draft })).job);
    assert.equal(done.result.data.headers["x-token"], "s3cret-staging");
    assert.doesNotMatch(fs.readFileSync(file("staging"), "utf8"), /s3cret/);

    // Changed on disk since: not overwritten unless asked.
    fs.appendFileSync(file("staging"), kind === "yml" ? "" : "\n");
    fs.writeFileSync(file("staging"), fs.readFileSync(file("staging"), "utf8").replace("changed", "theirs"));
    for (let i = 0; i < 60 && !(await envs()).find((e) => e.name === "staging").variables.some((v) => v.value === "theirs"); i++) await new Promise((r) => setTimeout(r, 50));
    await assert.rejects(call("POST", "/env/save", { uid, name: "staging", base: saved.environment.hash, variables: saved.environment.variables }), (e) => e.status === 409);

    assert.deepEqual(await call("POST", "/env/rename", { uid, name: "staging", to: "stage" }), { name: "stage" });
    assert.deepEqual((await envs()).map((e) => e.name), ["local", "stage"]);
    assert.ok(fs.existsSync(file("stage")) && !fs.existsSync(file("staging")));
    const stage = (await envs()).find((e) => e.name === "stage");
    assert.equal(stage.variables.find((v) => v.name === "token").hasValue, true); // the secret went with it
    await assert.rejects(call("POST", "/env/rename", { uid, name: "stage", to: "local" }), (e) => e.status === 409);
    await assert.rejects(call("POST", "/env/new", { uid, name: "  " }), (e) => e.status === 400);
    assert.deepEqual(await call("POST", "/env/delete", { uid, name: "stage" }), { ok: true });
    assert.deepEqual((await envs()).map((e) => e.name), ["local"]);
    assert.equal(fs.existsSync(file("stage")), false);
    await assert.rejects(call("POST", "/env/delete", { uid, name: "stage" }), (e) => e.status === 404);
  });
}

test("the collections were only read: nothing in them changed but the port put in for the test", { skip }, () => {
  for (const kind of ["yml", "bru"]) {
    const files = (d) => fs.readdirSync(d, { recursive: true }).filter((f) => fs.statSync(path.join(d, f)).isFile()).sort();
    assert.deepEqual(files(work(kind)), files(path.join(HERE, "fixtures", kind)));
    for (const f of files(work(kind))) {
      const a = fs.readFileSync(path.join(work(kind), f), "utf8"), b = fs.readFileSync(path.join(HERE, "fixtures", kind, f), "utf8");
      assert.equal(a, b.replace("__PORT__", String(port)), f);
    }
  }
});

test("left alone, the engine quits and takes its info file with it", { skip }, async () => {
  const file = path.join(state, "engine.json");
  for (let i = 0; i < 100 && fs.existsSync(file); i++) await new Promise((r) => setTimeout(r, 200));
  assert.equal(fs.existsSync(file), false);
  const alive = () => { try { process.kill(info.pid, 0); return true; } catch { return false; } };
  for (let i = 0; i < 30 && alive(); i++) await new Promise((r) => setTimeout(r, 100)); // it removes the file, then exits
  assert.equal(alive(), false);
});
