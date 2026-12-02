// Tests of the Bruno reader: .bru and YAML (OpenCollection) collections, read
// into the operations the API client shows. Never runs scripts or reads files
// the collection points to.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as bruno from "../../mods/api-client/bruno.js";

const GET_USER = `meta {
  name: Get user
  type: http
  seq: 2
}

get {
  url: {{baseUrl}}/users/:id?expand=teams
  body: none
  auth: bearer
}

params:query {
  expand: teams
  ~page: 2
}

params:path {
  id: 42
}

headers {
  Accept: application/json
  ~X-Debug: 1
}

auth:bearer {
  token: {{token}}
}

vars:pre-request {
  tenant: acme
  ~unused: x
}

docs {
  Gets one user.

  Needs a token.
}
`;

test("readBruItem: name, method, URL as written, parameters, headers, auth, variables and docs", () => {
  const item = bruno.readBruItem(GET_USER);
  assert.equal(item.name, "Get user");
  assert.equal(item.type, "http");
  assert.equal(item.seq, 2);
  assert.equal(item.method, "GET");
  assert.equal(item.url, "{{baseUrl}}/users/:id?expand=teams");
  assert.deepEqual(item.params, [
    { name: "expand", value: "teams", enabled: true, type: "query" },
    { name: "page", value: "2", enabled: false, type: "query" },
    { name: "id", value: "42", enabled: true, type: "path" },
  ]);
  assert.deepEqual(item.headers, [{ name: "Accept", value: "application/json", enabled: true }, { name: "X-Debug", value: "1", enabled: false }]);
  assert.deepEqual(item.auth, { mode: "bearer", token: "{{token}}" });
  assert.deepEqual(item.vars, [{ name: "tenant", value: "acme", enabled: true }, { name: "unused", value: "x", enabled: false }]);
  assert.equal(item.docs, "Gets one user.\n\nNeeds a token.");
  assert.equal(item.scripts, false);
});

test("readBruItem: the body and auth in use are the ones the method block names, not every block in the file", () => {
  const item = bruno.readBruItem(`meta {
  name: Make
  seq: 1
}

post {
  url: https://api.test/things
  body: text
  auth: none
}

auth:bearer {
  token: left-over
}

body:json {
  {
    "a": 1
  }
}

body:text {
  plain words
}
`);
  assert.deepEqual(item.body, { mode: "text", text: "plain words" });
  assert.deepEqual(item.auth, { mode: "none" });
});

test("readBruItem: a JSON body keeps its blank lines and closing braces, one indent less", () => {
  const item = bruno.readBruItem(`post {
  url: https://api.test/things
  body: json
}

body:json {
  {
    "a": {
      "b": 1
    },

    "c": "}"
  }
}
`);
  assert.equal(item.body.text, '{\n  "a": {\n    "b": 1\n  },\n\n  "c": "}"\n}');
});

test("readBruItem: quoted keys, a value on several lines, annotations, and a custom method", () => {
  const item = bruno.readBruItem(`http {
  method: PROPFIND
  url: https://dav.test/files
  body: none
  auth: none
}

headers {
  "X-Time:Zone": UTC
  ~"Has Space": yes
  @description('a note on the next one')
  X-Long: '''
    first line
    second line
  '''
}
`);
  assert.equal(item.method, "PROPFIND");
  assert.deepEqual(item.headers, [
    { name: "X-Time:Zone", value: "UTC", enabled: true },
    { name: "Has Space", value: "yes", enabled: false },
    { name: "X-Long", value: "first line\nsecond line", enabled: true },
  ]);
});

test("readBruItem: scripts and tests are noticed, never kept", () => {
  const item = bruno.readBruItem(`get {
  url: https://api.test/
}

script:pre-request {
  bru.setVar("token", "x");
}

tests {
  test("ok", () => {});
}
`);
  assert.equal(item.scripts, true);
  assert.equal(JSON.stringify(item).includes("setVar"), false);
});

