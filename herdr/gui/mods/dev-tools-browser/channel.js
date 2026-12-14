// dev-tools-browser: the panel's side of the channel to the browser helper (helper/host.cjs).
// Plain: the sockets (Herdr's `net` and `websocket` modules), the helper's start and the tasks
// are passed in, so node tests drive it with fakes.
//
// One port on 127.0.0.1 serves both transports: JSON lines over raw TCP ("tcp", `\n` after each
// message) or WebSocket text frames on ws://127.0.0.1:<port>/ ("ws"). Each view opens two
// connections, so a pending read never delays a write: `down` (helper -> panel only) and `up`
// (panel -> helper only). The first message on each is {t: "auth", token, role, view}. Then `up`
// says hello (again after every reconnect) and carries the panel's messages, one write at a
// time: what comes meanwhile waits in the outbox, where a pointer move replaces an unsent move
// and wheel steps add up. A refused or dropped connection starts (or finds) the helper again
// once (start.cjs) and reconnects; a second failure leaves the channel "down" until retryNow()
// or a later automatic try.

export const MAX_LINE = 4 * 1024 * 1024;
// Herdr's net sockets refuse a write over 1 MiB: longer lines go in pieces of at most this many
// UTF-16 units (3 bytes each at most in UTF-8).
export const WRITE_UNITS = 256 * 1024;
const READ_BYTES = 1 << 20;
const CONNECT_MS = 5000;

const errText = (e) => String(e?.message ?? e);

function quiet(fn) {
  try {
    const r = fn();
    if (r && typeof r.catch === "function") r.catch(() => {});
  } catch { /* already gone */ }
}

// ------------------------------------------------------------ bytes and lines

// UTF-8 bytes as a string (invalid sequences become U+FFFD). Herdr's mod runtime has no
// TextDecoder.
export function utf8Decode(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const units = [];
  let out = "";
  for (let i = 0; i < b.length;) {
    const c = b[i];
    let cp = 0xfffd, n = 1;
    if (c < 0x80) cp = c;
    else if (c >= 0xc2 && c < 0xe0 && i + 1 < b.length && (b[i + 1] & 0xc0) === 0x80) { cp = ((c & 0x1f) << 6) | (b[i + 1] & 0x3f); n = 2; }
    else if (c >= 0xe0 && c < 0xf0 && i + 2 < b.length && (b[i + 1] & 0xc0) === 0x80 && (b[i + 2] & 0xc0) === 0x80) {
      const v = ((c & 0x0f) << 12) | ((b[i + 1] & 0x3f) << 6) | (b[i + 2] & 0x3f);
      if (v >= 0x800 && (v < 0xd800 || v > 0xdfff)) { cp = v; n = 3; }
    } else if (c >= 0xf0 && c < 0xf5 && i + 3 < b.length && (b[i + 1] & 0xc0) === 0x80 && (b[i + 2] & 0xc0) === 0x80 && (b[i + 3] & 0xc0) === 0x80) {
      const v = ((c & 0x07) << 18) | ((b[i + 1] & 0x3f) << 12) | ((b[i + 2] & 0x3f) << 6) | (b[i + 3] & 0x3f);
      if (v >= 0x10000 && v <= 0x10ffff) { cp = v; n = 4; }
    }
    if (cp > 0xffff) { cp -= 0x10000; units.push(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff)); }
    else units.push(cp);
    i += n;
    if (units.length >= 8192) { out += String.fromCharCode(...units); units.length = 0; }
  }
  return out + String.fromCharCode(...units);
}

// Raw bytes in, whole lines out. A newline byte never occurs inside a UTF-8 character, so bytes
// are split first and each line decoded whole; the rest waits for the next read.
export class LineDecoder {
  constructor(max = MAX_LINE) {
    this.max = max;
    this.parts = [];
    this.size = 0;
  }

  push(chunk) {
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    const lines = [];
    let start = 0;
    for (let i = bytes.indexOf(10); i >= 0; i = bytes.indexOf(10, start)) {
      const piece = bytes.subarray(start, i);
      if (this.size + piece.length > this.max) throw new Error("a message from the browser helper is too long");
      let line = piece;
      if (this.parts.length) {
        line = new Uint8Array(this.size + piece.length);
        let at = 0;
        for (const p of this.parts) { line.set(p, at); at += p.length; }
        line.set(piece, at);
        this.parts = [];
        this.size = 0;
      }
      lines.push(utf8Decode(line));
      start = i + 1;
    }
    if (start < bytes.length) {
      const rest = bytes.slice(start);
      this.parts.push(rest);
      this.size += rest.length;
      if (this.size > this.max) throw new Error("a message from the browser helper is too long");
    }
    return lines;
  }
}

