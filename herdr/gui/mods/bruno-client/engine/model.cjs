// dev-tools bruno-client: the collection model. The Bruno extension's backend
// keeps no collection: its web screens rebuild one from its events
// (main:collection-opened, main:collection-tree-updated, …) and pass the
// whole collection with every send. This does that job, for the panel.
"use strict";
const path = require("path").posix;

// Bruno's order of folders (sortByNameThenSequence): by name, then each folder
// with a seq (a whole number above 0) put at that place, same seqs together.
function sortFolders(list) {
  const valid = (seq) => Number.isInteger(seq) && seq > 0;
  const byName = [...list].sort((a, b) => (a.name && b.name && a.name.localeCompare(b.name)) || 0);
  const out = byName.filter((f) => !valid(f.seq));
  for (const f of byName.filter((f) => valid(f.seq)).sort((a, b) => a.seq - b.seq)) {
    const at = f.seq - 1, there = out[at];
    if ((Array.isArray(there) ? there[0]?.seq : there?.seq) === f.seq) out.splice(at, 1, Array.isArray(there) ? [...there, f] : [there, f]);
    else out.splice(at, 0, f);
  }
  return out.flat();
}

const byRequestOrder = (a, b) => (a.seq || 0) - (b.seq || 0) || String(a.name ?? "").localeCompare(String(b.name ?? ""));
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

// Inherited scripts and vars merge only into requests (and roots) that have them.
function withScriptAndVars(request) {
  const r = { ...(request ?? {}) };
  r.script = { req: null, res: null, ...(r.script ?? {}) };
  r.vars = { req: [], res: [], ...(r.vars ?? {}) };
  for (const k of ["req", "res"]) if (!Array.isArray(r.vars[k])) r.vars[k] = [];
  return r;
}

