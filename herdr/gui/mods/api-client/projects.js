// The API client's projects. A project is a git checkout (each worktree is its
// own), else a space's folder. Nothing is found or loaded for you: you choose a
// project's collections (an OpenAPI or Swagger file, or a Bruno collection's
// folder) in a browser of its folder, and the project lists what you chose.

export function projectOf(gitTop, spaceFolder, cwd) {
  return gitTop || spaceFolder || cwd || null;
}

const COLLECTION_FILES = ["bruno.json", "opencollection.yml"];
const nameOf = (path) => path.slice(path.lastIndexOf("/") + 1);
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });

// One folder of the browser, from its listing: folders (absolute paths), its
// .json/.yaml/.yml files, and the bruno.json/opencollection.yml files one level
// further down (markers), which make those folders Bruno collections. Folders
// first, hidden ones too but not node_modules, then files other than hidden
// ones, each by name; names only, no file is read.
export function folderEntries(dir, { folders = [], files = [], markers = [] } = {}, max = 500) {
  const collections = new Set(markers.filter((m) => COLLECTION_FILES.includes(nameOf(m))).map((m) => m.slice(0, m.lastIndexOf("/"))));
  const dirs = folders.map((path) => ({ path, name: nameOf(path), type: collections.has(path) ? "collection" : "folder" }));
  const plain = files.map((path) => ({ path, name: nameOf(path), type: "file" }));
  const all = [...dirs.filter((e) => e.name !== "node_modules").sort(byName), ...plain.filter((e) => !e.name.startsWith(".")).sort(byName)];
  return {
    entries: all.slice(0, max),
    more: Math.max(0, all.length - max),
    isCollection: files.some((f) => f.slice(0, f.lastIndexOf("/")) === dir && COLLECTION_FILES.includes(nameOf(f))),
  };
}

// The browser's rows: the project folder's entries, and under each open folder
// its own, one level further in. listings: Map of folder → folderEntries(…),
// null while it loads, or { error }.
export function treeRows(root, expanded, listings) {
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
  const top = listings.get(root);
  if (top?.isCollection) rows.push({ path: root, name: nameOf(root), type: "collection", depth: 0 });
  walk(root, 0);
  return rows;
}

// What a project keeps: { chosen: [{ path, kind: "openapi" | "bruno" }] }, most
// recent first. Anything else (an older build's last, opened, folders) is left.
export function chosenOf(memory) {
  return (memory?.chosen ?? []).filter((c) => c && typeof c.path === "string" && (c.kind === "openapi" || c.kind === "bruno"));
}

// The list with one more chosen: first, once, max at most.
export function withChosen(list = [], item, max = 8) {
  return [item, ...list.filter((c) => c.path !== item.path)].slice(0, max);
}

// A chosen collection's name in the list: its path in the project (the project
// itself by its name), or null for one outside it.
export function chosenTitle(path, folder) {
  if (!insideFolder(path, folder)) return null;
  return path === folder ? nameOf(folder) : path.slice(folder.length + 1);
}

// What drafts, variables and history are kept under: the collection, or the
// project for requests without one.
export function collectionId(specPath, folder) {
  return specPath ?? `folder:${folder ?? ""}`;
}

// Whether path is the folder or under it.
export function insideFolder(path, folder) {
  return Boolean(folder) && (path === folder || path.startsWith(folder + "/"));
}
