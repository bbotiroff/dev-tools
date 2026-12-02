// A YAML reader for the part of YAML that OpenAPI and Swagger files use:
// block mappings and sequences, plain, quoted and block scalars (| and >),
// flow collections ([a, b], {a: 1}), comments, anchors, aliases and merge
// keys (<<), and tags, which are ignored. It returns plain JSON values.
// Not supported, and reported as an error where it matters: complex keys
// (? key), more than one document, and directives other than ---.
// Imports nothing, so the tests run it under node.

export class YAMLError extends Error {
  constructor(message, line) {
    super(line ? `line ${line}: ${message}` : message);
    this.line = line;
  }
}

export function parseYAML(text) {
  const raw = String(text).replace(/^﻿/, "").replace(/\r\n?/g, "\n").split("\n");
  const lines = [];
  for (let n = 0; n < raw.length; n++) {
    const line = raw[n];
    if (/^\.\.\.\s*$/.test(line)) break;
    if (/^---(\s|$)/.test(line)) {
      if (lines.some((l) => l.text.trim() && !isComment(l.text))) throw new YAMLError("more than one document", n + 1);
      const rest = line.slice(3).trim();
      if (rest && !rest.startsWith("#")) lines.push({ indent: 0, text: rest, n: n + 1 });
      continue;
    }
    if (/^%/.test(line)) continue; // a directive
    const indent = line.length - line.replace(/^ +/, "").length;
    lines.push({ indent, text: line.slice(indent), n: n + 1 });
  }
  const parser = new Parser(lines);
  const value = parser.node(0);
  parser.skip();
  if (parser.i < lines.length) throw new YAMLError("unexpected text", lines[parser.i].n);
  return value === undefined ? null : value;
}

const isComment = (text) => text.startsWith("#");
const blank = (l) => !l.text.trim() || isComment(l.text.trim());

// Removes a comment: a # at the start or after a space, outside quotes.
function stripComment(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s[{,:]/.test(text[i - 1])) quote = c;
    } else if (c === "#" && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i).trimEnd();
    }
  }
  return text.trimEnd();
}

// Where the ":" of a "key: value" line is, or -1.
function keyColon(text) {
  if (text.startsWith("[") || text.startsWith("{")) return -1;
  let i = 0;
  if (text[0] === '"' || text[0] === "'") {
    const q = text[0];
    for (i = 1; i < text.length; i++) {
      if (q === '"' && text[i] === "\\") { i++; continue; }
      if (text[i] === q) {
        if (q === "'" && text[i + 1] === "'") { i++; continue; }
        break;
      }
    }
    i++;
    while (text[i] === " ") i++;
    return text[i] === ":" && (i + 1 === text.length || /\s/.test(text[i + 1])) ? i : -1;
  }
  for (; i < text.length; i++) {
    if (text[i] === ":" && (i + 1 === text.length || /\s/.test(text[i + 1]))) return i;
    if (text[i] === "#" && i > 0 && /\s/.test(text[i - 1])) return -1;
  }
  return -1;
}

const isSeqItem = (text) => text === "-" || text.startsWith("- ") || text.startsWith("-\t");

class Parser {
  constructor(lines) {
    this.lines = lines;
    this.i = 0;
    this.anchors = new Map();
  }

  skip() { while (this.i < this.lines.length && blank(this.lines[this.i])) this.i++; }

  // The node that starts at the next line indented at least min.
  node(min) {
    this.skip();
    const line = this.lines[this.i];
    if (!line || line.indent < min) return undefined;
    const text = stripComment(line.text);
    if (text.startsWith("? ") || text === "?") throw new YAMLError("complex keys (? key) are not supported", line.n);
    if (isSeqItem(text)) return this.sequence(line.indent);
    if (keyColon(text) >= 0) return this.mapping(line.indent);
    // A scalar or a flow collection on its own line(s).
    this.i++;
    return this.inlineValue(text, line, line.indent - 1);
  }