function createModel() {
  const collections = new Map(); // uid -> collection state

  const touch = (c) => { c.version += 1; };
  const parentOf = (p) => path.dirname(p);

  function folder(c, dir) {
    let f = c.folders.get(dir);
    if (!f) { f = { pathname: dir, name: path.basename(dir), seq: undefined, uid: undefined, root: null }; c.folders.set(dir, f); }
    return f;
  }

  // A file's folders, up to the collection's: made when not known yet (Bruno
  // announces folders when a collection opens, or with a folder file; one
  // renamed or made since without a folder file would hide its requests).
  function folders(c, file) {
    for (let d = parentOf(file); d !== c.pathname && d.startsWith(`${c.pathname}/`); d = parentOf(d)) folder(c, d);
  }

  function applyTree(c, sub, payload) {
    const list = sub === "addFiles" ? payload ?? [] : [payload];
    for (const f of list) {
      const m = f?.meta ?? {};
      switch (sub) {
        case "addDir": {
          const d = folder(c, m.pathname);
          d.uid ??= m.uid; d.seq ??= m.seq;
          if (!d.root?.meta?.name) d.name = m.name ?? d.name;
          break;
        }
        case "addFile": case "change": case "addFiles": {
          if (m.collectionRoot) { c.root = f.data ?? null; break; }
          if (m.folderRoot) {
            folders(c, m.pathname);
            const d = folder(c, parentOf(m.pathname));
            d.root = f.data ?? null;
            if (f.data?.meta?.name) d.name = f.data.meta.name;
            if (f.data?.meta?.seq !== undefined) d.seq = f.data.meta.seq;
            break;
          }
          if (!m.pathname) break;
          // A partial copy (Bruno announces a request file it sees as new with
          // its name, method and seq only) replaces a full one too: the file
          // may have been written since (seen as new after its folder moved),
          // so it is read again (renderer:load-request) when next used.
          c.items.set(m.pathname, { ...(f.data ?? {}), pathname: m.pathname, partial: Boolean(f.partial), error: f.error ?? null });
          folders(c, m.pathname);
          break;
        }
        case "unlink":
          c.items.delete(m.pathname);
          break;
        case "unlinkDir": {
          const dir = f.directory?.pathname ?? m.pathname;
          for (const p of [...c.items.keys()]) if (p.startsWith(`${dir}/`)) c.items.delete(p);
          for (const p of [...c.folders.keys()]) if (p === dir || p.startsWith(`${dir}/`)) c.folders.delete(p);
          break;
        }
        case "addEnvironmentFile": case "changeEnvironmentFile":
          if (f.data?.name) c.environments.set(f.data.name, { ...f.data, pathname: m.pathname ?? null });
          break;
        case "unlinkEnvironmentFile":
          if (f.data?.name) c.environments.delete(f.data.name);
          break;
        default:
          return false;
      }
    }
    return true;
  }

  // Applies one event; answers the uid of the collection it changed, or null.
  function apply(channel, args = []) {
    switch (channel) {
      case "main:collection-opened": {
        const [pathname, uid, brunoConfig] = args;
        const old = collections.get(uid);
        collections.set(uid, old ? { ...old, brunoConfig: brunoConfig ?? old.brunoConfig } : {
          uid, pathname, brunoConfig: brunoConfig ?? {}, root: null,
          folders: new Map(), items: new Map(), environments: new Map(), runtimeVariables: {}, loading: true, version: 1,
        });
        return uid;
      }
      case "main:collection-tree-updated": {
        const [sub, payload] = args;
        const first = sub === "addFiles" ? payload?.[0] : payload;
        const c = collections.get(first?.meta?.collectionUid);
        if (!c || !applyTree(c, sub, payload)) return null;
        touch(c);
        return c.uid;
      }
      case "main:collection-loading-state-updated": {
        const c = collections.get(args[0]?.collectionUid);
        if (!c) return null;
        c.loading = Boolean(args[0].isLoading); touch(c);
        return c.uid;
      }
      case "main:bruno-config-update": {
        const c = collections.get(args[0]?.collectionUid);
        if (!c) return null;
        c.brunoConfig = args[0].brunoConfig ?? c.brunoConfig; touch(c);
        return c.uid;
      }
      case "main:runtime-variables-update": {
        const c = collections.get(args[0]?.collectionUid);
        if (!c) return null;
        c.runtimeVariables = args[0].runtimeVariables ?? {};
        return c.uid;
      }
      case "main:collection-closed": {
        const uid = typeof args[0] === "string" && collections.has(args[0]) ? args[0] : [...collections.values()].find((c) => c.pathname === args[0])?.uid;
        if (uid) collections.delete(uid);
        return uid ?? null;
      }
      default:
        return null;
    }
  }

  const formatOf = (c) => (c.brunoConfig?.opencollection ? "yml" : "bru");

  // The folders and requests under `dir`, in Bruno's order; `make` draws each.
  function children(c, dir, makeFolder, makeItem) {
    const folders = sortFolders([...c.folders.values()].filter((f) => parentOf(f.pathname) === dir));
    const items = [...c.items.values()].filter((i) => parentOf(i.pathname) === dir).sort(byRequestOrder);
    return [...folders.map((f) => makeFolder(f, children(c, f.pathname, makeFolder, makeItem))), ...items.map(makeItem)];
  }

  // The tree for the panel: names, methods and paths only.
  function tree(uid) {
    const c = collections.get(uid);
    if (!c) return null;
    return {
      uid, name: c.brunoConfig?.name || path.basename(c.pathname), pathname: c.pathname, format: formatOf(c), loading: c.loading, version: c.version,
      items: children(c, c.pathname,
        (f, items) => ({ type: "folder", name: f.name, path: f.pathname, seq: f.seq, items }),
        (i) => ({ type: i.type, name: i.name, method: String(i.request?.method ?? "").toUpperCase(), path: i.pathname, seq: i.seq })),
    };
  }

  const item = (uid, p) => collections.get(uid)?.items.get(p);
  const isPartial = (uid, p) => item(uid, p)?.partial !== false;

  // Environments as the panel may see them: a secret's value never leaves.
  function environments(uid) {
    const c = collections.get(uid);
    if (!c) return [];
    return [...c.environments.values()].sort((a, b) => a.name.localeCompare(b.name)).map((e) => ({
      name: e.name, pathname: e.pathname ?? null,
      variables: (e.variables ?? []).map((v) => (v.secret
        ? { name: v.name, value: null, enabled: v.enabled !== false, secret: true, hasValue: v.value !== undefined && v.value !== null && v.value !== "" }
        : { name: v.name, value: v.value, enabled: v.enabled !== false, secret: false })),
    }));
  }

  // One environment as the engine holds it (secret values too): only for saving it.
  const environment = (uid, name) => collections.get(uid)?.environments.get(name) ?? null;

  // What send-http-request needs: the collection as Bruno's screens hold it
  // (with the request's draft in its tree, where its headers and vars are
  // read from), the item, and the chosen environment with its real values.
  function forSend(uid, p, { draft = null, environment = null, securityConfig = {}, globalEnvironmentVariables = {} } = {}) {
    const c = collections.get(uid);
    if (!c) throw new Error("this collection is not open");
    const own = c.items.get(p);
    if (!own || own.partial) throw new Error("the request is not loaded yet");
    const makeItem = (i) => {
      const out = clone(i);
      out.request = withScriptAndVars(out.request);
      if (i.pathname === p && draft) out.draft = { ...clone(out), ...clone(draft), request: withScriptAndVars(draft.request ?? out.request) };
      return out;
    };
    const items = children(c, c.pathname,
      (f, kids) => ({ type: "folder", uid: f.uid ?? `folder:${f.pathname}`, name: f.name, seq: f.seq, pathname: f.pathname, items: kids, root: f.root ? { ...clone(f.root), request: withScriptAndVars(f.root.request) } : { request: withScriptAndVars({}) } }),
      makeItem);
    const root = c.root ? { ...clone(c.root), request: withScriptAndVars(c.root.request) } : { request: withScriptAndVars({}) };
    const collection = {
      uid, pathname: c.pathname, name: c.brunoConfig?.name || path.basename(c.pathname), root, brunoConfig: clone(c.brunoConfig), items,
      securityConfig: { ...securityConfig }, globalEnvironmentVariables: { ...globalEnvironmentVariables }, promptVariables: {},
    };
    const env = environment ? c.environments.get(environment) : null;
    return {
      collection,
      item: makeItem(own),
      environment: env ? { name: env.name, variables: (env.variables ?? []).map((v) => ({ ...v })) } : null,
    };
  }

  // What renderer:save-request writes for a request: its draft's request and
  // settings (or its own), its name, seq, tags and examples, shaped as Bruno's
  // screens shape it (transformRequestToSaveToFilesystem). No script or vars
  // block is made up: the file gets only what the request has.
  function forSave(uid, p, draft = null) {
    const own = item(uid, p);
    if (!own || own.partial) throw new Error("the request is not loaded yet");
    const r = clone(draft?.request ?? own.request ?? {});
    const tags = Array.isArray(own.tags) ? own.tags.filter(Boolean) : [];
    const out = {
      uid: own.uid, type: own.type, name: own.name, seq: own.seq ?? 1,
      settings: clone(draft?.settings ?? own.settings),
      tags: tags.length ? tags : undefined,
      examples: clone(own.examples) || [],
      request: {
        method: r.method, url: r.url, params: [], headers: [],
        auth: r.auth, body: r.body, script: r.script, vars: r.vars, assertions: r.assertions, tests: r.tests, docs: r.docs,
      },
    };
    if (own.type === "grpc-request") { out.request.methodType = r.methodType; out.request.protoPath = r.protoPath; delete out.request.params; }
    else for (const q of r.params ?? []) out.request.params.push({ uid: q.uid, name: q.name, value: q.value, description: q.description, type: q.type, enabled: q.enabled });
    for (const h of r.headers ?? []) out.request.headers.push({ uid: h.uid, name: h.name, value: h.value, description: h.description, enabled: h.enabled });
    const body = out.request.body;
    if (body?.mode === "json" && typeof body.json === "string") out.request.body = { ...body, json: body.json.replace(/\t/g, "  ") };
    if (body?.mode === "grpc" && Array.isArray(body.grpc)) out.request.body = { ...body, grpc: body.grpc.map(({ name, content }, i) => ({ name: name || `message ${i + 1}`, content: String(content ?? "").replace(/\t/g, "  ") })) };
    return out;
  }

  const hasFolder = (uid, dir) => Boolean(collections.get(uid)?.folders.has(dir));

  // How many requests a folder holds, at every level.
  function requestsUnder(uid, dir) {
    const c = collections.get(uid);
    return c ? [...c.items.keys()].filter((p) => p.startsWith(`${dir}/`)).length : 0;
  }

  // The seq a request added to a folder takes: after its last one.
  function nextSeq(uid, dir) {
    const c = collections.get(uid);
    const seqs = c ? [...c.items.values()].filter((i) => parentOf(i.pathname) === dir).map((i) => Number(i.seq) || 0) : [];
    return (seqs.length ? Math.max(...seqs) : 0) + 1;
  }

  // A folder as renderer:clone-folder reads it: its folder file's data
  // (root), and its requests and folders by file name.
  function folderForClone(uid, dir) {
    const c = collections.get(uid);
    if (!c?.folders.has(dir)) return null;
    const make = (f, items) => ({ type: "folder", name: f.name, filename: path.basename(f.pathname), pathname: f.pathname, root: clone(f.root) ?? null, items });
    return make(c.folders.get(dir), children(c, dir, make, (i) => ({ type: i.type, name: i.name, filename: path.basename(i.pathname), pathname: i.pathname })));
  }

  return {
    hasFolder, requestsUnder, nextSeq, folderForClone, environment,
    apply, tree, item, isPartial, environments, forSend, forSave, formatOf: (uid) => (collections.has(uid) ? formatOf(collections.get(uid)) : null),
    runtimeVariables: (uid) => ({ ...(collections.get(uid)?.runtimeVariables ?? {}) }),
    get: (uid) => collections.get(uid),
    byPath: (pathname) => [...collections.values()].find((c) => c.pathname === pathname)?.uid ?? null,
  };
}

module.exports = { createModel, sortFolders, withScriptAndVars };