test("readBruItem: form, multipart, GraphQL and file bodies", () => {
  const form = bruno.readBruItem(`post {
  url: https://api.test/login
  body: formUrlEncoded
}

body:form-urlencoded {
  user: {{user}}
  note: a&b c
  ~skip: 1
}
`);
  assert.deepEqual(form.body, { mode: "form", pairs: [{ name: "user", value: "{{user}}", enabled: true }, { name: "note", value: "a&b c", enabled: true }, { name: "skip", value: "1", enabled: false }] });
  const multipart = bruno.readBruItem(`post {
  url: https://api.test/upload
  body: multipartForm
}

body:multipart-form {
  file: @file(/etc/passwd)
}
`);
  assert.equal(multipart.body.mode, "multipart");
  const gql = bruno.readBruItem(`meta {
  name: Users
  type: graphql
}

post {
  url: https://api.test/graphql
  body: graphql
}

body:graphql {
  query { users { id } }
}

body:graphql:vars {
  {"limit": {{limit}}}
}
`);
  assert.deepEqual(gql.body, { mode: "graphql", query: "query { users { id } }", variables: '{"limit": {{limit}}}' });
  assert.equal(bruno.readBruItem("post {\n  url: https://api.test/\n  body: file\n}\n").body.mode, "file");
});

test("readYamlItem: a request in Bruno's YAML format", () => {
  const item = bruno.readYamlItem(`info:
  name: Create pet
  type: http
  seq: 3

http:
  method: POST
  url: "{{baseUrl}}/pets?dry=1"
  params:
    - name: dry
      value: "1"
      type: query
    - name: verbose
      value: "true"
      type: query
      disabled: true
  headers:
    - name: X-Trace
      value: abc
  body:
    type: json
    data: |-
      {"name": "Rex"}
  auth:
    type: apikey
    key: api_key
    value: "{{key}}"
    placement: query

runtime:
  variables:
    - name: kind
      value: dog
  scripts:
    - type: before-request
      code: bru.setVar("x", 1)

docs: Makes a pet.
`);
  assert.equal(item.name, "Create pet");
  assert.equal(item.seq, 3);
  assert.equal(item.method, "POST");
  assert.equal(item.url, "{{baseUrl}}/pets?dry=1");
  assert.deepEqual(item.params, [{ name: "dry", value: "1", enabled: true, type: "query" }, { name: "verbose", value: "true", enabled: false, type: "query" }]);
  assert.deepEqual(item.headers, [{ name: "X-Trace", value: "abc", enabled: true }]);
  assert.deepEqual(item.body, { mode: "json", text: '{"name": "Rex"}' });
  assert.deepEqual(item.auth, { mode: "apikey", key: "api_key", value: "{{key}}", placement: "query" });
  assert.deepEqual(item.vars, [{ name: "kind", value: "dog", enabled: true }]);
  assert.equal(item.docs, "Makes a pet.");
  assert.equal(item.scripts, true);
  assert.equal(JSON.stringify(item).includes("setVar"), false);
});

test("readYamlItem: auth inherit, no auth, and a GraphQL request", () => {
  assert.deepEqual(bruno.readYamlItem("info:\n  name: A\n  type: http\nhttp:\n  method: GET\n  url: https://a.test\n  auth: inherit\n").auth, { mode: "inherit" });
  assert.deepEqual(bruno.readYamlItem("info:\n  name: A\n  type: http\nhttp:\n  method: GET\n  url: https://a.test\n").auth, { mode: "none" });
  const gql = bruno.readYamlItem("info:\n  name: Q\n  type: graphql\ngraphql:\n  url: https://a.test/graphql\n  body:\n    query: \"{ me { id } }\"\n    variables: \"{}\"\n");
  assert.equal(gql.method, "POST");
  assert.deepEqual(gql.body, { mode: "graphql", query: "{ me { id } }", variables: "{}" });
});

test("readEnvironment: variables and the names of secrets, in both formats", () => {
  assert.deepEqual(bruno.readEnvironment(`vars {
  baseUrl: http://localhost:3000
  ~old: x
}
vars:secret [
  token,
  apiKey
]
`, "Local.bru"), { name: "Local", vars: [["baseUrl", "http://localhost:3000"]], secrets: ["token", "apiKey"] });
  assert.deepEqual(bruno.readEnvironment(`name: staging
variables:
  - name: baseUrl
    value: https://{{region}}.api.test
  - name: region
    value: eu
  - secret: true
    name: apiKey
  - name: off
    value: x
    disabled: true
`, "staging.yml"), { name: "staging", vars: [["baseUrl", "https://{{region}}.api.test"], ["region", "eu"]], secrets: ["apiKey"] });
});