  mapping(indent) {
    const out = {};
    for (;;) {
      this.skip();
      const line = this.lines[this.i];
      if (!line || line.indent !== indent) break;
      const text = stripComment(line.text);
      if (isSeqItem(text)) break;
      if (text.startsWith("? ")) throw new YAMLError("complex keys (? key) are not supported", line.n);
      const colon = keyColon(text);
      if (colon < 0) throw new YAMLError(`expected "key: value", found ${JSON.stringify(text.slice(0, 40))}`, line.n);
      const key = this.scalarKey(text.slice(0, colon).trim(), line);
      let rest = text.slice(colon + 1).trim();
      this.i++;
      const value = this.valueAfterKey(rest, line, indent);
      if (key === "<<") {
        for (const merged of Array.isArray(value) ? value : [value]) {
          if (merged && typeof merged === "object") for (const [k, v] of Object.entries(merged)) if (!(k in out)) out[k] = v;
        }
      } else {
        out[key] = value;
      }
    }
    return out;
  }

  // The value after "key:" or "- ": on the same line, or the block below.
  valueAfterKey(rest, line, indent) {
    let anchor = null;
    const tag = /^!\S*\s*/.exec(rest);
    if (tag) {
      rest = rest.slice(tag[0].length);
      // !!str keeps a scalar a string; other tags are ignored.
      if (tag[0].trim() === "!!str" && rest && !/^[|>\[{"'&*]/.test(rest)) return stripComment(rest).trim();
    }
    const a = /^&(\S+)\s*/.exec(rest);
    if (a) { anchor = a[1]; rest = rest.slice(a[0].length); }
    let value;
    if (!rest) {
      this.skip();
      const next = this.lines[this.i];
      // A sequence may sit at the key's own indentation.
      if (next && next.indent === indent && isSeqItem(stripComment(next.text))) value = this.sequence(indent);
      else value = this.node(indent + 1) ?? null;
    } else {
      value = this.inlineValue(rest, line, indent);
    }
    if (anchor) this.anchors.set(anchor, value);
    return value;
  }

  sequence(indent) {
    const out = [];
    for (;;) {
      this.skip();
      const line = this.lines[this.i];
      if (!line || line.indent !== indent) break;
      const text = stripComment(line.text);
      if (!isSeqItem(text)) break;
      const content = line.text.slice(1).replace(/^[ \t]+/, "");
      const inner = indent + (line.text.length - content.length);
      const stripped = stripComment(content);
      if (!stripped) {
        this.i++;
        out.push(this.node(indent + 1) ?? null);
        continue;
      }
      if (isSeqItem(stripped) || (keyColon(stripped) >= 0 && !/^[&*!]/.test(stripped))) {
        // "- key: value" or "- - x": the rest of the item is a block at its own column.
        this.lines[this.i] = { indent: inner, text: content, n: line.n };
        out.push(this.node(inner));
        continue;
      }
      this.i++;
      out.push(this.valueAfterKey(stripped, line, indent));
    }
    return out;
  }

  scalarKey(text, line) {
    if (text.startsWith('"') || text.startsWith("'")) return this.quoted(text, line).value;
    return text;
  }

  // A value written on the line of its key (or item), possibly continuing
  // on the lines below: a block scalar, a flow collection, a quoted or a
  // plain scalar. indent is the key's indentation.
  inlineValue(text, line, indent) {
    if (text.startsWith("*")) {
      const name = text.slice(1).trim();
      if (!this.anchors.has(name)) throw new YAMLError(`unknown alias *${name}`, line.n);
      return this.anchors.get(name);
    }
    if (text[0] === "|" || text[0] === ">") return this.blockScalar(text, line, indent);
    if (text[0] === "[" || text[0] === "{") {
      let source = text;
      while (!balanced(source)) {
        const next = this.lines[this.i];
        if (!next) throw new YAMLError("unclosed flow collection", line.n);
        source += " " + stripComment(next.text.trim());
        this.i++;
      }
      const flow = new Flow(source, line.n, this.anchors);
      const value = flow.value();
      flow.space();
      if (flow.pos < source.length) throw new YAMLError("unexpected text after a flow collection", line.n);
      return value;
    }
    if (text[0] === '"' || text[0] === "'") {
      let source = text;
      for (;;) {
        const q = this.quoted(source, line, true);
        if (q) {
          if (source.slice(q.end).trim()) throw new YAMLError("unexpected text after a quoted string", line.n);
          return q.value;
        }
        const next = this.lines[this.i];
        if (!next) throw new YAMLError("unclosed quoted string", line.n);
        source += "\n" + next.text.trim();
        this.i++;
      }
    }
    // A plain scalar, continued by more indented lines.
    let value = text;
    for (;;) {
      const next = this.lines[this.i];
      if (!next || blank(next) || next.indent <= indent) break;
      const t = stripComment(next.text);
      if (keyColon(t) >= 0 || isSeqItem(t)) break;
      value += " " + t.trim();
      this.i++;
    }
    return plain(value);
  }

  // A quoted scalar at the start of text: { value, end }, or null when it
  // is not closed and partial is set.
  quoted(text, line, partial = false) {
    const q = text[0];
    let out = "";
    for (let i = 1; i < text.length; i++) {
      const c = text[i];
      if (q === "'" && c === "'") {
        if (text[i + 1] === "'") { out += "'"; i++; continue; }
        return { value: fold(out), end: i + 1 };
      }
      if (q === '"' && c === '"') return { value: fold(out), end: i + 1 };
      if (q === '"' && c === "\\") {
        const e = text[++i];
        const simple = { n: "\n", t: "\t", r: "\r", 0: "\0", '"': '"', "\\": "\\", "/": "/", " ": " ", b: "\b", f: "\f", e: "\x1b", N: "\u0085", _: " ", L: " ", P: " ", a: "\x07", v: "\v" };
        if (e in simple) out += simple[e] === "\n" ? "\u0000NL" : simple[e];
        else if (e === "x" || e === "u" || e === "U") {
          const len = e === "x" ? 2 : e === "u" ? 4 : 8;
          out += String.fromCodePoint(parseInt(text.slice(i + 1, i + 1 + len), 16));
          i += len;
        } else if (e === "\n") { /* an escaped line break joins the lines */ out += "\u0000JOIN"; }
        else throw new YAMLError(`unknown escape \\${e}`, line.n);
        continue;
      }
      out += c;
    }
    if (partial) return null;
    throw new YAMLError("unclosed quoted string", line.n);
  }

  blockScalar(header, line, indent) {
    const m = /^([|>])([+-]?)(\d?)([+-]?)\s*(#.*)?$/.exec(header);
    if (!m) throw new YAMLError(`bad block scalar header ${header}`, line.n);
    const literal = m[1] === "|";
    const chomp = m[2] || m[4];
    let width = m[3] ? indent + Number(m[3]) : 0;
    const body = [];
    for (; this.i < this.lines.length; this.i++) {
      const l = this.lines[this.i];
      if (!l.text.trim()) { body.push(""); continue; }
      if (!width) width = l.indent;
      if (l.indent < width || l.indent <= indent) break;
      body.push(" ".repeat(l.indent - width) + l.text);
    }
    // Blank lines after the block belong to what follows; keep them for chomping only.
    let trailing = 0;
    while (body.length && body[body.length - 1] === "") { body.pop(); trailing++; }
    let text;
    if (literal) text = body.join("\n");
    else {
      text = "";
      for (let k = 0; k < body.length; k++) {
        const cur = body[k];
        if (k === 0) { text = cur; continue; }
        const prev = body[k - 1];
        if (cur === "") text += "\n";
        else if (prev === "" || cur.startsWith(" ") || prev.startsWith(" ")) text += (prev === "" ? "" : "\n") + cur;
        else text += " " + cur;
      }
    }
    if (!body.length) return "";
    if (chomp === "-") return text;
    if (chomp === "+") return text + "\n".repeat(trailing + 1);
    return text + "\n";
  }
}

// A quoted string's line breaks fold into spaces; an empty line is a line break.
function fold(text) {
  if (!text.includes("\n")) return text.replace(/\u0000NL/g, "\n").replace(/\u0000JOIN/g, "");
  const parts = text.split("\n");
  let out = parts[0].trimEnd();
  for (let k = 1; k < parts.length; k++) {
    const part = parts[k].trim();
    if (part === "") out += "\n";
    else out += (out.endsWith("\n") || out.endsWith("\u0000JOIN") ? "" : " ") + part;
  }
  return out.replace(/\u0000NL/g, "\n").replace(/\u0000JOIN/g, "");
}

function balanced(text) {
  let depth = 0, quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
  }
  return depth <= 0 && !quote;
}

// The YAML 1.2 core schema: null, booleans, numbers, else a string.
export function plain(text) {
  const t = text.trim();
  if (t === "" || t === "~" || /^(null|Null|NULL)$/.test(t)) return null;
  if (/^(true|True|TRUE)$/.test(t)) return true;
  if (/^(false|False|FALSE)$/.test(t)) return false;
  if (/^[-+]?(0|[1-9][0-9_]*)$/.test(t)) return Number(t.replace(/_/g, ""));
  if (/^0o[0-7]+$/.test(t)) return parseInt(t.slice(2), 8);
  if (/^0x[0-9a-fA-F]+$/.test(t)) return parseInt(t.slice(2), 16);
  if (/^[-+]?(\.[0-9]+|[0-9][0-9_]*(\.[0-9_]*)?)([eE][-+]?[0-9]+)?$/.test(t)) return Number(t.replace(/_/g, ""));
  if (/^[-+]?\.(inf|Inf|INF)$/.test(t)) return t.startsWith("-") ? -Infinity : Infinity;
  if (/^\.(nan|NaN|NAN)$/.test(t)) return NaN;
  return t.replace(/^!\S+\s+/, "");
}

// [a, b] and {a: 1}, on one line once joined.
class Flow {
  constructor(text, line, anchors) { this.text = text; this.pos = 0; this.line = line; this.anchors = anchors; }
  space() { while (this.pos < this.text.length && /\s/.test(this.text[this.pos])) this.pos++; }
  fail(what) { throw new YAMLError(what, this.line); }
  value() {
    this.space();
    const c = this.text[this.pos];
    if (c === "[") return this.seq();
    if (c === "{") return this.map();
    if (c === '"' || c === "'") return this.quoted();
    if (c === "*") {
      const m = /^\*([^\s,\]}]+)/.exec(this.text.slice(this.pos));
      this.pos += m[0].length;
      return this.anchors.get(m[1]) ?? null;
    }
    return this.plainScalar();
  }
  seq() {
    this.pos++;
    const out = [];
    for (;;) {
      this.space();
      if (this.text[this.pos] === "]") { this.pos++; return out; }
      const v = this.value();
      this.space();
      // A single pair inside a sequence: [a: 1].
      if (this.text[this.pos] === ":") { this.pos++; out.push({ [String(v)]: this.value() }); this.space(); }
      else out.push(v);
      if (this.text[this.pos] === ",") { this.pos++; continue; }
      if (this.text[this.pos] === "]") { this.pos++; return out; }
      this.fail("expected , or ] in a flow sequence");
    }
  }
  map() {
    this.pos++;
    const out = {};
    for (;;) {
      this.space();
      if (this.text[this.pos] === "}") { this.pos++; return out; }
      const key = this.value(true);
      this.space();
      let value = null;
      if (this.text[this.pos] === ":") { this.pos++; value = this.value(); this.space(); }
      out[String(key)] = value;
      if (this.text[this.pos] === ",") { this.pos++; continue; }
      if (this.text[this.pos] === "}") { this.pos++; return out; }
      this.fail("expected , or } in a flow mapping");
    }
  }
  quoted() {
    const q = this.text[this.pos];
    let out = "";
    for (let i = this.pos + 1; i < this.text.length; i++) {
      const c = this.text[i];
      if (q === "'" && c === "'") {
        if (this.text[i + 1] === "'") { out += "'"; i++; continue; }
        this.pos = i + 1;
        return out;
      }
      if (q === '"' && c === "\\") {
        const e = this.text[++i];
        const map = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\", "/": "/" };
        if (e === "u") { out += String.fromCharCode(parseInt(this.text.slice(i + 1, i + 5), 16)); i += 4; }
        else out += map[e] ?? e;
        continue;
      }
      if (q === '"' && c === '"') { this.pos = i + 1; return out; }
      out += c;
    }
    this.fail("unclosed quoted string");
  }
  plainScalar() {
    const start = this.pos;
    while (this.pos < this.text.length) {
      const c = this.text[this.pos];
      if (c === "," || c === "]" || c === "}") break;
      if (c === ":" && (this.pos + 1 >= this.text.length || /[\s,\]}]/.test(this.text[this.pos + 1]))) break;
      this.pos++;
    }
    return plain(this.text.slice(start, this.pos));
  }
}
