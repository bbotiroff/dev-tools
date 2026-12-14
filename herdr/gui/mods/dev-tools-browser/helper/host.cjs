// dev-tools-browser helper: the long-running process (one per app home), started detached by
// start.cjs. Serves the channel on 127.0.0.1, keeps one View per panel view and one Browser per
// workspace Chrome, writes helper.json (how to reach it), helper.log (starts, stops, errors,
// counts), stats.json (every 5 s while a view is shown) and the frame files, and quits after
// DEV_TOOLS_BROWSER_IDLE_MS with no connection, or when another helper takes over.
//
// Env: DEV_TOOLS_BROWSER_STATE (the data folder; required: there is no default, so a test can
// never touch the live app's), DEV_TOOLS_BROWSER_APP_HOME (frame paths are announced relative to
// it; derived from the data folder when it is <home>/data/dev-tools-browser),
// DEV_TOOLS_BROWSER_PORTS (default 9300-9499), DEV_TOOLS_BROWSER_IDLE_MS (default 15 min),
// DEV_TOOLS_BROWSER_DOWNLOADS (default ~/Downloads), DEV_TOOLS_BROWSER_SILENT_MS and _DROP_MS
// (default 10 s and 60 s: a panel that sends `alive` and then goes quiet that long, its sockets
// still open, as one a mod reload left behind, is no longer streamed to, then let go).
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { createChannel } = require("./channel.cjs");
const { parsePorts } = require("./cdp.cjs");
const { Browser } = require("./browser.cjs");
const { View } = require("./view.cjs");
const { runId, parseFrameName } = require("./frames.cjs");
const { buildId } = require("./build.cjs");
const { resolvePaths } = require("./paths.cjs");

const VIEW_FORGET_MS = 2 * 60 * 1000;
const BROWSER_IDLE_MS = 10 * 1000;
const OTHER_RUN_MIN_AGE_MS = 60 * 1000;
const LOG_MAX = 1024 * 1024;

let paths;
try { paths = resolvePaths(process.env); } catch (e) { process.stderr.write(`${e.message}\n`); process.exit(1); }
const { stateDir, appHome } = paths;
const framesRoot = path.join(stateDir, "frames");
const infoFile = path.join(stateDir, "helper.json");
const logFile = path.join(stateDir, "helper.log");
const statsFile = path.join(stateDir, "stats.json");
const shownFile = path.join(stateDir, "shown.json");
const uaFile = path.join(stateDir, "ua.json");
const configFile = path.join(appHome, "mods", "dev-tools-browser", "config.json");
const idleMs = Math.max(5000, Number(process.env.DEV_TOOLS_BROWSER_IDLE_MS) || 15 * 60 * 1000);
const portAllowed = parsePorts(process.env.DEV_TOOLS_BROWSER_PORTS || "9300-9499");
const downloadsDir = process.env.DEV_TOOLS_BROWSER_DOWNLOADS || path.join(os.homedir(), "Downloads");
const silentMs = Math.max(1000, Number(process.env.DEV_TOOLS_BROWSER_SILENT_MS) || 10 * 1000);
const dropMs = Math.max(silentMs, Number(process.env.DEV_TOOLS_BROWSER_DROP_MS) || 60 * 1000);
const STALL_MS = 2000; // a tick this late: the Mac slept or the helper was stopped, not the panels

fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
fs.mkdirSync(framesRoot, { recursive: true, mode: 0o700 });
try { fs.chmodSync(stateDir, 0o700); fs.chmodSync(framesRoot, 0o700); } catch { /* not ours to change */ }

// ---------------------------------------------------------------- log

