// Tests of the browser panel's channel to the helper, with fake sockets: auth first on both
// connections, hello (again after a reconnect), one start.cjs rerun on a drop, line framing,
// merging, acks, and both transports.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Channel, LineDecoder, Outbox, mergeEvent, parseMessage, utf8Decode, writePieces, tcpMessages, WRITE_UNITS,
} from "../../mods/dev-tools-browser/channel.js";

const enc = new TextEncoder();

class FakeSock {
  constructor(kind, where) {
    Object.assign(this, { kind, where, written: [], queue: [], waiter: null, closed: false, gate: null });
  }
  async write(s) {
    if (this.closed) throw new Error("closed");
    if (this.gate) await this.gate;
    this.written.push(s);
  }
  read() {
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    if (this.closed) return Promise.resolve(null);
    return new Promise((r) => { this.waiter = r; });
  }
  push(text) {
    const data = this.kind === "ws" ? text : enc.encode(text);
    if (this.waiter) { const w = this.waiter; this.waiter = null; w(data); } else this.queue.push(data);
  }
  end() {
    this.closed = true;
    if (this.waiter) { const w = this.waiter; this.waiter = null; w(null); }
  }
  close() { this.end(); }
  messages() {
    if (this.kind === "ws") return this.written.map((s) => JSON.parse(s));
    return this.written.join("").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what = "condition", ms = 2000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(2);
  }
}

function harness({ transport = "tcp", refuse = 0, alive = () => true } = {}) {
  const h = { socks: [], fresh: [], messages: [], notifies: 0, changes: [], urls: [], refuse };
  const cx = { notify() { h.notifies++; if (h.notifyThrows) throw new Error("stale context"); } };
  const connect = (kind) => async (where) => {
    if (h.refuse > 0) { h.refuse--; throw new Error("ECONNREFUSED"); }
    const s = new FakeSock(kind, where);
    h.socks.push(s);
    return s;
  };
  h.channel = new Channel({
    view: "v-1", transport,
    connectTcp: (host, port) => connect("tcp")(`${host}:${port}`),
    connectWs: (url) => { h.urls.push(url); return connect("ws")(url); },
    getInfo: async ({ fresh }) => { h.fresh.push(fresh); return { port: 9310, token: "secret" }; },
    spawn: (body) => { Promise.resolve(body(cx)).catch((e) => { h.error = e; }); },
    sleep: (ms) => sleep(Math.min(ms, 5)),
    hello: () => ({ t: "hello", view: "v-1", key: "shop-abc", port: 9333, name: "shop", size: { w: 800, h: 600 }, visible: true, active: true }),
    onMessage: (msg) => { h.messages.push(msg); return msg.t === "state"; },
    onChange: () => { h.changes.push(h.channel.status); return true; },
    alive,
  });
  h.down = () => h.socks[h.socks.length - 2];
  h.up = () => h.socks[h.socks.length - 1];
  return h;
}

async function opened(h, pairs = 1) {
  h.channel.open();
  await until(() => h.socks.length === pairs * 2 && h.up().messages().length >= 2 && h.channel.isOpen, "an open channel");
}

test("Channel: auth is the first message on both connections, then hello on up", async () => {
  const h = harness();
  await opened(h);
  assert.deepEqual(h.down().messages(), [{ t: "auth", token: "secret", role: "down", view: "v-1" }]);
  const up = h.up().messages();
  assert.deepEqual(up[0], { t: "auth", token: "secret", role: "up", view: "v-1" });
  assert.equal(up[1].t, "hello");
  assert.equal(h.down().where, "127.0.0.1:9310");
  assert.deepEqual(h.fresh, [false]);
  assert.deepEqual(h.changes, ["connecting", "open"]);
  h.channel.close();
});