test("fillPathParams: :name segments get their values, encoded; ports and query text are left alone", () => {
  assert.equal(bruno.fillPathParams("{{host}}/users/:id/posts/:post?x=:id", { id: "a b", post: "7" }), "{{host}}/users/a%20b/posts/7?x=:id");
  assert.equal(bruno.fillPathParams("http://localhost:8080/:id", { id: "1" }), "http://localhost:8080/1");
  assert.equal(bruno.fillPathParams("http://h.test/:id", {}), "http://h.test/:id");
});

test("formBody: enabled pairs encoded, {{variables}} kept for later", () => {
  assert.equal(bruno.formBody([{ name: "user", value: "{{user}}", enabled: true }, { name: "note", value: "a&b c", enabled: true }, { name: "skip", value: "1", enabled: false }]), "user={{user}}&note=a%26b%20c");
});

test("collectionFiles: the files to read for each format, never .env, hidden folders or node_modules", () => {
  const rels = ["bruno.json", "users/Get user.bru", "users/folder.bru", "environments/Local.bru", ".env", "node_modules/x/a.bru", ".git/a.bru", "notes.md", "skip-me/a.bru"];
  assert.deepEqual(bruno.collectionFiles("bru", rels, ["skip-me"]), ["bruno.json", "users/Get user.bru", "users/folder.bru", "environments/Local.bru"]);
  assert.deepEqual(bruno.collectionFiles("yml", ["opencollection.yml", "a.yml", "b.yaml", ".github/ci.yml", "a.bru", ".env"]), ["opencollection.yml", "a.yml", "b.yaml"]);
});

const BRU_COLLECTION = [
  { rel: "bruno.json", text: '{ "version": "1", "name": "Shop API", "type": "collection", "ignore": ["node_modules", ".git"] }' },
  { rel: "collection.bru", text: "headers {\n  X-Client: herdr\n}\n\nauth {\n  mode: bearer\n}\n\nauth:bearer {\n  token: {{collectionToken}}\n}\n\nvars:pre-request {\n  baseUrl: http://localhost:3000\n}\n" },
  { rel: "Health.bru", text: "meta {\n  name: Health\n  seq: 1\n}\n\nget {\n  url: {{baseUrl}}/health\n  body: none\n  auth: none\n}\n" },
  { rel: "users/folder.bru", text: "meta {\n  name: Users\n  seq: 2\n}\n\nheaders {\n  X-Client: users-folder\n  X-Area: users\n}\n\nauth {\n  mode: basic\n}\n\nauth:basic {\n  username: admin\n  password: {{pw}}\n}\n\nvars:pre-request {\n  limit: 10\n}\n" },
  { rel: "users/Get user.bru", text: GET_USER },
  { rel: "users/List users.bru", text: "meta {\n  name: List users\n  seq: 1\n}\n\nget {\n  url: {{baseUrl}}/users?limit={{limit}}\n  body: none\n  auth: inherit\n}\n\nvars:pre-request {\n  limit: 50\n}\n" },
  { rel: "admin/folder.bru", text: "meta {\n  name: Admin\n  seq: 1\n}\n" },
  { rel: "admin/Stats.bru", text: "meta {\n  name: Stats\n  seq: 1\n}\n\nget {\n  url: {{baseUrl}}/stats\n  auth: inherit\n}\n" },
  { rel: "admin/Login.bru", text: "meta {\n  name: Login\n  seq: 2\n}\n\npost {\n  url: {{baseUrl}}/login\n  auth: oauth2\n}\n\nauth:oauth2 {\n  grant_type: client_credentials\n}\n" },
  { rel: "Stream.bru", text: "meta {\n  name: Stream\n  type: grpc\n}\n\ngrpc {\n  url: localhost:50051\n}\n" },
  { rel: "Broken.bru", text: "get {\n  url: https://broken.test\n" },
  { rel: "environments/Local.bru", text: "vars {\n  baseUrl: http://localhost:3000\n}\nvars:secret [\n  token\n]\n" },
];

