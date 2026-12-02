// Bruno collections, read into what the API client shows and sends, the same
// shape openapi.js gives a spec: a title, operations, and for each operation
// the request as Bruno saved it (bruno: url, headers, auth, variables), plus
// the collection's folder tree in Bruno's order. Both of Bruno's formats:
// .bru files (a bruno.json at the top) and YAML (an opencollection.yml).
//
// Only reads text that the caller handed over. Never runs a collection's
// scripts or tests (Herdr's mods can't run code from text), and never reads
// the files it points to (@file, file bodies). The caller hands over the
// collection's .env for {{process.env.NAME}}.
import { parseYAML } from "./yaml.js";
import { resolveVars } from "./openapi.js";

const TEXT_BLOCKS = /^(body|body:(json|text|xml|sparql|graphql|graphql:vars)|script:.*|tests|docs|example)$/;
const METHOD_BLOCKS = ["get", "post", "put", "delete", "patch", "options", "head", "connect", "trace"];
const BODY_MODES = { json: "json", text: "text", xml: "xml", sparql: "sparql", formUrlEncoded: "form", "form-urlencoded": "form", multipartForm: "multipart", "multipart-form": "multipart", graphql: "graphql", file: "file" };
const CONTENT_TYPES = { json: "application/json", text: "text/plain", xml: "application/xml", sparql: "application/sparql-query", form: "application/x-www-form-urlencoded", graphql: "application/json" };
const SKIP = ["node_modules", ".git"];
// How to send a token without it being saved: in a variable of yours (memory
// only), which a header names; the header's text is kept with the draft.
export const TOKEN_HINT = "To send a token from here, add the header Authorization: Bearer {{token}} under Headers and set token under Variables: yours stay in memory, while a header's own text is saved with the request's draft.";

// ------------------------------------------------------------ .bru files

// The blocks of a .bru file: name { pairs or text } and name [ list ]. A block
// ends at a } (or ]) at the start of a line; what is inside is indented.
export function parseBru(text) {
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const head = /^([A-Za-z][\w:.-]*)\s*([{[])\s*$/.exec(lines[i]);
    if (!head) continue;
    const close = head[2] === "{" ? "}" : "]";
    const body = [];
    let j = i + 1;
    while (j < lines.length && lines[j].trimEnd() !== close) body.push(lines[j++]);
    if (j >= lines.length) throw new Error(`the ${head[1]} block is not closed`);
    const name = head[1];
    if (close === "]") blocks.push({ name, list: listItems(body) });
    else if (TEXT_BLOCKS.test(name)) blocks.push({ name, text: textBlock(body) });
    else blocks.push({ name, pairs: pairs(body) });
    i = j;
  }
  return blocks;
}

function textBlock(lines) {
  let start = 0;
  while (start < lines.length && !lines[start].trim()) start++;
  return lines.slice(start).map((l) => l.replace(/^ {2}/, "")).join("\n").replace(/\s+$/, "");
}

function listItems(lines) {
  return lines.join("\n").split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
}

// key: value lines. A ~ before the key turns it off; a key in quotes may hold
// a colon or spaces; ''' starts a value on several lines; @annotations above
// a pair are skipped.
function pairs(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/^\s+/, "");
    if (!line) continue;
    if (/^@[^\s():]+(\(.*\))?\s*$/.test(line)) continue;
    if (/^@[^\s():]+\('''/.test(line)) { while (i < lines.length && !lines[i].includes("''')")) i++; continue; }
    let enabled = true, rest = line, name;
    if (rest.startsWith("~")) { enabled = false; rest = rest.slice(1); }
    if (rest.startsWith('"')) {
      let k = 1, key = "";
      while (k < rest.length && rest[k] !== '"') { if (rest[k] === "\\" && rest[k + 1] === '"') { key += '"'; k += 2; } else key += rest[k++]; }
      name = key;
      rest = rest.slice(k + 1).replace(/^\s*:/, "");
    } else {
      const colon = rest.indexOf(":");
      if (colon < 0) continue;
      name = rest.slice(0, colon).trim();
      rest = rest.slice(colon + 1);
    }
    let value = rest.trim();
    if (/^'''\s*$/.test(value)) {
      const text = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith("'''"); i++) text.push(lines[i].slice(4));
      value = text.join("\n").trim();
    } else if (value === "[") {
      const items = [];
      for (i++; i < lines.length && lines[i].trim() !== "]"; i++) if (lines[i].trim()) items.push(lines[i].trim());
      value = items;
    }
    out.push({ name, value, enabled });
  }
  return out;
}