test("Channel: input gets a seq at send time; moves merge and wheel steps add while a write is pending", async () => {
  const h = harness();
  await opened(h);
  let release;
  h.up().gate = new Promise((r) => { release = r; });
  h.channel.sendEvent({ k: "down", x: 1, y: 1, button: "left", clicks: 1, mods: 0 });
  await sleep(5); // that one is being written, held at the gate
  h.channel.sendEvent({ k: "move", x: 2, y: 2, buttons: 1, mods: 0 });
  h.channel.sendEvent({ k: "move", x: 3, y: 3, buttons: 1, mods: 0 });
  h.channel.sendEvent({ k: "wheel", x: 3, y: 3, dx: 0, dy: 10, mods: 0 });
  h.channel.sendEvent({ k: "wheel", x: 3, y: 3, dx: 0, dy: 15, mods: 0 });
  h.up().gate = null;
  release();
  await until(() => h.up().messages().length === 4, "two inputs");
  const [, , first, second] = h.up().messages();
  assert.deepEqual(first, { t: "input", seq: 1, events: [{ k: "down", x: 1, y: 1, button: "left", clicks: 1, mods: 0 }] });
  assert.deepEqual(second, { t: "input", seq: 2, events: [{ k: "move", x: 3, y: 3, buttons: 1, mods: 0 }, { k: "wheel", x: 3, y: 3, dx: 0, dy: 25, mods: 0 }] });
  h.channel.close();
});

test("Channel: an ack answers its input and everything before it", async () => {
  const h = harness();
  await opened(h);
  h.channel.sendEvent({ k: "key", key: "a", char: "a", mods: 0, held: false });
  await until(() => h.channel.unacked.size === 1, "one unanswered input");
  assert.notEqual(h.channel.oldestUnacked(), null);
  h.down().push(`${JSON.stringify({ t: "ack", seq: 1 })}\n`);
  await until(() => h.channel.unacked.size === 0, "the ack");
  assert.equal(h.channel.oldestUnacked(), null);
  assert.equal(h.messages.length, 0, "acks don't reach the panel");
  h.channel.close();
});

// Each read and write waits for the message or the connection's close. Racing every one against
// a single promise that settles only at the close kept each message reachable from that promise
// until then (V8 and QuickJS keep a reaction per then() on a pending promise): Herdr grew about
// 17 MB a minute while the page was scrolled or hovered.
test("Channel: a long connection keeps nothing per message read or written", async () => {
  const v8 = await import("node:v8"), vm = await import("node:vm");
  v8.setFlagsFromString("--expose-gc");
  const gc = vm.runInNewContext("gc");
  const heap = () => { gc(); gc(); return process.memoryUsage().heapUsed; };
  const turn = () => new Promise((r) => setImmediate(r));
  const h = harness();
  await opened(h);
  const traffic = async (reads, writes) => {
    for (let i = 0; i < reads; i++) h.down().push(`{"t":"ack","seq":${i}}\n`);
    for (let i = 0; i < writes; i++) { h.channel.sendEvent({ k: "key", key: "a", char: "a", mods: 0, held: false }); await turn(); }
    await until(() => h.down().queue.length === 0 && h.channel.outbox.length === 0, "all read and written", 20000);
    h.up().written.length = 0;
  };
  await traffic(2000, 200); // warm-up
  const before = heap();
  await traffic(20000, 2000);
  const grew = heap() - before;
  assert.ok(grew < 2 * 1024 * 1024, `the heap grew ${(grew / 1024 / 1024).toFixed(1)} MB over 22000 messages`);
  h.channel.close();
});

test("Channel: messages reach the panel, a redraw only when it asks; beats only count as heard", async () => {
  const h = harness();
  await opened(h);
  const before = h.notifies;
  h.channel.lastHeard = 0;
  h.down().push(`${JSON.stringify({ t: "beat" })}\n{"t":"state","status":"live"}\n{"t":"copied","text":"x"}\n`);
  await until(() => h.messages.length === 2, "two messages");
  assert.deepEqual(h.messages.map((m) => m.t), ["state", "copied"]);
  assert.equal(h.notifies - before, 1, "one redraw: for the state");
  assert.ok(h.channel.lastHeard > 0);
  h.channel.close();
});