test("readCollection: a .bru collection becomes operations in Bruno's order (folders, then requests), keyed by file", () => {
  const c = bruno.readCollection(BRU_COLLECTION);
  assert.equal(c.kind, "bruno");
  assert.equal(c.title, "Shop API");
  assert.deepEqual(c.operations.map((o) => [o.tags[0], o.summary, o.key]), [
    ["Admin", "Stats", "admin/Stats.bru"],
    ["Admin", "Login", "admin/Login.bru"],
    ["Users", "List users", "users/List users.bru"],
    ["Users", "Get user", "users/Get user.bru"],
    ["Shop API", "Health", "Health.bru"],
  ]);
  assert.deepEqual(c.environments, [{ name: "Local", vars: [["baseUrl", "http://localhost:3000"]], secrets: ["token"] }]);
  assert.deepEqual(c.vars, [["baseUrl", "http://localhost:3000"]]);
  assert.deepEqual(c.skipped.map((s) => s.rel), ["Broken.bru", "Stream.bru"]);
});

test("readCollection: headers add up from the collection down, a request's own winning; disabled ones are left out", () => {
  const c = bruno.readCollection(BRU_COLLECTION);
  const get = c.operations.find((o) => o.key === "users/Get user.bru");
  assert.deepEqual(get.bruno.headers, [["X-Client", "users-folder"], ["X-Area", "users"], ["Accept", "application/json"]]);
  assert.deepEqual(get.parameters.map((p) => [p.name, p.in, p.example]), [["id", "path", "42"]]);
  assert.equal(get.bruno.url, "{{baseUrl}}/users/:id?expand=teams");
});

test("readCollection: auth inherit walks up to the folder, then the collection; unsupported auth says so", () => {
  const c = bruno.readCollection(BRU_COLLECTION);
  const op = (key) => c.operations.find((o) => o.key === key);
  assert.deepEqual(op("users/List users.bru").bruno.auth, { scheme: { name: "basic", type: "basic", in: "header", param: "" }, value: "admin:{{pw}}", from: "folder Users" });
  assert.deepEqual(op("admin/Stats.bru").bruno.auth, { scheme: { name: "bearer", type: "bearer", in: "header", param: "" }, value: "{{collectionToken}}", from: "the collection" });
  assert.deepEqual(op("users/Get user.bru").bruno.auth, { scheme: { name: "bearer", type: "bearer", in: "header", param: "" }, value: "{{token}}", from: "this request" });
  assert.equal(op("Health.bru").bruno.auth, null);
  assert.equal(op("admin/Login.bru").bruno.unsupportedAuth, "oauth2");
});

test("readCollection: bodies become text with a content type; scripts and multipart leave a note", () => {
  const c = bruno.readCollection([
    { rel: "bruno.json", text: '{ "name": "B" }' },
    { rel: "Form.bru", text: "post {\n  url: https://a.test/login\n  body: formUrlEncoded\n}\n\nbody:form-urlencoded {\n  u: me\n}\n\nscript:pre-request {\n  x()\n}\n" },
    { rel: "Up.bru", text: "post {\n  url: https://a.test/up\n  body: multipartForm\n}\n\nbody:multipart-form {\n  f: @file(a.png)\n}\n" },
    { rel: "Gql.bru", text: "meta {\n  name: Gql\n  type: graphql\n}\n\npost {\n  url: https://a.test/graphql\n  body: graphql\n}\n\nbody:graphql {\n  { me }\n}\n" },
  ]);
  const op = (key) => c.operations.find((o) => o.key === key);
  assert.deepEqual(op("Form.bru").body, { contentTypes: ["application/x-www-form-urlencoded"], contentType: "application/x-www-form-urlencoded", text: "u=me", required: false });
  assert.match(op("Form.bru").bruno.notes.join(" "), /script/);
  assert.equal(op("Up.bru").body, null);
  assert.match(op("Up.bru").bruno.notes.join(" "), /multipart/i);
  assert.deepEqual(JSON.parse(op("Gql.bru").body.text), { query: "{ me }", variables: {} });
});

