// Tests of the bruno-client engine's collection model: it rebuilds a collection from the Bruno
// extension's events (as Bruno's own screens do) and hands send-http-request the collection and item.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createModel, sortFolders } = require("../../mods/bruno-client/engine/model.cjs");

const C = "/w/coll", UID = "c1";
const meta = (pathname, extra = {}) => ({ collectionUid: UID, pathname, name: pathname.split("/").pop(), ...extra });
const partial = (pathname, name, seq, method = "get") => ({ meta: meta(pathname), data: { type: "http-request", name, seq, settings: {}, tags: [], request: { method, url: "", params: [], headers: [], auth: { mode: "none" }, body: { mode: "none" }, script: {}, vars: {}, assertions: [], tests: "", docs: "" }, uid: `u:${pathname}` }, partial: true, loading: false, size: 0.001 });
const full = (pathname, name, seq, request = {}) => ({ meta: meta(pathname), data: { uid: `u:${pathname}`, type: "http-request", seq, name, tags: [], request: { url: "{{baseUrl}}/x", method: "POST", headers: [{ uid: "h", name: "x", value: "1", enabled: true }], params: [], auth: { mode: "inherit" }, body: { mode: "none" }, assertions: [], tests: null, docs: null, ...request }, settings: { encodeUrl: true } }, partial: false, size: 0.001 });

function opened() {
  const m = createModel();
  m.apply("main:collection-opened", [C, UID, { opencollection: "1.0.0", name: "fixture" }, true]);
  m.apply("main:collection-loading-state-updated", [{ collectionUid: UID, isLoading: true }]);
  m.apply("main:collection-tree-updated", ["addDir", { meta: meta(`${C}/users`, { seq: 2, uid: "f-users" }) }]);
  m.apply("main:collection-tree-updated", ["addDir", { meta: meta(`${C}/admin`, { uid: "f-admin" }) }]);
  m.apply("main:collection-tree-updated", ["addFile", { meta: meta(`${C}/opencollection.yml`, { collectionRoot: true }), data: { meta: null, request: { headers: [{ name: "x-collection", value: "c", enabled: true }], auth: { mode: "none" }, script: { req: "bru.setVar('a', 1)", res: null }, vars: { req: [], res: [] }, tests: null }, docs: null } }]);
  m.apply("main:collection-tree-updated", ["addFile", { meta: meta(`${C}/users/folder.yml`, { folderRoot: true }), data: { meta: { name: "Users", seq: 2 }, request: { headers: [{ name: "x-folder", value: "f", enabled: true }], auth: { mode: "none" }, vars: { req: [], res: [] }, tests: null }, docs: null } }]);
  m.apply("main:collection-tree-updated", ["addFiles", [partial(`${C}/users/b.yml`, "B", 2), partial(`${C}/users/a.yml`, "A", 1, "post"), partial(`${C}/top.yml`, "Top", 1)]]);
  m.apply("main:collection-tree-updated", ["addEnvironmentFile", { meta: meta(`${C}/environments/local.yml`), data: { uid: "e1", name: "local", variables: [{ name: "baseUrl", value: "http://x", enabled: true, secret: false }, { name: "token", value: "s3cret", enabled: true, secret: true }] } }]);
  m.apply("main:collection-loading-state-updated", [{ collectionUid: UID, isLoading: false }]);
  return m;
}

const names = (items) => items.map((i) => (i.type === "folder" ? `[${i.name}](${names(i.items).join(",")})` : i.name));

test("tree: folders first (Bruno's folder order, a folder file's name over the folder's), then requests by seq", () => {
  const t = opened().tree(UID);
  assert.equal(t.name, "fixture");
  assert.equal(t.format, "yml");
  assert.equal(t.loading, false);
  assert.deepEqual(names(t.items), ["[admin]()", "[Users](A,B)", "Top"]);
  const users = t.items[1];
  assert.deepEqual({ path: users.path, seq: users.seq }, { path: `${C}/users`, seq: 2 });
  assert.deepEqual(users.items[0], { type: "http-request", name: "A", method: "POST", path: `${C}/users/a.yml`, seq: 1 });
});

test("tree: the same events twice (the first open scans twice) leave one of each", () => {
  const m = opened();
  m.apply("main:collection-tree-updated", ["addDir", { meta: meta(`${C}/users`, { seq: 2, uid: "f-users" }) }]);
  m.apply("main:collection-tree-updated", ["addFiles", [partial(`${C}/users/b.yml`, "B", 2), partial(`${C}/top.yml`, "Top", 1)]]);
  assert.deepEqual(names(m.tree(UID).items), ["[admin]()", "[Users](A,B)", "Top"]);
});