const block = (blocks, name) => blocks.find((b) => b.name === name);
const dict = (blocks, name) => Object.fromEntries((block(blocks, name)?.pairs ?? []).filter((p) => p.enabled).map((p) => [p.name, p.value]));
const kv = (b) => (b?.pairs ?? []).map(({ name, value, enabled }) => ({ name, value: String(value), enabled }));

function bruAuth(blocks, mode) {
  const m = mode || "none";
  const d = dict(blocks, `auth:${m}`);
  if (m === "bearer") return { mode: m, token: d.token ?? "" };
  if (m === "basic") return { mode: m, username: d.username ?? "", password: d.password ?? "" };
  if (m === "apikey") return { mode: m, key: d.key ?? "", value: d.value ?? "", placement: d.placement === "queryparams" ? "query" : "header" };
  return { mode: m };
}

function bruBody(blocks, mode) {
  const m = BODY_MODES[mode] ?? "none";
  if (m === "none" || m === "file") return { mode: m };
  if (m === "form") return { mode: m, pairs: kv(block(blocks, "body:form-urlencoded")) };
  if (m === "multipart") return { mode: m };
  if (m === "graphql") return { mode: m, query: block(blocks, "body:graphql")?.text ?? "", variables: block(blocks, "body:graphql:vars")?.text ?? "" };
  return { mode: m, text: block(blocks, `body:${m}`)?.text ?? "" };
}

function hasScripts(blocks) {
  return blocks.some((b) => (/^script:/.test(b.name) || b.name === "tests") && b.text?.trim());
}

// One request in a .bru file.
export function readBruItem(text) {
  const blocks = parseBru(text);
  const meta = dict(blocks, "meta");
  const custom = block(blocks, "http");
  const verb = METHOD_BLOCKS.find((m) => block(blocks, m));
  const other = ["grpc", "ws"].find((m) => block(blocks, m));
  const head = dict(blocks, verb ?? (custom ? "http" : other ?? ""));
  return {
    name: meta.name ?? "", type: meta.type ?? (other === "ws" ? "websocket" : other ?? "http"), seq: Number(meta.seq) || 0,
    method: String(verb ?? head.method ?? "GET").toUpperCase(), url: head.url ?? "",
    params: [...["query", "params:query"].flatMap((n) => kv(block(blocks, n)).map((p) => ({ ...p, type: "query" }))), ...kv(block(blocks, "params:path")).map((p) => ({ ...p, type: "path" }))],
    headers: kv(block(blocks, "headers")),
    body: bruBody(blocks, head.body),
    auth: bruAuth(blocks, head.auth),
    vars: kv(block(blocks, "vars:pre-request")),
    docs: block(blocks, "docs")?.text ?? "",
    scripts: hasScripts(blocks),
    known: Boolean(verb || custom || other),
  };
}

// collection.bru or folder.bru: what its requests inherit.
function readBruRoot(text) {
  const blocks = parseBru(text);
  const meta = dict(blocks, "meta");
  const mode = dict(blocks, "auth").mode;
  return { name: meta.name ?? "", seq: Number(meta.seq) || 0, headers: kv(block(blocks, "headers")), auth: mode ? bruAuth(blocks, mode) : { mode: "inherit" }, vars: kv(block(blocks, "vars:pre-request")), scripts: hasScripts(blocks) };
}

// ------------------------------------------------------------ YAML files

const yamlList = (list) => (Array.isArray(list) ? list : []).filter((e) => e && typeof e === "object").map((e) => ({ name: String(e.name ?? ""), value: e.value === undefined || e.value === null ? "" : typeof e.value === "object" ? String(e.value.data ?? "") : String(e.value), enabled: e.disabled !== true }));
const text = (v) => (typeof v === "string" ? v : v && typeof v === "object" && typeof v.content === "string" ? v.content : "");

