// Tests of the bruno-client panel's plain helpers: the collection tree's rows and filter, finding a
// picked file's collection, the URL's query kept in step with the Params table (as Bruno does), and
// how a response body is shown.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as panel from "../../mods/bruno-client/panel.js";

const tree = [
  { type: "folder", name: "users", path: "/c/users", items: [
    { type: "folder", name: "admin", path: "/c/users/admin", items: [{ type: "http-request", name: "Ban user", method: "POST", path: "/c/users/admin/ban.yml" }] },
    { type: "http-request", name: "Get user", method: "GET", path: "/c/users/get.yml" },
  ] },
  { type: "graphql-request", name: "Query", method: "POST", path: "/c/q.yml" },
];
const shown = (rows) => rows.map((r) => `${"  ".repeat(r.depth)}${r.type === "folder" ? (r.open ? "▾ " : "▸ ") : `${r.method} `}${r.name}`);

test("treeRows: folders shut until opened; an open folder's rows under it", () => {
  assert.deepEqual(shown(panel.treeRows(tree, new Set())), ["▸ users", "POST Query"]);
  assert.deepEqual(shown(panel.treeRows(tree, new Set(["/c/users"]))), ["▾ users", "  ▸ admin", "  GET Get user", "POST Query"]);
});

test("treeRows: a filter keeps the requests whose method, name or folders hold every word, with their folders open", () => {
  assert.deepEqual(shown(panel.treeRows(tree, new Set(), "ban")), ["▾ users", "  ▾ admin", "    POST Ban user"]);
  assert.deepEqual(shown(panel.treeRows(tree, new Set(), "users get")), ["▾ users", "  GET Get user"]);
  assert.deepEqual(shown(panel.treeRows(tree, new Set(), "post")), ["▾ users", "  ▾ admin", "    POST Ban user", "POST Query"]);
  assert.deepEqual(panel.treeRows(tree, new Set(), "nothing like it"), []);
});

test("ancestors: a picked file's folder and every folder above it, nearest first", () => {
  assert.deepEqual(panel.ancestors("/w/coll/users/get.yml"), ["/w/coll/users", "/w/coll", "/w", "/"]);
});

test("queryOf / withQuery: the URL's query as rows, and back; the rest of the URL kept as written", () => {
  assert.deepEqual(panel.queryOf("{{baseUrl}}/x?a=1&b={{v}}&c"), [{ name: "a", value: "1" }, { name: "b", value: "{{v}}" }, { name: "c", value: "" }]);
  assert.deepEqual(panel.queryOf("{{baseUrl}}/x"), []);
  assert.equal(panel.withQuery("{{baseUrl}}/x?old=1", [{ name: "a", value: "1", enabled: true }, { name: "off", value: "2", enabled: false }, { name: "b", value: "", enabled: true }]), "{{baseUrl}}/x?a=1&b");
  assert.equal(panel.withQuery("{{baseUrl}}/x?old=1", []), "{{baseUrl}}/x");
});

test("paramsAfterUrl: the query rows follow the URL; path params and switched-off query rows stay", () => {
  const params = [
    { name: "id", value: "7", type: "path", enabled: true },
    { name: "old", value: "1", type: "query", enabled: true },
    { name: "off", value: "x", type: "query", enabled: false },
  ];
  assert.deepEqual(panel.paramsAfterUrl(params, "/u/:id?q=2"), [
    { name: "id", value: "7", type: "path", enabled: true },
    { name: "q", value: "2", type: "query", enabled: true },
    { name: "off", value: "x", type: "query", enabled: false },
  ]);
});

test("bodyText: JSON indented (an object, or a string that is JSON); anything else as it came", () => {
  assert.deepEqual(panel.bodyText({ a: 1 }), { text: '{\n  "a": 1\n}', language: "json" });
  assert.deepEqual(panel.bodyText('{"a":[1]}'), { text: '{\n  "a": [\n    1\n  ]\n}', language: "json" });
  assert.deepEqual(panel.bodyText("<p>hi</p>"), { text: "<p>hi</p>", language: "text" });
  assert.deepEqual(panel.bodyText(null), { text: "", language: "text" });
});

test("sizeText and statusTone", () => {
  assert.equal(panel.sizeText(512), "512 B");
  assert.equal(panel.sizeText(2048), "2.0 KB");
  assert.equal(panel.sizeText(3 * 1024 * 1024), "3.0 MB");
  assert.deepEqual([200, 302, 404, 500, 0, "Error"].map(panel.statusTone), ["ok", "redirect", "client", "server", "failed", "failed"]);
});

test("looksSecret: names whose values the panel hides until asked", () => {
  assert.deepEqual(["password", "apiKey", "idToken_x", "client_secret", "baseUrl", "authUser"].map(panel.looksSecret), [true, true, true, true, false, false]);
});

// ------------------------------------------------------------ projects (ported from the old API panel, Bruno only)

