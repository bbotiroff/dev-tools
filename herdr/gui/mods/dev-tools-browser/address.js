// dev-tools-browser: what is typed in the address field, as the URL to open (plain, so node
// tests it). The same cases as browserc.py's normalize_url, plus `host:port` (myapp:8080) read
// as http, and anything with a space, or without a dot, as a Google search.

const LOCAL = /^(localhost|127(\.\d+){3}|\[::1\]|0\.0\.0\.0)(:\d+)?([/?#].*)?$/i;
const HOST_PORT = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*:\d{1,5}([/?#].*)?$/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
// Schemes a browser opens as typed even with a space in them (Chrome escapes it).
const KNOWN = /^(https?|file|about|chrome|data|view-source|mailto|ftp|wss?):/i;
export const SEARCH = "https://www.google.com/search?q=";

// 0.0.0.0 is where a server listens, not an address a browser can open.
const unzero = (url) => url.replace(/^(https?:\/\/)0\.0\.0\.0(?=[:/?#]|$)/i, "$1localhost");

// The URL for what was typed, or null for nothing. The first rule that fits wins.
export function normalizeAddress(text) {
  const s = String(text ?? "").trim();
  if (!s) return null;
  // A port, alone or with a path: this computer.
  if (/^:?\d{2,5}$/.test(s)) return `http://localhost:${s.replace(/^:/, "")}`;
  if (/^:\d{2,5}[/?#]/.test(s)) return `http://localhost${s}`;
  if (LOCAL.test(s)) return unzero(`http://${s}`);
  if (HOST_PORT.test(s)) return `http://${s}`;
  if (KNOWN.test(s)) return unzero(s);
  if (/\s/.test(s)) return SEARCH + encodeURIComponent(s);
  if (SCHEME.test(s)) return s;
  if (s.includes(".")) return `https://${s}`;
  return SEARCH + encodeURIComponent(s);
}

// The pages a new tab shows: the address field stays empty for them, with its placeholder.
const BLANK = /^(about:blank|chrome:\/\/newtab\/?|chrome:\/\/new-tab-page\/?|chrome-search:\/\/local-ntp\/.*)$/i;

export function isBlankPage(url) {
  return !url || BLANK.test(String(url));
}

// What the address field shows for the page's URL when you aren't typing in it.
export function displayUrl(url) {
  return isBlankPage(url) ? "" : String(url);
}
