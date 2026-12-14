// dev-tools-browser helper: the channel to the panel. ONE listening port on 127.0.0.1 serves
// both transports, told apart by the first bytes of a connection:
//   "GET " -> WebSocket (RFC 6455: handshake, masked client frames, text frames, ping/pong,
//             close), path "/" only; Host must be 127.0.0.1:<port>; any Origin header, or a
//             Sec-Fetch-Site other than "none", gets 403 (a web page can't reach it);
//   else   -> JSON lines over raw TCP (UTF-8 JSON, one message per "\n"-terminated line).
// Every message is one JSON object with a string `t`, at most 4 MiB. The first message on every
// connection is {t:"auth", token, role: "down"|"up", view}; a wrong or missing token closes
// the connection at once. `down` carries helper -> panel only, `up` panel -> helper only (a
// pending read never delays a write); a new `down` for a view replaces the old one.
// Also role "health" (start.cjs only): answered with {t:"health", ...} and closed.
"use strict";
const net = require("net");
const crypto = require("crypto");

const MAX_MESSAGE = 4 * 1024 * 1024;
const MAX_HEAD = 16 * 1024;
const AUTH_MS = 5000;
const MAX_BACKLOG = 32 * 1024 * 1024; // bytes queued to a reader that stopped reading
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const ROLES = new Set(["down", "up", "health"]);

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

// A WebSocket frame header (server to client: never masked).
function wsHeader(opcode, length) {
  if (length < 126) return Buffer.from([0x80 | opcode, length]);
  if (length < 65536) { const b = Buffer.alloc(4); b[0] = 0x80 | opcode; b[1] = 126; b.writeUInt16BE(length, 2); return b; }
  const b = Buffer.alloc(10); b[0] = 0x80 | opcode; b[1] = 127; b.writeBigUInt64BE(BigInt(length), 2); return b;
}

let nextConnId = 0;

class Conn {
  constructor(sock, channel) {
    this.id = ++nextConnId;
    this.sock = sock;
    this.channel = channel;
    this.transport = null; // "ws" | "tcp"
    this.role = null;
    this.view = null;
    this.authed = false;
    this.closed = false;
  }

  // One message to the panel. False when it can't go (closed).
  send(msg) {
    if (this.closed || this.sock.destroyed) return false;
    if (this.sock.writableLength > MAX_BACKLOG) { this.destroy(); return false; }
    const text = JSON.stringify(msg);
    if (this.transport === "ws") {
      const payload = Buffer.from(text, "utf8");
      this.sock.write(Buffer.concat([wsHeader(0x1, payload.length), payload]));
    } else {
      this.sock.write(`${text}\n`);
    }
    return true;
  }

  // A clean close (WebSocket close frame), then the socket ends.
  close(code = 1000) {
    if (this.closed) return;
    if (this.transport === "ws" && !this.sock.destroyed) {
      const p = Buffer.alloc(2); p.writeUInt16BE(code, 0);
      try { this.sock.write(Buffer.concat([wsHeader(0x8, 2), p])); } catch { /* gone */ }
    }
    this.closed = true;
    this.sock.end();
    setTimeout(() => this.sock.destroy(), 1000).unref();
  }

  destroy() { this.closed = true; this.sock.destroy(); }
}

