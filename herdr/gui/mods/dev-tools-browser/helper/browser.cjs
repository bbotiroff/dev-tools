// dev-tools-browser helper: one workspace Chrome (a DevTools port), shared by every view that
// shows it. Owns the CDP connection, the list of pages (Target.setDiscoverTargets), the routing
// of page-session events to their view, downloads (browser-wide) and the user agent the views
// set on each page they attach: Chrome's own string with "HeadlessChrome" made "Chrome", plus
// Chrome's own user-agent client hints, read once per Chrome version from a background tab on
// a one-request 127.0.0.1 page (navigator.userAgentData needs a secure context).
//
// When the socket closes it polls /json/version for 10 s: Chrome back (a restart on the same
// port) -> reconnect and every view re-attaches; gone -> every view says "quit". A Chrome that
// came back as a window (browserc's "window" mode) isn't attached: views say "window".
//
// Only a Chrome of this profile is ever connected to: before a word is sent, the process
// listening on the port must have --user-data-dir=…/<key> (browserc's profile folder), so a
// Chrome that took the port meanwhile (another checkout's, or any other program's) is never
// driven, and its downloads are never redirected. The folder's name is all it compares: a
// scratch app's profile for a checkout has the same name as yours, and only their port ranges
// (9500-9599 there, 9300-9499 yours) keep them apart. A window Chrome's downloads stay its own.
"use strict";
const fs = require("fs");
const path = require("path");
const http = require("http");
const { execFile } = require("child_process");
const { Cdp } = require("./cdp.cjs");

const HINTS = ["architecture", "bitness", "brands", "fullVersionList", "mobile", "model", "platform", "platformVersion", "uaFullVersion", "wow64"];
const HINTS_EXPR = `location.protocol === "http:" && window.isSecureContext && navigator.userAgentData ? navigator.userAgentData.getHighEntropyValues(${JSON.stringify(HINTS)}) : null`;
const LOST_POLL_MS = 10000;
const HINTS_MS = 15000; // the client hints probe gives up after this (pages then keep Chrome's own user agent)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// navigator.userAgentData's high-entropy values -> CDP's Emulation.UserAgentMetadata.
function toMetadata(v) {
  const fix = (list) => (Array.isArray(list) ? list : []).map((b) => ({ brand: String(b.brand).replace(/HeadlessChrome/g, "Google Chrome"), version: String(b.version) }));
  const m = {
    brands: fix(v.brands), fullVersionList: fix(v.fullVersionList), fullVersion: String(v.uaFullVersion ?? ""),
    platform: String(v.platform ?? ""), platformVersion: String(v.platformVersion ?? ""), architecture: String(v.architecture ?? ""),
    model: String(v.model ?? ""), mobile: Boolean(v.mobile),
  };
  if (v.bitness !== undefined) m.bitness = String(v.bitness);
  if (v.wow64 !== undefined) m.wow64 = Boolean(v.wow64);
  return m;
}

// Whether a Chrome command line is one browserc started for Herdr's panel: headless, on its
// virtual screen (browserc.py's mode_from). Else it's a window: its size isn't the panel's.
function panelCommand(command) {
  const c = String(command ?? "");
  return /(^|\s)--headless(=|\s|$)/.test(c) && /(^|\s)--screen-info=/.test(c);
}

// The profile folder a Chrome command line names (--user-data-dir=…, spaces and all), or null.
function profileOf(command) {
  const m = /(?:^|\s)--user-data-dir=(.+?)(?=\s--|$)/.exec(String(command ?? "").trim());
  return m ? m[1].trim().replace(/\/+$/, "") : null;
}

// The process listening on 127.0.0.1:port and its command line, asked of the system (nothing is
// sent to the port): {pid, command}, or null.
function listenerOn(port) {
  return new Promise((resolve) => {
    execFile("/usr/sbin/lsof", ["-nP", "-a", `-iTCP@127.0.0.1:${port}`, "-sTCP:LISTEN", "-Fp"], { timeout: 3000 }, (_e, out) => {
      const pids = [...new Set(String(out ?? "").split("\n").filter((l) => /^p\d+$/.test(l)).map((l) => Number(l.slice(1))))];
      if (pids.length !== 1) { resolve(null); return; }
      execFile("/bin/ps", ["-ww", "-o", "command=", "-p", String(pids[0])], { timeout: 2000 }, (e, command) => {
        const c = String(command ?? "").trim();
        resolve(e || !c ? null : { pid: pids[0], command: c });
      });
    });
  });
}