let logBytes = 0;
try { logBytes = fs.statSync(logFile).size; } catch { /* new */ }
function log(msg) {
  const line = `${new Date().toISOString()} [${process.pid}] ${String(msg).replace(/\s+/g, " ").slice(0, 400)}\n`;
  try {
    if (logBytes > LOG_MAX) {
      const tail = fs.readFileSync(logFile, "utf8").slice(-LOG_MAX / 4);
      fs.writeFileSync(logFile, tail.slice(tail.indexOf("\n") + 1), { mode: 0o600 });
      logBytes = Buffer.byteLength(tail);
    }
    fs.appendFileSync(logFile, line, { mode: 0o600 });
    logBytes += Buffer.byteLength(line);
  } catch { /* nowhere to say it */ }
}
const said = new Set();
function logOnce(key, msg) { if (said.has(key)) return; said.add(key); log(msg); }

// ---------------------------------------------------------------- small JSON files

function writeJson(file, value, mode = 0o600) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value)}\n`, { mode });
  fs.renameSync(tmp, file);
}
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } }

function readConfig() {
  const c = readJson(configFile) ?? {};
  return {
    motionScale: c.motionScale === 2 ? 2 : 1,
    stillFormat: c.stillFormat === "jpeg" ? "jpeg" : "png",
    // How long a page must be quiet before the sharp still (not the panel's own settleMs,
    // which is how long it keeps a frame under a newer one).
    stillDelayMs: Number.isInteger(c.stillDelayMs) ? Math.min(2000, Math.max(50, c.stillDelayMs)) : 200,
  };
}

// ---------------------------------------------------------------- the host object views use

const run = runId();
const build = buildId();
const token = crypto.randomBytes(32).toString("hex");
const startedAt = Date.now();
const views = new Map();     // view id -> View
const browsers = new Map();  // "<key>@<port>" -> Browser
const madeDirs = new Set();
let seq = 0;
let shown = readJson(shownFile) ?? {};
let shownTimer = null;
let ua = readJson(uaFile) ?? {};
let lastConnAt = Date.now();
let stopping = false;

const host = {
  run,
  log,
  logOnce,
  config: readConfig(),
  counts: { unknown: 0, writesSkipped: 0 },
  relFrames: path.relative(appHome, framesRoot).split(path.sep).join("/"),
  portAllowed,
  nextSeq: () => ++seq,
  framesDir(key) {
    const dir = path.join(framesRoot, key);
    if (!madeDirs.has(dir)) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); madeDirs.add(dir); }
    return dir;
  },
  // A view let go of key's frames: the folder goes too once no other view uses the key (tried
  // again a moment later: a write or a prune may still be finishing).
  framesDone(key, view, again = true) {
    for (const v of views.values()) if ((v !== view || !again) && v.key === key && !v.disposed) return;
    const dir = path.join(framesRoot, key);
    try { fs.rmdirSync(dir); madeDirs.delete(dir); } catch (e) {
      if (again && e.code === "ENOTEMPTY") setTimeout(() => host.framesDone(key, view, false), 2000).unref();
    }
  },
  shownFor: (key) => (typeof shown[key] === "string" ? shown[key] : null),
  rememberShown(key, targetId) {
    if (shown[key] === targetId) return;
    shown = { ...shown, [key]: targetId };
    clearTimeout(shownTimer);
    shownTimer = setTimeout(() => { try { writeJson(shownFile, shown); } catch (e) { log(`shown.json: ${e.code ?? e.message}`); } }, 500);
  },
  uaCache: {
    get: (product) => (ua[product] && typeof ua[product] === "object" ? ua[product] : null),
    set(product, values) { ua = { [product]: values }; try { writeJson(uaFile, ua); } catch (e) { log(`ua.json: ${e.code ?? e.message}`); } },
  },
  downloadsDir,
  silentMs,
  // One per profile and port: a Browser only ever connects to its own profile's Chrome.
  browserFor(port, key) {
    const id = `${key}@${port}`;
    let b = browsers.get(id);
    if (b && b.state === "gone") { b.dispose(); browsers.delete(id); b = null; }
    if (!b) { b = new Browser(port, key, { log, logOnce, downloadsDir, uaCache: host.uaCache }); b.mapKey = id; browsers.set(id, b); }
    clearTimeout(b.idleTimer);
    return b;
  },
  browserUnused(b) {
    if (b.views.size) return;
    clearTimeout(b.idleTimer);
    const drop = () => { if (!b.views.size && browsers.get(b.mapKey) === b) { b.dispose(); browsers.delete(b.mapKey); } };
    if (b.state === "gone") drop();
    else b.idleTimer = setTimeout(drop, BROWSER_IDLE_MS);
  },
};

if (host.relFrames.startsWith("..") || path.isAbsolute(host.relFrames)) {
  log(`refusing to start: the data folder isn't inside the app home`);
  process.exit(1);
}

