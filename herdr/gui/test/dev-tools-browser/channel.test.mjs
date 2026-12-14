// dev-tools-browser helper: the channel (both transports on one port, auth, WebSocket refusals,
// size caps, replacing a view's down connection), against a real socket on 127.0.0.1.
import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { createRequire } from "node:module";
import { Client, clientFrame, openView } from "./lib/client.mjs";

const require = createRequire(import.meta.url);
const { createChannel } = require("../../mods/dev-tools-browser/helper/channel.cjs");

const TOKEN = "t0ken-for-tests";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function harness(opts = {}) {
  const got = [], authed = [], closed = [];
  const ch = createChannel({
    token: TOKEN,
    onAuth: (c) => authed.push(c),
    onMessage: (c, m) => got.push({ view: c.view, role: c.role, m }),
    onClose: (c) => closed.push(c),
    health: () => ({ ok: true, build: "b1" }),
    ...opts,
  });
  const port = await ch.listen(0);
  return { ch, port, got, authed, closed, close: () => ch.close() };
}

async function until(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error("condition not met"); await sleep(5); }
}

// A raw HTTP request; resolves the status code.
function rawRequest(port, head) {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port }, () => s.write(head));
    let text = "";
    s.on("data", (d) => { text += d; });
    s.on("close", () => resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(text)?.[1] ?? 0)));
    s.on("error", () => resolve(0));
  });
}
const wsHead = (port, extra = [], { host = `127.0.0.1:${port}`, path = "/" } = {}) => [
  `GET ${path} HTTP/1.1`, `Host: ${host}`, "Upgrade: websocket", "Connection: Upgrade",
  "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version: 13", ...extra, "", "",
].join("\r\n");

for (const transport of ["tcp", "ws"]) {
  test(`${transport}: auth, then up messages reach the helper and down messages reach the panel`, async () => {
    const h = await harness();
    const v = await openView(h.port, TOKEN, "view-1", transport);
    await until(() => h.authed.length === 2);
    v.up.send({ t: "hello", view: "view-1", key: "k" });
    await until(() => h.got.length === 1);
    assert.deepEqual(h.got[0], { view: "view-1", role: "up", m: { t: "hello", view: "view-1", key: "k" } });
    const down = h.ch.downs.get("view-1");
    down.send({ t: "state", status: "live", text: "ünïcödé ✓" });
    const m = await v.down.waitFor((x) => x.t === "state");
    assert.equal(m.text, "ünïcödé ✓");
    v.down.send({ t: "nav", action: "go" }); // down is helper -> panel only
    await sleep(50);
    assert.equal(h.got.length, 1);
    v.close();
    await until(() => h.closed.length === 2);
    await h.close();
  });

  test(`${transport}: a wrong token, or a first message that isn't auth, closes at once`, async () => {
    const h = await harness();
    const a = await Client.connect(h.port, transport);
    a.auth("wrong", "up", "v");
    assert.equal(await a.waitClosed(), true);
    const b = await Client.connect(h.port, transport);
    b.send({ t: "hello", view: "v" });
    assert.equal(await b.waitClosed(), true);
    const c = await Client.connect(h.port, transport);
    c.auth(TOKEN, "sideways", "v");
    assert.equal(await c.waitClosed(), true);
    assert.equal(h.authed.length, 0);
    assert.equal(h.ch.counts.badAuth, 3);
    await h.close();
  });

  test(`${transport}: role health is answered and closed`, async () => {
    const h = await harness();
    const c = await Client.connect(h.port, transport);
    c.send({ t: "auth", token: TOKEN, role: "health" });
    const m = await c.waitFor((x) => x.t === "health");
    assert.equal(m.ok, true);
    assert.equal(m.build, "b1");
    assert.equal(await c.waitClosed(), true);
    assert.equal(h.authed.length, 0);
    await h.close();
  });

  test(`${transport}: a new down for a view replaces the old one`, async () => {
    const h = await harness();
    const first = await Client.connect(h.port, transport);
    first.auth(TOKEN, "down", "v");
    await until(() => h.authed.length === 1);
    const second = await Client.connect(h.port, transport);
    second.auth(TOKEN, "down", "v");
    await until(() => h.authed.length === 2);
    assert.equal(await first.waitClosed(), true);
    if (transport === "ws") assert.equal(first.closeCode, 4000);
    assert.equal(h.ch.downs.get("v"), h.authed[1]);
    h.ch.downs.get("v").send({ t: "beat" });
    await second.waitFor((x) => x.t === "beat");
    second.close();
    await h.close();
  });

  test(`${transport}: a message over the size cap closes the connection`, async () => {
    const h = await harness({ maxMessage: 1024 });
    const c = await Client.connect(h.port, transport);
    c.auth(TOKEN, "up", "v");
    await until(() => h.authed.length === 1);
    c.send({ t: "insert", text: "x".repeat(2000) });
    assert.equal(await c.waitClosed(), true);
    if (transport === "ws") assert.equal(c.closeCode, 1009);
    assert.equal(h.ch.counts.tooLarge, 1);
    await h.close();
  });
}