function yamlAuth(auth) {
  if (auth === "inherit") return { mode: "inherit" };
  if (!auth || typeof auth !== "object") return { mode: "none" };
  const m = String(auth.type ?? "none");
  if (m === "bearer") return { mode: m, token: String(auth.token ?? "") };
  if (m === "basic") return { mode: m, username: String(auth.username ?? ""), password: String(auth.password ?? "") };
  if (m === "apikey") return { mode: m, key: String(auth.key ?? ""), value: String(auth.value ?? ""), placement: auth.placement === "query" ? "query" : "header" };
  return { mode: m };
}

function yamlBody(body) {
  if (!body || typeof body !== "object") return { mode: "none" };
  const m = BODY_MODES[body.type] ?? "none";
  if (m === "form") return { mode: m, pairs: yamlList(body.data) };
  if (m === "multipart" || m === "file" || m === "none") return { mode: m };
  return { mode: m, text: String(body.data ?? "") };
}

// One request in Bruno's YAML format.
export function readYamlItem(source) {
  const doc = parseYAML(String(source));
  if (!doc || typeof doc !== "object" || !doc.info || typeof doc.info !== "object") throw new Error("not a Bruno request: no info");
  const type = String(doc.info.type ?? "http");
  const req = (type === "graphql" ? doc.graphql : type === "http" ? doc.http : null) ?? {};
  const body = type === "graphql" ? { mode: "graphql", query: String(req.body?.query ?? ""), variables: String(req.body?.variables ?? "") } : yamlBody(req.body);
  return {
    name: String(doc.info.name ?? ""), type, seq: Number(doc.info.seq) || 0,
    method: String(req.method ?? (type === "graphql" ? "POST" : "GET")).toUpperCase(), url: String(req.url ?? ""),
    params: yamlList(req.params).map((p, i) => ({ ...p, type: req.params[i]?.type === "path" ? "path" : "query" })),
    headers: yamlList(req.headers), body, auth: yamlAuth(req.auth),
    vars: yamlList(doc.runtime?.variables),
    docs: text(doc.docs),
    scripts: (Array.isArray(doc.runtime?.scripts) && doc.runtime.scripts.some((s) => String(s?.code ?? "").trim())),
    known: type === "http" || type === "graphql" || type === "grpc" || type === "websocket" || type === "folder",
  };
}

// opencollection.yml or folder.yml: what its requests inherit.
function readYamlRoot(source) {
  const doc = parseYAML(String(source)) ?? {};
  const req = doc.request ?? {};
  return {
    name: String(doc.info?.name ?? ""), seq: Number(doc.info?.seq) || 0, headers: yamlList(req.headers), auth: req.auth === undefined ? { mode: "inherit" } : yamlAuth(req.auth), vars: yamlList(req.variables),
    scripts: Array.isArray(req.scripts) && req.scripts.some((s) => String(s?.code ?? "").trim()),
    ignore: doc.extensions?.bruno?.ignore, defaultEnvironment: typeof doc.extensions?.bruno?.defaultEnvironment === "string" ? doc.extensions.bruno.defaultEnvironment : null,
  };
}

// ------------------------------------------------------------ environments

// An environment: its variables (the ones turned on) and the names of its
// secrets, whose values Bruno keeps outside the collection.
export function readEnvironment(source, fileName) {
  const base = fileName.split("/").pop().replace(/\.(bru|ya?ml)$/, "");
  if (fileName.endsWith(".bru")) {
    const blocks = parseBru(source);
    return { name: base, vars: kv(block(blocks, "vars")).filter((v) => v.enabled).map((v) => [v.name, v.value]), secrets: (block(blocks, "vars:secret")?.list ?? []).filter((s) => !s.startsWith("~")) };
  }
  const doc = parseYAML(String(source)) ?? {};
  const all = (Array.isArray(doc.variables) ? doc.variables : []).filter((v) => v && typeof v === "object" && v.disabled !== true);
  return { name: String(doc.name ?? base), vars: all.filter((v) => v.secret !== true).map((v) => [String(v.name ?? ""), v.value === undefined || v.value === null ? "" : String(v.value)]), secrets: all.filter((v) => v.secret === true).map((v) => String(v.name ?? "")) };
}

