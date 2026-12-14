// dev-tools bruno-client: the panel's plain helpers (no Herdr imports, so
// node tests them): the collection tree's rows, finding a picked file's
// collection, the URL's query kept in step with the Params table as Bruno
// keeps it, how a response is shown, whether a draft changes anything, and
// the auth fields, settings and file paths the editors write.

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

/**
 * The tree's rows to draw: [{ type, name, path, depth, open?, method? }].
 * Folders are shut until their path is in `open`. A filter keeps the requests
 * whose method, name or folders hold every word, with their folders open.
 */
export function treeRows(items, open, filter = "") {
  const words = String(filter).toLowerCase().split(/\s+/).filter(Boolean);
  const rows = [];
  const matches = (item, trail) => words.every((w) => `${item.method ?? ""} ${item.name ?? ""} ${trail.join(" ")}`.toLowerCase().includes(w));
  const anyMatch = (folder, trail) => folder.items.some((i) => (i.type === "folder" ? anyMatch(i, [...trail, i.name]) : matches(i, trail)));
  const walk = (list, depth, trail) => {
    for (const item of list) {
      if (item.type === "folder") {
        const inner = [...trail, item.name];
        if (words.length && !anyMatch(item, inner)) continue;
        const isOpen = words.length > 0 || open.has(item.path);
        rows.push({ type: "folder", name: item.name, path: item.path, depth, open: isOpen });
        if (isOpen) walk(item.items, depth + 1, inner);
      } else if (!words.length || matches(item, trail)) {
        rows.push({ type: item.type, name: item.name, path: item.path, depth, method: item.method });
      }
    }
  };
  walk(items ?? [], 0, []);
  return rows;
}

/** A file's folder and every folder above it, nearest first. */
export function ancestors(file) {
  const out = [];
  let dir = file.slice(0, file.lastIndexOf("/")) || "/";
  for (;;) {
    out.push(dir);
    if (dir === "/") return out;
    dir = dir.slice(0, dir.lastIndexOf("/")) || "/";
  }
}

/** The URL's query as rows [{ name, value }], as written (nothing decoded). */
export function queryOf(url) {
  const at = String(url).indexOf("?");
  if (at < 0) return [];
  return String(url).slice(at + 1).split("&").filter(Boolean).map((part) => {
    const eq = part.indexOf("=");
    return eq < 0 ? { name: part, value: "" } : { name: part.slice(0, eq), value: part.slice(eq + 1) };
  });
}

/** The URL with its query made from the switched-on rows (the rest kept as written). */
export function withQuery(url, rows) {
  const base = String(url).split("?")[0];
  const query = rows.filter((r) => r.enabled !== false && r.name).map((r) => (r.value === "" || r.value == null ? r.name : `${r.name}=${r.value}`)).join("&");
  return query ? `${base}?${query}` : base;
}

/**
 * The Params table after the URL changed: its query rows follow the URL; path
 * rows and switched-off query rows stay. A query row still in the URL keeps
 * its uid and description (they are saved with the request).
 */
export function paramsAfterUrl(params, url) {
  const path = (params ?? []).filter((p) => p.type === "path");
  const off = (params ?? []).filter((p) => p.type !== "path" && p.enabled === false);
  const was = (params ?? []).filter((p) => p.type !== "path" && p.enabled !== false);
  const rows = queryOf(url).map((q) => {
    const at = was.findIndex((p) => p.name === q.name);
    const old = at < 0 ? null : was.splice(at, 1)[0];
    return old ? { ...old, value: q.value, type: "query", enabled: true } : { ...q, type: "query", enabled: true };
  });
  return [...path, ...rows, ...off];
}

