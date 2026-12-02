// MongoDB through mongosh: what you type as a filter (shell syntax) read into
// Extended JSON, the script mongosh runs, and documents made readable.
// Imports nothing, so the tests run it under node.

export const MARK = "@@herdr-db-client@@";

// A value written as in the mongo shell: JSON, or JavaScript-like with
// unquoted keys, single quotes, trailing commas, /regex/flags, and
// ObjectId(), ISODate(), new Date(), NumberLong(), NumberInt(),
// NumberDecimal(), UUID(), Timestamp(), MinKey and MaxKey. The result is
// canonical Extended JSON, which mongosh reads back with EJSON.parse.
// Nothing in it is ever run as code.
export function parseShell(text) {
  const p = new ShellParser(String(text));
  p.space();
  if (p.pos >= p.text.length) return {};
  const value = p.value();
  p.space();
  if (p.pos < p.text.length) p.fail("unexpected text");
  return value;
}

export class ShellError extends Error {}

class ShellParser {
  constructor(text) { this.text = text; this.pos = 0; }
  fail(what) { throw new ShellError(`${what} at character ${this.pos + 1}`); }
  space() {
    for (;;) {
      while (this.pos < this.text.length && /\s/.test(this.text[this.pos])) this.pos++;
      if (this.text.startsWith("//", this.pos)) { const nl = this.text.indexOf("\n", this.pos); this.pos = nl < 0 ? this.text.length : nl; continue; }
      if (this.text.startsWith("/*", this.pos)) { const end = this.text.indexOf("*/", this.pos + 2); this.pos = end < 0 ? this.text.length : end + 2; continue; }
      return;
    }
  }
  eat(c) { this.space(); if (this.text[this.pos] !== c) this.fail(`expected ${c}`); this.pos++; }
  value() {
    this.space();
    const c = this.text[this.pos];
    if (c === "{") return this.object();
    if (c === "[") return this.array();
    if (c === '"' || c === "'") return this.string();
    if (c === "/") return this.regex();
    if (c === "-" || c === "+" || c === "." || /\d/.test(c ?? "")) return this.number();
    const word = /^(new\s+)?([A-Za-z_$][\w$]*)/.exec(this.text.slice(this.pos));
    if (!word) this.fail("expected a value");
    this.pos += word[0].length;
    const name = word[2];
    if (name === "true") return true;
    if (name === "false") return false;
    if (name === "null") return null;
    if (name === "undefined") return { $undefined: true };
    if (name === "MinKey") return this.maybeCall({ $minKey: 1 });
    if (name === "MaxKey") return this.maybeCall({ $maxKey: 1 });
    this.space();
    if (this.text[this.pos] !== "(") this.fail(`${name} is not a value`);
    this.pos++;
    const args = [];
    this.space();
    while (this.text[this.pos] !== ")") {
      args.push(this.value());
      this.space();
      if (this.text[this.pos] === ",") { this.pos++; this.space(); continue; }
      if (this.text[this.pos] !== ")") this.fail("expected , or )");
    }
    this.pos++;
    return call(name, args, this);
  }
  maybeCall(v) { this.space(); if (this.text[this.pos] === "(") { this.pos++; this.eat(")"); } return v; }
  object() {
    this.pos++;
    const out = {};
    for (;;) {
      this.space();
      if (this.text[this.pos] === "}") { this.pos++; return out; }
      let key;
      const c = this.text[this.pos];
      if (c === '"' || c === "'") key = this.string();
      else {
        const m = /^[A-Za-z_$0-9][\w$.]*/.exec(this.text.slice(this.pos));
        if (!m) this.fail("expected a key");
        key = m[0]; this.pos += key.length;
      }
      this.eat(":");
      out[key] = this.value();
      this.space();
      if (this.text[this.pos] === ",") { this.pos++; continue; }
      if (this.text[this.pos] === "}") { this.pos++; return out; }
      this.fail("expected , or }");
    }
  }
  array() {
    this.pos++;
    const out = [];
    for (;;) {
      this.space();
      if (this.text[this.pos] === "]") { this.pos++; return out; }
      out.push(this.value());
      this.space();
      if (this.text[this.pos] === ",") { this.pos++; continue; }
      if (this.text[this.pos] === "]") { this.pos++; return out; }
      this.fail("expected , or ]");
    }
  }
  string() {
    const q = this.text[this.pos++];
    let out = "";
    while (this.pos < this.text.length) {
      const c = this.text[this.pos++];
      if (c === q) return out;
      if (c === "\\") {
        const e = this.text[this.pos++];
        const map = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" };
        if (e === "u") { out += String.fromCharCode(parseInt(this.text.slice(this.pos, this.pos + 4), 16)); this.pos += 4; }
        else out += map[e] ?? e;
        continue;
      }
      out += c;
    }
    this.fail("unclosed string");
  }
  number() {
    const m = /^[-+]?(Infinity|(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?)/.exec(this.text.slice(this.pos));
    if (!m) this.fail("expected a number");
    this.pos += m[0].length;
    const n = Number(m[0]);
    if (!Number.isFinite(n)) return { $numberDouble: m[0].startsWith("-") ? "-Infinity" : "Infinity" };
    if (Number.isInteger(n) && !/[.eE]/.test(m[0])) return Math.abs(n) <= 2147483647 ? { $numberInt: String(n) } : { $numberLong: String(n) };
    return { $numberDouble: String(n) };
  }
  regex() {
    let i = this.pos + 1, inClass = false, pattern = "";
    for (; i < this.text.length; i++) {
      const c = this.text[i];
      if (c === "\\") { pattern += c + this.text[++i]; continue; }
      if (c === "[") inClass = true; else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) break;
      pattern += c;
    }
    if (i >= this.text.length) this.fail("unclosed regular expression");
    const flags = /^[a-z]*/.exec(this.text.slice(i + 1))[0];
    this.pos = i + 1 + flags.length;
    return { $regularExpression: { pattern, options: [...flags].sort().join("") } };
  }
}