// One message, or null for a line that isn't one (skipped).
export function parseMessage(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  try {
    const msg = JSON.parse(text);
    return msg && typeof msg === "object" && !Array.isArray(msg) && typeof msg.t === "string" ? msg : null;
  } catch {
    return null;
  }
}

// A line in pieces Herdr's net socket takes (never splitting a surrogate pair).
export function writePieces(line, units = WRITE_UNITS) {
  if (line.length <= units) return [line];
  const out = [];
  for (let i = 0; i < line.length;) {
    let end = Math.min(line.length, i + units);
    const last = line.charCodeAt(end - 1);
    if (end < line.length && last >= 0xd800 && last <= 0xdbff) end--;
    out.push(line.slice(i, end));
    i = end;
  }
  return out;
}

// A socket as messages, over each transport: { send(msg), recv() -> msg | null at the end, close() }.
export function tcpMessages(sock, { max = MAX_LINE } = {}) {
  const lines = new LineDecoder(max);
  const ready = [];
  return {
    async send(msg) {
      for (const piece of writePieces(`${JSON.stringify(msg)}\n`)) await sock.write(piece);
    },
    async recv() {
      for (;;) {
        while (ready.length) {
          const msg = parseMessage(ready.shift());
          if (msg) return msg;
        }
        const bytes = await sock.read(READ_BYTES);
        if (bytes === null || bytes === undefined) return null;
        ready.push(...lines.push(bytes));
      }
    },
    close() { quiet(() => sock.close()); },
  };
}

export function wsMessages(sock) {
  return {
    async send(msg) { await sock.write(JSON.stringify(msg)); },
    async recv() {
      for (;;) {
        const data = await sock.read();
        if (data === null || data === undefined) return null;
        const msg = parseMessage(typeof data === "string" ? data : utf8Decode(data));
        if (msg) return msg;
      }
    },
    close() { quiet(() => sock.close()); },
  };
}

// ------------------------------------------------------------ the outbox

// Messages where only the newest unsent one matters ("alive": the panel still runs).
const LATEST = new Set(["size", "visible", "holding", "alive"]);
const sameMods = (a, b) => (a?.mods ?? 0) === (b?.mods ?? 0);

// An input event added to a list of unsent ones: a move replaces an unsent move (same buttons)
// right before it; a wheel step adds to the one right before it; anything else keeps its order.
export function mergeEvent(events, ev) {
  const last = events[events.length - 1];
  if (ev.k === "move" && last?.k === "move" && last.buttons === ev.buttons) events[events.length - 1] = ev;
  else if (ev.k === "wheel" && last?.k === "wheel" && sameMods(last, ev)) events[events.length - 1] = { ...ev, dx: last.dx + ev.dx, dy: last.dy + ev.dy };
  else events.push(ev);
  return events;
}

export class Outbox {
  constructor() { this.items = []; }
  get length() { return this.items.length; }
  clear() { this.items = []; }
  push(msg) {
    if (LATEST.has(msg.t)) {
      const i = this.items.findIndex((m) => m.t === msg.t);
      if (i >= 0) { this.items[i] = msg; return; }
    }
    this.items.push(msg);
  }
  pushEvent(ev) {
    const last = this.items[this.items.length - 1];
    if (last?.t === "input") mergeEvent(last.events, ev);
    else this.items.push({ t: "input", events: [ev] });
  }
  shift() { return this.items.shift() ?? null; }
}

// ------------------------------------------------------------ the channel

// The waits between automatic tries while the channel is down (the last one repeats).
export const RETRY_MS = [5000, 10000, 20000, 30000];

function connection(down, up) {
  // One waiter per read or write in flight, dropped when it settles. Not a race against one
  // promise that settles at the close: QuickJS keeps a reaction per then() on a pending promise,
  // so that kept every message until the close (Herdr grew ~17 MB a minute while scrolling).
  const waiters = new Set();
  return {
    down, up, helloDue: false, isClosed: false,
    // p's value, or null once the connection is closed (p may then never settle).
    race(p) {
      if (this.isClosed) { p.catch(() => {}); return Promise.resolve(null); }
      return new Promise((resolve, reject) => {
        const closed = () => resolve(null);
        waiters.add(closed);
        p.then((v) => { waiters.delete(closed); resolve(v); }, (e) => { waiters.delete(closed); reject(e); });
      });
    },
    close() {
      if (this.isClosed) return;
      this.isClosed = true;
      down.close();
      up.close();
      for (const closed of [...waiters]) closed();
      waiters.clear();
    },
  };
}

