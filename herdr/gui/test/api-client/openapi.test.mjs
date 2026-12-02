// Tests of the API client's OpenAPI model, requests and curl config.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as api from "../../mods/api-client/openapi.js";

const V3 = `openapi: 3.0.3
info: {title: Pets, version: "1.2"}
servers:
  - url: "https://{env}.example.com/v1"
    variables: {env: {default: api}}
security: [{bearerAuth: []}]
paths:
  /pets/{petId}:
    parameters:
      - {name: petId, in: path, required: true, schema: {type: string}}
    get:
      tags: [pets]
      summary: Get a pet
      parameters:
        - {name: verbose, in: query, schema: {type: boolean, default: false}}
        - $ref: "#/components/parameters/Trace"
      responses: {"200": {description: ok}, "404": {$ref: "#/components/responses/NotFound"}}
    delete:
      tags: [pets]
      security: [{apiKey: []}]
      responses: {"204": {description: gone}}
  /pets:
    post:
      tags: [pets]
      operationId: createPet
      requestBody:
        required: true
        content:
          application/json:
            schema: {$ref: "#/components/schemas/NewPet"}
      responses: {"201": {description: created}}
  /health:
    get: {responses: {"200": {description: up}}}
components:
  parameters:
    Trace: {name: X-Trace, in: header, schema: {type: string, format: uuid}}
  responses:
    NotFound: {description: not found}
  securitySchemes:
    bearerAuth: {type: http, scheme: bearer}
    apiKey: {type: apiKey, in: header, name: X-API-Key}
  schemas:
    Base:
      type: object
      properties: {id: {type: integer, readOnly: true}, created: {type: string, format: date-time}}
    NewPet:
      allOf:
        - $ref: "#/components/schemas/Base"
        - type: object
          properties:
            name: {type: string, example: Rex}
            kind: {type: string, enum: [dog, cat]}
            owner: {$ref: "#/components/schemas/Owner"}
    Owner:
      type: object
      properties:
        email: {type: string, format: email}
        pets: {type: array, items: {$ref: "#/components/schemas/NewPet"}}
`;

const V2 = JSON.stringify({
  swagger: "2.0", info: { title: "Old", version: "1" }, host: "old.example.com", basePath: "/api", schemes: ["http"],
  securityDefinitions: { basic: { type: "basic" } },
  paths: { "/items": { post: { consumes: ["application/json"], parameters: [{ name: "item", in: "body", schema: { type: "object", properties: { n: { type: "integer" } } } }, { name: "q", in: "query", type: "string", enum: ["a", "b"] }], responses: { 200: { description: "ok" } } } } },
});

test("an OpenAPI 3 spec: servers, operations, parameters, schemes", () => {
  const spec = api.readSpec(V3);
  assert.equal(spec.version, "OpenAPI 3.0.3");
  assert.equal(spec.servers[0].url, "https://api.example.com/v1");
  assert.deepEqual(spec.operations.map((o) => o.key), ["GET /pets/{petId}", "DELETE /pets/{petId}", "POST /pets", "GET /health"]);
  const get = spec.operations[0];
  assert.deepEqual(get.parameters.map((p) => `${p.in}:${p.name}:${p.required}`), ["path:petId:true", "query:verbose:false", "header:X-Trace:false"]);
  assert.equal(get.parameters[1].example, false);
  assert.deepEqual(get.security, ["bearerAuth"]);
  assert.deepEqual(spec.operations[1].security, ["apiKey"]);
  assert.equal(get.responses[1].description, "not found");
  assert.deepEqual(spec.schemes.apiKey, { name: "apiKey", type: "apiKey", in: "header", param: "X-API-Key", description: "", original: "apiKey" });
  assert.equal(spec.operations[3].tags[0], "default");
});

test("an example body is made from the schema, through refs, allOf and a cycle", () => {
  const post = api.readSpec(V3).operations[2];
  assert.equal(post.body.contentType, "application/json");
  assert.deepEqual(JSON.parse(post.body.text), { created: "2026-01-01T00:00:00Z", name: "Rex", kind: "dog", owner: { email: "user@example.com", pets: [{ created: "2026-01-01T00:00:00Z", name: "Rex", kind: "dog", owner: null }] } });
});

test("a Swagger 2 spec: host and base path, a body parameter, enum query", () => {
  const spec = api.readSpec(V2);
  assert.equal(spec.servers[0].url, "http://old.example.com/api");
  const op = spec.operations[0];
  assert.deepEqual(JSON.parse(op.body.text), { n: 0 });
  assert.equal(op.parameters[0].example, undefined); // optional: no guess from the enum
  assert.equal(spec.schemes.basic.type, "basic");
});

test("readSpec refuses what is not a spec", () => {
  assert.throws(() => api.readSpec("name: x\n"), /not an OpenAPI document/);
});

test("buildRequest fills in path, query, headers, auth and variables", () => {
  const spec = api.readSpec(V3);
  const req = api.buildRequest({
    op: spec.operations[0], base: "{{base}}/", vars: { base: "http://localhost:8080", id: "a b/c", token: "T0k" },
    values: { "path:petId": "{{id}}", "query:verbose": "true", "header:X-Trace": "" },
    headers: [["Accept", "application/json"], ["", "ignored"]],
    auth: { scheme: spec.schemes.bearerAuth, value: "{{token}}" },
  });
  assert.equal(req.url, "http://localhost:8080/pets/a%20b%2Fc?verbose=true");
  assert.deepEqual(req.headers, [["Authorization", "Bearer T0k"], ["Accept", "application/json"]]);
  assert.equal(req.body, "");
});