const str = (v, p, what) => {
  if (typeof v === "string") return v;
  if (v && typeof v === "object" && "$numberInt" in v) return v.$numberInt;
  if (v && typeof v === "object" && "$numberLong" in v) return v.$numberLong;
  if (v && typeof v === "object" && "$numberDouble" in v) return v.$numberDouble;
  p.fail(`${what} needs a string or a number`);
};

function call(name, args, p) {
  switch (name) {
    case "ObjectId": case "ObjectID": {
      if (!args.length) p.fail("ObjectId() needs its hex string here");
      const hex = str(args[0], p, "ObjectId");
      if (!/^[0-9a-fA-F]{24}$/.test(hex)) p.fail("ObjectId needs 24 hex digits");
      return { $oid: hex.toLowerCase() };
    }
    case "ISODate": case "Date": {
      if (!args.length) return { $date: { $numberLong: String(Date.now()) } };
      const a = args[0];
      const ms = typeof a === "string" ? Date.parse(a) : Number(str(a, p, name));
      if (!Number.isFinite(ms)) p.fail(`${name} cannot read ${JSON.stringify(a)}`);
      return { $date: { $numberLong: String(ms) } };
    }
    case "NumberLong": return { $numberLong: String(BigInt(str(args[0] ?? "0", p, name))) };
    case "NumberInt": return { $numberInt: String(Number.parseInt(str(args[0] ?? "0", p, name), 10)) };
    case "NumberDecimal": case "Decimal128": return { $numberDecimal: str(args[0] ?? "0", p, name) };
    case "UUID": {
      const hex = str(args[0] ?? "", p, "UUID").replace(/-/g, "");
      if (!/^[0-9a-fA-F]{32}$/.test(hex)) p.fail("UUID needs 32 hex digits");
      return { $binary: { base64: hexToBase64(hex), subType: "04" } };
    }
    case "Timestamp": return { $timestamp: { t: Number(str(args[0] ?? "0", p, name)), i: Number(str(args[1] ?? "0", p, name)) } };
    case "RegExp": return { $regularExpression: { pattern: str(args[0], p, name), options: args[1] ? [...str(args[1], p, name)].sort().join("") : "" } };
  }
  p.fail(`${name}() is not supported`);
}

function hexToBase64(hex) {
  const bytes = hex.match(/../g).map((h) => parseInt(h, 16));
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b = 0, c = 0] = bytes.slice(i, i + 3);
    const n = (a << 16) | (b << 8) | c;
    out += chars[(n >> 18) & 63] + chars[(n >> 12) & 63] + (i + 1 < bytes.length ? chars[(n >> 6) & 63] : "=") + (i + 2 < bytes.length ? chars[n & 63] : "=");
  }
  return out;
}