test("projectOf: the git checkout first (a worktree is its own), else the space's folder, else the folder", () => {
  assert.equal(panel.projectOf("/w/app-wt", "/w/app", "/w/app-wt/src"), "/w/app-wt");
  assert.equal(panel.projectOf(null, "/w/app", "/tmp"), "/w/app");
  assert.equal(panel.projectOf(null, null, null), null);
});

test("folderEntries: folders by name (hidden ones too, not node_modules); one holding bruno.json or opencollection.yml is a collection", () => {
  const listing = panel.folderEntries("/w/app", {
    folders: ["/w/app/packages", "/w/app/bruno", "/w/app/.tools", "/w/app/node_modules"],
    markers: ["/w/app/bruno/bruno.json", "/w/app/packages/x/bruno.json", "/w/app/.tools/opencollection.yml"],
  });
  assert.deepEqual(listing.entries, [
    { path: "/w/app/.tools", name: ".tools", type: "collection" },
    { path: "/w/app/bruno", name: "bruno", type: "collection" },
    { path: "/w/app/packages", name: "packages", type: "folder" },
  ]);
  assert.equal(listing.isCollection, false);
  assert.equal(panel.folderEntries("/w/shop", { markers: ["/w/shop/opencollection.yml"] }).isCollection, true);
});

test("browserRows: open folders' contents under them; a project that is a collection itself first; loading and errors say so", () => {
  const listings = new Map([
    ["/w/app", panel.folderEntries("/w/app", { folders: ["/w/app/a", "/w/app/b"], markers: ["/w/app/opencollection.yml"] })],
    ["/w/app/a", { error: "Permission denied" }],
    ["/w/app/b", null],
  ]);
  assert.deepEqual(panel.browserRows("/w/app", new Set(["/w/app/a", "/w/app/b"]), listings).map((r) => [r.depth, r.type, r.name ?? r.text ?? ""]),
    [[0, "collection", "app"], [0, "folder", "a"], [1, "error", "Permission denied"], [0, "folder", "b"], [1, "loading", ""]]);
});

test("chosen list: newest first, once each, at most 8; titles relative to the project; only well-formed entries are kept", () => {
  const list = panel.withChosen(panel.withChosen([], "/w/app/one"), "/w/app/two");
  assert.deepEqual(list, ["/w/app/two", "/w/app/one"]);
  assert.deepEqual(panel.withChosen(list, "/w/app/one"), ["/w/app/one", "/w/app/two"]);
  assert.equal(panel.withChosen(Array.from({ length: 12 }, (_, i) => `/f${i}`), "/x").length, 8);
  assert.deepEqual(panel.chosenOf({ chosen: ["/w/a", 3, null, "/w/b"] }), ["/w/a", "/w/b"]);
  assert.deepEqual(panel.chosenOf(undefined), []);
  assert.equal(panel.chosenTitle("/w/app/.tools/bruno", "/w/app"), ".tools/bruno");
  assert.equal(panel.chosenTitle("/w/app", "/w/app"), "app");
  assert.equal(panel.chosenTitle("/elsewhere/c", "/w/app"), null);
});

test("whereFrom: the checkout a collection is in (a worktree by its own name) and its path there; outside git, the path", () => {
  assert.deepEqual(panel.whereFrom("/u/.herdr/worktrees/cargoconnect/chore-layered-arch", "/u/.herdr/worktrees/cargoconnect/chore-layered-arch/.tools/bruno/cargoconnect"),
    { checkout: "chore-layered-arch", where: "chore-layered-arch › .tools/bruno/cargoconnect" });
  assert.deepEqual(panel.whereFrom("/w/shop", "/w/shop"), { checkout: "shop", where: "shop" });
  assert.deepEqual(panel.whereFrom(null, "/tmp/coll"), { checkout: null, where: "/tmp/coll" });
});

test("paramsAfterUrl: a query row that stays keeps its uid and description (they are saved with the request)", () => {
  const params = [{ uid: "u1", name: "q", value: "1", description: "search words", type: "query", enabled: true }, { uid: "u2", name: "page", value: "2", type: "query", enabled: true }];
  assert.deepEqual(panel.paramsAfterUrl(params, "/x?q=hello&new=1"), [
    { uid: "u1", name: "q", value: "hello", description: "search words", type: "query", enabled: true },
    { name: "new", value: "1", type: "query", enabled: true },
  ]);
});

test("sameRequest: a draft with nothing really changed (keys in another order) is the item, so saving it writes nothing", () => {
  const item = { request: { url: "/x", method: "GET", headers: [{ name: "a", value: "1", enabled: true }] }, settings: { encodeUrl: true, timeout: 0 } };
  assert.equal(panel.sameRequest({ request: { method: "GET", headers: [{ enabled: true, value: "1", name: "a" }], url: "/x" }, settings: { timeout: 0, encodeUrl: true }, base: "h" }, item), true);
  assert.equal(panel.sameRequest({ request: { ...item.request, url: "/y" }, settings: item.settings }, item), false);
  assert.equal(panel.sameRequest({ request: item.request, settings: { encodeUrl: false, timeout: 0 } }, item), false);
  assert.equal(panel.sameRequest({ request: { ...item.request, headers: [] } , settings: item.settings }, item), false);
});