test("buildRequest sends a body with its content type, and an api key in the query", () => {
  const spec = api.readSpec(V3);
  const req = api.buildRequest({ op: spec.operations[2], base: "http://h", body: '{"a":1}', contentType: "application/json",
    auth: { scheme: { type: "apiKey", in: "query", param: "key" }, value: "k" } });
  assert.equal(req.url, "http://h/pets?key=k");
  assert.deepEqual(req.headers, [["Content-Type", "application/json"]]);
  assert.equal(req.body, '{"a":1}');
});

test("missingVars names the variables with no value", () => {
  assert.deepEqual(api.missingVars(["{{a}}/{{b}}", "{{ c }}"], { a: "1", b: "" }), ["b", "c"]);
});

test("curlConfig quotes everything and refuses what it must not send", () => {
  const cfg = api.curlConfig({ method: "POST", url: "http://h/x?a=[1]", headers: [["X-Q", 'say "hi" \\ there']], body: "@/etc/passwd\nline2", user: null });
  assert.match(cfg, /^url = "http:\/\/h\/x\?a=\[1\]"$/m);
  assert.match(cfg, /^globoff$/m);
  assert.match(cfg, /^header = "X-Q: say \\"hi\\" \\\\ there"$/m);
  assert.match(cfg, /^data-raw = "@\/etc\/passwd\\nline2"$/m);
  assert.throws(() => api.curlConfig({ method: "GET", url: "file:///etc/passwd", headers: [] }), /http/);
  assert.throws(() => api.curlConfig({ method: "GET", url: "http://h", headers: [["X", "a\r\nInjected: 1"]] }), /line break/);
});

test("a request goes out through curl exactly as configured", async () => {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.writeHead(201, { "Content-Type": "application/json", "X-Reply": "yes" });
      res.end(JSON.stringify({ ok: true, got: body }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const dir = mkdtempSync(join(tmpdir(), "api-client-test-"));
  try {
    const url = `http://127.0.0.1:${server.address().port}/pets?x=[1]`;
    const body = '{"name": "Rex \\"the dog\\"",\n"tab": "\t"}';
    const config = join(dir, "req.curl");
    writeFileSync(config, api.curlConfig({ method: "POST", url, headers: [["Content-Type", "application/json"], ["Authorization", "Bearer secret"]], body, user: null }));
    const { stdout, stderr } = await new Promise((resolve) => execFile("curl", ["-q", "-K", config], (error, stdout, stderr) => resolve({ error, stdout, stderr })));
    const res = api.parseCurl(stdout, stderr);
    assert.equal(res.status, 201);
    assert.equal(res.error, "");
    assert.equal(res.contentType, "application/json");
    assert.ok(res.headers.some(([n, v]) => n.toLowerCase() === "x-reply" && v === "yes"));
    assert.equal(JSON.parse(res.body).got, body);
    assert.equal(seen[0].body, body);
    assert.equal(seen[0].url, "/pets?x=[1]");
    assert.equal(seen[0].headers.authorization, "Bearer secret");
    assert.equal(api.prettyBody(res.body, res.contentType).language, "json");
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a connection error is reported", async () => {
  const dir = mkdtempSync(join(tmpdir(), "api-client-test-"));
  try {
    const config = join(dir, "req.curl");
    writeFileSync(config, api.curlConfig({ method: "GET", url: "http://127.0.0.1:9/nothing", headers: [], body: "" }, { timeout: 5 }));
    const { stdout, stderr } = await new Promise((resolve) => execFile("curl", ["-q", "-K", config], (error, stdout, stderr) => resolve({ stdout, stderr })));
    const res = api.parseCurl(stdout, stderr);
    assert.equal(res.ok, false);
    assert.match(res.error, /connect|refused/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("groups puts operations under their first tag and filters by words", () => {
  const spec = api.readSpec(V3);
  assert.deepEqual(api.groups(spec.operations).map((g) => [g.tag, g.ops.length]), [["pets", 3], ["default", 1]]);
  assert.deepEqual(api.groups(spec.operations, "post pets").map((g) => g.ops.map((o) => o.key)), [["POST /pets"]]);
});

test("sizeText", () => {
  assert.equal(api.sizeText(512), "512 B");
  assert.equal(api.sizeText(2048), "2.0 KB");
});

test("resolveVars: a value that uses other variables gets theirs, a few levels deep, and a loop stops", () => {
  assert.deepEqual(api.resolveVars({ baseUrl: "https://{{region}}.api.test/{{v}}", region: "eu", v: "v{{n}}", n: "2" }), { baseUrl: "https://eu.api.test/v2", region: "eu", v: "v2", n: "2" });
  const loop = api.resolveVars({ a: "{{b}}", b: "{{a}}" });
  assert.equal(typeof loop.a, "string");
  assert.deepEqual(api.resolveVars({ token: "{{missing}}" }), { token: "{{missing}}" });
});

test("dynamicVars: Bruno's {{$guid}}-style variables, which this client does not fill in", () => {
  assert.deepEqual(api.dynamicVars(["{{baseUrl}}/x/{{$guid}}", "t={{ $timestamp }}", null, "{{$guid}}"]), ["$guid", "$timestamp"]);
  assert.deepEqual(api.dynamicVars(["{{baseUrl}}"]), []);
});
