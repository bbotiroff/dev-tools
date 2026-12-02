// The Files panel's tabs and paths, without the app: which files are open and
// which one shows, what follows a rename, how an open file is named, and which
// names a new file or folder may take. Paths are relative to the panel's root
// ("" is the root itself).

// Herdr's Files' mapping of extensions to the editor's languages.
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };

const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);

/** The editor language for a file: from its name's last extension (`txt` without one). */
export function languageOf(path) {
  const name = baseName(path), ext = name.includes(".") ? name.split(".").pop() : "txt";
  return LANG[ext] ?? ext;
}

/** "" when `name` can be a file or folder name here, else why not. */
export function validName(name) {
  if (!name.trim()) return "Type a name.";
  if (name.includes("/")) return "A name can't hold a /.";
  if (name.includes("\0")) return "A name can't hold a NUL.";
  if (name === "." || name === "..") return "Not . or ..";
  return "";
}

/** Whether `path` is the folder `dir` or inside it. */
export function under(path, dir) {
  return dir === "" || path === dir || path.startsWith(`${dir}/`);
}

/** The tabs with `path` open and active: an open one only becomes active; a new one goes right after the active tab. */
export function openTab(list, active, path) {
  if (list.includes(path)) return { tabs: list, active: path };
  const at = active === null ? -1 : list.indexOf(active), tabs = [...list];
  tabs.splice(at < 0 ? tabs.length : at + 1, 0, path);
  return { tabs, active: path };
}

/** The tabs without `path`; if it was active, the tab to its right shows, else the one to its left. */
export function closeTab(list, active, path) {
  const at = list.indexOf(path);
  if (at < 0) return { tabs: list, active };
  const tabs = list.filter((p) => p !== path);
  return { tabs, active: active !== path ? active : tabs[at] ?? tabs[at - 1] ?? null };
}

/** For a rename of `from` to `to`: the given paths at or under `from`, mapped to their new paths. */
export function renamePaths(paths, from, to) {
  const moved = new Map();
  for (const p of paths) if (p === from || p.startsWith(`${from}/`)) moved.set(p, to + p.slice(from.length));
  return moved;
}

/** A label per path: its name, with as many of its folders as it takes to tell it from open files of the same name. */
export function displayNames(paths) {
  const tail = (p, n) => p.split("/").slice(-n).join("/");
  const out = new Map();
  for (const p of paths) {
    const others = paths.filter((q) => q !== p && baseName(q) === baseName(p));
    let n = 1;
    while (others.some((q) => tail(q, n) === tail(p, n)) && n < p.split("/").length) n++;
    out.set(p, tail(p, n));
  }
  return out;
}

export function parentOf(path) {
  const cut = path.lastIndexOf("/");
  return cut < 0 ? "" : path.slice(0, cut);
}

export function joinPath(dir, name) {
  return dir ? `${dir}/${name}` : name;
}

/** Where a new file or folder goes: into the selected folder, beside the selected file, else at the top. */
export function targetDir(selected) {
  if (!selected) return "";
  return selected.dir ? selected.path : parentOf(selected.path);
}

export const SPLIT_MIN = 720;

/** "split": the tree beside the editor; "turns": one at a time (a narrow panel). */
export function splitMode(width) {
  return width >= SPLIT_MIN ? "split" : "turns";
}

// ------------------------------------------------------------ the tree's keys

/**
 * The tree's rows in drawing order: [{ path, name, dir, depth, open }]. `entries`
 * maps a folder ("" = the root) to its listed [{ name, dir }]; `folders` holds the
 * open ones. The same walk and limits as the drawing, so a row's index is its
 * place in the tree's scroll area.
 */
export function visibleRows(entries, folders, { total = 5000, maxDepth = 40 } = {}) {
  const out = [];
  const walk = (prefix, depth) => {
    if (out.length >= total || depth > maxDepth) return;
    for (const entry of entries.get(prefix) ?? []) {
      if (out.length >= total) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = entry.dir && folders.has(path);
      out.push({ path, name: entry.name, dir: entry.dir, depth, open });
      if (open) walk(path, depth + 1);
    }
  };
  walk("", 0);
  return out;
}

/** The path of the row `by` rows from `path`, held at the ends; from nothing (or a row gone), the first row. */
export function moveFrom(rows, path, by) {
  if (!rows.length) return null;
  const at = rows.findIndex((r) => r.path === path);
  if (at < 0) return rows[0].path;
  return rows[Math.max(0, Math.min(rows.length - 1, at + by))].path;
}

/** ←: { fold } an open folder, else { select } the row's folder; null at the top. */
export function leftOf(rows, path, folders) {
  const row = rows.find((r) => r.path === path);
  if (!row) return null;
  if (row.dir && folders.has(path)) return { fold: path };
  const parent = parentOf(path);
  return parent ? { select: parent } : null;
}

/** →: { unfold } a closed folder, { select } an open folder's first row; null for a file or an empty folder. */
export function rightOf(rows, path, folders) {
  const at = rows.findIndex((r) => r.path === path), row = rows[at];
  if (!row?.dir) return null;
  if (!folders.has(path)) return { unfold: path };
  const next = rows[at + 1];
  return next && next.depth > row.depth ? { select: next.path } : null;
}