test("Channel: lines split across reads, and lines that aren't messages are skipped", async () => {
  const h = harness();
  await opened(h);
  const s = h.down();
  s.push('{"t":"state","tit');
  s.push('le":"café"}\nnot json\n[1]\n{"no":"t"}\n{"t":"frame","seq":7}\n');
  await until(() => h.messages.length === 2, "two messages");
  assert.equal(h.messages[0].title, "café");
  assert.equal(h.messages[1].seq, 7);
  h.channel.close();
});

test("Channel: a dropped connection runs start.cjs again once and says hello again", async () => {
  const h = harness();
  await opened(h);
  h.channel.send({ t: "visible", visible: true, active: true });
  await until(() => h.up().messages().length === 3, "the visible message");
  h.down().end();
  await until(() => h.socks.length === 4 && h.up().messages().length >= 2 && h.channel.isOpen, "a new pair");
  assert.deepEqual(h.fresh, [false, true]);
  assert.deepEqual(h.up().messages().map((m) => m.t), ["auth", "hello"]);
  assert.ok(h.socks[0].closed && h.socks[1].closed, "the old pair is closed");
  assert.ok(h.changes.includes("retrying"));
  h.channel.close();
});

test("Channel: two failures leave it down; retryNow tries again at once", async () => {
  const h = harness({ refuse: 100 });
  h.channel.open();
  await until(() => h.channel.status === "down", "down");
  assert.deepEqual(h.fresh, [false, true]);
  assert.match(h.channel.error, /ECONNREFUSED/);
  h.refuse = 0;
  h.channel.retryNow();
  await until(() => h.channel.isOpen, "open after the retry");
  assert.deepEqual(h.fresh, [false, true, true]);
  h.channel.close();
});

test("Channel: send and sendEvent are dropped while not connected", () => {
  const h = harness();
  assert.equal(h.channel.send({ t: "size", w: 1, h: 1 }), false);
  assert.equal(h.channel.sendEvent({ k: "move", x: 1, y: 1, buttons: 0, mods: 0 }), false);
});

test("Channel: ws dials ws://127.0.0.1:<port>/ and sends one message per frame", async () => {
  const h = harness({ transport: "ws" });
  await opened(h);
  assert.deepEqual(h.urls, ["ws://127.0.0.1:9310/", "ws://127.0.0.1:9310/"]);
  assert.ok(!h.up().written[0].endsWith("\n"));
  assert.deepEqual(h.down().messages()[0], { t: "auth", token: "secret", role: "down", view: "v-1" });
  h.down().push('{"t":"state","status":"live"}');
  await until(() => h.messages.length === 1, "a state");
  h.channel.close();
});

test("Channel: close closes both sockets and ends the loops", async () => {
  const h = harness();
  await opened(h);
  let closedWith = null;
  h.channel.onClose = (c) => { closedWith = c; };
  h.channel.close();
  assert.ok(h.socks.every((s) => s.closed));
  assert.equal(h.channel.status, "closed");
  assert.equal(closedWith, h.channel);
  await sleep(20);
  assert.equal(h.socks.length, 2, "no reconnect after close");
});

test("Channel: a copy that was reloaded closes its channel at the next message", async () => {
  let alive = true;
  const h = harness({ alive: () => alive });
  await opened(h);
  alive = false;
  h.notifyThrows = true;
  h.down().push('{"t":"state","status":"live"}\n');
  await until(() => h.channel.status === "closed", "closed");
  assert.ok(h.socks.every((s) => s.closed));
});

test("Channel: resetClocks and touchUnacked restart the watchdog's clocks", async () => {
  const h = harness();
  await opened(h);
  h.channel.unacked.set(5, 1);
  h.channel.lastHeard = 1;
  h.channel.resetClocks();
  assert.ok(h.channel.lastHeard > 1);
  assert.ok(h.channel.oldestUnacked() > 1);
  h.channel.close();
});

test("LineDecoder: whole lines from bytes, a character split across reads kept whole", () => {
  const d = new LineDecoder();
  const bytes = enc.encode('{"t":"a","s":"\u{1F600}"}\n{"t":"b"}\n{"t":');
  const cut = bytes.indexOf(0xf0) + 2; // inside the emoji
  assert.deepEqual(d.push(bytes.subarray(0, cut)), []);
  const lines = d.push(bytes.subarray(cut));
  assert.deepEqual(lines, ['{"t":"a","s":"\u{1F600}"}', '{"t":"b"}']);
  assert.deepEqual(d.push(enc.encode('"c"}\n')), ['{"t":"c"}']);
});