// ---------------------------------------------------------------- frame folders

// Spotlight and Time Machine stay out (frames churn several files a second).
function protectFrames() {
  try { fs.writeFileSync(path.join(framesRoot, ".metadata_never_index"), "", { mode: 0o600, flag: "a" }); } catch { /* best effort */ }
  if (process.platform === "darwin") execFile("/usr/bin/tmutil", ["addexclusion", framesRoot], { timeout: 10000 }, () => {});
}

// Files of other runs older than 60 s (a newer helper never deletes what a panel may still
// draw from the one it replaced), and stray temp files.
function cleanOtherRuns() {
  let removed = 0;
  const now = Date.now();
  let keys = [];
  try { keys = fs.readdirSync(framesRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return; }
  for (const key of keys) {
    const dir = path.join(framesRoot, key);
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      const f = parseFrameName(name);
      const tmp = name.startsWith(".") && name.endsWith(".tmp");
      if (!tmp && (!f || f.run === run)) continue;
      try {
        if (now - fs.statSync(path.join(dir, name)).mtimeMs < OTHER_RUN_MIN_AGE_MS) continue;
        fs.unlinkSync(path.join(dir, name));
        removed++;
      } catch { /* gone */ }
    }
    try { if (!fs.readdirSync(dir).length) fs.rmdirSync(dir); } catch { /* not empty */ }
  }
  if (removed) log(`removed ${removed} frame file(s) of earlier runs`);
}

// ---------------------------------------------------------------- the channel

function viewFor(id) {
  let v = views.get(id);
  if (!v) { v = new View(host, id); views.set(id, v); }
  clearTimeout(v.forgetTimer);
  return v;
}

function connCount(id) {
  let n = 0;
  for (const c of channel.conns) if (c.authed && c.view === id && c.role !== "health" && !c.closed) n++;
  return n;
}

const channel = createChannel({
  token,
  log,
  health: () => ({ ok: true, build, pid: process.pid, run, views: views.size, browsers: browsers.size }),
  onAuth(conn) {
    lastConnAt = Date.now();
    const v = viewFor(conn.view);
    if (conn.role === "down") v.setDown(conn);
    v.connsChanged(connCount(conn.view));
  },
  onMessage(conn, msg) {
    const v = views.get(conn.view);
    if (!v) return;
    v.heard(msg);
    if (msg.t === "hello") { host.config = readConfig(); v.pipeline.settleMs = host.config.stillDelayMs; }
    v.message(msg);
  },
  onClose(conn) {
    lastConnAt = Date.now();
    const v = views.get(conn.view);
    if (!v) return;
    if (v.down === conn) v.down = null;
    const n = connCount(conn.view);
    v.connsChanged(n);
    if (n === 0) {
      clearTimeout(v.forgetTimer);
      v.forgetTimer = setTimeout(() => {
        if (connCount(v.id) === 0 && views.get(v.id) === v) { v.dispose(); views.delete(v.id); }
      }, VIEW_FORGET_MS);
    }
  },
});

// ---------------------------------------------------------------- timers

// A connection of a panel that still speaks (a silent one keeps no helper alive).
function anyConnection() {
  for (const c of channel.conns) if (c.authed && c.role !== "health" && !c.closed && !views.get(c.view)?.silent) return true;
  return false;
}