// Stages that write: refused unless the connection allows writes.
export function writingStages(pipeline) {
  return (Array.isArray(pipeline) ? pipeline : []).flatMap((stage) => Object.keys(stage ?? {}).filter((k) => k === "$out" || k === "$merge"));
}

// The script mongosh runs. It reads the connection and the request from the
// environment (HERDR_DB_URI, HERDR_DB_PASSWORD, HERDR_DB_REQUEST), runs one
// read request, or, when the connection allows writes and the request is a
// shell, your code; and prints the answer as Extended JSON after a marker.
export const MONGO_SCRIPT = `
const out = (v) => print(${JSON.stringify(MARK)} + EJSON.stringify(v, { relaxed: false }));
try {
  const u = new URL(process.env.HERDR_DB_URI);
  if (process.env.HERDR_DB_PASSWORD) u.password = encodeURIComponent(process.env.HERDR_DB_PASSWORD);
  const conn = new Mongo(u.toString());
  const r = EJSON.parse(process.env.HERDR_DB_REQUEST, { relaxed: false });
  const db = r.db ? conn.getDB(r.db) : null;
  // Read strictly, numbers are BSON values; the request's own counts are plain numbers.
  const limit = Math.max(1, Math.min(1000, Number(r.limit) || 100));
  const skip = Math.max(0, Number(r.skip) || 0);
  let value = null;
  if (r.kind === "ping") value = conn.getDB("admin").runCommand({ ping: 1 });
  else if (r.kind === "databases") value = conn.getDB("admin").adminCommand({ listDatabases: 1, nameOnly: false }).databases;
  else if (r.kind === "collections") value = db.getCollectionInfos({}, { nameOnly: true, authorizedCollections: true }).map((c) => ({ name: c.name, type: c.type }));
  else if (r.kind === "find") value = db.getCollection(r.collection).find(r.filter || {}, r.projection || {}).sort(r.sort || {}).skip(skip).limit(limit).toArray();
  else if (r.kind === "count") value = db.getCollection(r.collection).countDocuments(r.filter || {});
  else if (r.kind === "aggregate") {
    if (!r.writes && (r.pipeline || []).some((s) => "$out" in s || "$merge" in s)) throw new Error("$out and $merge write; this connection is read-only");
    value = db.getCollection(r.collection).aggregate(r.pipeline || []).toArray().slice(0, limit);
  } else if (r.kind === "shell") {
    if (!r.writes) throw new Error("the shell is for connections that allow writes");
    // mongosh awaits what a shell call returns by itself, here as at its prompt.
    let v = eval(r.code);
    if (v && typeof v.toArray === "function") v = v.toArray();
    if (Array.isArray(v)) v = v.slice(0, limit);
    value = v === undefined ? null : v;
  } else throw new Error("unknown request " + r.kind);
  out({ ok: true, value });
} catch (e) {
  out({ ok: false, error: String((e && e.message) || e), code: (e && e.code) || null });
}
`;

// The shell script that runs mongosh: the password comes from the keychain
// into HERDR_DB_PASSWORD. Arguments: $1 service, $2 account, $3 keychain file
// ("" for the usual ones), $4 the URI without its password, $5 the request
// (Extended JSON), then mongosh and its arguments.
export const MONGOSH_SCRIPT = [
  'service="$1" account="$2" keychain="$3" uri="$4" request="$5"; shift 5',
  'pw=""',
  'if [ -n "$account" ] && [ -n "$keychain" ]; then pw=$(security find-generic-password -s "$service" -a "$account" -w "$keychain" 2>/dev/null); elif [ -n "$account" ]; then pw=$(security find-generic-password -s "$service" -a "$account" -w 2>/dev/null); fi',
  'HERDR_DB_PASSWORD="$pw" HERDR_DB_URI="$uri" HERDR_DB_REQUEST="$request" exec "$@"',
].join("\n");

export function mongoshArgs({ mongosh, uri, request, service = "herdr-db-client", account = "", keychain = "" }) {
  return ["-c", MONGOSH_SCRIPT, "sh", service, account, keychain, uri, JSON.stringify(request), mongosh, "--nodb", "--quiet", "--norc", "--eval", MONGO_SCRIPT];
}

