// dev-tools-browser helper: start.cjs and the helper's own lifecycle (no Chrome needed): no data
// folder, a stale start lock, replacing a helper of another build, quitting when idle or told.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { makeAppHome, runStart, stopPid, alive, HELPER_DIR } from "./lib/helper.mjs";
import { Client } from "./lib/client.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const envOf = (home, extra = {}) => ({ DEV_TOOLS_BROWSER_STATE: home.stateDir, DEV_TOOLS_BROWSER_APP_HOME: home.appHome, ...extra });
async function gone(pid, ms) {
  const end = Date.now() + ms;
  while (alive(pid) && Date.now() < end) await sleep(100);
  return !alive(pid);
}

test("start.cjs without DEV_TOOLS_BROWSER_STATE: exit 1, one JSON error line, nothing started", async () => {
  const r = await runStart({ DEV_TOOLS_BROWSER_STATE: "", DEV_TOOLS_BROWSER_APP_HOME: "" });
  assert.equal(r.code, 1);
  assert.match(r.out.error, /DEV_TOOLS_BROWSER_STATE/);
  assert.equal(r.stdout.trim().split("\n").length, 1);
});

test("a runtime without a WebSocket client: exit 3 (the mod tries its next runtime), nothing started", async () => {
  const home = makeAppHome();
  const r = await new Promise((resolve) => {
    execFile(process.execPath, ["--no-experimental-websocket", path.join(HELPER_DIR, "start.cjs")], { env: { ...process.env, ...envOf(home) }, timeout: 20000 },
      (err, stdout) => resolve({ code: err ? err.code : 0, stdout: String(stdout) }));
  });
  assert.equal(r.code, 3);
  assert.match(JSON.parse(r.stdout.trim()).error, /WebSocket/);
  assert.ok(!fs.existsSync(path.join(home.stateDir, "helper.json")));
  fs.rmSync(home.appHome, { recursive: true, force: true });
});

test("start.cjs refuses a data folder outside the app home", async () => {
  const a = makeAppHome(), b = makeAppHome();
  const r = await runStart({ DEV_TOOLS_BROWSER_STATE: a.stateDir, DEV_TOOLS_BROWSER_APP_HOME: b.appHome });
  assert.equal(r.code, 1);
  assert.match(r.out.error, /inside the app home/);
  fs.rmSync(a.appHome, { recursive: true, force: true });
  fs.rmSync(b.appHome, { recursive: true, force: true });
});

test("a stale start.lock (its pid dead) is broken", async () => {
  const home = makeAppHome();
  fs.mkdirSync(path.join(home.stateDir, "start.lock"), { recursive: true });
  fs.writeFileSync(path.join(home.stateDir, "start.lock", "pid"), `999999 ${Date.now()}`);
  const r = await runStart(envOf(home));
  assert.equal(r.code, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(home.stateDir, "start.lock")), "released");
  await stopPid(r.out.pid);
  fs.rmSync(home.appHome, { recursive: true, force: true });
});

test("two starts at once start one helper", async () => {
  const home = makeAppHome();
  const [a, b] = await Promise.all([runStart(envOf(home)), runStart(envOf(home))]);
  assert.equal(a.code, 0, a.stderr);
  assert.equal(b.code, 0, b.stderr);
  assert.equal(a.out.pid, b.out.pid);
  await stopPid(a.out.pid);
  fs.rmSync(home.appHome, { recursive: true, force: true });
});

test("a helper of another build is replaced; the same build is reused", async () => {
  const home = makeAppHome();
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "dtb-helper-copy-"));
  for (const f of fs.readdirSync(HELPER_DIR)) if (f.endsWith(".cjs")) fs.copyFileSync(path.join(HELPER_DIR, f), path.join(copy, f));
  const first = await runStart(envOf(home), { dir: copy });
  assert.equal(first.code, 0, first.stderr);
  const same = await runStart(envOf(home), { dir: copy });
  assert.equal(same.out.pid, first.out.pid);
  fs.appendFileSync(path.join(copy, "paths.cjs"), "\n// an update\n");
  const next = await runStart(envOf(home), { dir: copy });
  assert.equal(next.code, 0, next.stderr);
  assert.notEqual(next.out.build, first.out.build);
  assert.notEqual(next.out.pid, first.out.pid);
  assert.ok(await gone(first.out.pid, 3000), "the old helper quit");
  await stopPid(next.out.pid);
  fs.rmSync(copy, { recursive: true, force: true });
  fs.rmSync(home.appHome, { recursive: true, force: true });
});

test("SIGTERM: the helper stops and removes helper.json", async () => {
  const home = makeAppHome();
  const r = await runStart(envOf(home));
  assert.equal(r.code, 0, r.stderr);
  process.kill(r.out.pid, "SIGTERM");
  assert.ok(await gone(r.out.pid, 3000));
  assert.ok(!fs.existsSync(path.join(home.stateDir, "helper.json")));
  assert.match(fs.readFileSync(path.join(home.stateDir, "helper.log"), "utf8"), /stopping \(SIGTERM\)/);
  fs.rmSync(home.appHome, { recursive: true, force: true });
});

test("idle: quits after DEV_TOOLS_BROWSER_IDLE_MS with no connection, not while connected", async () => {
  const home = makeAppHome();
  const r = await runStart(envOf(home, { DEV_TOOLS_BROWSER_IDLE_MS: "5000" }));
  assert.equal(r.code, 0, r.stderr);
  const c = await Client.connect(r.out.port, "tcp");
  c.auth(r.out.token, "up", "idle-view");
  await sleep(11000);
  assert.ok(alive(r.out.pid), "a connection keeps it");
  c.close();
  assert.ok(await gone(r.out.pid, 12000), "quit once idle");
  assert.match(fs.readFileSync(path.join(home.stateDir, "helper.log"), "utf8"), /stopping \(idle\)/);
  assert.ok(!fs.existsSync(path.join(home.stateDir, "helper.json")));
  fs.rmSync(home.appHome, { recursive: true, force: true });
});

test("frames of other runs older than 60 s are removed at start; newer ones and other files stay", async () => {
  const home = makeAppHome();
  const dir = path.join(home.stateDir, "frames", "k-0123456789ab");
  fs.mkdirSync(dir, { recursive: true });
  const old = Date.now() / 1000 - 120;
  for (const n of ["aaa-1.jpg", "aaa-2.png", ".aaa-3.jpg.tmp"]) { fs.writeFileSync(path.join(dir, n), "x"); fs.utimesSync(path.join(dir, n), old, old); }
  fs.writeFileSync(path.join(dir, "bbb-1.jpg"), "young");
  fs.writeFileSync(path.join(dir, "notes.txt"), "not a frame");
  fs.utimesSync(path.join(dir, "notes.txt"), old, old);
  const r = await runStart(envOf(home));
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["bbb-1.jpg", "notes.txt"]);
  assert.ok(fs.existsSync(path.join(home.stateDir, "frames", ".metadata_never_index")));
  await stopPid(r.out.pid);
  fs.rmSync(home.appHome, { recursive: true, force: true });
});