// opts: token, onAuth(conn), onMessage(conn, msg), onClose(conn), health() -> object,
// log(text), maxMessage, authMs.
function createChannel({ token, onAuth = () => {}, onMessage = () => {}, onClose = () => {}, health = () => ({}), log = () => {}, maxMessage = MAX_MESSAGE, authMs = AUTH_MS }) {
  const want = sha256(token);
  const conns = new Set();
  const downs = new Map(); // view -> its down Conn
  let port = 0;
  const counts = { refused: 0, badAuth: 0, tooLarge: 0, badJson: 0 };

  const server = net.createServer((sock) => {
    sock.setNoDelay(true);
    const conn = new Conn(sock, api);
    conns.add(conn);
    const authTimer = setTimeout(() => { if (!conn.authed) conn.destroy(); }, authMs);
    authTimer.unref();
    let buf = Buffer.alloc(0);
    let handler = null; // set once the transport is known

    sock.on("data", (chunk) => {
      if (conn.closed) return;
      if (handler) { handler(chunk); return; }
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      if (buf.length < 4 && !buf.includes(10)) return;
      const first = buf;
      buf = null;
      if (first.length >= 4 && first.toString("latin1", 0, 4) === "GET ") { conn.transport = "ws"; handler = wsHandshake(conn); }
      else { conn.transport = "tcp"; handler = lineReader(conn); }
      handler(first);
    });
    sock.on("error", () => { /* reported by close */ });
    sock.on("close", () => {
      clearTimeout(authTimer);
      conn.closed = true;
      conns.delete(conn);
      if (conn.role === "down" && downs.get(conn.view) === conn) downs.delete(conn.view);
      if (conn.authed && conn.role !== "health") { try { onClose(conn); } catch (e) { log(`channel: close handler failed: ${e.message}`); } }
    });
  });

  // One complete text message from a connection.
  function receive(conn, text) {
    let msg;
    try { msg = JSON.parse(text); } catch { msg = null; }
    if (!msg || typeof msg !== "object" || Array.isArray(msg) || typeof msg.t !== "string") {
      if (!conn.authed) { counts.badAuth++; conn.destroy(); } else counts.badJson++;
      return;
    }
    if (!conn.authed) {
      const given = typeof msg.token === "string" ? sha256(msg.token) : null;
      const ok = msg.t === "auth" && given && crypto.timingSafeEqual(given, want) && ROLES.has(msg.role)
        && (msg.role === "health" || (typeof msg.view === "string" && msg.view.length > 0 && msg.view.length <= 200));
      if (!ok) { counts.badAuth++; conn.destroy(); return; }
      conn.authed = true;
      conn.role = msg.role;
      conn.view = msg.role === "health" ? null : msg.view;
      if (conn.role === "health") {
        let h = {};
        try { h = health() || {}; } catch { /* still answer */ }
        conn.send({ ...h, t: "health" });
        conn.close();
        return;
      }
      if (conn.role === "down") {
        const old = downs.get(conn.view);
        downs.set(conn.view, conn);
        if (old && old !== conn) old.close(4000); // replaced by a newer connection of that view
      }
      try { onAuth(conn); } catch (e) { log(`channel: auth handler failed: ${e.message}`); }
      return;
    }
    if (conn.role !== "up") return; // down carries helper -> panel only
    try { onMessage(conn, msg); } catch (e) { log(`channel: a "${String(msg.t).slice(0, 20)}" message failed: ${e.message}`); }
  }

  // JSON lines: bytes are split at "\n" first (a newline byte never occurs inside a UTF-8
  // character), then each whole line is decoded.
  function lineReader(conn) {
    let parts = [], size = 0;
    return (chunk) => {
      let start = 0;
      for (let i = chunk.indexOf(10); i >= 0 && !conn.closed; i = chunk.indexOf(10, start)) {
        const piece = chunk.subarray(start, i);
        start = i + 1;
        if (size + piece.length > maxMessage) { counts.tooLarge++; conn.destroy(); return; }
        const line = parts.length ? Buffer.concat([...parts, piece]) : piece;
        parts = []; size = 0;
        const text = line.toString("utf8").replace(/\r$/, "");
        if (text.trim()) receive(conn, text);
      }
      if (conn.closed) return;
      const rest = chunk.subarray(start);
      if (rest.length) {
        if (size + rest.length > maxMessage) { counts.tooLarge++; conn.destroy(); return; }
        parts.push(Buffer.from(rest)); size += rest.length;
      }
    };
  }

  // The HTTP upgrade, then the frame reader.
  function wsHandshake(conn) {
    let head = Buffer.alloc(0);
    let frames = null;
    const refuse = (status, reason) => {
      counts.refused++;
      log(`channel: websocket refused (${status} ${reason})`);
      conn.sock.end(`HTTP/1.1 ${status} ${status === 403 ? "Forbidden" : status === 404 ? "Not Found" : "Bad Request"}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      conn.closed = true;
    };
    return (chunk) => {
      if (frames) { frames(chunk); return; }
      head = head.length ? Buffer.concat([head, chunk]) : chunk;
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) { if (head.length > MAX_HEAD) refuse(400, "request head too large"); return; }
      const lines = head.toString("latin1", 0, end).split("\r\n");
      const rest = head.subarray(end + 4);
      const [method, target, version] = lines[0].split(" ");
      const headers = {};
      for (const line of lines.slice(1)) {
        const at = line.indexOf(":");
        if (at > 0) headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
      }
      if (method !== "GET" || version !== "HTTP/1.1") return refuse(400, "not an HTTP/1.1 GET");
      if (headers.host !== `127.0.0.1:${port}`) return refuse(403, "wrong Host");
      if ("origin" in headers) return refuse(403, "Origin header");
      if ("sec-fetch-site" in headers && headers["sec-fetch-site"] !== "none") return refuse(403, "Sec-Fetch-Site");
      if (target !== "/") return refuse(404, "path");
      const key = headers["sec-websocket-key"] ?? "";
      const upgrade = String(headers.upgrade ?? "").toLowerCase() === "websocket";
      const connection = String(headers.connection ?? "").toLowerCase().split(",").map((s) => s.trim()).includes("upgrade");
      if (!upgrade || !connection || headers["sec-websocket-version"] !== "13" || Buffer.from(key, "base64").length !== 16) return refuse(400, "not a WebSocket upgrade");
      const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
      conn.sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      frames = wsReader(conn);
      if (rest.length) frames(rest);
    };
  }

  function wsReader(conn) {
    let buf = Buffer.alloc(0);
    let message = null; // {opcode, parts, size} of a fragmented message
    const fail = (code) => { if (code === 1009) counts.tooLarge++; conn.close(code); };
    return (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (!conn.closed) {
        if (buf.length < 2) return;
        const fin = (buf[0] & 0x80) !== 0, rsv = buf[0] & 0x70, opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f, at = 2;
        if (rsv) return fail(1002);
        if (!masked) return fail(1002); // client frames must be masked
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
        else if (len === 127) {
          if (buf.length < 10) return;
          const big = buf.readBigUInt64BE(2);
          if (big > BigInt(maxMessage)) return fail(1009);
          len = Number(big); at = 10;
        }
        const control = opcode >= 0x8;
        if (control && (!fin || len > 125)) return fail(1002);
        if (!control && (message ? message.size : 0) + len > maxMessage) return fail(1009);
        if (buf.length < at + 4 + len) return;
        const mask = buf.subarray(at, at + 4);
        const payload = Buffer.from(buf.subarray(at + 4, at + 4 + len));
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        buf = buf.subarray(at + 4 + len);
        if (opcode === 0x8) { conn.close(payload.length >= 2 ? payload.readUInt16BE(0) : 1000); return; }
        if (opcode === 0x9) { conn.sock.write(Buffer.concat([wsHeader(0xa, payload.length), payload])); continue; }
        if (opcode === 0xa) continue;
        if (opcode === 0x0) { if (!message) return fail(1002); message.parts.push(payload); message.size += payload.length; }
        else if (opcode === 0x1 || opcode === 0x2) { if (message) return fail(1002); message = { opcode, parts: [payload], size: payload.length }; }
        else return fail(1002);
        if (!fin) continue;
        const whole = message.parts.length === 1 ? message.parts[0] : Buffer.concat(message.parts);
        const op = message.opcode;
        message = null;
        let text;
        if (op === 0x1) { try { text = strictUtf8.decode(whole); } catch { return fail(1007); } }
        else text = whole.toString("utf8");
        receive(conn, text);
      }
    };
  }

  const api = {
    listen(p = 0, host = "127.0.0.1") {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(p, host, () => { port = server.address().port; server.off("error", reject); resolve(port); });
      });
    },
    port: () => port,
    conns,
    downs,
    counts,
    // Every open authenticated connection of a view.
    connsOf(view) { return [...conns].filter((c) => c.authed && c.view === view && !c.closed); },
    close() {
      for (const c of conns) c.destroy();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
  return api;
}

module.exports = { createChannel, MAX_MESSAGE, wsHeader };
