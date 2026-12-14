// dev-tools-browser helper: starts the helper (host.cjs) if it isn't running, and prints how to
// reach it as ONE JSON line {port, token, pid, build}, then exits. One helper per app home: a
// mkdir lock (start.lock/, holding this pid; broken when that pid is dead or the lock is older
// than 10 s) keeps two starts from racing, a live helper with this build is reused (checked by a
// health request over its own channel), one with another build is replaced. The helper runs
// detached (its own session, no stdio) so it outlives the exec that started it. Run it with the
// runtime the helper should use: VS Code's (ELECTRON_RUN_AS_NODE=1 …/Code start.cjs), else node.
//
// Exit 0: printed. Exit 1: couldn't start ({"error": "..."} on stdout, the reason on stderr).
// Exit 3: this runtime has no WebSocket client (Node 22 or newer is needed).
"use strict";
const fs = require("fs");
const os = require("os");
const net = require("net");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const { buildId } = require("./build.cjs");
const { resolvePaths } = require("./paths.cjs");

const LOCK_STALE_MS = 10000;
const START_MS = 20000;

function fail(message, code = 1) {
  process.stdout.write(`${JSON.stringify({ error: message })}\n`);
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

if (typeof WebSocket !== "function") {
  fail(`the browser helper needs a runtime with a WebSocket client (Node 22 or newer); this one is ${process.versions.electron ? `Electron ${process.versions.electron}, ` : ""}Node ${process.versions.node}`, 3);
}

let paths;
try { paths = resolvePaths(process.env); } catch (e) { fail(e.message); }
const { stateDir, appHome } = paths;
const infoFile = path.join(stateDir, "helper.json");
const lockDir = path.join(stateDir, "start.lock");
const build = buildId();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { if (!Number.isInteger(pid) || pid <= 0) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const readInfo = () => { try { return JSON.parse(fs.readFileSync(infoFile, "utf8")); } catch { return null; } };

// {t:"health", ok, build, pid, …} from the helper, over its own channel, or null.
function health(info, timeoutMs = 3000) {
  return new Promise((resolve) => {
    if (!info || !Number.isInteger(info.port) || typeof info.token !== "string") { resolve(null); return; }
    const sock = net.connect({ host: "127.0.0.1", port: info.port });
    let buf = "";
    const done = (v) => { clearTimeout(timer); sock.destroy(); resolve(v); };
    const timer = setTimeout(() => done(null), timeoutMs);
    sock.setEncoding("utf8");
    sock.on("connect", () => sock.write(`${JSON.stringify({ t: "auth", token: info.token, role: "health" })}\n`));
    sock.on("data", (c) => {
      buf += c;
      const nl = buf.indexOf("\n");
      if (nl < 0) { if (buf.length > 65536) done(null); return; }
      try { const h = JSON.parse(buf.slice(0, nl)); done(h && h.t === "health" && h.ok === true ? h : null); } catch { done(null); }
    });
    sock.on("error", () => done(null));
    sock.on("close", () => done(null));
  });
}

// Is this pid one of our helpers (a hung one doesn't answer health)?
function isOurHelper(pid) {
  try {
    const cmd = execFileSync("/bin/ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 2000 });
    return cmd.includes(path.join(__dirname, "host.cjs"));
  } catch { return false; }
}

async function stopHelper(pid) {
  try { process.kill(pid, "SIGTERM"); } catch { return; }
  for (let i = 0; i < 60 && alive(pid); i++) await sleep(50);
  if (alive(pid)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
}

async function lock() {
  const end = Date.now() + START_MS + 5000;
  for (;;) {
    try {
      fs.mkdirSync(lockDir, { mode: 0o700 });
      fs.writeFileSync(path.join(lockDir, "pid"), `${process.pid} ${Date.now()}`, { mode: 0o600 });
      return;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    let stale;
    try {
      const [pid, at] = fs.readFileSync(path.join(lockDir, "pid"), "utf8").trim().split(/\s+/).map(Number);
      stale = !alive(pid) || Date.now() - at > LOCK_STALE_MS;
    } catch {
      try { stale = Date.now() - fs.statSync(lockDir).mtimeMs > LOCK_STALE_MS; } catch { stale = false; }
    }
    if (stale) {
      // Moved aside first: of two starts breaking it at once, one rename wins.
      const aside = `${lockDir}.stale-${process.pid}-${Date.now()}`;
      try { fs.renameSync(lockDir, aside); fs.rmSync(aside, { recursive: true, force: true }); } catch { /* the other start won */ }
      continue;
    }
    if (Date.now() > end) throw new Error("another start of the browser helper didn't finish");
    await sleep(100);
  }
}

function unlock() {
  try {
    const [pid] = fs.readFileSync(path.join(lockDir, "pid"), "utf8").trim().split(/\s+/).map(Number);
    if (pid === process.pid) fs.rmSync(lockDir, { recursive: true, force: true });
  } catch { /* not ours */ }
}

function print(info) {
  process.stdout.write(`${JSON.stringify({ port: info.port, token: info.token, pid: info.pid, build: info.build })}\n`);
}

(async () => {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  await lock();
  try {
    const now = readInfo();
    if (now && alive(now.pid)) {
      const h = await health(now);
      if (h && h.build === build && h.pid === now.pid) { print(now); return; }
      // Another build (an update installed while it ran), or hung: replace it.
      if (h || isOurHelper(now.pid)) await stopHelper(now.pid);
    }
    const child = spawn(process.execPath, [path.join(__dirname, "host.cjs")], {
      detached: true,
      stdio: "ignore",
      cwd: os.homedir(),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", DEV_TOOLS_BROWSER_STATE: stateDir, DEV_TOOLS_BROWSER_APP_HOME: appHome },
    });
    child.unref();
    const end = Date.now() + START_MS;
    while (Date.now() < end) {
      await sleep(100);
      const info = readInfo();
      if (info?.pid === child.pid && (await health(info))) { print(info); return; }
      if (!alive(child.pid)) break;
    }
    let why = "the browser helper didn't start";
    try {
      const mine = fs.readFileSync(path.join(stateDir, "helper.log"), "utf8").trim().split("\n").filter((l) => l.includes(` [${child.pid}] `));
      if (mine.length) why = mine.pop().replace(/^\S+ \[\d+\] /, "");
    } catch { /* no log */ }
    if (alive(child.pid) && isOurHelper(child.pid)) await stopHelper(child.pid); // started but never answered
    unlock();
    fail(why);
  } finally {
    unlock();
  }
})().catch((e) => { unlock(); fail(e.message); });