test("change fills a partial item; unlink and unlinkDir take items and folders away; a new folder file makes a folder", () => {
  const m = opened();
  assert.equal(m.isPartial(UID, `${C}/users/a.yml`), true);
  m.apply("main:collection-tree-updated", ["change", full(`${C}/users/a.yml`, "A", 1)]);
  assert.equal(m.isPartial(UID, `${C}/users/a.yml`), false);
  assert.equal(m.item(UID, `${C}/users/a.yml`).request.url, "{{baseUrl}}/x");
  m.apply("main:collection-tree-updated", ["unlink", { meta: meta(`${C}/top.yml`) }]);
  m.apply("main:collection-tree-updated", ["addFile", { meta: meta(`${C}/new/folder.yml`, { folderRoot: true }), data: { meta: { name: "New", seq: 1 }, request: {} } }]);
  m.apply("main:collection-tree-updated", ["unlinkDir", { directory: { pathname: `${C}/users` }, meta: meta(`${C}/users`) }]);
  assert.deepEqual(names(m.tree(UID).items), ["[New]()", "[admin]()"]);
  assert.equal(m.item(UID, `${C}/users/a.yml`), undefined);
});

test("every change to a collection raises its version, so a panel can ask only for what changed", () => {
  const m = opened(), v = m.tree(UID).version;
  m.apply("main:collection-tree-updated", ["unlink", { meta: meta(`${C}/top.yml`) }]);
  assert.ok(m.tree(UID).version > v);
});

test("environments: by name; secret values are never handed out; unlinkEnvironmentFile removes one", () => {
  const m = opened();
  assert.deepEqual(m.environments(UID), [{ name: "local", pathname: `${C}/environments/local.yml`, variables: [{ name: "baseUrl", value: "http://x", enabled: true, secret: false }, { name: "token", value: null, enabled: true, secret: true, hasValue: true }] }]);
  assert.equal(m.environment(UID, "local").variables[1].value, "s3cret"); // the engine's own copy, for saving
  m.apply("main:collection-tree-updated", ["unlinkEnvironmentFile", { meta: meta(`${C}/environments/local.yml`), data: { uid: "e1", name: "local" } }]);
  assert.deepEqual(m.environments(UID), []);
});

test("forSend: the collection as Bruno's screens hold it, the request's draft in the tree too, script and vars always there", () => {
  const m = opened();
  m.apply("main:collection-tree-updated", ["change", full(`${C}/users/a.yml`, "A", 1)]);
  const draft = { request: { ...m.item(UID, `${C}/users/a.yml`).request, url: "{{baseUrl}}/drafted" } };
  const { collection, item, environment } = m.forSend(UID, `${C}/users/a.yml`, { draft, environment: "local", securityConfig: { jsSandboxMode: "safe" } });
  assert.equal(collection.uid, UID);
  assert.equal(collection.pathname, C);
  assert.deepEqual(collection.securityConfig, { jsSandboxMode: "safe" });
  assert.deepEqual(collection.globalEnvironmentVariables, {});
  assert.equal(collection.root.request.headers[0].name, "x-collection");
  const users = collection.items.find((i) => i.pathname === `${C}/users`);
  assert.deepEqual({ type: users.type, uid: users.uid, name: users.name }, { type: "folder", uid: "f-users", name: "Users" });
  assert.equal(users.root.request.headers[0].name, "x-folder");
  assert.deepEqual(users.root.request.script, { req: null, res: null }); // made so inherited scripts merge
  const inTree = users.items.find((i) => i.pathname === `${C}/users/a.yml`);
  assert.equal(inTree.draft.request.url, "{{baseUrl}}/drafted");
  assert.equal(item.draft.request.url, "{{baseUrl}}/drafted");
  assert.deepEqual(item.request.script, { req: null, res: null });
  assert.deepEqual(item.request.vars, { req: [], res: [] });
  assert.equal(environment.name, "local");
  assert.equal(environment.variables.find((v) => v.name === "token").value, "s3cret"); // the engine keeps the real value for sending
});

test("forSend: no environment chosen sends none; a request still partial is refused", () => {
  const m = opened();
  assert.throws(() => m.forSend(UID, `${C}/users/a.yml`, {}), /not loaded/);
  m.apply("main:collection-tree-updated", ["change", full(`${C}/users/a.yml`, "A", 1)]);
  assert.equal(m.forSend(UID, `${C}/users/a.yml`, {}).environment, null);
});

test("runtime variables: the last ones the extension reported for the collection", () => {
  const m = opened();
  m.apply("main:runtime-variables-update", [{ collectionUid: UID, runtimeVariables: { token: "t" } }]);
  assert.deepEqual(m.runtimeVariables(UID), { token: "t" });
});

test("sortFolders: by name, then each folder with a seq put at that place (Bruno's sortByNameThenSequence)", () => {
  const f = (name, seq) => ({ name, seq });
  assert.deepEqual(sortFolders([f("c"), f("b", 1), f("a")]).map((x) => x.name), ["b", "a", "c"]);
  assert.deepEqual(sortFolders([f("z", 2), f("y", 2), f("a")]).map((x) => x.name), ["a", "y", "z"]);
});

// ------------------------------------------------------------ saving (stage 2)

