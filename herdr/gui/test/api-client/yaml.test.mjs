// Tests of the API client's YAML reader. Where js-yaml is installed on this
// machine (any global node_modules), each document is also compared with it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseYAML, YAMLError } from "../../mods/api-client/yaml.js";

function findJsYaml() {
  const root = join(homedir(), ".nvm/versions/node");
  if (!existsSync(root)) return null;
  for (const version of readdirSync(root)) {
    for (const where of ["lib/node_modules/lerna/node_modules/js-yaml", "lib/node_modules/firebase-tools/node_modules/js-yaml", "lib/node_modules/js-yaml"]) {
      const dir = join(root, version, where);
      if (existsSync(join(dir, "package.json"))) return createRequire(import.meta.url)(dir);
    }
  }
  return null;
}
const jsyaml = findJsYaml();

const same = (text, expected) => {
  const got = parseYAML(text);
  if (expected !== undefined) assert.deepEqual(got, expected);
  if (jsyaml) assert.deepEqual(got, jsyaml.load(text), "differs from js-yaml");
};

const PETSTORE = `openapi: "3.0.3"
info:
  title: Swagger Petstore  # a comment
  version: 1.0.0
  description: |
    Multi-line description.
    With **markdown**.

    Second paragraph.
  license: { name: MIT, url: "https://opensource.org/licenses/MIT" }
servers:
- url: http://petstore.swagger.io/v1
  description: prod
- url: 'http://localhost:{port}/v1'
  variables:
    port:
      default: "8080"
      enum: [ "8080", "9090" ]
tags: [pets, store]
paths:
  /pets/{petId}:
    get:
      summary: >-
        Info for a specific
        pet
      operationId: showPetById
      tags:
        - pets
      parameters:
        - name: petId
          in: path
          required: true
          description: The id of the pet to retrieve
          schema:
            type: string
        - &limit
          name: limit
          in: query
          schema: {type: integer, format: int32, maximum: 100}
      responses:
        '200':
          description: Expected response to a valid request
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Pet"
              example:
                id: 1
                name: "Rex"
                tag: null
                vaccinated: true
                weight: 12.5
        default:
          description: unexpected error
components:
  schemas:
    Base: &base
      required: [id]
      type: object
    Pet:
      <<: *base
      properties:
        id: {type: integer, format: int64}
        name:
          type: string
          example: "doggie: the \\"best\\""
        tags:
          type: array
          items: {type: string}
`;

test("a Petstore-like OpenAPI file", () => {
  const doc = parseYAML(PETSTORE);
  assert.equal(doc.openapi, "3.0.3");
  assert.equal(doc.info.title, "Swagger Petstore");
  assert.equal(doc.info.description, "Multi-line description.\nWith **markdown**.\n\nSecond paragraph.\n");
  assert.deepEqual(doc.info.license, { name: "MIT", url: "https://opensource.org/licenses/MIT" });
  assert.equal(doc.servers[1].variables.port.enum[1], "9090");
  const get = doc.paths["/pets/{petId}"].get;
  assert.equal(get.summary, "Info for a specific pet");
  assert.equal(get.parameters[1].schema.maximum, 100);
  assert.equal(get.responses["200"].content["application/json"].example.weight, 12.5);
  assert.equal(doc.components.schemas.Pet.type, "object");
  assert.deepEqual(doc.components.schemas.Pet.required, ["id"]);
  assert.equal(doc.components.schemas.Pet.properties.name.example, 'doggie: the "best"');
  same(PETSTORE);
});

test("scalars follow the core schema", () => {
  same("a: 1\nb: -2.5\nc: true\nd: ~\ne: 'yes'\nf: 1e3\ng: 0x1F\nh: 007\ni: null\nj: abc def\nk: \"\"\n");
});

test("sequences of mappings and nested sequences", () => {
  same("- a: 1\n  b: 2\n- - x\n  - y\n- plain\n-\n  nested: true\n", [{ a: 1, b: 2 }, ["x", "y"], "plain", { nested: true }]);
});

test("a sequence at the same indentation as its key", () => {
  same("key:\n- 1\n- 2\nother: x\n", { key: [1, 2], other: "x" });
});

test("block scalars keep, strip or clip the final line breaks", () => {
  same("a: |\n  one\n  two\n\nb: |-\n  one\nc: |+\n  one\n\nd: >\n  folded\n  text\n\n  para\ne: x\n");
});

test("block scalars keep more indented lines as they are", () => {
  same("a: |\n  code:\n    nested\n  back\nb: >\n  text\n    kept\n  more\n");
});

test("quoted strings with escapes and folding", () => {
  same('a: "tab\\there \\u00e9 \\"q\\""\nb: \'it\'\'s\'\nc: "line one\n  line two"\n');
});

test("flow collections may span lines", () => {
  same("a: [1, 2,\n  3]\nb: {x: [a, b], y: {z: \"w, v\"}}\nc: []\nd: {}\n", { a: [1, 2, 3], b: { x: ["a", "b"], y: { z: "w, v" } }, c: [], d: {} });
});

test("comments are ignored, but not inside strings or after no space", () => {
  same("# top\na: b # c\nd: 'e # f'\ng: h#i\nurl: http://x/#frag\n", { a: "b", d: "e # f", g: "h#i", url: "http://x/#frag" });
});

test("keys can be quoted and hold colons", () => {
  same("'200': ok\n\"a: b\": c\n/path/{id}: x\nx-ext:y: 1\n");
});

test("anchors, aliases and merge keys", () => {
  same("base: &b {a: 1, b: 2}\nderived:\n  <<: *b\n  b: 3\nlist:\n- *b\n");
});

test("!!str keeps a scalar a string; other tags are ignored", () => {
  same("a: !!str 123\nb: !!map\n  c: 1\n", { a: "123", b: { c: 1 } });
  assert.deepEqual(parseYAML("b: !custom\n  c: 1\n"), { b: { c: 1 } });
});

test("an empty value is null and a document marker is allowed", () => {
  same("---\na:\nb: 1\n", { a: null, b: 1 });
});

test("problems are errors with a line number", () => {
  assert.throws(() => parseYAML("a: 1\n---\nb: 2\n"), YAMLError);
  assert.throws(() => parseYAML("a: [1, 2\n"), /line 1/);
  assert.throws(() => parseYAML("a: *missing\n"), /unknown alias/);
  assert.throws(() => parseYAML("? complex\n: key\n"), /complex keys/);
});

test("Windows line endings", () => {
  assert.deepEqual(parseYAML("a: 1\r\nb:\r\n  - x\r\n"), { a: 1, b: ["x"] });
});