export function readAnswer(stdout, stderr = "") {
  const at = String(stdout).lastIndexOf(MARK);
  if (at < 0) return { ok: false, error: (String(stderr).trim() || String(stdout).trim() || "mongosh printed nothing").slice(0, 2000) };
  const line = String(stdout).slice(at + MARK.length).split("\n")[0];
  try { return JSON.parse(line); } catch (e) { return { ok: false, error: `could not read mongosh's answer: ${e.message}` }; }
}

// A canonical Extended JSON value written for a person: ObjectId("..."),
// ISODate("..."), numbers as numbers.
export function show(v, depth = 0) {
  if (v === null || v === undefined) return "null";
  if (typeof v !== "object") return typeof v === "string" ? JSON.stringify(v) : String(v);
  if (Array.isArray(v)) return depth > 3 ? "[…]" : `[${v.map((x) => show(x, depth + 1)).join(", ")}]`;
  if ("$oid" in v) return `ObjectId("${v.$oid}")`;
  if ("$date" in v) {
    const ms = typeof v.$date === "object" ? Number(v.$date.$numberLong) : Date.parse(v.$date);
    return Number.isFinite(ms) ? `ISODate("${new Date(ms).toISOString()}")` : JSON.stringify(v.$date);
  }
  if ("$numberInt" in v) return v.$numberInt;
  if ("$numberLong" in v) return v.$numberLong;
  if ("$numberDouble" in v) return v.$numberDouble;
  if ("$numberDecimal" in v) return `Decimal("${v.$numberDecimal}")`;
  if ("$binary" in v) return v.$binary.subType === "04" ? `UUID("${base64ToHex(v.$binary.base64)}")` : `Binary(${v.$binary.base64.length} chars)`;
  if ("$regularExpression" in v) return `/${v.$regularExpression.pattern}/${v.$regularExpression.options}`;
  if ("$timestamp" in v) return `Timestamp(${v.$timestamp.t}, ${v.$timestamp.i})`;
  if (depth > 3) return "{…}";
  return `{${Object.entries(v).map(([k, x]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${show(x, depth + 1)}`).join(", ")}}`;
}

// The same, indented over several lines, for the JSON view.
export function showPretty(v, indent = "") {
  if (v && typeof v === "object" && !Array.isArray(v) && !Object.keys(v).some((k) => k.startsWith("$"))) {
    const entries = Object.entries(v);
    if (!entries.length) return "{}";
    return `{\n${entries.map(([k, x]) => `${indent}  ${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${showPretty(x, indent + "  ")}`).join(",\n")}\n${indent}}`;
  }
  if (Array.isArray(v) && v.length && v.some((x) => x && typeof x === "object")) {
    return `[\n${v.map((x) => `${indent}  ${showPretty(x, indent + "  ")}`).join(",\n")}\n${indent}]`;
  }
  return show(v);
}

function base64ToHex(b64) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let bits = "", hex = "";
  for (const c of b64.replace(/=+$/, "")) bits += chars.indexOf(c).toString(2).padStart(6, "0");
  for (let i = 0; i + 8 <= bits.length; i += 8) hex += parseInt(bits.slice(i, i + 8), 2).toString(16).padStart(2, "0");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

// Documents as a table: the top-level fields of the first 200, in the order
// they first appear, _id first.
export function table(docs) {
  const columns = [];
  for (const d of docs.slice(0, 200)) for (const k of Object.keys(d ?? {})) if (!columns.includes(k)) columns.push(k);
  columns.sort((a, b) => (a === "_id" ? -1 : b === "_id" ? 1 : 0));
  return { columns, rows: docs.map((d) => columns.map((c) => (d && c in d ? show(d[c]) : ""))) };
}

// A mongodb:// or mongodb+srv:// URI with its password taken out.
export function splitPassword(uri) {
  const u = new URL(uri);
  if (!/^mongodb(\+srv)?:$/.test(u.protocol)) throw new Error("a MongoDB URI starts with mongodb:// or mongodb+srv://");
  const password = decodeURIComponent(u.password);
  u.password = "";
  return { uri: u.toString(), password };
}