// ------------------------------------------------------------ requests

// :name path segments filled in, encoded; the rest of the URL as it is.
export function fillPathParams(url, values) {
  const q = url.search(/[?#]/);
  const path = q < 0 ? url : url.slice(0, q), rest = q < 0 ? "" : url.slice(q);
  return path.replace(/\/:([A-Za-z_][\w.-]*)(?=\/|$)/g, (m, name) => (values[name] !== undefined && values[name] !== "" ? "/" + encodeURIComponent(values[name]) : m)) + rest;
}

// A form body: the pairs that are on, encoded, with {{variables}} kept whole.
export function formBody(list) {
  const enc = (s) => String(s).split(/(\{\{[^}]*\}\})/).map((part, i) => (i % 2 ? part : encodeURIComponent(part))).join("");
  return list.filter((p) => p.enabled).map((p) => `${enc(p.name)}=${enc(p.value)}`).join("&");
}

// Whether a draft of a request is still what the collection has. Then no
// draft is kept, so changes made to the file in Bruno (or by git) show.
export function sameAsCollection(op, draft) {
  const b = op.bruno;
  return draft.url === b.url
    && (draft.body ?? "") === (op.body?.text ?? "")
    && JSON.stringify(draft.headers ?? []) === JSON.stringify(b.headers)
    && op.parameters.every((p) => (draft.values?.[`path:${p.name}`] ?? "") === (p.example ?? ""));
}

// The folders a collection's top file tells Bruno to leave out.
export function collectionIgnore(format, topText) {
  const list = safe(() => (format === "bru" ? JSON.parse(topText)?.ignore : parseYAML(String(topText))?.extensions?.bruno?.ignore));
  return Array.isArray(list) ? list.map(String) : [];
}

// The files of a collection to read: requests, folders, environments and the
// top file, without .env, hidden folders, node_modules or the ignored ones.
export function collectionFiles(format, rels, ignore = []) {
  const skip = new Set([...SKIP, ...ignore]);
  return rels.filter((rel) => {
    const parts = rel.split("/");
    if (parts.some((p) => p.startsWith(".") || skip.has(p))) return false;
    if (format === "bru") return rel === "bruno.json" || rel.endsWith(".bru");
    return /\.ya?ml$/.test(rel);
  });
}

// ------------------------------------------------------------ the collection

// A collection from its files ([{ rel, text }], paths relative to its top).
export function readCollection(files) {
  const byRel = new Map(files.map((f) => [f.rel, f.text]));
  const format = byRel.has("opencollection.yml") ? "yml" : byRel.has("bruno.json") ? "bru" : null;
  if (!format) throw new Error("not a Bruno collection: no bruno.json or opencollection.yml");
  let title = "", top;
  if (format === "bru") {
    let config = {};
    try { config = JSON.parse(byRel.get("bruno.json")); } catch { config = {}; }
    title = String(config?.name ?? "");
    top = byRel.has("collection.bru") ? safe(() => readBruRoot(byRel.get("collection.bru"))) : null;
  } else {
    top = safe(() => readYamlRoot(byRel.get("opencollection.yml")));
    title = top?.name ?? "";
  }
  title ||= "Bruno collection";
  top ??= { headers: [], auth: { mode: "none" }, vars: [] };
  const ext = format === "bru" ? ".bru" : ".yml";
  const isRoot = (rel) => rel === "bruno.json" || rel === "collection.bru" || rel === "opencollection.yml";
  const isFolderFile = (rel) => /(^|\/)folder\.(bru|ya?ml)$/.test(rel);
  const folders = new Map();
  for (const [rel, source] of byRel) {
    if (!isFolderFile(rel)) continue;
    const dir = rel.slice(0, rel.lastIndexOf("/"));
    const root = safe(() => (format === "bru" ? readBruRoot(source) : readYamlRoot(source)));
    if (root) folders.set(dir, root);
  }
  const environments = [], skipped = [], items = [];
  for (const [rel, source] of byRel) {
    if (isRoot(rel) || isFolderFile(rel)) continue;
    if (rel.startsWith("environments/")) {
      const env = safe(() => readEnvironment(source, rel));
      if (env) environments.push(env); else skipped.push({ rel, reason: "not an environment Bruno could read" });
      continue;
    }
    if (format === "bru" ? !rel.endsWith(".bru") : !/\.ya?ml$/.test(rel)) continue;
    let item;
    try { item = format === "bru" ? readBruItem(source) : readYamlItem(source); } catch (e) { skipped.push({ rel, reason: String(e?.message ?? e) }); continue; }
    if (!item.known) { skipped.push({ rel, reason: "not a request" }); continue; }
    if (item.type === "folder") continue;
    if (item.type !== "http" && item.type !== "graphql") { skipped.push({ rel, reason: `a ${item.type} request, which this client does not send` }); continue; }
    items.push({ rel, item });
  }
  const chain = (rel) => {
    const parts = rel.split("/").slice(0, -1), out = [];
    for (let i = 1; i <= parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      const f = folders.get(dir);
      out.push({ dir, name: f?.name || parts[i - 1], seq: f?.seq ?? 0, root: f });
    }
    return out;
  };
  // The tree as Bruno's sidebar has it: in each folder its folders first
  // (sortFolders), then its requests by seq. Folders with nothing in them too.
  const nodes = new Map();
  const node = (dir) => {
    if (nodes.has(dir)) return nodes.get(dir);
    const f = folders.get(dir);
    const n = { dir, name: f?.name || dir.slice(dir.lastIndexOf("/") + 1), seq: f?.seq ?? 0, folders: [], requests: [] };
    nodes.set(dir, n);
    if (dir) node(dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : "").folders.push(n);
    return n;
  };
  const tree = node("");
  for (const dir of folders.keys()) node(dir);
  for (const entry of items) node(entry.rel.includes("/") ? entry.rel.slice(0, entry.rel.lastIndexOf("/")) : "").requests.push(entry);
  const operations = [];
  const order = (n) => {
    n.folders = sortFolders(n.folders);
    n.requests.sort((a, b) => (a.item.seq || 0) - (b.item.seq || 0) || (a.item.name || a.rel).localeCompare(b.item.name || b.rel));
    for (const f of n.folders) order(f);
    for (const { rel, item } of n.requests) operations.push(operation(rel, item, chain(rel), top, title, ext));
    n.requests = n.requests.map((r) => r.rel);
  };
  order(tree);
  skipped.sort((a, b) => (a.rel < b.rel ? -1 : 1));
  environments.sort((a, b) => a.name.localeCompare(b.name));
  return {
    kind: "bruno", format, title, version: format === "bru" ? "Bruno collection" : "Bruno collection (YAML)", apiVersion: "", description: "",
    servers: [], schemes: {}, operations, environments, skipped, tree,
    vars: top.vars.filter((v) => v.enabled).map((v) => [v.name, v.value]),
    defaultEnvironment: top.defaultEnvironment ?? null,
  };
}

function safe(read) { try { return read(); } catch { return null; } }

// Bruno's order of folders: by name, then each folder with a seq (a whole
// number above 0) put at that place, folders of the same seq together.
export function sortFolders(list) {
  const valid = (seq) => Number.isInteger(seq) && seq > 0;
  const byName = [...list].sort((a, b) => (a.name && b.name && a.name.localeCompare(b.name)) || 0);
  const out = byName.filter((f) => !valid(f.seq));
  for (const f of byName.filter((f) => valid(f.seq)).sort((a, b) => a.seq - b.seq)) {
    const at = f.seq - 1;
    const there = out[at];
    if ((Array.isArray(there) ? there[0]?.seq : there?.seq) === f.seq) out.splice(at, 1, Array.isArray(there) ? [...there, f] : [there, f]);
    else out.splice(at, 0, f);
  }
  return out.flat();
}

// The rows of the tree to draw: folders (open when their dir is in open) and
// requests (by key), each with its depth. A filter keeps the requests whose
// method, name, URL or folders hold every word, and opens the folders above.
export function treeRows(spec, open, filter = "") {
  const words = String(filter).toLowerCase().split(/\s+/).filter(Boolean);
  const ops = new Map(spec.operations.map((o) => [o.key, o]));
  const rowsOf = (n, depth, path) => {
    const out = [];
    for (const f of n.folders) {
      const inner = words.length || open.has(f.dir) ? rowsOf(f, depth + 1, [...path, f.name]) : [];
      if (words.length && !inner.length) continue;
      out.push({ type: "folder", dir: f.dir, name: f.name, depth, open: Boolean(words.length) || open.has(f.dir) }, ...inner);
    }
    for (const key of n.requests) {
      const op = ops.get(key);
      if (!op) continue;
      if (words.length && !words.every((w) => `${op.method} ${op.summary} ${op.bruno?.url ?? ""} ${path.join(" ")}`.toLowerCase().includes(w))) continue;
      out.push({ type: "request", key, depth });
    }
    return out;
  };
  return spec.tree ? rowsOf(spec.tree, 0, []) : [];
}

// ------------------------------------------------------------ variables

// text with each of values (four characters or more), as written or
// URL-encoded, shown as •••: for what is kept, like a URL in the history.
export function hideValues(text, values) {
  let out = String(text);
  const forms = [...new Set(values.filter((v) => typeof v === "string" && v.length >= 4).flatMap((v) => [v, encodeURIComponent(v), encodeURI(v)]))].sort((a, b) => b.length - a.length);
  for (const form of forms) out = out.split(form).join("•••");
  return out;
}

const PROCESS_ENV = /\{\{\s*process\.env\.([\w.-]+)\s*\}\}/g;

// A .env file as dotenv reads it: NAME=value lines, export before the name
// allowed, '…' kept as written, "…" with \n, and # starting a comment after
// an unquoted value.
export function parseDotenv(text) {
  const out = {};
  for (const line of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const value = m[2], q = value[0];
    const end = q === '"' || q === "'" || q === "`" ? value.indexOf(q, 1) : -1;
    if (end > 0) out[m[1]] = q === '"' ? value.slice(1, end).replace(/\\n/g, "\n").replace(/\\r/g, "\r") : value.slice(1, end);
    else out[m[1]] = value.replace(/(^|\s+)#.*$/, "").trim();
  }
  return out;
}

// The values {{name}} takes in a Bruno request, as Bruno decides them: the
// collection's variables, the environment's (its {{process.env.NAME}} filled
// in from the .env first), the folders' from the outside in, the request's,
// then yours (Bruno's runtime variables) over all. Each value is filled in
// with the others. rows: every variable by where it comes from, the one that
// wins first; missingEnv: the process.env names the .env doesn't have.
export function variables({ collection = [], environment = null, folders = [], request = [], yours = [], dotenv = null } = {}) {
  const env = dotenv ?? {};
  const mine = yours.map(([n, v]) => [String(n).trim(), v]).filter(([n]) => n);
  const fromDotenv = (value) => String(value).replace(PROCESS_ENV, (m, name) => (env[name] !== undefined ? env[name] : m));
  const environmentVars = (environment?.vars ?? []).map(([n, v]) => [n, fromDotenv(v)]);
  const combined = Object.fromEntries([...collection, ...environmentVars, ...folders.flatMap((f) => f.vars), ...request, ...mine]);
  for (const [name, value] of Object.entries(env)) combined[`process.env.${name}`] = value;
  const secrets = new Set(environment?.secrets ?? []);
  const layers = [
    { source: "yours", label: "Yours", vars: mine },
    { source: "request", label: "This request", vars: request },
    ...[...folders].reverse().map((f) => ({ source: "folder", label: `Folder ${f.name}`, vars: f.vars })),
    ...(environment ? [{ source: "environment", label: `Environment ${environment.name}`, vars: [...environment.vars, ...[...secrets].filter((s) => !environment.vars.some(([n]) => n === s)).map((s) => [s, ""])] }] : []),
    { source: "collection", label: "Collection", vars: collection },
  ];
  // Missing: what the .env lacks for a value that is used, not one that
  // another layer's value takes the place of.
  const seen = new Set(), rows = [], missing = new Set();
  for (const layer of layers) {
    for (const [name, value] of layer.vars) {
      const overridden = seen.has(name);
      rows.push({ source: layer.source, label: layer.label, name, value: String(value), fromDotenv: new RegExp(PROCESS_ENV.source).test(String(value)), secret: secrets.has(name), overridden });
      if (!overridden) for (const m of String(value).matchAll(PROCESS_ENV)) if (env[m[1]] === undefined) missing.add(m[1]);
      seen.add(name);
    }
  }
  return { values: resolveVars(combined), rows, missingEnv: [...missing] };
}

function operation(rel, item, folders, top, title, ext) {
  // Headers from the collection down to the request; a later one of the same
  // name takes the earlier one's place.
  const headers = [];
  for (const h of [...top.headers, ...folders.flatMap((f) => f.root?.headers ?? []), ...item.headers]) {
    if (!h.enabled || !h.name.trim()) continue;
    const at = headers.findIndex(([n]) => n.toLowerCase() === h.name.toLowerCase());
    if (at >= 0) headers.splice(at, 1);
    headers.push([h.name, h.value]);
  }
  // Auth: the request's own, or inherited from the nearest folder that sets
  // one, else the collection's.
  let auth = item.auth, from = "this request";
  if (auth.mode === "inherit") {
    auth = { mode: "none" };
    from = "";
    for (const f of [...folders].reverse()) {
      const a = f.root?.auth;
      if (a && a.mode !== "inherit") { auth = a; from = `folder ${f.name}`; break; }
    }
    if (!from) { auth = top.auth.mode === "inherit" ? { mode: "none" } : top.auth; from = "the collection"; }
  }
  const scheme = auth.mode === "bearer" ? { scheme: { name: "bearer", type: "bearer", in: "header", param: "" }, value: auth.token }
    : auth.mode === "basic" ? { scheme: { name: "basic", type: "basic", in: "header", param: "" }, value: `${auth.username}:${auth.password}` }
    : auth.mode === "apikey" ? { scheme: { name: "apikey", type: "apiKey", in: auth.placement, param: auth.key }, value: auth.value }
    : null;
  // Variables kept apart by where they are set, for variables() to weigh.
  const on = (list) => (list ?? []).filter((v) => v.enabled && v.name).map((v) => [v.name, v.value]);
  const layers = { folders: folders.map((f) => ({ name: f.name, vars: on(f.root?.vars) })).filter((f) => f.vars.length), request: on(item.vars) };
  const notes = [];
  const scripted = [top.scripts && "the collection", ...folders.filter((f) => f.root?.scripts).map((f) => `folder ${f.name}`), item.scripts && "this request"].filter(Boolean);
  if (scripted.length) notes.push(`The scripts and tests of ${scripted.join(", ").replace(/, ([^,]*)$/, " and $1")} are not run by this client, so what they do (sign in, set variables) doesn't happen here: Open in Bruno, beside Close, opens the collection in a Bruno of its own, which runs them. ${TOKEN_HINT}`);
  if (item.body.mode === "multipart") notes.push("Multipart form bodies are not sent by this client.");
  if (item.body.mode === "file") notes.push("File bodies are not sent by this client.");
  const unsupportedAuth = scheme || auth.mode === "none" ? null : auth.mode;
  if (unsupportedAuth) notes.push(`It uses Bruno's ${unsupportedAuth} auth, which this client does not do: add the header under Headers.`);
  let body = null;
  const m = item.body.mode;
  if (CONTENT_TYPES[m]) {
    const textBody = m === "form" ? formBody(item.body.pairs) : m === "graphql" ? `{"query":${JSON.stringify(item.body.query)},"variables":${item.body.variables.trim() || "{}"}}` : item.body.text;
    body = { contentTypes: [CONTENT_TYPES[m]], contentType: CONTENT_TYPES[m], text: textBody, required: false };
  }
  return {
    key: rel, method: item.method, path: item.url, operationId: "", summary: item.name || rel.split("/").pop().replace(ext, ""),
    description: item.docs, tags: [folders.map((f) => f.name).join(" / ") || title], deprecated: false,
    parameters: item.params.filter((p) => p.type === "path" && p.enabled).map((p) => ({ name: p.name, in: "path", required: true, description: "", schema: null, example: p.value })),
    body, responses: [], security: [],
    bruno: { url: item.url, headers, auth: scheme ? { ...scheme, from } : null, unsupportedAuth, layers, notes },
  };
}