// The browser process behind a connection, or null when Chrome doesn't say.
async function browserPid(cdp) {
  try {
    const { processInfo } = await cdp.send("SystemInfo.getProcessInfo", {}, undefined, { timeout: 2000 });
    const pid = (processInfo ?? []).find((p) => p?.type === "browser")?.id;
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

// A file name Chrome suggested, made safe to create in the downloads folder.
function safeName(name) {
  const base = path.basename(String(name ?? "").replace(/[\u0000-\u001f\u007f/:\\]/g, "_")).replace(/^\.+/, "").trim();
  return base.slice(0, 200) || "download";
}

// `name`, else "name (1).ext", "name (2).ext", … : the first that doesn't exist in dir, taken
// by a hard link so a file that appears meanwhile is never overwritten. Returns the new path.
function moveToFreeName(src, dir, name) {
  const ext = path.extname(name), stem = name.slice(0, name.length - ext.length) || "download";
  for (let i = 0; i < 1000; i++) {
    const dst = path.join(dir, i === 0 ? name : `${stem} (${i})${ext}`);
    try {
      fs.linkSync(src, dst);
      try { fs.unlinkSync(src); } catch { /* left behind */ }
      return dst;
    } catch (e) {
      if (e.code === "EEXIST") continue;
      if (fs.existsSync(dst)) continue;
      fs.renameSync(src, dst); // another volume: no link; the name was free a moment ago
      return dst;
    }
  }
  return src;
}

class Browser {
  // key: the profile's folder name (browserc's <profiles>/<key>). host: { log, downloadsDir,
  // uaCache: {get(product), set(product, values)} }
  constructor(port, key, host) {
    this.port = port;
    this.key = key;
    this.host = host;
    this.views = new Set();
    this.targets = new Map();   // targetId -> TargetInfo (pages and others)
    this.sessions = new Map();  // sessionId -> fn(method, params)
    this.internal = new Set();  // our own probe tabs
    this.internalOrigins = new Set();
    this.internalBusy = Promise.resolve();
    this.cdp = null;
    this.connecting = null;
    this.ready = false;         // the first target list is in: later targetCreated are new tabs
    this.panel = null;          // started for the panel (false: a window; null: can't tell)
    this.state = "idle";        // idle | connecting | connected | lost | gone
    this.ua = null;
    this.uaReady = Promise.resolve(null);
    this.downloads = new Map(); // guid -> {name}
    this.focusVotes = new Map(); // targetId -> Set of views that show it (focus emulation on)
    this.disposed = false;
  }

  // Focus emulation is one switch per page however many sessions it has: on while any view
  // shows the page. "On" is sent as off-then-on: after a main-frame navigation hasFocus()
  // reads false until it is set again.
  focusOn(view, s) {
    let votes = this.focusVotes.get(s.targetId);
    if (!votes) this.focusVotes.set(s.targetId, (votes = new Set()));
    votes.add(view);
    s.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false }, s.id).catch(() => {});
    s.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, s.id).catch(() => {});
  }

  focusOff(view, s, { send = true } = {}) {
    const votes = this.focusVotes.get(s.targetId);
    if (votes) {
      votes.delete(view);
      if (votes.size) return; // another view still shows it
      this.focusVotes.delete(s.targetId);
    }
    if (send) s.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false }, s.id).catch(() => {});
  }

  log(m) { this.host.log(m); }

  isInternal(t) {
    if (!t) return false;
    if (this.internal.has(t.targetId)) return true;
    const url = String(t.url ?? "");
    for (const o of this.internalOrigins) if (url === o || url.startsWith(`${o}/`)) return true;
    return false;
  }

  // The pages a person could be looking at (not DevTools, extensions or our probe tab).
  pages() {
    return [...this.targets.values()].filter((t) => t.type === "page" && !this.isInternal(t) && !/^(devtools|chrome-extension):/i.test(String(t.url ?? "")));
  }

  connect() {
    if (this.cdp && !this.cdp.closed) return Promise.resolve(this.cdp);
    if (this.connecting) return this.connecting;
    this.state = "connecting";
    this.connecting = (async () => {
      const who = await listenerOn(this.port);
      if (!who || path.basename(profileOf(who.command) ?? "") !== this.key) {
        if (who) this.host.logOnce?.(`foreign-${this.port}-${who.pid}`, `browser on port ${this.port}: another Chrome (not this profile's) listens there; not connecting`);
        throw Object.assign(new Error(who ? "another program is on this browser's port" : "nothing listens on this browser's port"), { foreign: Boolean(who) });
      }
      const cdp = await Cdp.connect(this.port);
      const pid = await browserPid(cdp);
      if (pid !== null && pid !== who.pid) { cdp.close(); throw new Error("the Chrome on this port changed"); }
      this.cdp = cdp;
      this.ready = false;
      this.targets = new Map();
      cdp.onEvent((m, p, s) => this.event(cdp, m, p, s));
      cdp.onClose(() => this.lost(cdp));
      await cdp.send("Target.setDiscoverTargets", { discover: true });
      const { targetInfos } = await cdp.send("Target.getTargets");
      for (const t of targetInfos ?? []) this.targets.set(t.targetId, t);
      this.panel = panelCommand(who.command);
      this.ready = true;
      this.state = "connected";
      // Only a Chrome started for the panel: a window's downloads stay its own (its folder, its
      // "Ask where to save").
      if (this.panel) {
        cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: this.host.downloadsDir, eventsEnabled: true })
          .catch((e) => this.log(`downloads: ${e.message}`));
      }
      this.uaReady = this.loadUa(cdp).catch((e) => { this.log(`user agent: ${e.message}; pages keep Chrome's own`); return null; });
      this.log(`browser on port ${this.port}: connected (${String(cdp.version.Browser ?? "?")})${this.panel === false ? ", as a window" : ""}`);
      return cdp;
    })().finally(() => { this.connecting = null; });
    this.connecting.catch(() => { if (this.state === "connecting") this.state = "idle"; });
    return this.connecting;
  }

  // ---------------------------------------------------------- user agent

  async loadUa(cdp) {
    const ver = await cdp.send("Browser.getVersion");
    const product = String(ver.product ?? "");
    // A Chrome with windows (not headless) already says Chrome: nothing to change, no probe.
    if (!/HeadlessChrome/.test(String(ver.userAgent ?? ""))) { this.ua = null; return null; }
    let values = this.host.uaCache.get(product);
    if (!values) {
      const t0 = Date.now();
      values = await this.readHints(cdp);
      this.host.uaCache.set(product, values);
      this.log(`user agent: client hints read in ${Date.now() - t0} ms`);
    }
    this.ua = { userAgent: String(ver.userAgent ?? "").replace(/HeadlessChrome/g, "Chrome"), metadata: toMetadata(values) };
    return this.ua;
  }

  async readHints(cdp) {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end("<!doctype html><title>dev-tools-browser</title>");
    });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const origin = `http://127.0.0.1:${server.address().port}`;
    this.internalOrigins.add(origin);
    let targetId = null;
    // In front of its window for its ~50 ms (views wait for it before they pick and activate their
    // tab): on a busy machine Chrome starves a background tab (16 busy processes: no hints in
    // 30 s; in front, 80 ms). Not a window of its own: that left the page in front of the main
    // window unanswering on a busy machine, even after activating it again.
    const creating = cdp.send("Target.createTarget", { url: `${origin}/`, background: false });
    this.internalBusy = creating.then(() => null, () => null);
    try {
      ({ targetId } = await creating);
      this.internal.add(targetId);
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
      // Tens of ms usually; seconds on a busy machine (navigations wait for this, up to here).
      const deadline = Date.now() + HINTS_MS;
      while (Date.now() < deadline) {
        const r = await cdp.send("Runtime.evaluate", { expression: HINTS_EXPR, awaitPromise: true, returnByValue: true }, sessionId, { timeout: 2000 }).catch(() => null);
        const v = r?.result?.value;
        if (v && Array.isArray(v.fullVersionList) && Array.isArray(v.brands)) return v;
        await sleep(20);
      }
      throw new Error(`Chrome's client hints didn't come in ${HINTS_MS / 1000} s`);
    } finally {
      if (targetId) cdp.send("Target.closeTarget", { targetId }).catch(() => {});
      server.close();
      if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      setTimeout(() => this.internalOrigins.delete(origin), 5000).unref();
    }
  }

  // ---------------------------------------------------------- events

  event(cdp, method, params, sessionId) {
    if (cdp !== this.cdp) return;
    if (sessionId) {
      const fn = this.sessions.get(sessionId);
      if (fn) fn(method, params);
      return;
    }
    switch (method) {
      case "Target.targetCreated": {
        const t = params.targetInfo;
        if (!t) return;
        const known = this.targets.has(t.targetId);
        this.targets.set(t.targetId, t);
        if (!this.ready || known || t.type !== "page") return;
        // Our probe tab's own targetCreated can come before createTarget answers.
        this.internalBusy.then(() => {
          if (this.isInternal(this.targets.get(t.targetId) ?? t) || !this.targets.has(t.targetId)) return;
          for (const v of this.views) v.targetCreated(this.targets.get(t.targetId));
        });
        return;
      }
      case "Target.targetInfoChanged": {
        const t = params.targetInfo;
        if (!t) return;
        this.targets.set(t.targetId, t);
        if (this.isInternal(t)) return;
        for (const v of this.views) v.targetChanged(t);
        return;
      }
      case "Target.targetDestroyed": {
        const id = params.targetId;
        this.targets.delete(id);
        this.internal.delete(id);
        for (const v of this.views) v.targetDestroyed(id);
        return;
      }
      case "Target.targetCrashed":
        for (const v of this.views) v.targetCrashed(params.targetId);
        return;
      case "Target.detachedFromTarget": {
        const fn = this.sessions.get(params.sessionId);
        this.sessions.delete(params.sessionId);
        if (fn) fn("detached", params);
        return;
      }
      case "Browser.downloadWillBegin": {
        const name = safeName(params.suggestedFilename);
        this.downloads.set(params.guid, { name });
        for (const v of this.views) v.downloadStarted(params.guid, name);
        return;
      }
      case "Browser.downloadProgress": {
        const d = this.downloads.get(params.guid);
        if (!d || (params.state !== "completed" && params.state !== "canceled")) return;
        this.downloads.delete(params.guid);
        if (params.state === "canceled") { for (const v of this.views) v.downloadEnded(params.guid, null); return; }
        let final = null;
        try {
          const src = typeof params.filePath === "string" && params.filePath ? params.filePath : path.join(this.host.downloadsDir, params.guid);
          final = moveToFreeName(src, path.dirname(src), d.name);
        } catch (e) { this.log(`download: couldn't name the file: ${e.code ?? e.message}`); }
        for (const v of this.views) v.downloadEnded(params.guid, final);
        return;
      }
      default:
    }
  }

  // The socket closed: Chrome quit, or restarted on the same port (a mode switch).
  lost(cdp) {
    if (cdp !== this.cdp || this.disposed) return;
    this.cdp = null;
    this.sessions.clear();
    this.focusVotes.clear();
    this.ready = false;
    this.state = "lost";
    this.log(`browser on port ${this.port}: connection lost`);
    for (const v of this.views) v.browserLost();
    const until = Date.now() + LOST_POLL_MS;
    const tick = async () => {
      if (this.disposed || this.cdp) return;
      try {
        await this.connect(); // this profile's Chrome only: another on the port isn't "back"
        this.log(`browser on port ${this.port}: back`);
        for (const v of this.views) v.browserBack();
        return;
      } catch { /* not yet */ }
      if (Date.now() < until) { setTimeout(tick, 500); return; }
      this.state = "gone";
      this.log(`browser on port ${this.port}: gone`);
      for (const v of [...this.views]) v.browserGone();
    };
    setTimeout(tick, 300);
  }

  dispose() {
    this.disposed = true;
    if (this.cdp) { const c = this.cdp; this.cdp = null; c.close(); }
  }
}

module.exports = { Browser, toMetadata, safeName, moveToFreeName, panelCommand, profileOf, listenerOn, HINTS };