test("LineDecoder: a line over the cap is refused", () => {
  const d = new LineDecoder(16);
  assert.throws(() => d.push(enc.encode("x".repeat(17))), /too long/);
  const e = new LineDecoder(16);
  assert.throws(() => e.push(enc.encode(`${"x".repeat(20)}\n`)), /too long/);
});

test("utf8Decode: matches TextDecoder, invalid bytes as U+FFFD", () => {
  const text = "a é € \u{1F600} \u{10FFFF}";
  assert.equal(utf8Decode(enc.encode(text)), text);
  assert.equal(utf8Decode(new Uint8Array([0x61, 0xff, 0x62, 0xc3])), "a�b�");
  assert.equal(utf8Decode(new Uint8Array([0xed, 0xa0, 0x80])), "���", "a lone surrogate isn't decoded");
  const big = "é".repeat(20000);
  assert.equal(utf8Decode(enc.encode(big)), big);
});

test("parseMessage: objects with a string t only", () => {
  assert.deepEqual(parseMessage('{"t":"beat"}'), { t: "beat" });
  for (const s of ["", "  ", "x", "[1]", '{"t":1}', "null", '"t"']) assert.equal(parseMessage(s), null, s);
});

test("writePieces: long lines in pieces under Herdr's 1 MiB write limit, surrogates kept whole", () => {
  assert.deepEqual(writePieces("short\n"), ["short\n"]);
  const line = `${"€".repeat(WRITE_UNITS - 1)}\u{1F600}${"x".repeat(10)}\n`;
  const pieces = writePieces(line);
  assert.equal(pieces.join(""), line);
  for (const p of pieces) {
    assert.ok(enc.encode(p).length <= 1024 * 1024);
    const last = p.charCodeAt(p.length - 1);
    assert.ok(!(last >= 0xd800 && last <= 0xdbff), "no piece ends inside a pair");
  }
});

test("tcpMessages: a long message goes out in several writes", async () => {
  const s = new FakeSock("tcp");
  const m = tcpMessages(s);
  await m.send({ t: "insert", text: "é".repeat(WRITE_UNITS * 2) });
  assert.ok(s.written.length >= 2);
  assert.equal(JSON.parse(s.written.join("")).text.length, WRITE_UNITS * 2);
});

test("Outbox: size, visible and holding keep only the newest; others keep their order", () => {
  const o = new Outbox();
  o.push({ t: "size", w: 1, h: 1 });
  o.push({ t: "nav", action: "reload" });
  o.push({ t: "size", w: 2, h: 2 });
  o.push({ t: "holding", files: ["a"] });
  o.push({ t: "holding", files: ["b"] });
  assert.deepEqual(o.items, [{ t: "size", w: 2, h: 2 }, { t: "nav", action: "reload" }, { t: "holding", files: ["b"] }]);
});

test("mergeEvent: only a move right after a move with the same buttons, and wheels with the same mods", () => {
  const ev = [];
  mergeEvent(ev, { k: "move", x: 1, y: 1, buttons: 0, mods: 0 });
  mergeEvent(ev, { k: "move", x: 2, y: 2, buttons: 1, mods: 0 });
  mergeEvent(ev, { k: "move", x: 3, y: 3, buttons: 1, mods: 0 });
  mergeEvent(ev, { k: "key", key: "a", char: "a", mods: 0, held: false });
  mergeEvent(ev, { k: "move", x: 4, y: 4, buttons: 1, mods: 0 });
  mergeEvent(ev, { k: "wheel", x: 4, y: 4, dx: 1, dy: 2, mods: 0 });
  mergeEvent(ev, { k: "wheel", x: 5, y: 5, dx: 1, dy: 2, mods: 8 });
  assert.deepEqual(ev.map((e) => `${e.k}${e.x}`), ["move1", "move3", "keyundefined", "move4", "wheel4", "wheel5"]);
});