/** A response body to show: JSON indented (an object, or text that is JSON), else as it came. */
export function bodyText(data) {
  if (data == null) return { text: "", language: "text" };
  if (typeof data === "object") return { text: JSON.stringify(data, null, 2), language: "json" };
  const text = String(data);
  if (/^\s*[[{]/.test(text)) {
    try { return { text: JSON.stringify(JSON.parse(text), null, 2), language: "json" }; } catch { /* not JSON */ }
  }
  return { text, language: "text" };
}

export function sizeText(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** ok · redirect · client · server · failed (no status, or a script's "Error"). */
export function statusTone(status) {
  const n = Number(status);
  if (!Number.isFinite(n) || n <= 0) return "failed";
  if (n < 300) return "ok";
  if (n < 400) return "redirect";
  if (n < 500) return "client";
  return "server";
}

/** A name whose value the panel hides until asked: a password, secret, token or key. */
export function looksSecret(name) {
  return /pass(word)?|secret|token|api.?key|private|authorization|cookie/i.test(String(name));
}

// ------------------------------------------------------------ projects (from the old API panel, Bruno only)

/** A project: the git checkout (each worktree its own), else the space's folder, else the folder. */
export function projectOf(gitTop, spaceFolder, cwd) {
  return gitTop || spaceFolder || cwd || null;
}

const COLLECTION_FILES = ["bruno.json", "opencollection.yml"];
const nameOf = (path) => path.slice(path.lastIndexOf("/") + 1);
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });

/**
 * One folder of the browser: its folders (hidden ones too, not node_modules),
 * those holding a bruno.json or opencollection.yml (markers, one level down)
 * marked as collections; and whether the folder is one itself.
 */
export function folderEntries(dir, { folders = [], markers = [] } = {}, max = 500) {
  const collections = new Set(markers.filter((m) => COLLECTION_FILES.includes(nameOf(m))).map((m) => m.slice(0, m.lastIndexOf("/"))));
  const all = folders.filter((p) => nameOf(p) !== "node_modules").map((path) => ({ path, name: nameOf(path), type: collections.has(path) ? "collection" : "folder" })).sort(byName);
  return { entries: all.slice(0, max), more: Math.max(0, all.length - max), isCollection: collections.has(dir) };
}

/** The browser's rows: the project's folders, each open one's under it; the project itself first when it is a collection. */
export function browserRows(root, expanded, listings) {
  const rows = [];
  const walk = (dir, depth) => {
    const listing = listings.get(dir);
    if (!listing) { rows.push({ type: "loading", depth }); return; }
    if (listing.error) { rows.push({ type: "error", text: listing.error, depth }); return; }
    if (!listing.entries.length && !listing.more) { rows.push({ type: "empty", depth }); return; }
    for (const entry of listing.entries) {
      const open = entry.type === "folder" && expanded.has(entry.path);
      rows.push({ ...entry, depth, open });
      if (open) walk(entry.path, depth + 1);
    }
    if (listing.more) rows.push({ type: "more", count: listing.more, depth });
  };
  if (listings.get(root)?.isCollection) rows.push({ path: root, name: nameOf(root), type: "collection", depth: 0 });
  walk(root, 0);
  return rows;
}

/** The collections chosen for a project (folder paths), from what it keeps: { chosen: [...] }. */
export function chosenOf(memory) {
  return (memory?.chosen ?? []).filter((p) => typeof p === "string" && p.startsWith("/"));
}

/** The list with one more chosen: first, once, at most `max`. */
export function withChosen(list = [], path, max = 8) {
  return [path, ...list.filter((p) => p !== path)].slice(0, max);
}

/** A chosen collection's name in the list: its path in the project (the project by its name), or null outside it. */
export function chosenTitle(path, folder) {
  if (!folder || (path !== folder && !path.startsWith(`${folder}/`))) return null;
  return path === folder ? nameOf(folder) : path.slice(folder.length + 1);
}

/**
 * Which checkout a collection comes from, so worktrees of one repository
 * (whose collections look the same) can be told apart: { checkout, where }.
 * top: the git top of the collection's folder, or null outside git.
 */
export function whereFrom(top, path) {
  if (!top) return { checkout: null, where: path };
  const checkout = nameOf(top), inside = path === top ? "" : path.slice(top.length + 1);
  return { checkout, where: inside ? `${checkout} › ${inside}` : checkout };
}

// ------------------------------------------------------------ saving

// JSON with every object's keys in order, so the same request reads the same.
const canonical = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

/** Whether a draft ({ request, settings }) is the item as it is: saving it would change nothing. */
export function sameRequest(draft, item) {
  return canonical(draft?.request ?? null) === canonical(item?.request ?? null) && canonical(draft?.settings ?? null) === canonical(item?.settings ?? null);
}

// ------------------------------------------------------------ auth, settings and files

export const AUTH_MODES = [["inherit", "Inherit"], ["none", "None"], ["basic", "Basic"], ["bearer", "Bearer"], ["digest", "Digest"], ["ntlm", "NTLM"], ["apikey", "API key"], ["awsv4", "AWS v4"], ["wsse", "WSSE"], ["oauth2", "OAuth 2"]];
const field = (key, label, more = {}) => ({ key, label, ...more });
const USER = field("username", "Username"), PASSWORD = field("password", "Password", { secret: true });
const OWN_FIELDS = {
  basic: [USER, PASSWORD],
  bearer: [field("token", "Token", { secret: true })],
  digest: [USER, PASSWORD],
  ntlm: [USER, PASSWORD, field("domain", "Domain")],
  wsse: [USER, PASSWORD],
  apikey: [field("key", "Key"), field("value", "Value", { secret: true }), field("placement", "Add to", { choices: [["header", "Header"], ["queryparams", "Query"]] })],
  awsv4: [field("accessKeyId", "Access key ID"), field("secretAccessKey", "Secret access key", { secret: true }), field("sessionToken", "Session token", { secret: true }), field("service", "Service"), field("region", "Region"), field("profileName", "Profile")],
};
const GRANTS = [["client_credentials", "Client credentials"], ["password", "Password"], ["authorization_code", "Authorization code"], ["implicit", "Implicit"]];
const CLIENT = [field("clientId", "Client ID"), field("clientSecret", "Client secret", { secret: true })];

/** The fields to edit for an auth: { key, label, secret?, choices?, flag? }; OAuth 2's follow its grant and token placement. */
export function authFields(auth) {
  const mode = auth?.mode ?? "none";
  if (mode !== "oauth2") return OWN_FIELDS[mode] ?? [];
  const o = auth.oauth2 ?? {}, grant = o.grantType ?? "client_credentials";
  const browser = grant === "authorization_code" || grant === "implicit";
  return [
    field("grantType", "Grant", { choices: GRANTS }),
    ...(browser ? [field("authorizationUrl", "Authorization URL"), field("callbackUrl", "Callback URL")] : []),
    ...(grant !== "implicit" ? [field("accessTokenUrl", "Access token URL")] : []),
    ...(grant === "implicit" ? [CLIENT[0]] : CLIENT),
    ...(grant === "password" ? [USER, PASSWORD] : []),
    field("scope", "Scope"),
    ...(browser ? [field("state", "State")] : []),
    ...(grant === "authorization_code" ? [field("pkce", "PKCE", { flag: true })] : []),
    ...(grant !== "implicit" ? [field("credentialsPlacement", "Send client credentials in", { choices: [["body", "Body"], ["basic_auth_header", "Basic auth header"]] }), field("refreshTokenUrl", "Refresh token URL")] : []),
    field("credentialsId", "Token ID"),
    field("tokenPlacement", "Add the token to", { choices: [["header", "Header"], ["url", "URL"]] }),
    o.tokenPlacement === "url" ? field("tokenQueryKey", "Query parameter") : field("tokenHeaderPrefix", "Header prefix"),
    field("tokenSource", "Use", { choices: [["access_token", "Access token"], ["id_token", "ID token"]] }),
    field("autoFetchToken", "Fetch a token when sending", { flag: true }),
    ...(grant !== "implicit" ? [field("autoRefreshToken", "Refresh it when it expires", { flag: true })] : []),
  ];
}

const AUTH_DEFAULTS = {
  apikey: { key: "", value: "", placement: "header" },
  oauth2: { grantType: "client_credentials", accessTokenUrl: "", clientId: "", clientSecret: "", scope: "", credentialsPlacement: "body", credentialsId: "credentials", tokenPlacement: "header", tokenHeaderPrefix: "Bearer", tokenSource: "access_token", autoFetchToken: true, autoRefreshToken: false, pkce: false },
};

/** The auth switched to another mode: its fields there (empty unless they had values), the other modes' values kept. */
export function withAuthMode(auth, mode) {
  const next = { ...(auth ?? {}), mode };
  if (mode === "inherit" || mode === "none") return next;
  const blank = AUTH_DEFAULTS[mode] ?? Object.fromEntries((OWN_FIELDS[mode] ?? []).map((f) => [f.key, ""]));
  next[mode] = { ...blank, ...(auth?.[mode] ?? {}) };
  return next;
}

/** A picked file as Bruno stores it: by its path in the collection when inside it, else in full. */
export function collectionPath(collection, file) {
  return file.startsWith(`${collection}/`) ? file.slice(collection.length + 1) : file;
}

/** A number setting typed in: a whole number of 0 or more (empty is 0); anything else keeps the old value. */
export function settingNumber(text, old) {
  const s = String(text).trim();
  if (s === "") return 0;
  return /^\d+$/.test(s) ? Number(s) : old;
}

// ------------------------------------------------------------ new, rename, clone, delete

/** A tree row (folder or request) by its path, or null. */
export function findRow(items, path) {
  for (const i of items ?? []) {
    if (i.path === path) return i;
    const deeper = i.type === "folder" ? findRow(i.items, path) : null;
    if (deeper) return deeper;
  }
  return null;
}

/** How many requests a row stands for: 1 for a request, every one inside for a folder. */
export function countRequests(row) {
  if (!row) return 0;
  return row.type === "folder" ? (row.items ?? []).reduce((n, i) => n + countRequests(i), 0) : 1;
}

/** Whether a path is a folder or inside it. */
export function isUnder(path, dir) {
  return path === dir || path.startsWith(`${dir}/`);
}

/** A path after `from` (it, or a folder above it) became `to`. */
export function movedPath(path, from, to) {
  return isUnder(path, from) ? to + path.slice(from.length) : path;
}