test("readCollection: a YAML collection, with folder auth and one file that is not a request", () => {
  const c = bruno.readCollection([
    { rel: "opencollection.yml", text: "opencollection: 1.0.0\ninfo:\n  name: Pets\nrequest:\n  headers:\n    - name: X-App\n      value: herdr\n  variables:\n    - name: baseUrl\n      value: https://pets.test\nbundled: false\nextensions: {}\n" },
    { rel: "pets/folder.yml", text: "info:\n  name: Pets folder\n  type: folder\n  seq: 1\nrequest:\n  auth:\n    type: bearer\n    token: \"{{petToken}}\"\n" },
    { rel: "pets/List.yml", text: "info:\n  name: List pets\n  type: http\n  seq: 1\nhttp:\n  method: GET\n  url: \"{{baseUrl}}/pets\"\n  auth: inherit\n" },
    { rel: "notes.yml", text: "just: some\nother: file\n" },
    { rel: "environments/prod.yml", text: "name: prod\nvariables:\n  - name: baseUrl\n    value: https://pets.example\n" },
  ]);
  assert.equal(c.title, "Pets");
  assert.deepEqual(c.operations.map((o) => [o.tags[0], o.summary, o.method]), [["Pets folder", "List pets", "GET"]]);
  const list = c.operations[0];
  assert.deepEqual(list.bruno.headers, [["X-App", "herdr"]]);
  assert.deepEqual(list.bruno.auth, { scheme: { name: "bearer", type: "bearer", in: "header", param: "" }, value: "{{petToken}}", from: "folder Pets folder" });
  assert.deepEqual(c.vars, [["baseUrl", "https://pets.test"]]);
  assert.deepEqual(c.environments.map((e) => e.name), ["prod"]);
  assert.deepEqual(c.skipped.map((s) => s.rel), ["notes.yml"]);
});

test("readCollection: an api key in a query, and a collection with nothing in it", () => {
  const c = bruno.readCollection([
    { rel: "bruno.json", text: '{ "name": "K" }' },
    { rel: "Ping.bru", text: "get {\n  url: http://localhost:8081/ping\n  auth: apikey\n}\n\nauth:apikey {\n  key: {{keyName}}\n  value: {{keyValue}}\n  placement: queryparams\n}\n" },
  ]);
  assert.deepEqual(c.operations[0].bruno.auth, { scheme: { name: "apikey", type: "apiKey", in: "query", param: "{{keyName}}" }, value: "{{keyValue}}", from: "this request" });
  assert.equal(bruno.readCollection([{ rel: "bruno.json", text: '{ "name": "Empty" }' }]).operations.length, 0);
  assert.throws(() => bruno.readCollection([{ rel: "a.bru", text: "" }]), /bruno\.json or opencollection\.yml/);
});

test("collectionIgnore: the folders a collection tells Bruno to leave out, in both formats", () => {
  assert.deepEqual(bruno.collectionIgnore("bru", '{ "name": "A", "ignore": ["node_modules", "tmp"] }'), ["node_modules", "tmp"]);
  assert.deepEqual(bruno.collectionIgnore("yml", "opencollection: 1.0.0\ninfo:\n  name: A\nextensions:\n  bruno:\n    ignore:\n      - node_modules\n      - out\n"), ["node_modules", "out"]);
  assert.deepEqual(bruno.collectionIgnore("bru", "not json"), []);
});

test("readCollection: inherit stops at a folder whose auth is none, as in Bruno", () => {
  const c = bruno.readCollection([
    { rel: "bruno.json", text: '{ "name": "N" }' },
    { rel: "collection.bru", text: "auth {\n  mode: bearer\n}\n\nauth:bearer {\n  token: top\n}\n" },
    { rel: "open/folder.bru", text: "meta {\n  name: Open\n}\n\nauth {\n  mode: none\n}\n" },
    { rel: "open/Ping.bru", text: "get {\n  url: https://a.test/ping\n  auth: inherit\n}\n" },
  ]);
  assert.equal(c.operations[0].bruno.auth, null);
  assert.equal(c.operations[0].bruno.unsupportedAuth, null);
});

test("readYamlItem: single-quoted values, as Bruno writes them", () => {
  const item = bruno.readYamlItem("info:\n  name: Q\n  type: http\nhttp:\n  method: POST\n  url: '{{localhost}}/echo?q=hi&p={{p}}'\n  headers:\n    - name: x-h\n      value: '{{req_str}}'\n");
  assert.equal(item.url, "{{localhost}}/echo?q=hi&p={{p}}");
  assert.deepEqual(item.headers, [{ name: "x-h", value: "{{req_str}}", enabled: true }]);
});

