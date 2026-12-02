// OpenAPI 3.x and Swagger 2.0, read into what the API client shows and
// sends: servers, operations with their parameters and bodies, auth schemes,
// and example bodies made from schemas. Also the request itself: variables
// filled in, the URL built, and the curl config that sends it. Imports only
// the YAML reader, so the tests run it under node.
import { parseYAML } from "./yaml.js";

export const METHODS = ["get", "post", "put", "patch", "delete", "head", "options", "trace"];

// Reads a spec from text, JSON or YAML.
export function readSpec(text) {
  const trimmed = String(text).trim();
  const doc = trimmed.startsWith("{") ? JSON.parse(trimmed) : parseYAML(trimmed);
  if (!doc || typeof doc !== "object") throw new Error("not an OpenAPI document");
  if (!doc.openapi && !doc.swagger) throw new Error("not an OpenAPI document: no openapi or swagger field");
  return model(doc);
}

// "#/components/schemas/Pet" in this document. Other documents are not read.
export function resolve(doc, node, seen = new Set()) {
  let at = node;
  while (at && typeof at === "object" && typeof at.$ref === "string") {
    if (seen.has(at.$ref) || !at.$ref.startsWith("#/")) return { ...at, unresolved: at.$ref };
    seen.add(at.$ref);
    let target = doc;
    for (const part of at.$ref.slice(2).split("/")) {
      target = target?.[part.replace(/~1/g, "/").replace(/~0/g, "~")];
    }
    if (target === undefined) return { unresolved: at.$ref };
    at = target;
  }
  return at;
}

function model(doc) {
  const v2 = Boolean(doc.swagger);
  const spec = {
    doc, version: v2 ? `Swagger ${doc.swagger}` : `OpenAPI ${doc.openapi}`,
    title: doc.info?.title ?? "API", description: doc.info?.description ?? "", apiVersion: doc.info?.version ?? "",
    servers: [], operations: [], schemes: {},
  };
  if (v2) {
    const host = doc.host ?? "localhost";
    for (const scheme of doc.schemes?.length ? doc.schemes : ["https"]) spec.servers.push({ url: `${scheme}://${host}${doc.basePath ?? ""}`, description: "" });
  } else {
    for (const s of doc.servers ?? []) spec.servers.push({ url: serverUrl(s), description: s.description ?? "" });
  }
  if (!spec.servers.length) spec.servers.push({ url: "http://localhost", description: "no server in the spec" });

  const schemes = v2 ? doc.securityDefinitions ?? {} : doc.components?.securitySchemes ?? {};
  for (const [name, raw] of Object.entries(schemes)) spec.schemes[name] = schemeOf(name, resolve(doc, raw));

  for (const [path, rawItem] of Object.entries(doc.paths ?? {})) {
    const item = resolve(doc, rawItem) ?? {};
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      spec.operations.push(operation(doc, v2, path, method, item, op));
    }
  }
  return spec;
}

// A server's URL with its variables at their defaults.
export function serverUrl(server) {
  return String(server.url ?? "").replace(/\{([^}]+)\}/g, (_m, name) => server.variables?.[name]?.default ?? `{${name}}`);
}

function schemeOf(name, s) {
  const type = s.type === "http" ? (String(s.scheme).toLowerCase() === "basic" ? "basic" : "bearer") : s.type === "basic" ? "basic" : s.type === "apiKey" ? "apiKey" : "bearer";
  return { name, type, in: s.in ?? "header", param: s.name ?? "", description: s.description ?? "", original: s.type };
}

