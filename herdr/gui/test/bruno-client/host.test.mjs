// Tests of what the bruno-client engine hands the panel (the response without its base64 copy, the
// events a send job keeps) and of the stand-in vscode module's file-watcher globs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { slimResponse, jobEvent } = require("../../mods/bruno-client/engine/host.cjs");
const { globToRegExp } = require("../../mods/bruno-client/engine/vscode-shim.cjs");

test("slimResponse: drops the base64 copy of the body and keeps the rest", () => {
  const r = slimResponse({ status: 200, statusText: "OK", headers: { a: "1" }, data: { ok: true }, dataBuffer: "eyJvayI6dHJ1ZX0=", size: 11, duration: 5 });
  assert.deepEqual(r, { status: 200, statusText: "OK", headers: { a: "1" }, data: { ok: true }, size: 11, duration: 5, truncated: false });
});

test("slimResponse: a body over 4 MiB is cut and says so", () => {
  const r = slimResponse({ status: 200, data: "x".repeat(4 * 1024 * 1024 + 10) });
  assert.equal(r.data.length, 4 * 1024 * 1024);
  assert.equal(r.truncated, true);
});

test("jobEvent: script logs, tests, assertions and the response; runtime variables by name only; the engine's process env never", () => {
  assert.deepEqual(jobEvent("main:console-log", [{ type: "log", args: ["hi", 2], collectionUid: "c", requestUid: "r" }]), { kind: "console", type: "log", args: ["hi", 2] });
  assert.deepEqual(jobEvent("main:test-results", [{ results: [{ description: "t", status: "pass" }] }]), { kind: "tests", results: [{ description: "t", status: "pass" }] });
  assert.deepEqual(jobEvent("main:assertion-results", [{ results: [{ status: "fail" }] }]), { kind: "assertions", results: [{ status: "fail" }] });
  assert.deepEqual(jobEvent("main:runtime-variables-update", [{ collectionUid: "c", runtimeVariables: { token: "s3cret" } }]), { kind: "runtime-variables", names: ["token"] });
  assert.deepEqual(jobEvent("main:run-request-event", [{ type: "response-received", response: { status: 201, data: "x", dataBuffer: "eA==" } }]), { kind: "response-received", response: { status: 201, data: "x", truncated: false }, error: null });
  assert.deepEqual(jobEvent("main:run-request-event", [{ type: "request-sent", requestSent: { url: "u", method: "GET", headers: {}, data: "body" } }]), { kind: "request-sent", requestSent: { url: "u", method: "GET", headers: {} } });
  assert.equal(jobEvent("main:process-env-update", [{ processEnvVariables: { HOME: "/x" } }]), null);
  assert.equal(jobEvent("main:script-environment-update", [{ envVariables: { password: "p" } }]), null);
});

test("globToRegExp: the patterns the extension's watchers ask for", () => {
  const yes = (g, s) => assert.equal(globToRegExp(g).test(s), true, `${g} ~ ${s}`);
  const no = (g, s) => assert.equal(globToRegExp(g).test(s), false, `${g} !~ ${s}`);
  yes("**/*.yml", "a.yml"); yes("**/*.yml", "x/y/a.yml"); no("**/*.yml", "a.ymlx");
  yes("environments/*.bru", "environments/local.bru"); no("environments/*.bru", "x/environments/local.bru");
  yes("{.env,.env.*}", ".env"); yes("{.env,.env.*}", ".env.local"); no("{.env,.env.*}", "x.env");
  yes("bruno.json", "bruno.json"); no("opencollection.yml", "sub/opencollection.yml");
});
