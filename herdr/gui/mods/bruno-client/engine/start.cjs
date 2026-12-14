// dev-tools bruno-client: starts the engine (host.cjs) if it isn't running,
// and prints how to reach it as one JSON line ({ port, token, pid, version,
// tested }). The engine runs detached (its own session, no stdio), as
// brunoc.py starts its Bruno, so it outlives the exec that started it. Run
// with the same runtime the engine should use: VS Code's own
// (ELECTRON_RUN_AS_NODE=1 …/Code start.cjs), else node.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");
const { buildId } = require("./build.cjs");

const dir = process.env.BRUNO_CLIENT_STATE || path.join(os.homedir(), ".config", "herdr-app", "data", "bruno-client");
const infoFile = path.join(dir, "engine.json");

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const read = () => { try { return JSON.parse(fs.readFileSync(infoFile, "utf8")); } catch { return null; } };
const health = (info) => new Promise((resolve) => {
  const req = http.get({ host: "127.0.0.1", port: info.port, path: "/health", headers: { authorization: `Bearer ${info.token}` }, timeout: 3000 }, (res) => {
    let text = ""; res.on("data", (c) => (text += c)); res.on("end", () => { try { const h = JSON.parse(text); resolve(res.statusCode === 200 && h.ok === true ? h : false); } catch { resolve(false); } });
  });
  req.on("error", () => resolve(false));
  req.on("timeout", () => { req.destroy(); resolve(false); });
});
const print = (info) => process.stdout.write(`${JSON.stringify({ port: info.port, token: info.token, pid: info.pid, version: info.version, tested: info.tested })}\n`);

(async () => {
  const now = read();
  if (now && alive(now.pid)) {
    const h = await health(now);
    if (h && h.build === buildId()) { print(now); return; }
    // Another build (this one was installed while it ran): replace it.
    if (h) { try { process.kill(now.pid, "SIGTERM"); } catch { /* gone */ } for (let i = 0; i < 40 && alive(now.pid); i++) await new Promise((r) => setTimeout(r, 50)); }
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const child = spawn(process.execPath, [path.join(__dirname, "host.cjs")], {
    detached: true, stdio: "ignore", cwd: os.homedir(),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", BRUNO_CLIENT_STATE: dir },
  });
  child.unref();
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 150));
    const info = read();
    if (info?.pid === child.pid && (await health(info))) { print(info); return; }
    if (!alive(child.pid)) break;
  }
  let why = "the engine did not start";
  try { why = fs.readFileSync(path.join(dir, "engine.log"), "utf8").trim().split("\n").pop() || why; } catch { /* no log */ }
  process.stderr.write(`${why}\n`);
  process.exit(1);
})();