test("sameAsCollection: a request you only looked at keeps no draft; one you changed does", () => {
  const c = bruno.readCollection([{ rel: "bruno.json", text: '{ "name": "D" }' }, { rel: "Get.bru", text: GET_USER }]);
  const op = c.operations[0];
  const untouched = { method: "GET", url: op.bruno.url, values: { "path:id": "42" }, headers: op.bruno.headers.map(([n, v]) => [n, v]), body: "" };
  assert.equal(bruno.sameAsCollection(op, untouched), true);
  assert.equal(bruno.sameAsCollection(op, { ...untouched, url: op.bruno.url + "&x=1" }), false);
  assert.equal(bruno.sameAsCollection(op, { ...untouched, values: { "path:id": "7" } }), false);
  assert.equal(bruno.sameAsCollection(op, { ...untouched, headers: [] }), false);
  assert.equal(bruno.sameAsCollection(op, { ...untouched, body: "{}" }), false);
});

// ------------------------------------------------------------ the tree, as Bruno shows it

// The top folders of a real collection, with their seq, in the order Bruno's sidebar shows them.
const SIDEBAR = ["_setup", "account-merge-invites", "activity-log", "agents", "api-keys", "app", "appointments", "auth", "billing", "buyers",
  "carriers", "chat", "comments", "companies", "company-domains", "company-invites", "configs", "configurations", "daily-operations-overrides",
  "devices", "doors", "email-client", "email-verification", "imports", "loads", "notifications", "orders", "payments", "penalty-fees", "presets",
  "products", "report-pages", "reporting", "roles", "schedules", "standing-appointments", "support-tickets", "tracking", "user-invites", "users",
  "vendor-compliance", "vendor-onboarding-reports", "vendors", "warehouses", "webhooks", "widget-configs", "workload",
  "freight", "inventory-locations", "inventory-location-contents", "notification-preferences", "rest-api", "zz-teardown"];
const SEQ = Object.fromEntries(SIDEBAR.map((name, i) => [name, i < 47 ? i + 1 : { freight: 48, "inventory-locations": 48, "inventory-location-contents": 49, "notification-preferences": 50, "rest-api": 98, "zz-teardown": 99 }[name]]));
const yamlFolder = (name, seq) => `info:\n  name: ${name}\n  type: folder\n${seq ? `  seq: ${seq}\n` : ""}`;
const yamlRequest = (name, seq, method = "POST", extra = "") => `info:\n  name: ${name}\n  type: http\n  seq: ${seq}\n\nhttp:\n  method: ${method}\n  url: "{{functionsUrl}}/router"\n${extra}`;

function sidebarCollection() {
  // Written in an order unlike the sidebar's, as a file listing comes.
  const files = [{ rel: "opencollection.yml", text: "opencollection: 1.0.0\ninfo:\n  name: CargoConnect functions\nextensions:\n  bruno:\n    defaultEnvironment: local\n" }];
  for (const name of [...SIDEBAR].reverse()) files.push({ rel: `${name}/folder.yml`, text: yamlFolder(name, SEQ[name]) });
  files.push(
    { rel: "inventory-locations/Get inventory locations.yml", text: yamlRequest("Get inventory locations", 3) },
    { rel: "inventory-locations/Get capacity by inventory location metrics.yml", text: yamlRequest("Get capacity by inventory location metrics", 2) },
    { rel: "inventory-locations/Get inventory location filter options.yml", text: yamlRequest("Get inventory location filter options", 4) },
    { rel: "inventory-locations/Get inventory location total capacity metrics.yml", text: yamlRequest("Get inventory location total capacity metrics", 1) },
    { rel: "auth/Sign in.yml", text: yamlRequest("Sign in", 2) },
    { rel: "auth/tokens/folder.yml", text: yamlFolder("tokens", 1) },
    { rel: "auth/tokens/Refresh.yml", text: yamlRequest("Refresh", 1) },
  );
  return bruno.readCollection(files);
}

test("treeRows: the collection's folders in Bruno's order (seq, ties by name), every folder shut to start", () => {
  const c = sidebarCollection();
  const rows = bruno.treeRows(c, new Set());
  assert.deepEqual(rows.map((r) => r.name), SIDEBAR);
  assert.ok(rows.every((r) => r.type === "folder" && r.depth === 0 && r.open === false));
  assert.equal(c.defaultEnvironment, "local");
});