// A panel silent for dropMs: its connections close, as if it had closed them (it is then
// forgotten after VIEW_FORGET_MS; a panel that wakes up reconnects with the same view).
function dropSilent(now) {
  for (const v of views.values()) {
    if (!v.silent || now - v.lastUpAt <= dropMs) continue;
    let n = 0;
    for (const c of channel.conns) if (c.view === v.id && c.role !== "health" && !c.closed) { c.destroy(); n++; }
    if (n) log(`view: its panel was silent for ${Math.round((now - v.lastUpAt) / 1000)} s; its ${n} connection(s) closed`);
  }
}

let beatAt = 0, slowAt = 0, tickAt = Date.now();
function tick() {
  if (stopping) return;
  const now = Date.now();
  // A late tick (the Mac slept, the helper was stopped): the panels' silence doesn't count.
  if (now - tickAt > STALL_MS) for (const v of views.values()) v.lastUpAt = Math.max(v.lastUpAt, now);
  tickAt = now;
  for (const v of views.values()) v.tick(now);
  dropSilent(now);
  if (now - beatAt >= 1000) {
    beatAt = now;
    const fiveS = now - slowAt >= 5000;
    for (const v of views.values()) if (v.visible || fiveS) v.send({ t: "beat" });
    if (fiveS) { slowAt = now; slowTick(now); }
  }
}

function slowTick(now) {
  if (anyConnection()) lastConnAt = now;
  else if (now - lastConnAt > idleMs) { stop("idle"); return; }
  const info = readJson(infoFile);
  if (info && info.pid !== process.pid) { stop("another helper took over"); return; }
  const shownViews = [...views.values()].filter((v) => v.visible);
  if (shownViews.length) {
    const stats = { at: new Date(now).toISOString(), run, pid: process.pid, uptimeS: Math.round((now - startedAt) / 1000), views: {}, counts: { ...host.counts, ...channel.counts } };
    for (const v of views.values()) stats.views[v.id] = v.takeStats(now);
    try { writeJson(statsFile, stats); } catch (e) { logOnce("stats", `stats.json: ${e.code ?? e.message}`); }
  }
}

// ---------------------------------------------------------------- start and stop

function stop(why, code = 0) {
  if (stopping) return;
  stopping = true;
  log(`stopping (${why}); views ${views.size}, browsers ${browsers.size}, frames ${seq}, counts ${JSON.stringify({ ...host.counts, ...channel.counts })}`);
  clearInterval(ticker);
  for (const v of views.values()) { try { v.dispose(); } catch { /* going anyway */ } }
  for (const b of browsers.values()) { try { b.dispose(); } catch { /* going anyway */ } }
  try { channel.close(); } catch { /* going anyway */ }
  try { if (readJson(infoFile)?.pid === process.pid) fs.unlinkSync(infoFile); } catch { /* gone */ }
  try { if (shownTimer) { clearTimeout(shownTimer); writeJson(shownFile, shown); } } catch { /* best effort */ }
  // Let the last CDP calls (stop the screencast, focus emulation off) leave.
  setTimeout(() => process.exit(code), 300).unref();
}

for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => stop(sig));
process.on("unhandledRejection", (e) => logOnce(`rej-${e?.message}`, `unhandled rejection: ${String(e?.message ?? e).slice(0, 200)}`));
process.on("uncaughtException", (e) => { log(`crashed: ${String(e?.stack ?? e).split("\n").slice(0, 4).join(" | ").slice(0, 400)}`); stop("crash", 1); });

let ticker = null;
(async () => {
  cleanOtherRuns();
  protectFrames();
  const port = await channel.listen(0, "127.0.0.1");
  writeJson(infoFile, { pid: process.pid, port, token, build, run, startedAt });
  ticker = setInterval(tick, 250);
  const runtime = process.versions.electron ? `electron ${process.versions.electron} (node ${process.versions.node})` : `node ${process.versions.node}`;
  log(`started: build ${build}, run ${run}, port ${port}, ${runtime}, idle ${Math.round(idleMs / 1000)} s`);
})().catch((e) => { log(`couldn't start: ${e.message}`); process.exit(1); });
