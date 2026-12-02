// The Env panel's env files, without the app: read as dotenv reads them, edited one
// key's lines at a time (everything else kept byte for byte), and grouped into
// environments (the tabs) and projects (the folders that hold them).
//
// Read as dotenv 16 reads a file (the dotenv the user's apps load): a line
// `[export ]KEY=value` or `KEY: value`, the key `[\w.-]+`; a value in ', " or `
// quotes may span lines, and only in " are \n and \r turned into line breaks;
// an unquoted value ends at the first # and is trimmed; a later key wins.
// Written so that every reader agrees (dotenv, Compose, a shell that sources
// the file): plain when nothing in the value needs quotes, else '…', else "…"
// with line breaks as \n; never backticks (a shell runs them), never \" or \\
// (dotenv keeps them as typed); and a value none of those can hold is refused.

export const UNSAFE = "this value can't be written safely in an env file";
export const BAD_KEY = "a key is letters, digits and _ . - and starts with a letter or _";
export const MULTI_LINE = "a value on several lines can't be turned off here";

const KEY_LINE = /^(\s*)((?:export\s+)?)([\w.-]+)(\s*=[ \t]*|:[ \t]+)(.*)$/;
const OFF_LINE = /^(\s*#\s*)((?:export\s+)?)([A-Za-z_][\w.-]*)(\s*=[ \t]*)(.*)$/;
const NEW_KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const COMMENT = /^\s*#/;
const BLANK = /^\s*$/;

// The text as lines and the line ends after each (the last has none), so that
// joining them gives the text back exactly, mixed line ends included.
function split(text) {
  const parts = text.split(/(\r?\n)/), lines = [], seps = [];
  for (let i = 0; i < parts.length; i += 2) { lines.push(parts[i]); seps.push(parts[i + 1] ?? ""); }
  return { lines, seps };
}
const join = ({ lines, seps }) => lines.map((line, i) => line + seps[i]).join("");
const eolOf = (text) => (text.includes("\r\n") ? "\r\n" : "\n");
const uncomment = (line) => line.replace(/^\s*#\s?/, "");

// The value after a key's separator, from line `at` on: { raw, quote, end, trail }.
// A quote closed on a later line makes a multi-line value; one never closed, or
// followed by more than a comment, makes the line a plain value, as in dotenv.
function readValue(rest, lines, at, multi) {
  const q = rest[0];
  if (q === "'" || q === '"' || q === "`") {
    let text = rest, line = at, from = 1;
    for (;;) {
      let i = from;
      while (i < text.length && text[i] !== q) i += text[i] === "\\" && text[i + 1] === q ? 2 : 1;
      if (i < text.length) {
        const trail = text.slice(i + 1);
        if (/^\s*(#.*)?$/.test(trail)) return { raw: text.slice(1, i), quote: q, end: line + 1, trail };
        break;
      }
      if (!multi || line + 1 >= lines.length) break;
      from = text.length + 1;
      text += "\n" + lines[++line];
    }
  }
  const m = /^([^#]*?)(\s*(?:#.*)?)$/.exec(rest);
  return { raw: m[1], quote: "", end: at + 1, trail: m[2] };
}

function valueOf(raw, quote) {
  return quote === '"' ? raw.replace(/\\n/g, "\n").replace(/\\r/g, "\r") : raw;
}

/**
 * A file's entries, in file order. Each: { key, value, on, quote, line, end,
 * descFrom, description, overridden, prefix, exp, sep, trail }: lines
 * [line, end) hold it, [descFrom, line) its description (the comment lines
 * right above it, no blank line between). `on` is false for a commented-out
 * `# KEY=value`. `header` is the comment block at the top of the file when a
 * blank line follows it; `top` is where that top comment block ends.
 */
export function parseEnv(text) {
  const { lines, seps } = split(text);
  const entries = [];
  const kinds = []; // "blank" | "comment" | "entry" per line
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    let m = KEY_LINE.exec(line);
    if (m) {
      const v = readValue(m[5], lines, i, true);
      entries.push({ key: m[3], value: valueOf(v.raw, v.quote), on: true, quote: v.quote, line: i, end: v.end, prefix: m[1], exp: m[2], sep: m[4], trail: v.trail });
      for (let j = i; j < v.end; j++) kinds[j] = "entry";
      i = v.end;
      continue;
    }
    if (COMMENT.test(line) && (m = OFF_LINE.exec(line))) {
      const v = readValue(m[5], lines, i, false);
      entries.push({ key: m[3], value: valueOf(v.raw, v.quote), on: false, quote: v.quote, line: i, end: i + 1, prefix: m[1], exp: m[2], sep: m[4], trail: v.trail });
      kinds[i] = "entry";
    } else kinds[i] = BLANK.test(line) ? "blank" : COMMENT.test(line) ? "comment" : "other";
    i++;
  }
  for (const e of entries) {
    let from = e.line;
    while (from > 0 && kinds[from - 1] === "comment") from--;
    e.descFrom = from;
    e.description = lines.slice(from, e.line).map(uncomment).join("\n");
  }
  const last = new Map();
  for (const e of entries) if (e.on) last.set(e.key, e);
  for (const e of entries) e.overridden = e.on && last.get(e.key) !== e;
  let top = 0;
  while (top < lines.length && kinds[top] === "comment") top++;
  const header = top > 0 && kinds[top] === "blank" ? lines.slice(0, top).map(uncomment).join("\n") : null;
  return { lines, seps, entries, header, top };
}

/** What dotenv.parse gives for the text: the keys that are on, the last of each. */
export function valuesOf(text) {
  const out = {};
  for (const e of parseEnv(text).entries) if (e.on) out[e.key] = e.value;
  return out;
}

/**
 * The value as written after `KEY=`; null if no form is safe. `quote` is how the
 * value was written before (null for a new key): kept when the new value fits
 * it, so a plain `NAME=Some App` stays plain while dotenv still reads it whole.
 */
export function formatValue(value, quote = null) {
  const single = () => (/['\n\r]/.test(value) ? null : `'${value}'`);
  const double = () => (/["\\]/.test(value) ? null : `"${value.replace(/\n/g, "\\n").replace(/\r/g, "\\r")}"`);
  const bare = () => (/[\s#'"`\\]/.test(value) ? null : value);
  if (quote === "'" && single() !== null) return single();
  if (quote === '"' && double() !== null) return double();
  if (quote === "" && !/^\s|\s$|[#'"`\\\n\r]/.test(value)) return value;
  return bare() ?? single() ?? double();
}

function entryAt(doc, index) {
  const e = doc.entries[index];
  if (!e) throw new Error(`no entry ${index}`);
  return e;
}

// Puts `line` in place of the entry's lines; the line end after its last line stays.
function replaceEntry(doc, e, line) {
  doc.lines.splice(e.line, e.end - e.line, line);
  doc.seps.splice(e.line, e.end - e.line, doc.seps[e.end - 1]);
  return join(doc);
}

const lineOf = (e, key, value) => e.prefix + e.exp + key + e.sep + value + e.trail;

/** The text with entry `index`'s value set; throws UNSAFE if it can't be written. */
export function setValue(text, index, value) {
  const doc = parseEnv(text), e = entryAt(doc, index);
  const written = formatValue(value, e.quote);
  if (written === null) throw new Error(UNSAFE);
  return replaceEntry(doc, e, lineOf(e, e.key, written));
}

/** The text with entry `index`'s key renamed; throws BAD_KEY for a name that isn't one. */
export function renameKey(text, index, key) {
  if (!NEW_KEY.test(key)) throw new Error(BAD_KEY);
  const doc = parseEnv(text), e = entryAt(doc, index);
  const first = doc.lines[e.line], at = e.prefix.length + e.exp.length;
  doc.lines[e.line] = first.slice(0, at) + key + first.slice(at + e.key.length);
  return join(doc);
}

/** The text with entry `index` turned on (uncommented) or off (`# ` put before it). */
export function setOn(text, index, on) {
  const doc = parseEnv(text), e = entryAt(doc, index);
  if (e.on === on) return text;
  if (e.end - e.line > 1) throw new Error(MULTI_LINE);
  const line = doc.lines[e.line];
  doc.lines[e.line] = on ? line.replace(/^(\s*)#\s?/, "$1") : line.replace(/^(\s*)/, "$1# ");
  return join(doc);
}

/** The text without entry `index` and its description; the file's top comment block stays. */
export function removeEntry(text, index) {
  const doc = parseEnv(text), e = entryAt(doc, index);
  const from = Math.max(e.descFrom, Math.min(doc.top, e.line));
  doc.lines.splice(from, e.end - from);
  doc.seps.splice(from, e.end - from);
  if (!doc.lines.length) return "";
  return join(doc);
}

/** The text with KEY=value (and its description as # lines) added at the end. */
export function addEntry(text, key, value, description = "") {
  if (!NEW_KEY.test(key)) throw new Error(BAD_KEY);
  const written = formatValue(value);
  if (written === null) throw new Error(UNSAFE);
  const eol = eolOf(text), doc = split(text);
  const added = [...(description ? description.split(/\r?\n/).map((l) => `# ${l}`.trimEnd()) : []), `${key}=${written}`];
  const last = doc.lines.length - 1;
  if (doc.lines[last] !== "") { doc.seps[last] = eol; doc.lines.push(""); doc.seps.push(""); }
  doc.lines.splice(doc.lines.length - 1, 0, ...added);
  doc.seps.splice(doc.seps.length - 1, 0, ...added.map(() => eol));
  return join(doc);
}

/** The keys whose value or on/off differs between two texts, and those only in one. */
export function changedKeys(before, after) {
  const shape = (text) => {
    const m = new Map();
    for (const e of parseEnv(text).entries) m.set(e.key, [...(m.get(e.key) ?? []), [e.on, e.value]]);
    return m;
  };
  const a = shape(before), b = shape(after), out = new Set();
  for (const key of new Set([...a.keys(), ...b.keys()])) if (JSON.stringify(a.get(key)) !== JSON.stringify(b.get(key))) out.add(key);
  return out;
}

// ------------------------------------------------------------ files, tabs, projects

const NOISE = /(\.swp|\.swo|\.bak|\.orig|~)$/;
const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);

/** The environment a file name stands for: `.env.<x>` and `<x>.env` → x, `.env` → ".env", else null. */
export function envNameOf(name) {
  if (NOISE.test(name)) return null;
  if (name === ".env") return ".env";
  let m = /^\.env\.(.+)$/.exec(name);
  if (m) return m[1];
  m = /^([^.].*)\.env$/.exec(name);
  return m ? m[1] : null;
}

const FIRST = ["local", "dev", "development", "staging", "production", "prod"];
const rank = (name) => (name === ".env" ? 0 : FIRST.includes(name) ? 1 + FIRST.indexOf(name) : name === "example" ? 1000 : 100);

/** The environments in tab order: .env, local, dev, staging, production as present, the rest A–Z, example. */
export function tabOrder(names) {
  return [...new Set(names)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** The env files in git's NUL-separated lists (folders, ending in /, left out), sorted, at most `max`. */
export function envFilesFrom(outputs, max = 200) {
  const all = new Set();
  for (const out of outputs) for (const path of out.split("\0")) {
    if (path && !path.endsWith("/") && envNameOf(baseName(path)) !== null) all.add(path);
  }
  const files = [...all].sort();
  return { files: files.slice(0, max), more: Math.max(0, files.length - max) };
}

/** One project per folder holding env files: { dir ("" for the top), files: { env: path } }, the top first. */
export function projectsOf(paths) {
  const byDir = new Map();
  for (const path of [...paths].sort()) {
    const cut = path.lastIndexOf("/"), dir = cut < 0 ? "" : path.slice(0, cut), name = envNameOf(baseName(path));
    if (name === null) continue;
    const files = byDir.get(dir) ?? {};
    files[name] ??= path;
    byDir.set(dir, files);
  }
  return [...byDir.entries()].sort(([a], [b]) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b))).map(([dir, files]) => ({ dir, files }));
}

/** A project's label: its folder's last part stands out; the top folder takes the repository's name. */
export function labelOf(dir, rootName) {
  const cut = dir.lastIndexOf("/");
  return dir === "" ? { lead: "", last: rootName } : { lead: dir.slice(0, cut + 1), last: dir.slice(cut + 1) };
}

/**
 * The keys this environment's file lacks: on in another env file of the
 * project, and neither on nor off here. byEnv: { env: { live: keys, off: keys } }.
 */
export function gapsOf(byEnv, env) {
  const here = byEnv[env], has = new Set([...(here?.live ?? []), ...(here?.off ?? [])]), where = new Map();
  for (const other of tabOrder(Object.keys(byEnv))) {
    if (other === env) continue;
    for (const key of byEnv[other].live) if (!has.has(key)) where.set(key, [...(where.get(key) ?? []), other]);
  }
  return [...where.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, envs]) => ({ key, in: envs }));
}

/** The name of a new file for `env` in a project: `<env>.env` if all its files are named so, else `.env.<env>`. */
export function createNameOf(files, env) {
  if (env === ".env") return ".env";
  const names = Object.values(files).map(baseName);
  return names.length && names.every((n) => /^[^.].*\.env$/.test(n)) ? `${env}.env` : `.env.${env}`;
}

// ------------------------------------------------------------ when to look again

export const QUIET_MS = 300, MIN_GAP_MS = 1000, POLL_MS = 10000;

/** Whether to read the files again: a change has gone quiet and the last read is far enough back, or the poll is due. */
export function reloadDue({ dirtyAt, loadedAt, loadMs }, now) {
  if (loadedAt == null) return false;
  const since = now - loadedAt;
  if (since >= POLL_MS) return true;
  return dirtyAt != null && now - dirtyAt >= QUIET_MS && since >= Math.max(MIN_GAP_MS, 3 * (loadMs || 0));
}