export class Channel {
  // view: this copy's id. transport: "tcp" | "ws". connectTcp(host, port) / connectWs(url): Herdr's
  // sockets. getInfo({ fresh }) -> { port, token }: fresh runs start.cjs (starts or finds the
  // helper); throws with a message for people when it can't. spawn(body(cx)): a task. sleep(ms,
  // cx). hello(): the hello message, fresh. onMessage(msg, cx) / onChange(cx): true when the
  // panel must redraw; the channel then calls cx.notify(). alive(cx): false once the copy that
  // owns cx was reloaded or closed; the channel then closes itself.
  constructor({ view, transport = "tcp", connectTcp, connectWs, getInfo, spawn, sleep, hello, onMessage = () => false, onChange = () => false, alive = () => true, now = () => Date.now(), log = () => {} }) {
    Object.assign(this, { view, transport, connectTcp, connectWs, getInfo, spawn, sleep, hello, onMessage, onChange, alive, now, log });
    this.status = "idle"; // idle | connecting | open | retrying | down | closed
    this.error = "";
    this.conn = null;
    this.outbox = new Outbox();
    this.seq = 0;
    this.unacked = new Map(); // input seq -> when it was sent
    this.lastHeard = 0;       // when the helper last sent anything
    this.downs = 0;
    this.closed = true;
    this.wake = null;
    this.retryWake = null;
    this.onClose = null;
  }

  open() {
    if (!this.closed) return;
    this.closed = false;
    this.spawn((cx) => this.connectLoop(cx));
    this.spawn((cx) => this.writeLoop(cx));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    const conn = this.conn;
    this.conn = null;
    conn?.close();
    this.status = "closed";
    this.kick();
    this.retryNow();
    quiet(() => this.onClose?.(this));
  }

  get isOpen() { return Boolean(this.conn) && !this.closed; }

  // A message for the helper; dropped (false) while not connected: hello carries what matters then.
  send(msg) {
    if (!this.isOpen) return false;
    this.outbox.push(msg);
    this.kick();
    return true;
  }

  sendEvent(ev) {
    if (!this.isOpen) return false;
    this.outbox.pushEvent(ev);
    this.kick();
    return true;
  }

  // Try again now (the Reconnect button), skipping the wait.
  retryNow() {
    const w = this.retryWake;
    this.retryWake = null;
    w?.();
  }

  // When the oldest unanswered input was sent, or null.
  oldestUnacked() {
    let t = null;
    for (const at of this.unacked.values()) if (t === null || at < t) t = at;
    return t;
  }

  // The helper answered input `seq` (and so everything before it).
  acked(seq) {
    for (const s of [...this.unacked.keys()]) if (s <= seq) this.unacked.delete(s);
  }

  // Input the page holds on purpose (a dialog or the select list is open) isn't late.
  touchUnacked() {
    const at = this.now();
    for (const s of this.unacked.keys()) this.unacked.set(s, at);
  }

  // Forget the clocks (on show: a hidden view hears a beat only every 5 s).
  resetClocks() {
    this.lastHeard = this.now();
    this.touchUnacked();
  }

  // ---------------------------------------------------------- inside

  kick() {
    const w = this.wake;
    this.wake = null;
    w?.();
  }

  // Redraws; false (and the channel closed) once the copy is gone.
  notify(cx) {
    try {
      cx.notify();
      return true;
    } catch (e) {
      if (this.alive(cx)) { this.log(`channel: redraw failed: ${errText(e)}`); return true; }
      this.log("channel: closing (the panel was reloaded or closed)");
      this.close();
      return false;
    }
  }

  setStatus(status, cx) {
    if (this.status === status) return true;
    this.status = status;
    let redraw = true;
    try { redraw = this.onChange(cx) !== false; } catch (e) { this.log(`channel: ${errText(e)}`); }
    return redraw ? this.notify(cx) : true;
  }

