// dev-tools-browser helper: one Chrome DevTools Protocol connection per browser, over Node's
// built-in WebSocket client (Node 22+), with flat sessions: every page session's calls and
// events travel on this one socket, told apart by `sessionId`.
//
// send(method, params, sessionId, {timeout}) -> Promise of the result; 8 s by default. Calls of
// a session fail at once when Chrome says it detached (Target.detachedFromTarget), and every
// call fails when the socket closes. Error messages never carry the call's params (they can
// hold typed text and URLs).
"use strict";
const http = require("http");

// GET http://127.0.0.1:<port><path> as JSON, or null (refused, timed out, not JSON).
function getJson(port, path, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path, timeout: timeoutMs, headers: { host: `127.0.0.1:${port}` } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { text += c; if (text.length > 4 * 1024 * 1024) req.destroy(); });
      res.on("end", () => { try { resolve(res.statusCode === 200 ? JSON.parse(text) : null); } catch { resolve(null); } });
      res.on("error", () => resolve(null));
    });
    req.on("error", () => resolve(null));
    req.on("timeout", () => { req.destroy(); resolve(null); });
  });
}

// "9300-9499" or "9300-9499,9600,51234" -> port => allowed?
function parsePorts(spec) {
  const ranges = [];
  for (const part of String(spec ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) continue;
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    if (a > 0 && b <= 65535 && a <= b) ranges.push([a, b]);
  }
  return (port) => Number.isInteger(port) && ranges.some(([a, b]) => port >= a && port <= b);
}

class Cdp {
  constructor(ws, version, port) {
    this.ws = ws;
    this.version = version;
    this.port = port;
    this.nextId = 0;
    this.pending = new Map(); // id -> {resolve, reject, timer, sessionId, method}
    this.listeners = new Set();
    this.closers = new Set();
    this.closed = false;
    ws.onmessage = (ev) => this.receive(ev.data);
    ws.onclose = () => this.shut("the browser connection closed");
    ws.onerror = () => { /* onclose follows */ };
  }

  // Connects to the browser target of the Chrome on 127.0.0.1:<port>.
  static async connect(port, { timeoutMs = 3000 } = {}) {
    if (typeof WebSocket !== "function") throw new Error("this runtime has no WebSocket client (Node 22 or newer is needed)");
    const version = await getJson(port, "/json/version", timeoutMs);
    if (!version || typeof version.webSocketDebuggerUrl !== "string") throw new Error(`nothing answers on DevTools port ${port}`);
    let url;
    try { url = new URL(version.webSocketDebuggerUrl); } catch { throw new Error("the DevTools endpoint is not a URL"); }
    if (!["127.0.0.1", "localhost"].includes(url.hostname) || Number(url.port) !== port || !url.pathname.startsWith("/devtools/browser/")) {
      throw new Error("the DevTools endpoint is on an unexpected address");
    }
    const ws = new WebSocket(`ws://127.0.0.1:${port}${url.pathname}`);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { try { ws.close(); } catch { /* never opened */ } reject(new Error("the DevTools socket did not open")); }, timeoutMs);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = () => { clearTimeout(timer); reject(new Error("the DevTools socket refused the connection")); };
    });
    return new Cdp(ws, version, port);
  }

  send(method, params = {}, sessionId = undefined, { timeout = 8000 } = {}) {
    if (this.closed) return Promise.reject(new Error(`${method}: the browser connection is closed`));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = timeout > 0 ? setTimeout(() => {
        this.pending.delete(id);
        reject(Object.assign(new Error(`${method}: no answer within ${timeout} ms`), { timedOut: true }));
      }, timeout) : null;
      this.pending.set(id, { resolve, reject, timer, sessionId, method });
      try {
        this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
      } catch (e) {
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(`${method}: ${e.message}`));
      }
    });
  }

  onEvent(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  onClose(fn) { this.closers.add(fn); return () => this.closers.delete(fn); }

  receive(data) {
    let msg;
    try { msg = JSON.parse(typeof data === "string" ? data : Buffer.from(data).toString("utf8")); } catch { return; }
    if (typeof msg.id === "number") {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (p.timer) clearTimeout(p.timer);
      if (msg.error) p.reject(Object.assign(new Error(`${p.method}: ${String(msg.error.message ?? "failed").slice(0, 200)}`), { code: msg.error.code }));
      else p.resolve(msg.result ?? {});
      return;
    }
    if (typeof msg.method !== "string") return;
    if (msg.method === "Target.detachedFromTarget" && msg.params?.sessionId) this.failSession(msg.params.sessionId, "the page session ended");
    for (const fn of [...this.listeners]) {
      try { fn(msg.method, msg.params ?? {}, msg.sessionId); } catch { /* a listener's own trouble */ }
    }
  }

  failSession(sessionId, why) {
    for (const [id, p] of this.pending) {
      if (p.sessionId !== sessionId) continue;
      this.pending.delete(id);
      if (p.timer) clearTimeout(p.timer);
      p.reject(new Error(`${p.method}: ${why}`));
    }
  }

  shut(why) {
    if (this.closed) return;
    this.closed = true;
    for (const [id, p] of this.pending) {
      this.pending.delete(id);
      if (p.timer) clearTimeout(p.timer);
      p.reject(new Error(`${p.method}: ${why}`));
    }
    for (const fn of [...this.closers]) { try { fn(); } catch { /* ignore */ } }
  }

  close() {
    try { this.ws.close(); } catch { /* already */ }
    this.shut("the browser connection was closed");
  }
}

module.exports = { Cdp, getJson, parsePorts };