test("treeRows: an open folder shows its folders first, then its requests by seq, one level in", () => {
  const c = sidebarCollection();
  const rows = bruno.treeRows(c, new Set(["auth", "inventory-locations"]));
  const at = rows.findIndex((r) => r.name === "auth");
  assert.deepEqual(rows.slice(at, at + 3).map((r) => [r.type, r.name ?? c.operations.find((o) => o.key === r.key).summary, r.depth]), [
    ["folder", "auth", 0], ["folder", "tokens", 1], ["request", "Sign in", 1],
  ]);
  const inv = rows.findIndex((r) => r.name === "inventory-locations");
  assert.deepEqual(rows.slice(inv + 1, inv + 5).map((r) => c.operations.find((o) => o.key === r.key).summary), [
    "Get inventory location total capacity metrics", "Get capacity by inventory location metrics", "Get inventory locations", "Get inventory location filter options",
  ]);
  assert.equal(rows[inv + 5].name, "inventory-location-contents");
  // The operations are in the same order, so a request's place never differs between the two.
  assert.deepEqual(c.operations.slice(0, 3).map((o) => o.summary), ["Refresh", "Sign in", "Get inventory location total capacity metrics"]);
});

test("treeRows: a filter shows the requests that match with every folder above them open; folder names match too", () => {
  const c = sidebarCollection();
  const names = (rows) => rows.map((r) => r.name ?? c.operations.find((o) => o.key === r.key).summary);
  assert.deepEqual(names(bruno.treeRows(c, new Set(), "refresh")), ["auth", "tokens", "Refresh"]);
  assert.deepEqual(names(bruno.treeRows(c, new Set(), "filter options")), ["inventory-locations", "Get inventory location filter options"]);
  assert.deepEqual(names(bruno.treeRows(c, new Set(), "tokens")), ["auth", "tokens", "Refresh"]);
  assert.ok(bruno.treeRows(c, new Set(), "tokens").filter((r) => r.type === "folder").every((r) => r.open));
  assert.deepEqual(bruno.treeRows(c, new Set(), "nothing like it"), []);
});

test("sortFolders: Bruno's order: by name, then each folder with a seq put at that place", () => {
  const order = (list) => bruno.sortFolders(list).map((f) => f.name);
  assert.deepEqual(order([{ name: "b", seq: 0 }, { name: "a", seq: 0 }, { name: "z", seq: 1 }]), ["z", "a", "b"]);
  assert.deepEqual(order([{ name: "c", seq: 2 }, { name: "b", seq: 0 }, { name: "a", seq: 0 }]), ["a", "c", "b"]);
  assert.deepEqual(order([{ name: "y", seq: 5 }, { name: "x", seq: 5 }, { name: "w", seq: 1 }]), ["w", "x", "y"]);
});

// ------------------------------------------------------------ variables

test("parseDotenv: names and values as dotenv reads them; comments, export and quotes", () => {
  assert.deepEqual(bruno.parseDotenv([
    "# a comment", "", "A=1", "export B = two words ", "C='single # kept'", 'D="line\\nbreak"', "E=value # comment", "F=", "not a line", "G==x",
  ].join("\n")), { A: "1", B: "two words", C: "single # kept", D: "line\nbreak", E: "value", F: "", G: "=x" });
});

test("variables: Bruno's precedence: collection, environment, folders (outer, inner), request, then yours over all", () => {
  const v = bruno.variables({
    collection: [["a", "collection"], ["b", "collection"], ["c", "collection"], ["d", "collection"], ["e", "collection"], ["f", "collection"]],
    environment: { name: "local", vars: [["b", "env"], ["c", "env"], ["d", "env"], ["e", "env"], ["f", "env"]], secrets: [] },
    folders: [{ name: "outer", vars: [["c", "outer"], ["d", "outer"], ["e", "outer"], ["f", "outer"]] }, { name: "inner", vars: [["d", "inner"], ["e", "inner"], ["f", "inner"]] }],
    request: [["e", "request"], ["f", "request"]],
    yours: [["f", "yours"]],
  });
  assert.deepEqual(["a", "b", "c", "d", "e", "f"].map((n) => v.values[n]), ["collection", "env", "outer", "inner", "request", "yours"]);
  const f = v.rows.filter((r) => r.name === "f");
  assert.deepEqual(f.map((r) => [r.source, r.overridden]), [["yours", false], ["request", true], ["folder", true], ["folder", true], ["environment", true], ["collection", true]]);
});