// ------------------------------------------------------------ editing the rest of a request (stage 2)

test("authFields: each mode's fields as Bruno keeps them; OAuth 2's follow its grant; secrets marked", () => {
  const names = (auth) => panel.authFields(auth).map((f) => `${f.key}${f.secret ? "*" : ""}${f.choices ? "?" : ""}${f.flag ? "!" : ""}`);
  assert.deepEqual(names({ mode: "basic" }), ["username", "password*"]);
  assert.deepEqual(names({ mode: "bearer" }), ["token*"]);
  assert.deepEqual(names({ mode: "apikey" }), ["key", "value*", "placement?"]);
  assert.deepEqual(names({ mode: "awsv4" }), ["accessKeyId", "secretAccessKey*", "sessionToken*", "service", "region", "profileName"]);
  assert.deepEqual(names({ mode: "inherit" }), []);
  assert.deepEqual(names({ mode: "oauth2", oauth2: { grantType: "client_credentials" } }).slice(0, 6), ["grantType?", "accessTokenUrl", "clientId", "clientSecret*", "scope", "credentialsPlacement?"]);
  assert.ok(names({ mode: "oauth2", oauth2: { grantType: "password" } }).includes("password*"));
  assert.ok(names({ mode: "oauth2", oauth2: { grantType: "authorization_code" } }).includes("callbackUrl"));
  assert.ok(names({ mode: "oauth2", oauth2: { grantType: "client_credentials" } }).includes("autoFetchToken!"));
  assert.equal(names({ mode: "oauth2", oauth2: { grantType: "client_credentials", tokenPlacement: "url" } }).includes("tokenQueryKey"), true);
  assert.equal(names({ mode: "oauth2", oauth2: { grantType: "client_credentials", tokenPlacement: "url" } }).includes("tokenHeaderPrefix"), false);
});

test("withAuthMode: the new mode with its fields there (empty), the old modes' values kept for switching back", () => {
  const auth = { mode: "basic", basic: { username: "me", password: "pw" }, bearer: null };
  const bearer = panel.withAuthMode(auth, "bearer");
  assert.equal(bearer.mode, "bearer");
  assert.deepEqual(bearer.bearer, { token: "" });
  assert.deepEqual(bearer.basic, { username: "me", password: "pw" });
  assert.deepEqual(panel.withAuthMode(bearer, "basic").basic, { username: "me", password: "pw" });
  assert.equal(panel.withAuthMode(auth, "oauth2").oauth2.grantType, "client_credentials");
  assert.equal(panel.withAuthMode(auth, "apikey").apikey.placement, "header");
  assert.deepEqual(panel.withAuthMode(null, "inherit"), { mode: "inherit" });
});

test("collectionPath: a file inside the collection by its path there (as Bruno stores it), one outside by its full path", () => {
  assert.equal(panel.collectionPath("/w/coll", "/w/coll/files/a.png"), "files/a.png");
  assert.equal(panel.collectionPath("/w/coll", "/w/other/a.png"), "/w/other/a.png");
  assert.equal(panel.collectionPath("/w/coll", "/w/collection-2/a.png"), "/w/collection-2/a.png");
});

test("settingNumber: a whole number of 0 or more, else the setting is left as it was", () => {
  assert.equal(panel.settingNumber("5000", 0), 5000);
  assert.equal(panel.settingNumber(" 12 ", 0), 12);
  assert.equal(panel.settingNumber("", 7), 0);
  assert.equal(panel.settingNumber("-1", 7), 7);
  assert.equal(panel.settingNumber("abc", 7), 7);
});

// ------------------------------------------------------------ new, rename, clone, delete (stage 2)

test("findRow and countRequests: a tree row by its path; how many requests a folder holds at every level", () => {
  assert.equal(panel.findRow(tree, "/c/users/admin").name, "admin");
  assert.equal(panel.findRow(tree, "/c/q.yml").type, "graphql-request");
  assert.equal(panel.findRow(tree, "/c/nope"), null);
  assert.equal(panel.countRequests(panel.findRow(tree, "/c/users")), 2);
  assert.equal(panel.countRequests(panel.findRow(tree, "/c/q.yml")), 1);
});

test("movedPath and isUnder: what a path becomes when it or a folder above it is renamed; whether it is in a folder", () => {
  assert.equal(panel.movedPath("/c/users/get.yml", "/c/users", "/c/people"), "/c/people/get.yml");
  assert.equal(panel.movedPath("/c/users", "/c/users", "/c/people"), "/c/people");
  assert.equal(panel.movedPath("/c/users-old/get.yml", "/c/users", "/c/people"), "/c/users-old/get.yml");
  assert.equal(panel.isUnder("/c/users/a/b.yml", "/c/users"), true);
  assert.equal(panel.isUnder("/c/users", "/c/users"), true);
  assert.equal(panel.isUnder("/c/users2/b.yml", "/c/users"), false);
});