function operation(doc, v2, path, method, item, op) {
  const params = new Map();
  for (const raw of [...(item.parameters ?? []), ...(op.parameters ?? [])]) {
    const p = resolve(doc, raw);
    if (p?.name) params.set(`${p.in}:${p.name}`, p);
  }
  const parameters = [];
  let body = null;
  const form = [];
  for (const p of params.values()) {
    if (v2 && p.in === "body") {
      body = { contentTypes: op.consumes ?? doc.consumes ?? ["application/json"], required: Boolean(p.required), schema: resolve(doc, p.schema) };
      continue;
    }
    if (v2 && p.in === "formData") { form.push(p); continue; }
    const schema = resolve(doc, p.schema ?? (v2 ? { type: p.type, enum: p.enum, default: p.default, items: p.items } : null));
    parameters.push({ name: p.name, in: p.in, required: Boolean(p.required || p.in === "path"), description: p.description ?? "",
      // An optional parameter starts empty unless the spec gives a value for it.
      schema, example: p.example ?? firstExample(p.examples) ?? schema?.example ?? schema?.default ?? (p.required && schema?.enum ? schema.enum[0] : undefined) });
  }
  if (!v2 && op.requestBody) {
    const rb = resolve(doc, op.requestBody);
    const content = rb?.content ?? {};
    const types = Object.keys(content);
    const type = types.find((t) => /json/i.test(t)) ?? types[0] ?? "application/json";
    const media = content[type] ?? {};
    body = { contentTypes: types.length ? types : ["application/json"], required: Boolean(rb?.required), schema: resolve(doc, media.schema),
      example: media.example ?? firstExample(media.examples, doc) };
  }
  if (form.length) body = { contentTypes: ["application/x-www-form-urlencoded"], required: form.some((p) => p.required), schema: { type: "object", properties: Object.fromEntries(form.map((p) => [p.name, { type: p.type }])) } };
  if (body) {
    body.contentType = body.contentTypes.find((t) => /json/i.test(t)) ?? body.contentTypes[0];
    body.text = body.example !== undefined ? pretty(body.example) : bodyExample(body, doc);
  }
  const responses = Object.entries(op.responses ?? {}).map(([code, r]) => ({ code, description: resolve(doc, r)?.description ?? "" }));
  const security = (op.security ?? doc.security ?? []).flatMap((req) => Object.keys(req));
  return {
    key: `${method.toUpperCase()} ${path}`, method: method.toUpperCase(), path, operationId: op.operationId ?? "",
    summary: op.summary ?? "", description: op.description ?? "", tags: op.tags?.length ? op.tags : ["default"],
    deprecated: Boolean(op.deprecated), parameters, body, responses, security,
  };
}

function firstExample(examples, doc) {
  if (!examples || typeof examples !== "object") return undefined;
  const first = Object.values(examples)[0];
  const ex = doc ? resolve(doc, first) : first;
  return ex && typeof ex === "object" && "value" in ex ? ex.value : ex;
}

function pretty(value) { return typeof value === "string" ? value : JSON.stringify(value, null, 2); }

