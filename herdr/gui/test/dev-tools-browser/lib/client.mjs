// Test clients for the dev-tools-browser helper's channel: JSON lines over TCP, and a minimal
// RFC 6455 WebSocket client written on `net` (so the tests control every header and frame).
import net from "node:net";
import crypto from "node:crypto";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A client frame: FIN, the opcode, masked as RFC 6455 requires of clients.
export function clientFrame(opcode, payload = Buffer.alloc(0), { fin = true, mask = true, rsv = 0 } = {}) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const len = data.length;
  const head = len < 126 ? Buffer.alloc(2) : len < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  head[0] = (fin ? 0x80 : 0) | (rsv << 4) | opcode;
  if (len < 126) head[1] = len;
  else if (len < 65536) { head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  if (!mask) return Buffer.concat([head, data]);
  head[1] |= 0x80;
  const key = crypto.randomBytes(4);
  const body = Buffer.alloc(len);
  for (let i = 0; i < len; i++) body[i] = data[i] ^ key[i & 3];
  return Buffer.concat([head, key, body]);
}

export class Client {
  constructor(sock, transport) {
    this.sock = sock;
    this.transport = transport;
    this.messages = [];
    this.frames = [];          // ws control frames seen: {opcode, payload}
    this.closed = false;
    this.closeCode = null;
    this.waiters = new Set();
    this.buf = Buffer.alloc(0);
    sock.on("close", () => { this.closed = true; this.wake(); });
    sock.on("error", () => {});
  }

  static async connect(port, transport = "tcp", { headers = {} } = {}) {
    const sock = net.connect({ host: "127.0.0.1", port });
    await new Promise((resolve, reject) => { sock.once("connect", resolve); sock.once("error", reject); });
    sock.setNoDelay(true);
    if (transport === "tcp") {
      const c = new Client(sock, "tcp");
      sock.on("data", (d) => c.onTcp(d));
      return c;
    }
    const key = crypto.randomBytes(16).toString("base64");
    const lines = [
      "GET / HTTP/1.1", `Host: 127.0.0.1:${port}`, "Upgrade: websocket", "Connection: Upgrade",
      `Sec-WebSocket-Key: ${key}`, "Sec-WebSocket-Version: 13",
      ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
    ];
    sock.write(`${lines.join("\r\n")}\r\n\r\n`);
    const head = await new Promise((resolve, reject) => {
      let buf = Buffer.alloc(0);
      const onData = (d) => {
        buf = Buffer.concat([buf, d]);
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        sock.off("data", onData);
        resolve({ text: buf.subarray(0, end).toString("latin1"), rest: buf.subarray(end + 4) });
      };
      sock.on("data", onData);
      sock.once("close", () => reject(new Error("closed during the handshake")));
    });
    const status = Number(/^HTTP\/1\.1 (\d+)/.exec(head.text)?.[1]);
    if (status !== 101) { sock.destroy(); const e = new Error(`handshake refused: ${status}`); e.status = status; throw e; }
    const accept = /sec-websocket-accept:\s*(\S+)/i.exec(head.text)?.[1];
    const want = crypto.createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    if (accept !== want) throw new Error("bad Sec-WebSocket-Accept");
    const c = new Client(sock, "ws");
    sock.on("data", (d) => c.onWs(d));
    if (head.rest.length) c.onWs(head.rest);
    return c;
  }

  wake() { for (const w of [...this.waiters]) w(); }

  push(text) {
    try { this.messages.push(JSON.parse(text)); } catch { this.messages.push({ t: "__bad", text }); }
    this.wake();
  }

  onTcp(d) {
    this.buf = Buffer.concat([this.buf, d]);
    let nl;
    while ((nl = this.buf.indexOf(10)) >= 0) {
      const line = this.buf.subarray(0, nl).toString("utf8");
      this.buf = this.buf.subarray(nl + 1);
      if (line.trim()) this.push(line);
    }
  }

  onWs(d) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      const opcode = b[0] & 0x0f;
      let len = b[1] & 0x7f, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      if (b.length < off + len) return;
      const payload = b.subarray(off, off + len);
      this.buf = b.subarray(off + len);
      if (opcode === 1) this.push(payload.toString("utf8"));
      else {
        this.frames.push({ opcode, payload: Buffer.from(payload) });
        if (opcode === 8) this.closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        this.wake();
      }
    }
  }

  send(obj) {
    const text = typeof obj === "string" ? obj : JSON.stringify(obj);
    if (this.transport === "tcp") this.sock.write(`${text}\n`);
    else this.sock.write(clientFrame(1, Buffer.from(text, "utf8")));
  }

  raw(buf) { this.sock.write(buf); }

  auth(token, role, view) { this.send({ t: "auth", token, role, view }); }

  // The first message at index >= from that matches, waiting up to ms.
  async waitFor(pred, ms = 5000, from = 0) {
    const end = Date.now() + ms;
    let i = from;
    for (;;) {
      for (; i < this.messages.length; i++) if (pred(this.messages[i])) return this.messages[i];
      if (this.closed) throw new Error("the connection closed");
      const left = end - Date.now();
      if (left <= 0) throw new Error(`timed out after ${ms} ms`);
      await new Promise((resolve) => {
        const w = () => { clearTimeout(t); this.waiters.delete(w); resolve(); };
        const t = setTimeout(w, left);
        this.waiters.add(w);
      });
    }
  }

  async waitClosed(ms = 3000) {
    const end = Date.now() + ms;
    while (!this.closed && Date.now() < end) await sleep(10);
    return this.closed;
  }

  close() { try { this.sock.destroy(); } catch { /* closed */ } }
}

// One panel view's two connections: down (helper -> panel) and up (panel -> helper).
export async function openView(port, token, view, transport = "tcp") {
  const down = await Client.connect(port, transport);
  down.auth(token, "down", view);
  const up = await Client.connect(port, transport);
  up.auth(token, "up", view);
  return { down, up, close() { down.close(); up.close(); } };
}
