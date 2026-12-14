// dev-tools bruno-client: a stand-in for the `vscode` module, enough for the
// Bruno VS Code extension's backend (its dist/extension.js) to run in plain
// Node without VS Code. Only what the backend touches is real: a file-backed
// globalState, a private storage folder, file watchers over fs.watch, and the
// registrations the host needs (the sidebar view provider, the URI handler).
// Dialogs answer "cancelled", openTextDocument refuses (so the extension never
// writes its dirty marker into a request file), and anything this file
// doesn't know is logged and recorded in `missing`.
"use strict";
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

// A glob as the watcher patterns use them: **, *, {a,b}.
function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") { re += "(?:.*/)?"; i += 2; } else { re += ".*"; i += 1; }
    }
    else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "{") { const end = glob.indexOf("}", i); re += `(?:${glob.slice(i + 1, end).split(",").map((s) => s.replace(/[.+^$()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")).join("|")})`; i = end; }
    else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

function makeVscode({ log = () => {}, openExternal = null } = {}) {
  const missing = new Set();
  const disposable = (fn) => ({ dispose() { try { fn?.(); } catch { /* gone */ } } });
  const later = (fn) => setImmediate(fn);

  class Uri {
    constructor(scheme, authority, p, query = "", fragment = "") {
      this.scheme = scheme; this.authority = authority; this.path = p; this.query = query; this.fragment = fragment;
    }
    get fsPath() { return this.path; }
    with(change = {}) { return new Uri(change.scheme ?? this.scheme, change.authority ?? this.authority, change.path ?? this.path, change.query ?? this.query, change.fragment ?? this.fragment); }
    toString() {
      if (this.scheme === "file") return `file://${encodeURI(this.path)}`;
      return `${this.scheme}://${this.authority}${this.path}${this.query ? `?${this.query}` : ""}${this.fragment ? `#${this.fragment}` : ""}`;
    }
    toJSON() { return { scheme: this.scheme, path: this.path, fsPath: this.fsPath, query: this.query, fragment: this.fragment }; }
    static file(p) { return new Uri("file", "", path.resolve(String(p))); }
    static parse(s) {
      const m = /^([a-zA-Z][\w+.-]*):(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(String(s));
      if (!m) return new Uri("file", "", String(s));
      const [, scheme, authority = "", p = "", query = "", fragment = ""] = m;
      return new Uri(scheme, authority, scheme === "file" ? decodeURI(p) : p, query, fragment);
    }
    static joinPath(base, ...parts) { return base.with({ path: path.join(base.path, ...parts) }); }
    static from(c) { return new Uri(c.scheme, c.authority ?? "", c.path ?? "", c.query ?? "", c.fragment ?? ""); }
  }

  class EventEmitter {
    constructor() { this.listeners = new Set(); this.event = (fn) => { this.listeners.add(fn); return disposable(() => this.listeners.delete(fn)); }; }
    fire(e) { for (const fn of [...this.listeners]) { try { fn(e); } catch (err) { log(`listener failed: ${err?.message ?? err}`); } } }
    dispose() { this.listeners.clear(); }
  }

  class Disposable {
    constructor(fn) { this.fn = fn; }
    dispose() { this.fn?.(); }
    static from(...items) { return new Disposable(() => items.forEach((d) => d?.dispose?.())); }
  }

  class TreeItem { constructor(label, collapsibleState = 0) { this.label = label; this.collapsibleState = collapsibleState; } }
  class ThemeIcon { constructor(id, color) { this.id = id; this.color = color; } }
  ThemeIcon.File = new ThemeIcon("file"); ThemeIcon.Folder = new ThemeIcon("folder");
  class ThemeColor { constructor(id) { this.id = id; } }
  class Position { constructor(line, character) { this.line = line; this.character = character; } }
  class Range { constructor(a, b, c, d) { this.start = a instanceof Position ? a : new Position(a, b); this.end = a instanceof Position ? b : new Position(c, d); } }
  class Selection extends Range {}
  class TextEdit { static replace(range, newText) { return { range, newText }; } static insert(position, newText) { return { range: new Range(position, position), newText }; } }
  class WorkspaceEdit { constructor() { this.edits = []; } replace(...a) { this.edits.push(a); } insert(...a) { this.edits.push(a); } delete(...a) { this.edits.push(a); } set() {} }
  class RelativePattern {
    constructor(base, pattern) {
      this.baseUri = typeof base === "string" ? Uri.file(base) : base?.uri ?? base;
      this.base = this.baseUri.fsPath; this.pattern = pattern;
    }
  }
  class CancellationTokenSource { constructor() { this.token = { isCancellationRequested: false, onCancellationRequested: () => disposable() }; } cancel() { this.token.isCancellationRequested = true; } dispose() {} }

  // ---------------------------------------------------------------- file watchers

  const SKIP = new Set(["node_modules", ".git"]);
  function walk(dir, out = []) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
    for (const e of entries) {
      if (SKIP.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, out); else out.push(p);
    }
    return out;
  }

  const watchers = new Set();
  function createFileSystemWatcher(pattern) {
    const base = pattern.base, re = globToRegExp(pattern.pattern);
    const created = new EventEmitter(), changed = new EventEmitter(), deleted = new EventEmitter();
    const matches = (abs) => { const rel = path.relative(base, abs).split(path.sep).join("/"); return !rel.startsWith("..") && !rel.split("/").some((s) => SKIP.has(s)) && re.test(rel); };
    const known = new Set(walk(base).filter(matches));
    let handle = null;
    try {
      handle = fs.watch(base, { recursive: true }, (_kind, name) => {
        if (!name) return;
        const abs = path.join(base, name.toString());
        if (path.relative(base, abs).split(path.sep).some((seg) => SKIP.has(seg))) return;
        // Only by its exact name: on a disk that ignores case, Hang.yml still
        // "exists" after a rename to hang.yml.
        let stat = null;
        try { if (fs.readdirSync(path.dirname(abs)).includes(path.basename(abs))) stat = fs.statSync(abs); } catch { /* gone */ }
        // A folder made, moved or renamed in comes as one event: its files are
        // new (VS Code's watcher reports each); one gone takes its files along.
        if (stat?.isDirectory()) {
          for (const f of walk(abs)) if (matches(f) && !known.has(f)) { known.add(f); created.fire(Uri.file(f)); }
          return;
        }
        if (!stat) for (const f of [...known]) if (f.startsWith(abs + path.sep)) { known.delete(f); deleted.fire(Uri.file(f)); }
        if (!matches(abs)) return;
        if (stat && !known.has(abs)) { known.add(abs); created.fire(Uri.file(abs)); }
        else if (stat) changed.fire(Uri.file(abs));
        else if (known.has(abs)) { known.delete(abs); deleted.fire(Uri.file(abs)); }
      });
    } catch (err) { log(`cannot watch ${base}: ${err?.message ?? err}`); }
    // The extension's first scan skips environments/: announce the ones there
    // once, so the extension parses them itself (secrets included).
    if (/^environments\//.test(pattern.pattern)) later(() => { for (const abs of known) created.fire(Uri.file(abs)); });
    const w = {
      onDidCreate: created.event, onDidChange: changed.event, onDidDelete: deleted.event,
      ignoreCreateEvents: false, ignoreChangeEvents: false, ignoreDeleteEvents: false,
      dispose() { handle?.close(); watchers.delete(w); created.dispose(); changed.dispose(); deleted.dispose(); },
    };
    watchers.add(w);
    return w;
  }

  // ---------------------------------------------------------------- registrations

  const registered = { webviewViews: new Map(), uriHandler: null, commands: new Map(), customEditors: new Map(), trees: new Map() };
  const quiet = (kind) => (...args) => { log(`${kind}: ${args.filter((a) => typeof a === "string").join(" ")}`); return Promise.resolve(undefined); };

  const window = {
    registerUriHandler(h) { registered.uriHandler = h; return disposable(); },
    registerCustomEditorProvider(id, p) { registered.customEditors.set(id, p); return disposable(); },
    registerWebviewViewProvider(id, p) { registered.webviewViews.set(id, p); return disposable(() => registered.webviewViews.delete(id)); },
    registerTreeDataProvider(id, p) { registered.trees.set(id, p); return disposable(); },
    createTreeView(id, o) { registered.trees.set(id, o?.treeDataProvider); return { dispose() {}, reveal: async () => {}, onDidChangeVisibility: () => disposable(), onDidChangeSelection: () => disposable() }; },
    createWebviewPanel() { log("createWebviewPanel ignored (no panels headless)"); const webview = { options: {}, html: "", cspSource: "", asWebviewUri: (u) => u, onDidReceiveMessage: () => disposable(), postMessage: async () => true }; return { webview, reveal() {}, dispose() {}, onDidDispose: () => disposable(), onDidChangeViewState: () => disposable(), visible: false, active: false }; },
    showInformationMessage: quiet("info"), showWarningMessage: quiet("warning"), showErrorMessage: quiet("error"),
    showInputBox: quiet("input box (cancelled)"), showQuickPick: quiet("quick pick (cancelled)"),
    showOpenDialog: quiet("open dialog (cancelled)"), showSaveDialog: quiet("save dialog (cancelled)"),
    showTextDocument: quiet("showTextDocument (ignored)"),
    withProgress: async (_o, task) => task({ report() {} }, new CancellationTokenSource().token),
    createOutputChannel: (name) => ({ name, append() {}, appendLine() {}, clear() {}, show() {}, hide() {}, dispose() {}, info() {}, warn() {}, error() {}, debug() {}, trace() {} }),
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    tabGroups: { all: [], activeTabGroup: { tabs: [] }, close: async () => true, onDidChangeTabs: () => disposable(), onDidChangeTabGroups: () => disposable() },
    activeTextEditor: undefined, visibleTextEditors: [], terminals: [],
    onDidChangeActiveTextEditor: () => disposable(), onDidChangeVisibleTextEditors: () => disposable(), onDidChangeActiveColorTheme: () => disposable(),
    activeColorTheme: { kind: 2 },
  };

  const workspace = {
    workspaceFolders: undefined, name: undefined, textDocuments: [],
    getWorkspaceFolder: () => undefined,
    onDidRenameFiles: () => disposable(), onDidChangeWorkspaceFolders: () => disposable(), onDidCloseTextDocument: () => disposable(),
    onDidChangeTextDocument: () => disposable(), onWillSaveTextDocument: () => disposable(), onDidSaveTextDocument: () => disposable(),
    onDidOpenTextDocument: () => disposable(), onDidChangeConfiguration: () => disposable(), onDidCreateFiles: () => disposable(), onDidDeleteFiles: () => disposable(),
    createFileSystemWatcher,
    findFiles: async () => [],
    openTextDocument: async () => { throw new Error("no text documents headless"); },
    applyEdit: async () => false,
    saveAll: async () => true,
    getConfiguration: () => ({ get: (_k, d) => d, has: () => false, inspect: () => undefined, update: async () => {} }),
    fs: {
      readFile: async (u) => new Uint8Array(await fs.promises.readFile(u.fsPath)),
      writeFile: async (u, data) => { await fs.promises.mkdir(path.dirname(u.fsPath), { recursive: true }); await fs.promises.writeFile(u.fsPath, data); },
      stat: async (u) => { const s = await fs.promises.stat(u.fsPath); return { type: s.isDirectory() ? 2 : 1, ctime: s.ctimeMs, mtime: s.mtimeMs, size: s.size }; },
      readDirectory: async (u) => (await fs.promises.readdir(u.fsPath, { withFileTypes: true })).map((e) => [e.name, e.isDirectory() ? 2 : 1]),
      createDirectory: async (u) => { await fs.promises.mkdir(u.fsPath, { recursive: true }); },
      delete: async (u) => { await fs.promises.rm(u.fsPath, { recursive: true, force: true }); },
      rename: async (a, b) => { await fs.promises.rename(a.fsPath, b.fsPath); },
      copy: async (a, b) => { await fs.promises.cp(a.fsPath, b.fsPath, { recursive: true }); },
    },
  };

  const commands = {
    registerCommand(id, fn) { registered.commands.set(id, fn); return disposable(() => registered.commands.delete(id)); },
    registerTextEditorCommand(id, fn) { registered.commands.set(id, fn); return disposable(); },
    executeCommand: async (id, ...args) => {
      const fn = registered.commands.get(id);
      if (fn) return fn(...args);
      log(`command ignored: ${id}`);
      return undefined;
    },
    getCommands: async () => [...registered.commands.keys()],
  };

  const env = {
    appName: "Visual Studio Code", appRoot: "", language: "en", uriScheme: "vscode", machineId: "headless", sessionId: "headless", shell: process.env.SHELL || "/bin/zsh",
    clipboard: { readText: async () => "", writeText: async () => {} },
    openExternal: async (uri) => {
      const url = uri.toString();
      if (openExternal) return openExternal(url);
      log("openExternal (opened in the default browser)");
      execFile("open", [url], () => {});
      return true;
    },
    asExternalUri: async (u) => u,
  };

  const api = {
    version: "1.106.0",
    Uri, EventEmitter, Disposable, TreeItem, ThemeIcon, ThemeColor, Position, Range, Selection, TextEdit, WorkspaceEdit, RelativePattern, CancellationTokenSource,
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
    ExtensionMode: { Production: 1, Development: 2, Test: 3 },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    EndOfLine: { LF: 1, CRLF: 2 },
    window, workspace, commands, env,
    extensions: { getExtension: () => undefined, all: [], onDidChange: () => disposable() },
    l10n: { t: (s, ...a) => String(s).replace(/\{(\d+)\}/g, (_m, i) => a[i] ?? "") },
    languages: { registerCompletionItemProvider: () => disposable(), registerHoverProvider: () => disposable(), createDiagnosticCollection: () => ({ set() {}, clear() {}, delete() {}, dispose() {} }) },
  };

  // What the extension asks for that isn't here: logged once, kept in `missing`.
  const watch = (obj, name) => new Proxy(obj, {
    get(target, key) {
      if (typeof key === "symbol" || key in target || key === "then" || key === "__esModule" || key === "default" || key === "toJSON") return target[key];
      const what = `${name}.${String(key)}`;
      if (!missing.has(what)) { missing.add(what); log(`missing vscode member: ${what}`); }
      return undefined;
    },
  });
  for (const ns of ["window", "workspace", "commands", "env"]) api[ns] = watch(api[ns], ns);
  const vscode = watch(api, "vscode");
  return { vscode, registered, missing, watchers };
}

// A Memento (globalState) kept in a JSON file.
function fileMemento(file) {
  let data = {};
  try { data = JSON.parse(fs.readFileSync(file, "utf8")); } catch { data = {}; }
  const save = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 }); };
  return {
    get: (k, d) => (k in data ? data[k] : d),
    update: async (k, v) => { if (v === undefined) delete data[k]; else data[k] = v; save(); },
    keys: () => Object.keys(data),
    setKeysForSync() {},
  };
}

module.exports = { makeVscode, fileMemento, globToRegExp };