function bodyExample(body, doc) {
  if (!body.schema) return "";
  const value = exampleFor(body.schema, doc);
  if (/x-www-form-urlencoded/.test(body.contentType) && value && typeof value === "object") {
    return Object.entries(value).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(typeof v === "object" ? JSON.stringify(v) : v)}`).join("&");
  }
  return pretty(value);
}

// An example value for a schema: its example or default, else one made from
// its type, following $refs, allOf, oneOf and anyOf, and stopping at depth.
export function exampleFor(schema, doc, depth = 0, seen = new Set()) {
  const s = resolve(doc, schema);
  if (!s || typeof s !== "object" || depth > 8) return null;
  const ref = schema?.$ref;
  if (ref) { if (seen.has(ref)) return null; seen = new Set(seen).add(ref); }
  if (s.example !== undefined) return s.example;
  if (s.examples !== undefined && Array.isArray(s.examples) && s.examples.length) return s.examples[0];
  if (s.default !== undefined) return s.default;
  if (s.const !== undefined) return s.const;
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
  if (Array.isArray(s.allOf)) {
    const merged = {};
    for (const part of s.allOf) {
      const v = exampleFor(part, doc, depth + 1, seen);
      if (v && typeof v === "object" && !Array.isArray(v)) Object.assign(merged, v);
    }
    const own = s.properties ? exampleFor({ ...s, allOf: undefined }, doc, depth + 1, seen) : {};
    return { ...merged, ...(own && typeof own === "object" ? own : {}) };
  }
  for (const k of ["oneOf", "anyOf"]) if (Array.isArray(s[k]) && s[k].length) return exampleFor(s[k][0], doc, depth + 1, seen);
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type ?? (s.properties ? "object" : s.items ? "array" : undefined);
  switch (type) {
    case "object": {
      const out = {};
      for (const [name, prop] of Object.entries(s.properties ?? {})) {
        if (resolve(doc, prop)?.readOnly) continue;
        out[name] = exampleFor(prop, doc, depth + 1, seen);
      }
      return out;
    }
    case "array": return s.items ? [exampleFor(s.items, doc, depth + 1, seen)] : [];
    case "integer": return s.minimum ?? 0;
    case "number": return s.minimum ?? 0;
    case "boolean": return false;
    case "string":
      switch (s.format) {
        case "date-time": return "2026-01-01T00:00:00Z";
        case "date": return "2026-01-01";
        case "email": return "user@example.com";
        case "uuid": return "00000000-0000-0000-0000-000000000000";
        case "uri": case "url": return "https://example.com";
        case "binary": case "byte": return "";
        default: return "string";
      }
    default: return null;
  }
}

// ------------------------------------------------------------ requests

// {{name}} becomes the variable's value; unknown names stay as they are.
export function substitute(text, vars) {
  return String(text ?? "").replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (m, name) => (vars[name] !== undefined && vars[name] !== null ? String(vars[name]) : m));
}

// The variables with the ones their values use filled in, as Bruno does
// (baseUrl: https://{{region}}.api.test). Five rounds at most, so a loop ends.
export function resolveVars(vars) {
  let out = { ...vars };
  for (let round = 0; round < 5; round++) {
    const next = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, substitute(v, out)]));
    if (Object.keys(next).every((k) => next[k] === out[k])) return next;
    out = next;
  }
  return out;
}

// Bruno's dynamic variables ({{$guid}}, {{$timestamp}}, …) a text uses:
// this client does not fill them in.
export function dynamicVars(texts) {
  const found = new Set();
  for (const t of texts) for (const m of String(t ?? "").matchAll(/\{\{\s*(\$[\w.-]+)\s*\}\}/g)) found.add(m[1]);
  return [...found];
}

// The variables a text uses that have no value.
export function missingVars(texts, vars) {
  const missing = new Set();
  for (const t of texts) for (const m of String(t ?? "").matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)) if (vars[m[1]] === undefined || vars[m[1]] === "") missing.add(m[1]);
  return [...missing];
}

// The request to send: { method, url, headers: [[name, value]], body, user }.
// values holds what was typed for each parameter ("query:limit"), headers the
// extra headers, auth the value for the scheme in use.
export function buildRequest({ op, base, values = {}, headers = [], body = "", contentType = "", auth = null, vars = {} }) {
  const sub = (t) => substitute(t, vars);
  let path = op.path;
  const query = [];
  const out = [];
  for (const p of op.parameters) {
    const raw = values[`${p.in}:${p.name}`];
    if (raw === undefined || raw === "") continue;
    const value = sub(raw);
    if (p.in === "path") path = path.split(`{${p.name}}`).join(encodeURIComponent(value));
    else if (p.in === "query") query.push(`${encodeURIComponent(p.name)}=${encodeURIComponent(value)}`);
    else if (p.in === "header") out.push([p.name, value]);
    else if (p.in === "cookie") out.push(["Cookie", `${p.name}=${value}`]);
  }
  let user = null;
  if (auth?.scheme && auth.value) {
    const value = sub(auth.value);
    const s = auth.scheme;
    if (s.type === "bearer") out.push(["Authorization", `Bearer ${value}`]);
    else if (s.type === "basic") user = value;
    else if (s.type === "apiKey" && s.in === "header") out.push([s.param, value]);
    else if (s.type === "apiKey" && s.in === "query") query.push(`${encodeURIComponent(s.param)}=${encodeURIComponent(value)}`);
    else if (s.type === "apiKey" && s.in === "cookie") out.push(["Cookie", `${s.param}=${value}`]);
  }
  for (const [name, value] of headers) if (name.trim()) out.push([sub(name).trim(), sub(value)]);
  const hasBody = Boolean(op.body) || body.trim() !== "";
  if (hasBody && body !== "" && contentType && !out.some(([n]) => n.toLowerCase() === "content-type")) out.push(["Content-Type", contentType]);
  let url = sub(base).replace(/\/+$/, "") + path;
  if (query.length) url += (url.includes("?") ? "&" : "?") + query.join("&");
  return { method: op.method, url, headers: out, body: hasBody ? sub(body) : "", user };
}

// A value in curl's config syntax: double-quoted, with \\ \" \t \n \r \v.
export function curlQuote(value) {
  return '"' + String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\v/g, "\\v") + '"';
}

export const MARK = "@@herdr-api-client@@";

// The curl config that sends a request. Everything goes in the file, so
// tokens and bodies never show in the process list. http and https only;
// no globbing; a body is sent as it is, never read from a file.
export function curlConfig(req, { timeout = 60, insecure = false, follow = false } = {}) {
  if (!/^https?:\/\//i.test(req.url)) throw new Error("the URL must start with http:// or https://");
  const lines = [
    `url = ${curlQuote(req.url)}`,
    `request = ${curlQuote(req.method)}`,
    "globoff", "silent", "show-error",
    `proto = "=http,https"`, `proto-redir = "=http,https"`,
    `max-time = ${Math.max(1, Math.min(600, Math.round(timeout)))}`,
    `write-out = ${curlQuote(`%{stderr}\n${MARK}%{json}\n${MARK}%{header_json}\n`)}`,
  ];
  if (insecure) lines.push("insecure");
  if (follow) lines.push("location");
  if (req.method === "HEAD") lines.push("head");
  for (const [name, value] of req.headers) {
    if (/[\r\n]/.test(name + value)) throw new Error(`header ${name} holds a line break`);
    lines.push(`header = ${curlQuote(`${name}: ${value}`)}`);
  }
  if (req.user) lines.push(`user = ${curlQuote(req.user)}`);
  if (req.body !== "" && req.method !== "GET" && req.method !== "HEAD") lines.push(`data-raw = ${curlQuote(req.body)}`);
  return lines.join("\n") + "\n";
}

// What curl printed: the body on stdout; on stderr its errors, then the
// timing and the headers as JSON.
export function parseCurl(stdout, stderr) {
  const parts = String(stderr).split(MARK);
  const errors = parts[0].trim();
  let info = {}, headers = {};
  try { info = JSON.parse(parts[1] ?? "{}"); } catch { info = {}; }
  try { headers = JSON.parse(parts[2] ?? "{}"); } catch { headers = {}; }
  const list = [];
  for (const [name, values] of Object.entries(headers)) for (const v of Array.isArray(values) ? values : [values]) list.push([name, String(v)]);
  return {
    ok: !info.exitcode && info.http_code > 0,
    status: info.http_code ?? 0,
    error: info.errormsg || errors || (info.exitcode ? `curl exited with ${info.exitcode}` : ""),
    timeMs: Math.round((info.time_total ?? 0) * 1000),
    size: info.size_download ?? String(stdout).length,
    contentType: info.content_type ?? "",
    url: info.url_effective ?? "",
    headers: list,
    body: String(stdout),
  };
}

// A response body made readable: JSON indented, anything else as it is.
export function prettyBody(body, contentType) {
  if (/json/i.test(contentType) || /^\s*[[{]/.test(body)) {
    try { return { text: JSON.stringify(JSON.parse(body), null, 2), language: "json" }; } catch { /* not JSON after all */ }
  }
  if (/html/i.test(contentType)) return { text: body, language: "html" };
  if (/xml/i.test(contentType)) return { text: body, language: "xml" };
  return { text: body, language: "text" };
}

// The operations grouped by their first tag, filtered by words.
export function groups(operations, filter = "") {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const out = new Map();
  for (const op of operations) {
    const hay = `${op.method} ${op.path} ${op.summary} ${op.operationId} ${op.tags.join(" ")}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) continue;
    const tag = op.tags[0];
    if (!out.has(tag)) out.set(tag, []);
    out.get(tag).push(op);
  }
  return [...out].map(([tag, ops]) => ({ tag, ops }));
}

// Text that says what a response's size is.
export function sizeText(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