test("forSave: what renderer:save-request writes, as Bruno's screens build it: the draft's request and settings, the item's name, seq, tags and examples", () => {
  const m = opened();
  m.apply("main:collection-tree-updated", ["change", { ...full(`${C}/top.yml`, "Top", 1, { params: [{ uid: "p", name: "q", value: "1", description: "the query", type: "query", enabled: true, extra: "dropped" }] }), data: { ...full(`${C}/top.yml`, "Top", 1).data, tags: ["smoke", ""], examples: [{ name: "ok" }], request: { ...full(`${C}/top.yml`, "Top", 1).data.request, params: [{ uid: "p", name: "q", value: "1", description: "the query", type: "query", enabled: true, extra: "dropped" }] } } }]);
  const draft = { request: { ...m.item(UID, `${C}/top.yml`).request, url: "{{baseUrl}}/y", headers: [{ uid: "h", name: "x", value: "2", enabled: false, junk: 1 }] }, settings: { encodeUrl: false, timeout: 5 } };
  const saved = m.forSave(UID, `${C}/top.yml`, draft);
  assert.deepEqual(saved, {
    uid: `u:${C}/top.yml`, type: "http-request", name: "Top", seq: 1, settings: { encodeUrl: false, timeout: 5 }, tags: ["smoke"], examples: [{ name: "ok" }],
    request: {
      method: "POST", url: "{{baseUrl}}/y",
      params: [{ uid: "p", name: "q", value: "1", description: "the query", type: "query", enabled: true }],
      headers: [{ uid: "h", name: "x", value: "2", description: undefined, enabled: false }],
      auth: { mode: "inherit" }, body: { mode: "none" }, script: undefined, vars: undefined, assertions: [], tests: null, docs: null,
    },
  });
});

test("forSave: no empty script or vars blocks are added; tabs in a JSON body become two spaces; no draft saves the item as it is", () => {
  const m = opened();
  m.apply("main:collection-tree-updated", ["change", full(`${C}/top.yml`, "Top", 1, { body: { mode: "json", json: "{\n\t\"a\": 1\n}" } })]);
  const saved = m.forSave(UID, `${C}/top.yml`, null);
  assert.equal(saved.request.script, undefined);
  assert.equal(saved.request.vars, undefined);
  assert.equal(saved.request.body.json, "{\n  \"a\": 1\n}");
  assert.deepEqual(saved.settings, { encodeUrl: true });
  assert.equal(saved.tags, undefined);
  assert.throws(() => m.forSave(UID, `${C}/users/a.yml`, null), /not loaded/);
});

// ------------------------------------------------------------ new, rename, clone, delete (stage 2)

test("a request in a folder never announced (renamed or new, with no folder file) shows in that folder, its folders made", () => {
  const m = opened();
  m.apply("main:collection-tree-updated", ["addFile", full(`${C}/people/staff/get.yml`, "Get", 1)]);
  assert.deepEqual(names(m.tree(UID).items), ["[admin]()", "[Users](A,B)", "[people]([staff](Get))", "Top"]); // Users has seq 2: second, as in Bruno
  assert.equal(m.hasFolder(UID, `${C}/people/staff`), true);
  assert.equal(m.hasFolder(UID, `${C}/nowhere`), false);
});

test("requestsUnder, nextSeq: how many requests a folder holds (all levels), and the seq after its last request", () => {
  const m = opened();
  assert.equal(m.requestsUnder(UID, `${C}/users`), 2);
  assert.equal(m.requestsUnder(UID, C), 3);
  assert.equal(m.nextSeq(UID, `${C}/users`), 3);
  assert.equal(m.nextSeq(UID, `${C}/admin`), 1);
  assert.equal(m.nextSeq(UID, C), 2);
});

test("folderForClone: a folder as renderer:clone-folder reads it (its folder file's data, files by name, folders inside)", () => {
  const m = opened();
  m.apply("main:collection-tree-updated", ["addFile", full(`${C}/users/inner/deep.yml`, "Deep", 1)]);
  const f = m.folderForClone(UID, `${C}/users`);
  assert.equal(f.type, "folder");
  assert.equal(f.root.meta.name, "Users");
  assert.deepEqual(f.items.map((i) => [i.type, i.filename, i.pathname]), [
    ["folder", "inner", `${C}/users/inner`], ["http-request", "a.yml", `${C}/users/a.yml`], ["http-request", "b.yml", `${C}/users/b.yml`],
  ]);
  assert.deepEqual(f.items[0].items.map((i) => i.filename), ["deep.yml"]);
});

test("a request file announced again (Bruno sends only its name, method and seq) is read again on its next use, never kept as it was", () => {
  const m = opened();
  m.apply("main:collection-tree-updated", ["change", full(`${C}/users/a.yml`, "A", 1)]);
  assert.equal(m.isPartial(UID, `${C}/users/a.yml`), false);
  m.apply("main:collection-tree-updated", ["addFile", partial(`${C}/users/a.yml`, "A renamed", 1, "put")]); // written again, seen as new
  assert.equal(m.isPartial(UID, `${C}/users/a.yml`), true);
  assert.deepEqual(m.tree(UID).items[1].items[0], { type: "http-request", name: "A renamed", method: "PUT", path: `${C}/users/a.yml`, seq: 1 });
});