test("tcp: two lines in one write, a line split mid-character, CRLF, blank lines", async () => {
  const h = await harness();
  const c = await Client.connect(h.port, "tcp");
  const auth = Buffer.from(`${JSON.stringify({ t: "auth", token: TOKEN, role: "up", view: "v" })}\n`);
  const two = Buffer.from(`{"t":"a","s":"é"}\n\r\n{"t":"b"}\r\n`, "utf8");
  const split = Buffer.from(`{"t":"c","s":"✓€"}\n`, "utf8");
  const cut = split.indexOf(Buffer.from("€")) + 1; // inside the 3-byte €
  c.raw(Buffer.concat([auth, two, split.subarray(0, cut)]));
  await sleep(30);
  c.raw(split.subarray(cut));
  await until(() => h.got.length === 3);
  assert.deepEqual(h.got.map((g) => g.m), [{ t: "a", s: "é" }, { t: "b" }, { t: "c", s: "✓€" }]);
  c.send("not json");
  c.send({ t: "d" });
  await until(() => h.got.length === 4);
  assert.equal(h.ch.counts.badJson, 1, "bad JSON after auth is skipped, not fatal");
  c.close();
  await h.close();
});

test("tcp: the first bytes may arrive one at a time", async () => {
  const h = await harness();
  const c = await Client.connect(h.port, "tcp");
  const line = Buffer.from(`${JSON.stringify({ t: "auth", token: TOKEN, role: "up", view: "v" })}\n{"t":"x"}\n`);
  for (const b of line) { c.raw(Buffer.from([b])); if (b === 0x7b) await sleep(2); }
  await until(() => h.got.length === 1);
  c.close();
  await h.close();
});

test("tcp: a connection that never authenticates is closed after authMs", async () => {
  const h = await harness({ authMs: 100 });
  const c = await Client.connect(h.port, "tcp");
  assert.equal(await c.waitClosed(1000), true);
  await h.close();
});

test("ws: refuses a wrong Host, any Origin, a cross-site fetch and other paths", async () => {
  const h = await harness();
  assert.equal(await rawRequest(h.port, wsHead(h.port, [], { host: `localhost:${h.port}` })), 403);
  assert.equal(await rawRequest(h.port, wsHead(h.port, [], { host: "127.0.0.1:1" })), 403);
  assert.equal(await rawRequest(h.port, wsHead(h.port, ["Origin: http://evil.example"])), 403);
  assert.equal(await rawRequest(h.port, wsHead(h.port, ["Origin: null"])), 403);
  assert.equal(await rawRequest(h.port, wsHead(h.port, ["Sec-Fetch-Site: cross-site"])), 403);
  assert.equal(await rawRequest(h.port, wsHead(h.port, ["Sec-Fetch-Site: same-origin"])), 403);
  assert.equal(await rawRequest(h.port, wsHead(h.port, [], { path: "/json" })), 404);
  assert.equal(await rawRequest(h.port, `GET / HTTP/1.1\r\nHost: 127.0.0.1:${h.port}\r\n\r\n`), 400);
  assert.equal(h.ch.counts.refused, 8);
  const ok = await Client.connect(h.port, "ws", { headers: { "Sec-Fetch-Site": "none" } });
  ok.close();
  await h.close();
});

test("ws: ping is answered with pong; a fragmented text message is put together", async () => {
  const h = await harness();
  const c = await Client.connect(h.port, "ws");
  c.auth(TOKEN, "up", "v");
  c.raw(clientFrame(0x9, Buffer.from("hi")));
  await until(() => c.frames.some((f) => f.opcode === 0xa));
  assert.equal(c.frames.find((f) => f.opcode === 0xa).payload.toString(), "hi");
  const text = Buffer.from(JSON.stringify({ t: "insert", text: "fragmented ✓" }));
  c.raw(clientFrame(0x1, text.subarray(0, 10), { fin: false }));
  c.raw(clientFrame(0x9, Buffer.from("mid"))); // control frames may come between fragments
  c.raw(clientFrame(0x0, text.subarray(10, 21), { fin: false }));
  c.raw(clientFrame(0x0, text.subarray(21)));
  await until(() => h.got.length === 1);
  assert.equal(h.got[0].m.text, "fragmented ✓");
  c.close();
  await h.close();
});

test("ws: unmasked frames, bad UTF-8 and reserved bits are protocol errors", async () => {
  const h = await harness();
  const a = await Client.connect(h.port, "ws");
  a.raw(clientFrame(0x1, Buffer.from("{}"), { mask: false }));
  assert.equal(await a.waitClosed(), true);
  assert.equal(a.closeCode, 1002);
  const b = await Client.connect(h.port, "ws");
  b.auth(TOKEN, "up", "v");
  b.raw(clientFrame(0x1, Buffer.from([0x7b, 0xff, 0x7d])));
  assert.equal(await b.waitClosed(), true);
  assert.equal(b.closeCode, 1007);
  const c = await Client.connect(h.port, "ws");
  c.raw(clientFrame(0x1, Buffer.from("{}"), { rsv: 4 }));
  assert.equal(await c.waitClosed(), true);
  assert.equal(c.closeCode, 1002);
  await h.close();
});

test("ws: big messages to the panel use the 64-bit length form", async () => {
  const h = await harness();
  const v = await openView(h.port, TOKEN, "v", "ws");
  await until(() => h.authed.length === 2);
  const big = "y".repeat(200 * 1024);
  h.ch.downs.get("v").send({ t: "copied", text: big });
  const m = await v.down.waitFor((x) => x.t === "copied");
  assert.equal(m.text.length, big.length);
  v.close();
  await h.close();
});