test("variables: an environment's {{process.env.X}} comes from .env; one that isn't there stays unfilled and is named", () => {
  const environment = { name: "dev", vars: [["functionsUrl", "https://dev.test"], ["warehouseId", "{{process.env.WH}}"], ["restApiKey", "{{process.env.KEY}}"], ["url", "{{functionsUrl}}/router"]], secrets: [] };
  const v = bruno.variables({ environment, dotenv: { WH: "w-1" } });
  assert.equal(v.values.warehouseId, "w-1");
  assert.equal(v.values.url, "https://dev.test/router");
  assert.equal(v.values.restApiKey, "{{process.env.KEY}}");
  assert.equal(v.values["process.env.WH"], "w-1");
  assert.deepEqual(v.missingEnv, ["KEY"]);
  const wh = v.rows.find((r) => r.name === "warehouseId");
  assert.equal(wh.fromDotenv, true);
  // Without a .env every process.env name is missing.
  assert.deepEqual(bruno.variables({ environment }).missingEnv, ["WH", "KEY"]);
});

test("variables: an environment's secrets are marked, and yours with no name are left out", () => {
  const v = bruno.variables({ environment: { name: "Local", vars: [["baseUrl", "http://x"]], secrets: ["token"] }, yours: [["token", "abc"], ["", "x"]] });
  assert.equal(v.values.token, "abc");
  assert.equal(v.rows.find((r) => r.name === "token").secret, true);
  assert.equal(v.rows.filter((r) => r.source === "yours").length, 1);
});

test("readCollection: a request keeps its folders' and its own variables apart, innermost folder last", () => {
  const c = bruno.readCollection(BRU_COLLECTION);
  assert.deepEqual(c.operations.find((o) => o.key === "users/Get user.bru").bruno.layers, { folders: [{ name: "Users", vars: [["limit", "10"]] }], request: [["tenant", "acme"]] });
  assert.deepEqual(c.operations.find((o) => o.key === "users/List users.bru").bruno.layers, { folders: [{ name: "Users", vars: [["limit", "10"]] }], request: [["limit", "50"]] });
});

test("readCollection: scripts of the collection or a folder leave a note on the requests under them", () => {
  const c = bruno.readCollection([
    { rel: "opencollection.yml", text: "opencollection: 1.0.0\ninfo:\n  name: S\nrequest:\n  scripts:\n    - type: before-request\n      code: |-\n        req.setHeader('Authorization', 'x')\n" },
    { rel: "a/folder.yml", text: "info:\n  name: a\n  type: folder\nrequest:\n  scripts:\n    - type: after-response\n      code: bru.setVar('id', res.body.id)\n" },
    { rel: "a/Get.yml", text: yamlRequest("Get", 1, "GET") },
    { rel: "Top.yml", text: yamlRequest("Top", 1, "GET") },
  ]);
  assert.match(c.operations.find((o) => o.key === "a/Get.yml").bruno.notes.join(" "), /collection.*folder a.*not run/i);
  assert.match(c.operations.find((o) => o.key === "Top.yml").bruno.notes.join(" "), /collection.*not run/i);
});

test("hideValues: .env values in a URL kept in the history become •••, written as is or encoded; short ones stay", () => {
  assert.equal(bruno.hideValues("https://a.test/w/wh-123/x?k=a bc&e=a%20bc", ["wh-123", "a bc", "ab"]), "https://a.test/w/•••/x?k=•••&e=•••");
  assert.equal(bruno.hideValues("https://a.test/ab", ["ab", ""]), "https://a.test/ab");
});

test("variables: a process.env name the .env lacks isn't missing once another layer sets that variable", () => {
  const environment = { name: "dev", vars: [["restApiKey", "{{process.env.KEY}}"]], secrets: [] };
  assert.deepEqual(bruno.variables({ environment, yours: [["restApiKey", "typed"]] }).missingEnv, []);
  assert.deepEqual(bruno.variables({ environment, yours: [["other", "x"]] }).missingEnv, ["KEY"]);
});