  async timed(promise, ms, cx, what) {
    let done = false, late = false;
    const guarded = Promise.resolve(promise).then((v) => { done = true; if (late) quiet(() => v?.close?.()); return v; });
    const timer = this.sleep(ms, cx).then(() => { if (!done) { late = true; throw new Error(`${what} timed out`); } });
    return Promise.race([guarded, timer]);
  }

  async dial(info, cx) {
    if (this.transport === "ws") return wsMessages(await this.timed(this.connectWs(`ws://127.0.0.1:${info.port}/`), CONNECT_MS, cx, "connecting"));
    return tcpMessages(await this.timed(this.connectTcp("127.0.0.1", info.port), CONNECT_MS, cx, "connecting"));
  }

  async connectPair(info, cx) {
    const auth = (role) => ({ t: "auth", token: info.token, role, view: this.view });
    const down = await this.dial(info, cx);
    let up = null;
    try {
      await down.send(auth("down"));
      up = await this.dial(info, cx);
      await up.send(auth("up"));
    } catch (e) {
      down.close();
      up?.close();
      throw e;
    }
    return connection(down, up);
  }

  async connectLoop(cx) {
    // A task runs at once up to its first await: never redraw from inside a render.
    await this.sleep(0, cx);
    let fails = 0;
    while (!this.closed) {
      if (!this.setStatus(fails ? "retrying" : "connecting", cx)) return;
      let conn;
      try {
        const info = await this.getInfo({ fresh: fails > 0 });
        if (this.closed) return;
        if (!info?.port || !info?.token) throw new Error("The browser helper didn't say how to reach it.");
        conn = await this.connectPair(info, cx);
      } catch (e) {
        if (this.closed) return;
        this.error = errText(e);
        this.log(`channel: ${fails ? "retry" : "connect"} failed: ${this.error}`);
        if (++fails < 2) continue;
        if (!this.setStatus("down", cx)) return;
        await this.waitRetry(cx);
        continue;
      }
      if (this.closed) { conn.close(); return; }
      fails = 1; // a drop from here on starts or finds the helper again first
      this.downs = 0;
      this.error = "";
      this.outbox.clear();
      this.unacked.clear();
      this.lastHeard = this.now();
      conn.helloDue = true;
      this.conn = conn;
      this.kick();
      if (!this.setStatus("open", cx)) return;
      await this.readLoop(conn, cx);
      if (this.conn === conn) this.conn = null;
      conn.close();
      if (!this.closed) this.log(`channel: dropped${this.error ? ` (${this.error})` : ""}`);
    }
  }

  async waitRetry(cx) {
    const ms = RETRY_MS[Math.min(this.downs, RETRY_MS.length - 1)];
    this.downs++;
    await Promise.race([this.sleep(ms, cx), new Promise((r) => { this.retryWake = r; })]);
    this.retryWake = null;
  }

  async readLoop(conn, cx) {
    try {
      for (;;) {
        const msg = await conn.race(conn.down.recv());
        if (msg === null || this.conn !== conn) return;
        if (!this.alive(cx)) { this.log("channel: closing (the panel was reloaded or closed)"); this.close(); return; }
        this.lastHeard = this.now();
        if (msg.t === "ack") { this.acked(Number(msg.seq)); continue; }
        if (msg.t === "beat") continue;
        let redraw = false;
        try { redraw = this.onMessage(msg, cx); } catch (e) { this.log(`channel: handling ${msg.t} failed: ${errText(e)}`); }
        if (redraw && !this.notify(cx)) return;
      }
    } catch (e) {
      this.error = errText(e);
    }
  }

  waitWork() {
    if (this.closed || (this.conn && (this.conn.helloDue || this.outbox.length))) return Promise.resolve();
    return new Promise((r) => { this.wake = r; });
  }

  async writeLoop(_cx) {
    while (!this.closed) {
      await this.waitWork();
      const conn = this.conn;
      if (this.closed || !conn) continue;
      let msg;
      if (conn.helloDue) { conn.helloDue = false; msg = this.hello(); }
      else msg = this.outbox.shift();
      if (!msg) continue;
      if (msg.t === "input") {
        msg = { t: "input", seq: ++this.seq, events: msg.events };
        this.unacked.set(msg.seq, this.now());
      }
      try {
        await conn.race(conn.up.send(msg));
      } catch (e) {
        this.error = errText(e);
        if (this.conn === conn) this.conn = null;
        conn.close();
      }
    }
  }
}
