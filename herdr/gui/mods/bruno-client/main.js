// dev-tools bruno-client: a Bruno client in Herdr's API panel. Herdr's screens,
// Bruno's own engine: the Bruno VS Code extension installed on this computer
// runs headless behind it (engine/, started on demand with VS Code's runtime)
// and does everything Bruno does: reads the collection, runs its scripts,
// tests and assertions, merges collection and folder headers, auth and vars.
// You pick a collection (a file or a folder in it, or one marked Bruno in the
// project's folder), the whole collection opens. Edits are drafts in memory
// (sent as they are) until Save (⌘S) writes the request through Bruno, as
// Bruno writes it; a file changed on disk since its draft began is not
// overwritten unless you say so. Requests and folders are made, renamed,
// cloned and deleted through Bruno too.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, InputState, Input, EditorState, Editor, TextView, ScrollHandle } from "gpui-base";
import { exec, home, focused, panes, spaces, theme, settings, appHome, readTextFile, pickFiles, pickFolder, checking, props, nextCommand } from "herdr";
import * as panel from "./panel.js";
import { makeUI } from "./ui.js";
import { clampWidth } from "./util.js";

const ui = makeUI("bruno-client");
const TESTED = "6.1.0"; // the extension version the engine was tested with
const CODE_APPS = ["/Applications/Visual Studio Code.app/Contents/MacOS/Code", `${home()}/Applications/Visual Studio Code.app/Contents/MacOS/Code`];
const METHOD_COLOURS = { GET: "ansi4", POST: "ansi2", PUT: "ansi3", PATCH: "ansi5", DELETE: "ansi1", HEAD: "ansi6", OPTIONS: "ansi6" };
const REQ_TABS = ["Params", "Body", "Headers", "Auth", "Vars", "Script", "Assert", "Tests", "Docs", "Settings"];
const RESP_TABS = ["Body", "Headers", "Timeline", "Tests", "Console"];
const BODY_MODES = [["none", "None"], ["json", "JSON"], ["text", "Text"], ["xml", "XML"], ["sparql", "SPARQL"], ["formUrlEncoded", "Form"], ["multipartForm", "Multipart"], ["file", "File"], ["graphql", "GraphQL"]];
const SIDEBAR = 300;
const TABLES = ["params", "headers", "vars.req", "vars.res", "assertions", "form", "multipart"];
const HINTS = { headers: ["header", "value"], "vars.res": ["name", "expression"], assertions: ["res.status", "eq 200"], form: ["field", "value"], multipart: ["field", "value"] };
const SETTING_DEFAULTS = { timeout: 0, maxRedirects: 5 };
const RAW_BODIES = { json: "json", text: "text", xml: "xml", sparql: "text" };
const NARROW = 640;

const store = {
  get(key, fallback) { try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not kept */ } },
};
const mono = () => settings().font_family ?? "JetBrains Mono";
const syntaxColours = (t) => ({ keyword: t.ansi5, string: t.ansi2, number: t.ansi3, boolean: t.ansi3, constant: t.ansi3, comment: t.dim, function: t.ansi4, type: t.ansi6, property: t.ansi4, punctuation: t.muted, operator: t.muted });
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const errText = (e) => String(e?.message ?? e);

// ------------------------------------------------------------ the engine (one per app, shared by every copy)

const ENGINE = globalThis[Symbol.for("bruno-client.engine.v1")] ??= { info: null, starting: null, error: "" };

// Your edits, per collection folder then request file: kept while Herdr runs,
// whatever project or collection you look at meanwhile, until saved or
// discarded. Each remembers the hash of the file it began from (base).
const DRAFTS = globalThis[Symbol.for("bruno-client.drafts.v1")] ??= new Map();

// Starts the engine (or finds the running one): VS Code's own runtime first,
// then node. Its port and token come back on start.cjs's stdout.
function startEngine() {
  if (ENGINE.starting) return ENGINE.starting;
  ENGINE.starting = (async () => {
    const start = `${appHome()}/mods/bruno-client/engine/start.cjs`;
    // The engine keeps its state in this app's data folder (a scratch app's its own).
    const state = `BRUNO_CLIENT_STATE=${appHome()}/data/bruno-client`;
    let last = null;
    for (const code of CODE_APPS) {
      const r = await exec("/usr/bin/env", ["ELECTRON_RUN_AS_NODE=1", state, code, start], { timeout: 40000 }).catch((e) => ({ code: 127, stdout: "", stderr: errText(e) }));
      if (r.code === 0) { last = r; break; }
      if (r.code !== 127) { last = r; break; } // it ran and failed: say why
    }
    if (!last) last = await exec("/usr/bin/env", [state, "node", start], { timeout: 40000 }).catch((e) => ({ code: 127, stdout: "", stderr: errText(e) }));
    if (last.code !== 0) throw new Error(last.code === 127 ? "Neither VS Code nor node was found to run the Bruno engine." : `The Bruno engine did not start: ${last.stderr.trim().split("\n").pop() || `exit ${last.code}`}`);
    ENGINE.info = JSON.parse(last.stdout.trim().split("\n").pop());
    ENGINE.error = "";
    return ENGINE.info;
  })().catch((e) => { ENGINE.info = null; ENGINE.error = errText(e); return null; }).finally(() => { ENGINE.starting = null; });
  return ENGINE.starting;
}

// Once per load of this file (an install or an edit reloads it, while ENGINE
// lives on): the first call asks start.cjs again, which keeps the running
// engine when it is this build's and replaces one from an older install.
let engineChecked = false;

// One call to the engine; a stale port or token (the engine restarted) starts
// or finds it again once.
async function call(method, route, body) {
  if (!engineChecked) { engineChecked = true; if (!ENGINE.starting) ENGINE.info = null; }
  for (let attempt = 0; attempt < 2; attempt++) {
    const info = ENGINE.info ?? (await startEngine());
    if (!info) throw new Error(ENGINE.error || "The Bruno engine did not start.");
    let r;
    try {
      r = await fetch(`http://127.0.0.1:${info.port}${route}`, { method, headers: { authorization: `Bearer ${info.token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      ENGINE.info = null;
      if (attempt) throw new Error(`Can't reach the Bruno engine: ${errText(e)}`);
      continue;
    }
    if (r.status === 401) { ENGINE.info = null; continue; }
    const json = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(json.error || `The Bruno engine answered ${r.status}`), { status: r.status });
    return json;
  }
  throw new Error("Can't reach the Bruno engine.");
}

// ------------------------------------------------------------ the panel

export default class BrunoClient extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.panel = props()?.home === "panel";
    this.size = { width: 1000, height: 700 };
    this.folder = null;          // the project
    this.chosen = [];            // collections chosen for the project (folder paths)
    this.browser = null;         // { root, expanded, listings } of the project folder
    this.browsing = false;
    this.coll = null;            // { uid, path, name, format, version, items }
    this.openFolders = new Set();
    this.envs = [];
    this.env = null;             // the environment in use, by name
    this.mode = "safe";          // scripts: safe (QuickJS) or developer (Node)
    this.vars = {};              // runtime variables, from the engine
    this.selected = null;        // the request shown (its file)
    this.item = null;            // its full item, from the engine
    this.inputs = new Map(); this.editors = new Map();
    this.tab = "Params"; this.respTab = "Body";
    this.job = null;             // { id, after, events, done, result, error, ms, path }
    this.revealed = false;       // secret-looking values shown
    this.showList = false;       // narrow: the list instead of the request
    this.flash = ""; this.busy = "";
    this.conflict = null;        // { path, onDisk }: its file changed since its draft began
    this.docsMode = null;        // edit | preview (null: preview when there are docs)
    this.picked = null;          // the tree row (request or folder) New/Rename/Clone/Delete act on
    this.naming = null;          // { kind: request | folder | rename | clone, dir, path, title }
    this.confirming = null;      // { path, name, folder, count }: delete, asked first
    this.envEdit = null;         // { name, base, rows, original, conflict }: the environment being edited
    this.envAsk = null;          // { kind: new | rename | delete }
    this.envNameInput = InputState.new({ placeholder: "environment name" });
    this.envNameInput.on("submit", (_e, cx) => this.act(cx, (cx) => this.submitEnvAsk(cx)));
    this.nameInput = InputState.new({ placeholder: "name" });
    this.nameInput.on("submit", (_e, cx) => this.act(cx, (cx) => this.submitName(cx)));
    this.savedAt = 0;
    this.split = { want: Number(store.get("sidebarWidth", 0)) || null, drag: null };
    this.treeScroll = ScrollHandle.new();
    this.filter = InputState.new({ placeholder: "Filter requests" });
    this.filter.on("change", (_e, cx) => cx.notify());
    this.url = InputState.new({ placeholder: "URL ({{variables}} work)" });
    this.url.on("change", (_e, cx) => { this.setUrl(this.url.value()); cx.notify(); });
    this.url.on("submit", (_e, cx) => this.act(cx, (cx) => this.send(cx)));
    this.respView = null; this.respShown = null;
    if (checking()) return;
    cx.timer.every(200, (cx) => { if (this.pollDue() || this.treeDue()) cx.notify(); });
    cx.spawn(async (cx) => {
      this.testing = (await readTextFile(`${appHome()}/data/bruno-client/test-commands`).catch(() => null)) !== null;
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") this.handle.focus();
        else if (this.testing) { try { await this.testCommand(command, cx); } catch (e) { this.flash = errText(e); } }
        cx.notify();
      }
    });
    if (!this.panel) cx.spawn(async (cx) => {
      const start = props()?.folder || focused()?.cwd || spaces().find((s) => s.active)?.folder || null;
      await this.enterProject(panel.projectOf(await gitTop(start), null, start), cx);
      cx.notify();
    });
  }

  act(cx, work) {
    cx.spawn(async (cx) => {
      try { await work(cx); } catch (e) { this.flash = errText(e); }
      cx.notify();
    });
  }

  narrow() { return this.size.width < NARROW; }

  // ------------------------------------------------------------ projects

  // In the side panel: the project of the focused terminal; changed only
  // between sends.
  follow(cx) {
    const f = focused(), pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    const cwd = pane?.cwd || f?.cwd || null, space = spaces().find((s) => s.active)?.folder || null;
    const key = `${cwd}\n${space}`;
    if (key === this.followed || this.switching || this.sending()) return;
    this.followed = key;
    this.switching = true;
    this.act(cx, async (cx) => {
      try {
        await cx.sleep(1);
        // With no terminal focused, the space's folder: through git too, so the
        // same project is spelled the same way (a symlinked /tmp is /private/tmp).
        const folder = panel.projectOf(await gitTop(cwd ?? space), space, cwd);
        if (folder !== this.folder) await this.enterProject(folder, cx);
      } finally { this.switching = false; }
    });
  }

  // A project starts with no collection open: its list of chosen ones, and
  // the browser of its folder when there is nothing on that list.
  async enterProject(folder, cx) {
    this.folder = folder;
    this.closeCollection();
    this.chosen = folder ? panel.chosenOf(store.get(`project:${folder}`, {})) : [];
    this.browser = null;
    this.browsing = false;
    cx.notify();
    if (folder && !this.chosen.length) await this.showBrowser(cx);
  }

  keepChosen(list) {
    this.chosen = list;
    if (this.folder) store.set(`project:${this.folder}`, { chosen: list });
  }

  async showBrowser(cx) {
    if (!this.folder) return;
    this.browsing = true;
    if (!this.browser) this.browser = { root: this.folder, expanded: new Set(), listings: new Map() };
    cx.notify();
    await this.list(this.browser, this.browser.root, cx);
  }

  async list(tree, dir, cx) {
    if (!tree.listings.get(dir) || tree.listings.get(dir).error) tree.listings.set(dir, null);
    let listing;
    try { listing = await listFolder(dir); } catch (e) { listing = { error: errText(e) }; }
    if (this.browser !== tree) return;
    tree.listings.set(dir, listing);
    cx.notify();
  }

  browserRows() { return this.browser ? panel.browserRows(this.browser.root, this.browser.expanded, this.browser.listings) : []; }

  async clickBrowserRow(row, cx) {
    if (row?.type === "folder") {
      const tree = this.browser;
      if (tree.expanded.delete(row.path)) return;
      tree.expanded.add(row.path);
      cx.notify();
      await this.list(tree, row.path, cx);
    } else if (row?.type === "collection") await this.useCollection(row.path, cx);
  }

  // Open collection…: any file of a collection (bruno.json, opencollection.yml,
  // a request); its collection is the nearest folder above it with one of those.
  async pickFile(cx) {
    const files = await pickFiles({ prompt: "Open collection" });
    if (!files?.length) return;
    const root = await collectionRoot(panel.ancestors(files[0]));
    if (!root) { this.flash = "That file is not in a Bruno collection (no bruno.json or opencollection.yml above it)."; return; }
    await this.useCollection(root, cx);
  }

  async pickFolderOf(cx) {
    const dir = await pickFolder({ prompt: "Open collection" });
    if (!dir) return;
    const root = await collectionRoot([dir]);
    if (!root) { this.flash = "That folder is not a Bruno collection (no bruno.json or opencollection.yml in it)."; return; }
    await this.useCollection(root, cx);
  }

  // ------------------------------------------------------------ a collection

  async useCollection(path, cx) {
    this.busy = "Opening the collection…";
    this.flash = "";
    cx.notify();
    try {
      const t = await call("POST", "/open", { path });
      if (this.coll?.path !== t.pathname) this.closeCollection();
      this.coll = { uid: t.uid, path: t.pathname, name: t.name, format: t.format, version: t.version, items: t.items, ...panel.whereFrom(await gitTop(t.pathname), t.pathname) };
      this.treeCheckedAt = Date.now();
      this.keepChosen(panel.withChosen(this.chosen, path));
      this.browsing = false;
      const [envs, sec] = await Promise.all([call("GET", `/envs?uid=${t.uid}`), call("GET", `/security?uid=${t.uid}`)]);
      this.envs = envs.environments;
      const kept = store.get(`env:${t.pathname}`, null);
      this.env = this.envs.some((e) => e.name === kept) ? kept : null;
      this.mode = sec.jsSandboxMode;
      this.vars = (await call("GET", `/vars?uid=${t.uid}`)).variables;
      if (ENGINE.info?.version && ENGINE.info.version !== TESTED) this.flash = `The Bruno extension is ${ENGINE.info.version}; this panel was tested with ${TESTED}.`;
    } finally { this.busy = ""; }
  }

  closeCollection() {
    this.coll = null; this.envs = []; this.env = null; this.vars = {}; this.mode = "safe";
    this.selected = null; this.item = null; this.openFolders = new Set();
    this.job = null; this.dropForms();
    this.picked = null; this.naming = null; this.confirming = null; this.closeEnv();
    this.filter.set_value("");
  }

  // The engine forgot the collection (it restarted): open it again, then retry once.
  async withCollection(work) {
    try { return await work(); } catch (e) {
      if (e.status !== 404 || !this.coll) throw e;
      const path = this.coll.path, uid = this.coll.uid;
      const t = await call("POST", "/open", { path });
      if (this.coll?.uid === uid) this.coll = { ...this.coll, uid: t.uid, version: t.version, items: t.items };
      return work();
    }
  }

  treeDue() { return Boolean(this.coll) && !this.treeChecking && Date.now() - (this.treeCheckedAt ?? 0) > 2000; }

  // While shown: the tree again when the collection's files changed.
  refreshTree(cx) {
    if (!this.treeDue()) return;
    this.treeChecking = true;
    const coll = this.coll;
    cx.spawn(async (cx) => {
      try {
        const t = await call("GET", `/tree?uid=${coll.uid}&since=${coll.version}`).catch(async (e) => {
          if (e.status !== 404) throw e;
          return call("POST", "/open", { path: coll.path }); // the engine restarted: open it again
        });
        if (this.coll === coll && !t.unchanged) { this.coll = { ...coll, uid: t.uid ?? coll.uid, version: t.version, items: t.items }; cx.notify(); await this.recheckShown(cx); }
      } catch { /* the next time */ } finally { this.treeChecking = false; this.treeCheckedAt = Date.now(); }
    });
  }

  async useEnvironment(name) {
    this.env = this.env === name ? null : name;
    if (this.coll) store.set(`env:${this.coll.path}`, this.env);
  }

  async setMode(mode) {
    if (!this.coll || mode === this.mode) return;
    const r = await this.withCollection(() => call("POST", "/security", { uid: this.coll.uid, mode }));
    this.mode = r.jsSandboxMode;
  }

  // ------------------------------------------------------------ the request and its draft

  async selectRequest(path, cx) {
    if (!this.coll || (this.selected === path && this.item)) return;
    this.dropForms();
    this.selected = path; this.picked = path; this.item = null; this.tab = this.tab || "Params"; this.conflict = null; this.docsMode = null;
    this.busy = "Loading the request…";
    cx.notify();
    try {
      const item = await this.withCollection(() => call("GET", `/item?uid=${this.coll.uid}&path=${encodeURIComponent(path)}`));
      if (this.selected !== path) return;
      this.item = item;
      // A draft kept from before (another request shown meanwhile, or the panel reloaded) whose file changed since.
      const d = this.draft();
      if (d?.base && item.hash && d.base !== item.hash) this.conflict = { path, onDisk: true };
      this.url.set_value(this.req()?.url ?? "");
      this.ensureForms();
      this.showList = false;
    } finally { this.busy = ""; }
  }

  // This collection's drafts: path -> { request, settings }.
  drafts() {
    if (!this.coll) return new Map();
    let m = DRAFTS.get(this.coll.path);
    if (!m) { m = new Map(); DRAFTS.set(this.coll.path, m); }
    return m;
  }

  draft() { return this.selected ? this.drafts().get(this.selected) ?? null : null; }
  req() { return this.draft()?.request ?? this.item?.request ?? null; }

  // The first edit makes the draft: a copy of the request as Bruno read it.
  edit(change) {
    if (!this.item) return;
    let d = this.draft();
    if (!d) { d = { request: clone(this.item.request), settings: clone(this.item.settings), base: this.item.hash ?? null }; this.drafts().set(this.selected, d); }
    change(d.request);
  }

  // Back to the request as its file has it now (read again: it may have changed).
  async discardDraft(cx) {
    const p = this.selected;
    if (!p || !this.coll) return;
    this.drafts().delete(p);
    this.conflict = null;
    const it = await this.withCollection(() => call("GET", `/item?uid=${this.coll.uid}&path=${encodeURIComponent(p)}`)).catch(() => null);
    if (this.selected !== p) return;
    if (it) this.item = it;
    this.url.set_value(this.item?.request?.url ?? "");
    this.refreshForms();
    cx?.notify();
  }

  // Save (⌘S): the draft written through Bruno. Nothing really changed: nothing
  // written. Its file changed on disk since the draft began: the conflict bar
  // asks first (force, from there, writes anyway). Typing while it saves keeps
  // a draft of what came after.
  async save(cx, { force = false } = {}) {
    const p = this.selected, d = this.draft();
    if (!this.coll || !this.item || !p) return;
    if (!d) { this.flash = "Nothing to save: this request has no edits."; return; }
    if (this.item.type !== "http-request") { this.flash = `Saving a ${this.item.type} comes later: only HTTP requests are saved for now.`; return; }
    if (panel.sameRequest(d, this.item)) { await this.discardDraft(cx); this.savedAt = Date.now(); return; }
    // A draft from before the panel remembered which file it began from: ask first.
    if (!d.base && !force) { this.conflict = { path: p, onDisk: false, unknown: true }; return; }
    const sent = JSON.stringify({ request: d.request, settings: d.settings });
    this.busy = "Saving…"; this.flash = "";
    cx.notify();
    try {
      const r = await this.withCollection(() => call("POST", "/save", { uid: this.coll.uid, path: p, draft: { request: d.request, settings: d.settings }, base: d.base, force }));
      const now = this.drafts().get(p);
      if (now && JSON.stringify({ request: now.request, settings: now.settings }) !== sent) now.base = r.hash;
      else this.drafts().delete(p);
      if (this.selected === p) { this.item = r.item; this.conflict = null; this.savedAt = Date.now(); }
    } catch (e) {
      if (e.status === 409) { this.conflict = { path: p, onDisk: false }; return; }
      throw e;
    } finally { this.busy = ""; }
  }

  // The collection's files changed: the request shown is read again. With no
  // draft it shows the file as it is now; with one, a change to its file
  // since the draft began brings up the conflict bar.
  async recheckShown(cx) {
    const p = this.selected, coll = this.coll, shown = this.item;
    if (!p || !coll || !shown || this.rechecking) return;
    this.rechecking = true;
    try {
      const it = await call("GET", `/item?uid=${coll.uid}&path=${encodeURIComponent(p)}`).catch((e) => {
        if (e.status === 404 && /no such request/.test(e.message) && this.selected === p) this.flash = this.draft() ? "This request's file is gone (renamed or deleted): your edits are only in memory." : "This request's file is gone (renamed or deleted).";
        return null;
      });
      if (!it || this.coll !== coll || this.selected !== p || this.item !== shown || it.hash === shown.hash) return;
      const d = this.draft();
      if (d) { if (it.hash !== d.base) this.conflict = { path: p, onDisk: true }; return; }
      this.item = it;
      this.url.set_value(it.request?.url ?? "");
      this.refreshForms();
      cx.notify();
    } finally { this.rechecking = false; }
  }

  setUrl(url) {
    if (!this.item || url === this.req()?.url) return;
    this.edit((r) => { r.url = url; r.params = panel.paramsAfterUrl(r.params, url); });
    this.refreshForms("params");
  }

  setMethod(method) { this.edit((r) => { r.method = method; }); }

  // Settings live beside the request in the draft.
  editSettings(change) {
    if (!this.item) return;
    this.edit(() => {});
    const d = this.draft();
    d.settings = { ...(d.settings ?? {}) };
    change(d.settings);
  }

  setAuth(change) {
    this.edit((q) => { q.auth = change({ ...(q.auth ?? { mode: "none" }) }); });
  }

  // Files picked for a multipart field or a file body: by their path in the
  // collection when inside it (as Bruno stores them).
  async pickBodyFiles() {
    const files = await pickFiles({ prompt: "Choose files to send" });
    return (files ?? []).map((f) => panel.collectionPath(this.coll.path, f));
  }

  setAuthMode(mode) { this.setAuth((a) => panel.withAuthMode(a, mode)); this.refreshForms("auth:"); }

  setAuthField(key, value) {
    const mode = this.req()?.auth?.mode ?? "none";
    this.setAuth((a) => ({ ...a, [mode]: { ...(a[mode] ?? {}), [key]: value } }));
    this.refreshForms("auth:");
  }

  setBodyMode(mode) { this.edit((q) => { q.body = { ...(q.body ?? {}), mode }; }); this.ensureForms(); }

  putMultipart(i, change) {
    const next = clone(this.rows("multipart"));
    next[i] = change({ ...next[i] });
    this.setRows("multipart", next);
    this.refreshForms("multipart");
  }

  addMultipart(files = null) {
    const row = files ? { type: "file", name: files[0].split("/").pop().replace(/\.[^.]*$/, ""), value: files, enabled: true } : { type: "text", name: "", value: "", enabled: true };
    this.setRows("multipart", [...this.rows("multipart"), row]);
    this.refreshForms("multipart");
  }

  putFileBody(next) { this.edit((q) => { q.body = { ...(q.body ?? {}), file: next }; }); this.refreshForms("file:"); }

  addFileBody(files) {
    const list = this.req()?.body?.file ?? [];
    this.putFileBody([...list, ...files.map((filePath, k) => ({ filePath, contentType: "", selected: !list.some((x) => x.selected) && k === 0 }))]);
  }

  // The editable tables: params, headers, vars, assertions, form fields.
  rows(section) {
    const r = this.req() ?? {};
    switch (section) {
      case "params": return r.params ?? [];
      case "headers": return r.headers ?? [];
      case "vars.req": return r.vars?.req ?? [];
      case "vars.res": return r.vars?.res ?? [];
      case "assertions": return r.assertions ?? [];
      case "form": return r.body?.formUrlEncoded ?? [];
      case "multipart": return r.body?.multipartForm ?? [];
      default: return [];
    }
  }

  setRows(section, rows) {
    this.edit((r) => {
      switch (section) {
        case "params": r.params = rows; r.url = panel.withQuery(r.url ?? "", rows.filter((p) => p.type !== "path")); this.url.set_value(r.url); break;
        case "headers": r.headers = rows; break;
        case "vars.req": r.vars = { ...(r.vars ?? {}), req: rows }; break;
        case "vars.res": r.vars = { ...(r.vars ?? {}), res: rows }; break;
        case "assertions": r.assertions = rows; break;
        case "form": r.body = { ...(r.body ?? {}), formUrlEncoded: rows }; break;
        case "multipart": r.body = { ...(r.body ?? {}), multipartForm: rows }; break;
      }
    });
  }

  // Inputs and editors live while their request shows; a table's are made
  // again when its rows are added or removed (their places move).
  input(key, value, onChange, { placeholder = "", masked = false } = {}) {
    let s = this.inputs.get(key);
    if (!s) {
      s = InputState.new({ placeholder });
      s.set_value(value ?? "");
      if (masked) s.set_masked(true);
      s.on("change", (_e, cx) => { onChange(s.value()); cx.notify(); });
      this.inputs.set(key, s);
    }
    return s;
  }

  editor(key, value, language, onChange, readonly = false) {
    let s = this.editors.get(key);
    if (!s) {
      s = EditorState.new({ language, value: value ?? "", readonly, font_family: mono(), line_numbers: true, syntax: syntaxColours(theme()) });
      if (!readonly) s.on("change", (_e, cx) => { onChange(s.value()); cx.notify(); });
      this.editors.set(key, s);
    }
    return s;
  }

  dropForms(prefix = "") {
    for (const [k, s] of [...this.inputs]) if (k.startsWith(prefix)) { s.release(); this.inputs.delete(k); }
    for (const [k, s] of [...this.editors]) if (k.startsWith(prefix)) { s.release(); this.editors.delete(k); }
  }

  // Herdr makes input and editor states only outside drawing: they are made
  // here, when a request loads and after each edit that adds, moves or
  // removes rows; drawing only reads them.
  ensureForms() {
    const r = this.req(), p = this.selected;
    if (!r || !p) return;
    for (const section of TABLES) {
      const [nameHint, valueHint] = HINTS[section] ?? ["name", "value"];
      this.rows(section).forEach((row, i) => {
        const set = (field) => (v) => { const next = clone(this.rows(section)); next[i] = { ...next[i], [field]: v }; this.setRows(section, next); };
        this.input(`${section}:${i}:name`, row.name, set("name"), { placeholder: nameHint });
        if (section === "multipart" && row.type === "file") return; // its value is the files picked
        this.input(`${section}:${i}:value`, row.value, set("value"), { placeholder: valueHint, masked: panel.looksSecret(row.name) && !this.revealed });
      });
    }
    const auth = r.auth ?? { mode: "none" }, authMode = auth.mode ?? "none";
    for (const f of panel.authFields(auth)) {
      if (f.choices || f.flag) continue;
      const v = auth[authMode]?.[f.key];
      this.input(`auth:${authMode}:${f.key}`, v == null ? "" : String(v), (val) => this.setAuth((a) => ({ ...a, [authMode]: { ...(a[authMode] ?? {}), [f.key]: val } })), { placeholder: f.label, masked: Boolean(f.secret) && !this.revealed });
    }
    const st = this.draft()?.settings ?? this.item?.settings ?? {};
    for (const k of Object.keys(SETTING_DEFAULTS)) this.input(`settings:${k}`, String(st[k] ?? SETTING_DEFAULTS[k]), (val) => this.editSettings((x) => { x[k] = panel.settingNumber(val, x[k] ?? SETTING_DEFAULTS[k]); }), { placeholder: String(SETTING_DEFAULTS[k]) });
    this.editor(`docs:${p}`, r.docs ?? "", "text", (v) => { this.docsMode = "edit"; this.edit((q) => { q.docs = v; }); });
    (r.body?.file ?? []).forEach((f, i) => this.input(`file:${i}:contentType`, f.contentType ?? "", (v) => this.edit((q) => { const list = clone(q.body?.file ?? []); list[i] = { ...list[i], contentType: v }; q.body = { ...(q.body ?? {}), file: list }; }), { placeholder: "from the file's name when empty" }));
    this.editor(`script.req:${p}`, r.script?.req, "js", (v) => this.edit((q) => { q.script = { ...(q.script ?? {}), req: v }; }));
    this.editor(`script.res:${p}`, r.script?.res, "js", (v) => this.edit((q) => { q.script = { ...(q.script ?? {}), res: v }; }));
    this.editor(`tests:${p}`, r.tests, "js", (v) => this.edit((q) => { q.tests = v; }));
    const body = r.body ?? {}, mode = body.mode;
    if (RAW_BODIES[mode]) this.editor(`body.${mode}:${p}`, body[mode], RAW_BODIES[mode], (v) => this.edit((q) => { q.body = { ...(q.body ?? {}), [mode]: v }; }));
    if (mode === "graphql") {
      this.editor(`body.gql.q:${p}`, body.graphql?.query, "text", (v) => this.edit((q) => { q.body = { ...(q.body ?? {}), graphql: { ...(q.body?.graphql ?? {}), query: v } }; }));
      this.editor(`body.gql.v:${p}`, body.graphql?.variables, "json", (v) => this.edit((q) => { q.body = { ...(q.body ?? {}), graphql: { ...(q.body?.graphql ?? {}), variables: v } }; }));
    }
  }

  refreshForms(prefix = "") { this.dropForms(prefix); this.ensureForms(); }

  // ------------------------------------------------------------ editing environments

  // Opens an environment in the editor (rows are a copy; secrets as null until
  // typed: a secret left alone keeps the value the engine has).
  async openEnv(name, cx) {
    if (!this.coll) return;
    if (this.envDirty() && this.envEdit?.name !== name) { this.flash = "Save or discard the environment's edits first."; return; }
    const { environments } = await this.withCollection(() => call("GET", `/envs?uid=${this.coll.uid}`));
    this.envs = environments;
    const env = environments.find((e) => e.name === name);
    if (!env) { this.flash = `There is no environment ${name}.`; return; }
    const rows = env.variables.map((v) => ({ ...v }));
    this.dropEnvForms();
    this.envEdit = { name, base: env.hash, rows, original: JSON.stringify(rows), conflict: false };
    this.ensureEnvForms();
    cx?.notify();
  }

  closeEnv() { this.dropEnvForms(); this.envEdit = null; this.envAsk = null; }

  // Back to the request: not while the environment has edits (they'd be lost).
  leaveEnv() { if (this.envDirty()) this.flash = "Save or discard the environment's edits first."; else this.closeEnv(); }

  envDirty() { return Boolean(this.envEdit) && JSON.stringify(this.envEdit.rows) !== this.envEdit.original; }

  dropEnvForms() { this.dropForms("env:"); }

  ensureEnvForms() {
    const e = this.envEdit;
    if (!e) return;
    e.rows.forEach((row, i) => {
      const set = (field) => (v) => { const r = e.rows[i]; if (!r) return; r[field] = field === "value" && r.secret && v === "" ? null : v; };
      this.input(`env:${i}:name`, row.name, set("name"), { placeholder: "name" });
      this.input(`env:${i}:value`, row.value == null ? "" : String(row.value), set("value"), { // a secret: null until typed
        placeholder: row.secret ? (row.hasValue ? "secret: kept as it is (type to replace)" : "secret: not set") : "value",
        masked: row.secret || (panel.looksSecret(row.name) && !this.revealed),
      });
    });
  }

  refreshEnvForms() { this.dropEnvForms(); this.ensureEnvForms(); }

  envRows(change) { if (!this.envEdit) return; change(this.envEdit.rows); this.refreshEnvForms(); }

  async saveEnv(cx, { force = false } = {}) {
    const e = this.envEdit;
    if (!e || !this.coll) return;
    if (!this.envDirty()) return;
    this.busy = "Saving the environment…";
    cx?.notify();
    try {
      const r = await this.withCollection(() => call("POST", "/env/save", { uid: this.coll.uid, name: e.name, base: e.base, force, variables: e.rows.map(({ name, value, enabled, secret }) => ({ name, value, enabled, secret })) }));
      this.envs = (await call("GET", `/envs?uid=${this.coll.uid}`)).environments;
      if (this.envEdit === e) {
        const rows = (r.environment?.variables ?? []).map((v) => ({ ...v }));
        Object.assign(e, { base: r.environment?.hash ?? null, rows, original: JSON.stringify(rows), conflict: false });
        this.refreshEnvForms();
        this.savedAt = Date.now();
      }
    } catch (err) {
      if (err.status === 409) { e.conflict = true; return; }
      throw err;
    } finally { this.busy = ""; }
  }

  startEnvAsk(kind, cx) {
    if (!this.coll || ((kind === "rename" || kind === "delete") && !this.envEdit)) return;
    this.envAsk = { kind };
    this.envNameInput.set_value(kind === "rename" ? this.envEdit.name : "");
    if (kind !== "delete") this.envNameInput.focus();
    cx?.notify();
  }

  async submitEnvAsk(cx) {
    const a = this.envAsk;
    if (!a || !this.coll) return;
    const uid = this.coll.uid, name = this.envNameInput.value().trim();
    try {
      if (a.kind === "new") {
        if (!name) { this.flash = "Type a name first."; return; }
        if (this.envDirty()) { this.flash = "Save or discard the environment's edits first."; return; }
        const r = await call("POST", "/env/new", { uid, name });
        this.envAsk = null; this.envNameInput.blur();
        await this.openEnv(r.name, cx);
      } else if (a.kind === "rename") {
        if (!name) { this.flash = "Type a name first."; return; }
        const from = this.envEdit.name;
        const r = await call("POST", "/env/rename", { uid, name: from, to: name });
        this.envAsk = null; this.envNameInput.blur();
        if (this.env === from) { this.env = r.name; store.set(`env:${this.coll.path}`, this.env); }
        const keep = this.envDirty() ? this.envEdit.rows : null;
        await this.openEnv(r.name, cx);
        if (keep && this.envEdit) { this.envEdit.rows = keep; this.refreshEnvForms(); }
      } else {
        const gone = this.envEdit.name;
        await call("POST", "/env/delete", { uid, name: gone });
        if (this.env === gone) { this.env = null; store.set(`env:${this.coll.path}`, null); }
        this.closeEnv();
        this.envs = (await call("GET", `/envs?uid=${uid}`)).environments;
      }
    } catch (e) {
      this.flash = `${a.kind === "new" ? "Not made" : a.kind === "rename" ? "Not renamed" : "Not deleted"}: ${errText(e)}`;
    }
  }

  // ------------------------------------------------------------ new, rename, clone, delete

  pickedRow() { const p = this.picked ?? this.selected; return this.coll && p ? panel.findRow(this.coll.items, p) : null; }

  // Where a new request or folder goes: the picked folder, the picked request's folder, else the top.
  targetFolder() {
    const row = this.pickedRow();
    if (!row) return this.coll.path;
    return row.type === "folder" ? row.path : row.path.slice(0, row.path.lastIndexOf("/"));
  }

  folderName(dir) { return dir === this.coll.path ? this.coll.name : panel.findRow(this.coll.items, dir)?.name ?? dir.split("/").pop(); }

  startName(kind, cx) {
    if (!this.coll) return;
    const row = this.pickedRow();
    if ((kind === "rename" || kind === "clone") && !row) return;
    this.confirming = null;
    const dir = kind === "request" || kind === "folder" ? this.targetFolder() : null;
    const what = row?.type === "folder" ? "folder" : "request";
    this.naming = {
      kind, dir, path: row?.path ?? null, folder: row?.type === "folder",
      title: kind === "rename" ? `Rename the ${what} ${row.name}` : kind === "clone" ? `Clone the ${what} ${row.name} as` : `New ${kind} in ${this.folderName(dir)}`,
    };
    this.nameInput.set_value(kind === "rename" ? row.name : kind === "clone" ? `${row.name} copy` : "");
    this.nameInput.focus();
    this.flash = "";
    cx?.notify();
  }

  cancelName(cx) { this.naming = null; this.nameInput.blur(); cx?.notify(); }

  async reloadTree() {
    const coll = this.coll;
    const t = await call("GET", `/tree?uid=${coll.uid}`);
    if (this.coll === coll) { this.coll = { ...coll, version: t.version, items: t.items }; this.treeCheckedAt = Date.now(); }
  }

  showIn(dir) { for (let d = dir; d && d !== this.coll.path && d.startsWith(`${this.coll.path}/`); d = d.slice(0, d.lastIndexOf("/"))) this.openFolders.add(d); }

  async submitName(cx) {
    const n = this.naming;
    if (!n || !this.coll) return;
    const name = this.nameInput.value().trim();
    if (!name) { this.flash = "Type a name first."; return; }
    if (n.kind === "rename" && name === panel.findRow(this.coll.items, n.path)?.name) { this.cancelName(cx); return; }
    const uid = this.coll.uid;
    let r;
    try {
      if (n.kind === "request") r = await call("POST", "/new-request", { uid, folder: n.dir, name });
      else if (n.kind === "folder") r = await call("POST", "/new-folder", { uid, parent: n.dir, name });
      else if (n.kind === "clone") r = await call("POST", "/clone", { uid, path: n.path, name });
      else r = await this.rename(n, name);
    } catch (e) {
      this.flash = `${n.kind === "rename" ? "Not renamed" : n.kind === "clone" ? "Not cloned" : "Not created"}: ${errText(e)}`;
      return;
    }
    this.naming = null;
    this.nameInput.blur();
    await this.reloadTree();
    this.showIn(r.path.slice(0, r.path.lastIndexOf("/")));
    this.picked = r.path;
    const isRequest = n.kind === "request" || ((n.kind === "clone" || n.kind === "rename") && !n.folder);
    if (n.kind === "folder" || (n.kind === "clone" && n.folder)) this.openFolders.add(r.path);
    if (isRequest && (n.kind !== "rename" || this.selected === r.path)) { this.item = null; await this.selectRequest(r.path, cx); }
  }

  // A rename moves what goes with the old path: drafts, the request shown,
  // open folders. A draft of a renamed request keeps up with its file (Bruno
  // writes the new name in it) unless the file had changed under it before.
  async rename(n, name) {
    const uid = this.coll.uid, from = n.path, d = n.folder ? null : this.drafts().get(from);
    const before = d ? (await call("GET", `/item?uid=${uid}&path=${encodeURIComponent(from)}`).catch(() => null))?.hash : null;
    const r = await call("POST", "/rename", { uid, path: from, name });
    const m = this.drafts();
    for (const [k, v] of [...m]) if (panel.isUnder(k, from)) { m.delete(k); m.set(panel.movedPath(k, from, r.path), v); }
    if (d && before && before === d.base) d.base = (await call("GET", `/item?uid=${uid}&path=${encodeURIComponent(r.path)}`).catch(() => null))?.hash ?? d.base;
    this.openFolders = new Set([...this.openFolders].map((f) => panel.movedPath(f, from, r.path)));
    const moved = (p) => panel.movedPath(p, from, r.path);
    if (this.selected && panel.isUnder(this.selected, from)) {
      this.selected = moved(this.selected);
      // Its folder moved: the same file, at a new path (its editors are keyed by it). Renamed itself: read again.
      if (n.folder) { this.item = { ...this.item, pathname: this.selected }; this.refreshForms(); }
      else { this.item = null; this.dropForms(); }
    }
    if (this.job && panel.isUnder(this.job.path, from)) this.job.path = moved(this.job.path);
    if (this.conflict && panel.isUnder(this.conflict.path, from)) this.conflict.path = moved(this.conflict.path);
    return r;
  }

  startDelete(cx) {
    const row = this.pickedRow();
    if (!row) return;
    this.naming = null;
    this.confirming = { path: row.path, name: row.name, folder: row.type === "folder", count: panel.countRequests(row) };
    cx?.notify();
  }

  async confirmDelete(cx) {
    const c = this.confirming;
    if (!c || !this.coll) return;
    try { await call("POST", "/delete", { uid: this.coll.uid, path: c.path }); }
    catch (e) { this.flash = `Not deleted: ${errText(e)}`; this.confirming = null; return; }
    this.confirming = null;
    const m = this.drafts();
    for (const k of [...m.keys()]) if (panel.isUnder(k, c.path)) m.delete(k);
    if (this.selected && panel.isUnder(this.selected, c.path)) { this.selected = null; this.item = null; this.dropForms(); this.job = null; }
    this.picked = null;
    await this.reloadTree();
    cx?.notify();
  }

  // ------------------------------------------------------------ sending

  sending() { return Boolean(this.job && !this.job.done); }

  async send(cx) {
    if (!this.coll || !this.item || this.sending()) return;
    if (this.item.type !== "http-request" && this.item.type !== "graphql-request") { this.flash = `A ${this.item.type} can't be sent from here yet.`; return; }
    this.flash = "";
    const path = this.selected;
    const d = this.draft();
    const r = await this.withCollection(() => call("POST", "/send", { uid: this.coll.uid, path, draft: d && { request: d.request, settings: d.settings }, environment: this.env }));
    this.job = { id: r.job, path, after: 0, events: [], done: false, result: null, error: null, ms: 0, polledAt: 0 };
    this.respShown = null;
    cx.notify();
  }

  async cancel() {
    if (!this.sending()) return;
    await call("POST", "/cancel", { job: this.job.id }).catch(() => null);
  }

  pollDue() { return this.sending() && !this.polling && Date.now() - this.job.polledAt > 150; }

  // While a request is being sent: its events (script logs, tests, the response).
  poll(cx) {
    if (!this.pollDue()) return;
    this.polling = true;
    const job = this.job;
    cx.spawn(async (cx) => {
      try {
        const j = await call("GET", `/job?id=${job.id}&after=${job.after}`);
        job.events.push(...j.events); job.after = j.next; job.ms = j.ms;
        if (j.done) {
          Object.assign(job, { done: true, result: j.result, error: j.error });
          this.showResponse(job);
          this.vars = (await call("GET", `/vars?uid=${this.coll?.uid}`).catch(() => ({ variables: this.vars }))).variables;
        }
      } catch (e) { Object.assign(job, { done: true, error: errText(e) }); }
      finally { job.polledAt = Date.now(); this.polling = false; cx.notify(); }
    });
  }

  // The response body's viewer, made once per send (not while drawing).
  showResponse(job) {
    const shown = panel.bodyText(job.result?.data);
    this.respView?.release();
    this.respView = EditorState.new({ language: shown.language, value: shown.text, readonly: true, font_family: mono(), syntax: syntaxColours(theme()) });
    this.respShown = job.id;
  }

  // ------------------------------------------------------------ the sidebar's width

  sidebarWidth() { return clampWidth(this.split.want ?? SIDEBAR, this.size.width, { min: 220, content: 360 }); }

  splitPress(e) {
    if (e.click_count === 2) { this.split = { want: null, drag: null }; store.set("sidebarWidth", 0); return; }
    this.split.drag = { x: e.position?.x ?? 0, from: this.sidebarWidth() };
  }

  splitMove(e, cx) {
    const d = this.split.drag;
    if (!d) return;
    if (e.pressed_button !== "left") { this.splitRelease(cx); return; }
    const zoom = Number(settings().zoom) || 1;
    this.split.want = clampWidth(d.from + ((e.position?.x ?? d.x) - d.x) / zoom, this.size.width, { min: 220, content: 360 });
    cx.notify();
  }

  splitRelease(cx) {
    if (!this.split.drag) return;
    this.split.drag = null;
    store.set("sidebarWidth", this.split.want ?? 0);
    cx.notify();
  }

  // ------------------------------------------------------------ test commands

  // Only while $HERDR_APP_HOME/data/bruno-client/test-commands exists (a
  // scratch app's): bruno-client.<name>:<argument>, URL-encoded.
  async testCommand(command, cx) {
    const cut = command.indexOf(":"), name = cut < 0 ? command : command.slice(0, cut), arg = cut < 0 ? "" : decodeURIComponent(command.slice(cut + 1));
    switch (name) {
      case "open": await this.useCollection(arg, cx); break;
      case "pickfile": { const root = await collectionRoot(panel.ancestors(arg)); if (!root) throw new Error("not in a collection"); await this.useCollection(root, cx); break; }
      case "browse": await this.showBrowser(cx); break;
      case "row": await this.clickBrowserRow(this.browserRows()[Number(arg)], cx); break;
      case "folder": if (this.openFolders.has(arg)) this.openFolders.delete(arg); else this.openFolders.add(arg); break;
      case "select": await this.selectRequest(arg, cx); break;
      case "send": await this.send(cx); break;
      case "cancel": await this.cancel(); break;
      case "env": await this.useEnvironment(arg === "none" ? this.env : arg); break;
      case "mode": await this.setMode(arg); break;
      case "tab": this.tab = arg; break;
      case "rtab": this.respTab = arg; break;
      case "url": this.url.set_value(arg); this.setUrl(arg); break;
      case "header": { const [n, ...v] = arg.split("="); this.setRows("headers", [...this.rows("headers"), { name: n, value: v.join("="), enabled: true }]); this.refreshForms("headers"); break; }
      case "discard": await this.discardDraft(cx); break;
      case "save": await this.save(cx, { force: arg === "force" }); break;
      // The editors' clicks; a file argument stands in for the file dialog (paths absolute).
      case "authmode": this.setAuthMode(arg); break;
      case "authset": { const at = arg.indexOf("="); const v = arg.slice(at + 1); this.setAuthField(arg.slice(0, at), v === "true" ? true : v === "false" ? false : v); break; }
      case "setting": { const s = this.draft()?.settings ?? this.item?.settings ?? {}; const k = arg; const on = k === "encodeUrl" ? s[k] === true : s[k] !== false; this.editSettings((x) => { x[k] = !on; }); break; }
      case "bodymode": this.setBodyMode(arg); break;
      case "docsmode": this.docsMode = arg; break;
      case "mpadd": this.addMultipart(arg ? [panel.collectionPath(this.coll.path, arg)] : null); break;
      case "mptype": { const i = Number(arg), row = this.rows("multipart")[i]; this.putMultipart(i, (x) => ({ ...x, type: row.type === "file" ? "text" : "file", value: row.type === "file" ? "" : [] })); break; }
      case "fileadd": this.addFileBody([panel.collectionPath(this.coll.path, arg)]); break;
      case "reveal": this.revealed = !this.revealed; this.refreshForms(); break;
      // The tree's actions: pick a row, open the name box (or the delete question), type, answer.
      case "pick": this.picked = arg || null; break;
      case "ask": if (arg === "delete") this.startDelete(cx); else this.startName(arg, cx); break;
      case "name": this.nameInput.set_value(arg); break;
      case "ok": if (this.confirming) await this.confirmDelete(cx); else await this.submitName(cx); break;
      case "cancelask": this.naming = null; this.confirming = null; break;
      // The environment editor.
      case "envedit": await this.openEnv(arg, cx); break;
      case "envask": this.startEnvAsk(arg, cx); break;
      case "envname": this.envNameInput.set_value(arg); break;
      case "envok": await this.submitEnvAsk(cx); break;
      case "envadd": this.envRows((rows) => rows.push({ name: "", value: "", enabled: true, secret: false })); break;
      case "envsecret": { const i = Number(arg); this.envRows((rows) => { rows[i] = { ...rows[i], secret: !rows[i].secret }; }); break; }
      case "envdel": { const i = Number(arg); this.envRows((rows) => rows.splice(i, 1)); break; }
      case "envsave": await this.saveEnv(cx, { force: arg === "force" }); break;
      case "envclose": this.closeEnv(); break;
      case "typing": {
        // typing:<state key>=<text>, as typing would (replace fires the change event): url, a table cell
        // (headers:0:value), an editor (body.json:<request path>).
        const at = arg.indexOf("="), key = arg.slice(0, at), text = arg.slice(at + 1);
        const state = key === "url" ? this.url : this.inputs.get(key) ?? this.editors.get(key);
        if (!state) throw new Error(`no input or editor ${key}`);
        state.replace(text);
        break;
      }
      case "filter": this.filter.set_value(arg); break;
      case "close": this.closeCollection(); break;
      case "state": {
        const j = this.job;
        console.log("[bruno-client] state", JSON.stringify({
          folder: this.folder, chosen: this.chosen, coll: this.coll && { name: this.coll.name, format: this.coll.format, top: this.coll.items.map((i) => i.name) },
          envs: this.envs.map((e) => e.name), env: this.env, mode: this.mode, selected: this.selected, picked: this.picked, envEdit: this.envEdit && { name: this.envEdit.name, rows: this.envEdit.rows.map((r) => `${r.name}${r.secret ? "*" : ""}${r.secret && r.value != null ? "+" : ""}`), dirty: this.envDirty(), conflict: this.envEdit.conflict }, envAsk: this.envAsk?.kind ?? null, naming: this.naming?.kind ?? null, confirming: this.confirming && { count: this.confirming.count }, open: [...this.openFolders].length, loaded: Boolean(this.item), hash: this.item?.hash?.slice(0, 12) ?? null, draft: Boolean(this.draft()), conflict: this.conflict, drafts: this.drafts().size, url: this.req()?.url ?? null, auth: this.req()?.auth?.mode ?? null, body: this.req()?.body?.mode ?? null, settings: this.draft()?.settings ?? this.item?.settings ?? null, keys: [...this.inputs.keys(), ...this.editors.keys()].length,
          job: j && { done: j.done, status: j.result?.status ?? null, error: j.error, tests: j.events.filter((e) => e.kind === "tests").flatMap((e) => e.results.map((r) => r.status)), assertions: j.events.filter((e) => e.kind === "assertions").flatMap((e) => e.results.map((r) => r.status)), console: j.events.filter((e) => e.kind === "console").length },
          vars: Object.keys(this.vars), engine: ENGINE.info && { version: ENGINE.info.version, pid: ENGINE.info.pid }, engineError: ENGINE.error || undefined, flash: this.flash, busy: this.busy, width: Math.round(this.size.width),
        }));
        break;
      }
      default: throw new Error(`unknown test command ${name}`);
    }
  }

  // ------------------------------------------------------------ drawing

  render(cx) {
    const t = theme();
    if (this.panel) this.follow(cx);
    this.poll(cx);
    this.refreshTree(cx);
    const narrow = this.narrow();
    return ui.frame(t, this.panel).id("bruno-root").relative()
      .track_focus(this.handle)
      .on_size_change((size, cx) => {
        const zoom = Number(settings().zoom) || 1;
        const next = { width: size.width / zoom, height: size.height / zoom };
        if (Math.abs(next.width - this.size.width) >= 1 || Math.abs(next.height - this.size.height) >= 1) { this.size = next; cx.notify(); }
      })
      .on_key_down((e, cx) => {
        if (e.keystroke === "cmd-enter" || e.keystroke === "ctrl-enter") { cx.stop_propagation(); this.act(cx, (cx) => this.send(cx)); }
        else if (e.keystroke === "cmd-s" || e.keystroke === "ctrl-s") { cx.stop_propagation(); this.act(cx, (cx) => (this.envEdit ? this.saveEnv(cx) : this.save(cx))); }
        else if (e.keystroke === "escape" && (this.naming || this.confirming || this.envAsk)) { cx.stop_propagation(); this.naming = null; this.confirming = null; this.envAsk = null; this.nameInput.blur(); this.envNameInput.blur(); cx.notify(); }
      })
      .on_window_mouse_move((e, cx) => this.splitMove(e, cx))
      .on_window_mouse_up("left", (_e, cx) => this.splitRelease(cx))
      .child(this.header(t, narrow))
      .child(h_flex().flex_1().min_h(0).relative()
        .when(!narrow || this.showList, (e) => e.child(this.sidebar(t, narrow)))
        .when(!narrow || !this.showList, (e) => e.child(this.main(t)))
        .when(!narrow, (e) => e.child(ui.splitHandle("bruno-split", t, { at: this.sidebarWidth(), active: Boolean(this.split.drag), onDown: (ev, cx) => { this.splitPress(ev); cx.notify(); } }))));
  }

  header(t, narrow) {
    const sending = this.sending();
    return ui.header(t, {
      title: "API",
      context: [this.coll?.checkout, this.coll?.name ?? this.folder?.split("/").pop(), this.env].filter(Boolean).join(" · "),
      meta: [this.coll && ui.badge("Bruno", t), this.coll && this.mode === "developer" && ui.badge("developer mode", t)],
      busy: sending ? "Sending…" : this.busy,
      view: [
        narrow && ui.iconButton("bruno-list", "list", this.showList ? "Show the request" : "Show the requests", (_e, cx) => { this.showList = !this.showList; cx.notify(); }, t, { on: this.showList }),
        Boolean(this.folder) && ui.iconButton("bruno-choose", "folder", "Choose a collection", (_e, cx) => this.act(cx, (cx) => this.showBrowser(cx)), t, { on: this.browsing }),
        Boolean(this.coll) && ui.iconButton("bruno-close", "x", "Close the collection", (_e, cx) => { this.closeCollection(); this.act(cx, (cx) => this.showBrowser(cx)); }, t),
      ],
      secondary: sending ? ui.button("bruno-cancel", "Cancel", (_e, cx) => this.act(cx, () => this.cancel()), t, { kind: "ghost" }) : null,
      primary: ui.button("bruno-send", "Send", (_e, cx) => this.act(cx, (cx) => this.send(cx)), t, { kind: "primary", enabled: Boolean(this.item) && !sending, tip: "Send (⌘Enter)" }),
    });
  }

  small(text, t, colour = t.dim) { return div().text_size(11).text_color(colour).child(text); }

  sidebar(t, narrow) {
    const s = v_flex().when(narrow, (e) => e.flex_1().min_w(0)).when(!narrow, (e) => e.w(this.sidebarWidth()).flex_none()).h_full().border_r(1).border_color(t.border).bg(t.chrome ?? t.surface);
    if (!this.coll) return s.child(this.chooser(t));
    const rows = panel.treeRows(this.coll.items, this.openFolders, this.filter.value());
    return s
      .child(v_flex().px(10).py(8).gap(6).border_b(1).border_color(t.border)
        .child(h_flex().gap(6).items_center().child(div().flex_1().min_w(0).truncate().text_size(12).font_semibold().child(this.coll.name)).child(this.small(this.coll.format === "yml" ? "YAML" : ".bru", t)))
        .child(div().id("bruno-where").min_w(0).truncate().text_size(11).text_color(t.dim).tooltip(tildePath(this.coll.path)).child(this.coll.where))
        .child(h_flex().items_center().gap(2).child(div().flex_1().child(this.small("Environment", t)))
          .child(ui.iconButton("bruno-env-new", "plus", "New environment", (_e, cx) => this.startEnvAsk("new", cx), t))
          .child(ui.iconButton("bruno-env-edit", "pencil", this.envs.length ? "Edit environments" : "No environment to edit", (_e, cx) => this.act(cx, (cx) => (this.envEdit ? this.leaveEnv() : this.openEnv(this.env ?? this.envs[0]?.name, cx))), t, { enabled: this.envs.length > 0, on: Boolean(this.envEdit) })))
        .when(this.envAsk?.kind === "new" && !this.envEdit, (e) => e.child(this.envAskBox(t)))
        .child(h_flex().flex_wrap().gap(4).children(this.envs.length ? this.envs.map((e, i) => this.chip(`bruno-env-${i}`, e.name, this.env === e.name, (cx) => this.useEnvironment(e.name), t)) : [this.small("No environments in this collection.", t)]))
        .child(h_flex().gap(6).items_center().child(this.small("Scripts", t))
          .child(ui.segmented("bruno-mode", [{ id: "safe", label: "Safe" }, { id: "developer", label: "Developer" }], this.mode, (id, _e, cx) => this.act(cx, () => this.setMode(id)), t)))
        .when(Object.keys(this.vars).length > 0, (e) => e.child(this.varsList(t))))
      .child(div().px(8).pt(6).child(div().h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.input ?? t.border).child(Input.new(this.filter).w_full().text_size(12))))
      .child(this.treeActions(t))
      .when(Boolean(this.naming), (e) => e.child(this.nameBox(t)))
      .when(Boolean(this.confirming), (e) => e.child(this.deleteBox(t)))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("bruno-tree").absolute().inset_0().overflow_y_scroll().track_scroll(this.treeScroll).px(6).pb(8)
          .children(rows.map((row) => this.treeRow(row, t)))
          .when(!rows.length, (e) => e.child(div().p(8).child(this.small(this.filter.value() ? "No request matches." : "No requests in this collection.", t)))))
        .child(Scrollbar.vertical("bruno-tree").absolute().inset_0()))
      .when(Boolean(this.flash), (e) => e.child(div().px(10).py(6).border_t(1).border_color(t.border).text_size(11).text_color(t.blocked).child(this.flash)));
  }

  // The environment editor: its variables (on, name, value, secret), saved
  // through Bruno; the environment's name and its delete are asked first.
  envEditor(t) {
    const e = this.envEdit, dirty = this.envDirty();
    const top = ui.toolbar(t).gap(6)
      .child(div().text_size(12).font_semibold().child("Environment"))
      .child(h_flex().flex_1().min_w(0).flex_wrap().gap(4).children(this.envs.map((env, i) => this.chip(`bruno-envedit-${i}`, env.name, env.name === e.name, (cx) => this.openEnv(env.name, cx), t))))
      .child(ui.iconButton("bruno-env-rename", "pencil", `Rename ${e.name}`, (_e, cx) => this.startEnvAsk("rename", cx), t))
      .child(ui.iconButton("bruno-env-delete", "trash", `Delete ${e.name}`, (_e, cx) => this.startEnvAsk("delete", cx), t))
      .child(ui.iconButton("bruno-env-close", "x", dirty ? "Close (your edits stay until you discard them)" : "Back to the request", (_e, cx) => { this.leaveEnv(); cx.notify(); }, t));
    const set = (i, field, value) => this.envRows((rows) => { rows[i] = { ...rows[i], [field]: value }; });
    const box = (key) => { const s = this.inputs.get(key); return s ? this.field(s, t) : div().h(26).px(6).flex().items_center().text_size(12).text_color(t.dim).child("…"); };
    const body = v_flex().id("bruno-env-editor").flex_1().min_h(0).overflow_y_scroll().p(12).gap(6)
      .when(Boolean(this.envAsk) && this.envAsk.kind !== "new", (x) => x.child(this.envAskBox(t)))
      .when(e.conflict, (x) => x.child(h_flex().flex_wrap().px(10).py(4).gap_x(8).items_center().rounded(6).bg(t.blocked + "22").text_size(12)
        .child(div().flex_1().min_w(160).py(2).child("Not saved: the environment's file changed on disk since you opened it."))
        .child(h_flex().gap(4).ml_auto()
          .child(ui.button("bruno-env-overwrite", "Overwrite", (_e, cx) => this.act(cx, (cx) => this.saveEnv(cx, { force: true })), t, { kind: "ghost" }))
          .child(ui.button("bruno-env-theirs", "Discard mine", (_e, cx) => this.act(cx, (cx) => this.openEnv(e.name, cx)), t, { kind: "ghost" })))))
      .child(this.small("Secret values stay out of the file: this panel's Bruno keeps them, apart from VS Code's Bruno. A secret left empty keeps its value.", t, t.muted))
      .children(e.rows.map((row, i) => h_flex().gap(6).items_center()
        .child(this.switchBox(`env-on-${i}`, row.enabled !== false, row.enabled !== false ? "On: click to leave it out" : "Off: click to use it", () => set(i, "enabled", row.enabled === false), t))
        .child(box(`env:${i}:name`).flex_1().max_w(180))
        .child(box(`env:${i}:value`).flex_1())
        .child(this.chip(`env-secret-${i}`, row.secret ? "Secret" : "Plain", Boolean(row.secret), () => set(i, "secret", !row.secret), t))
        .child(ui.iconButton(`env-del-${i}`, "x", "Remove", (_e, cx) => { this.envRows((rows) => rows.splice(i, 1)); cx.notify(); }, t))))
      .child(h_flex().child(ui.button("env-add", [ui.icon("plus", 13), "Add variable"], (_e, cx) => { this.envRows((rows) => rows.push({ name: "", value: "", enabled: true, secret: false })); cx.notify(); }, t, { kind: "ghost" })))
      .when(Boolean(this.flash), (x) => x.child(div().text_size(11).text_color(t.blocked).child(this.flash)));
    const foot = ui.toolbar(t).gap(6).child(div().flex_1())
      .when(!dirty && Date.now() - this.savedAt < 3000, (x) => x.child(div().text_size(11).text_color(t.ansi2).child("Saved")))
      .child(ui.button("bruno-env-discard", "Discard", (_e, cx) => this.act(cx, (cx) => this.openEnv(e.name, cx)), t, { kind: "ghost", enabled: dirty }))
      .child(ui.button("bruno-env-save", "Save", (_e, cx) => this.act(cx, (cx) => this.saveEnv(cx)), t, { kind: "primary", enabled: dirty, tip: "Write it to the environment's file" }));
    return v_flex().size_full().child(top).child(body).child(foot);
  }

  envAskBox(t) {
    const a = this.envAsk, del = a.kind === "delete";
    return v_flex().flex_none().p(8).gap(8).rounded(6).border_1().border_color(del ? t.blocked : t.border).bg(t.raised ?? t.surface)
      .child(div().text_size(12).text_color(del ? t.foreground : t.muted).child(del ? `Delete the environment ${this.envEdit.name}? Its file is removed for good (git can bring back what it tracks), and its secrets here go too.` : a.kind === "rename" ? `Rename the environment ${this.envEdit.name}` : "New environment"))
      .when(!del, (x) => x.child(div().h(28).w_full().px(8).flex().items_center().rounded(6).border_1().border_color(t.accent).bg(t.background).child(Input.new(this.envNameInput).w_full().text_size(12))))
      .child(h_flex().gap(6).items_center().child(div().flex_1())
        .child(ui.button("bruno-envask-cancel", "Cancel", (_e, cx) => { this.envAsk = null; this.envNameInput.blur(); cx.notify(); }, t, { kind: "ghost" }))
        .child(ui.button("bruno-envask-ok", del ? "Delete" : a.kind === "rename" ? "Rename" : "Create", (_e, cx) => this.act(cx, (cx) => this.submitEnvAsk(cx)), t, { kind: del ? "danger" : "primary" })));
  }

  // New request, New folder (in the picked folder, or the picked request's),
  // and Rename, Clone, Delete of the picked row.
  treeActions(t) {
    const row = this.pickedRow();
    const tool = (id, icon, tip, act, enabled = true) => ui.iconButton(id, icon, tip, (_e, cx) => act(cx), t, { enabled });
    const where = this.coll ? this.folderName(this.targetFolder()) : "";
    return h_flex().px(6).py(4).gap(2).items_center()
      .child(tool("bruno-new-request", "file-plus", `New request in ${where}`, (cx) => this.startName("request", cx)))
      .child(tool("bruno-new-folder", "folder-plus", `New folder in ${where}`, (cx) => this.startName("folder", cx)))
      .child(div().flex_1())
      .child(tool("bruno-rename", "pencil", row ? `Rename ${row.name}` : "Rename (pick a request or folder)", (cx) => this.startName("rename", cx), Boolean(row)))
      .child(tool("bruno-clone", "copy", row ? `Clone ${row.name}` : "Clone (pick a request or folder)", (cx) => this.startName("clone", cx), Boolean(row)))
      .child(tool("bruno-delete", "trash", row ? `Delete ${row.name}` : "Delete (pick a request or folder)", (cx) => this.startDelete(cx), Boolean(row)));
  }

  nameBox(t) {
    const n = this.naming;
    return v_flex().flex_none().mx(6).mb(4).p(8).gap(8).rounded(6).border_1().border_color(t.border).bg(t.raised ?? t.surface)
      .child(div().text_size(12).text_color(t.muted).child(n.title))
      .child(div().h(28).w_full().px(8).flex().items_center().rounded(6).border_1().border_color(t.accent).bg(t.background).child(Input.new(this.nameInput).w_full().text_size(12)))
      .child(h_flex().gap(6).items_center().child(div().flex_1())
        .child(ui.button("bruno-name-cancel", "Cancel", (_e, cx) => this.cancelName(cx), t, { kind: "ghost" }))
        .child(ui.button("bruno-name-ok", n.kind === "rename" ? "Rename" : n.kind === "clone" ? "Clone" : "Create", (_e, cx) => this.act(cx, (cx) => this.submitName(cx)), t, { kind: "primary" })));
  }

  deleteBox(t) {
    const c = this.confirming;
    const what = c.folder ? `the folder ${c.name} and everything in it (${c.count === 1 ? "1 request" : `${c.count} requests`})` : `the request ${c.name}`;
    return v_flex().flex_none().mx(6).mb(4).p(8).gap(8).rounded(6).border_1().border_color(t.blocked).bg(t.raised ?? t.surface)
      .child(div().text_size(12).child(`Delete ${what}? ${c.folder ? "Its files are" : "Its file is"} removed from the collection for good (git can bring back what it tracks).`))
      .child(h_flex().gap(6).items_center().child(div().flex_1())
        .child(ui.button("bruno-delete-cancel", "Cancel", (_e, cx) => { this.confirming = null; cx.notify(); }, t, { kind: "ghost" }))
        .child(ui.button("bruno-delete-ok", "Delete", (_e, cx) => this.act(cx, (cx) => this.confirmDelete(cx)), t, { kind: "danger" })));
  }

  chip(id, label, on, act, t) {
    return div().id(id).px(8).h(22).flex().items_center().rounded(5).text_size(12).cursor_pointer().border_1().border_color(on ? t.accent : t.border)
      .when(on, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.act(cx, act)).child(label);
  }

  // Runtime variables (set by scripts), until the engine quits; secret-looking values hidden until asked.
  varsList(t) {
    const names = Object.keys(this.vars).sort();
    return v_flex().gap(2)
      .child(h_flex().gap(6).items_center().child(this.small(`Runtime variables (${names.length})`, t))
        .child(div().flex_1())
        .child(ui.iconButton("bruno-reveal", this.revealed ? "eye-off" : "eye", this.revealed ? "Hide values" : "Show values", (_e, cx) => { this.revealed = !this.revealed; cx.notify(); }, t)))
      .child(v_flex().id("bruno-vars").max_h(140).overflow_y_scroll().children(names.map((n) => h_flex().gap(6).h(18).items_center().text_size(11)
        .child(div().w(120).flex_none().truncate().font_family(mono()).child(n))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(!this.revealed && panel.looksSecret(n) ? "••••" : String(this.vars[n]))))));
  }

  treeRow(row, t) {
    const base = ui.row(`bruno-row-${row.path}`, t, { selected: row.path === (this.picked ?? this.selected), depth: row.depth }).cursor_pointer();
    if (row.type === "folder") return base.on_click((_e, cx) => { this.picked = row.path; if (this.openFolders.has(row.path)) this.openFolders.delete(row.path); else this.openFolders.add(row.path); cx.notify(); })
      .child(div().w(12).flex_none().text_color(t.dim).child(ui.icon(row.open ? "chevron-down" : "chevron-right", 12)))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(row.name));
    const known = row.type === "http-request" || row.type === "graphql-request";
    const tag = row.type === "graphql-request" ? "GQL" : known ? row.method : row.type.replace(/-request$/, "").toUpperCase();
    return base.on_click((_e, cx) => this.act(cx, (cx) => this.selectRequest(row.path, cx)))
      .child(div().w(12).flex_none())
      .child(div().w(44).flex_none().text_size(10).font_semibold().font_family(mono()).text_color(t[METHOD_COLOURS[tag]] ?? t.muted).child(tag))
      .child(div().flex_1().min_w(0).truncate().when(!known, (e) => e.text_color(t.dim)).child(row.name))
      .when(this.drafts().has(row.path), (e) => e.child(div().size(7).rounded(4).bg(t.accent)));
  }

  // No collection open: Open collection… (a file or a folder) and the
  // project's folders, those marked Bruno chosen with a click.
  chooser(t) {
    const top = v_flex().flex_1().min_h(0).px(10).py(10).gap(8)
      .child(div().text_size(12).font_semibold().child(this.folder ? `Bruno collections for ${this.folder.split("/").pop()}` : this.panel ? "Click a terminal to see its project." : "No project"))
      .child(h_flex().gap(6)
        .child(ui.button("bruno-open-file", "Open collection…", (_e, cx) => this.act(cx, (cx) => this.pickFile(cx)), t, { kind: "primary", tip: "Pick bruno.json, opencollection.yml or any request file of a collection" }))
        .child(ui.button("bruno-open-folder", "Folder…", (_e, cx) => this.act(cx, (cx) => this.pickFolderOf(cx)), t, { tip: "Pick the collection's folder" })));
    if (this.chosen.length) top.child(this.small("Opened before", t)).child(v_flex().gap(1).children(this.chosen.map((p, i) => this.chosenRow(p, i, t))));
    if (this.folder) {
      if (!this.browsing) top.child(div().id("bruno-browse").text_size(11).text_color(t.accent).cursor_pointer().on_click((_e, cx) => this.act(cx, (cx) => this.showBrowser(cx))).child(`Look in ${this.folder.split("/").pop()}…`));
      else top.child(this.small("In the project (a folder marked Bruno is a collection):", t))
        .child(div().flex_1().min_h(0).relative().child(v_flex().id("bruno-browser").absolute().inset_0().overflow_y_scroll().children(this.browserRows().map((row, i) => this.browserRow(row, i, t)))));
    }
    if (this.busy) top.child(this.small(this.busy, t, t.muted));
    if (this.flash || ENGINE.error) top.child(div().text_size(11).text_color(t.blocked).child(this.flash || ENGINE.error));
    return top;
  }

  chosenRow(p, i, t) {
    return h_flex().id(`bruno-chosen-${i}`).pl(6).pr(2).h(24).gap(6).items_center().rounded(5).cursor_pointer().text_size(12).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.act(cx, (cx) => this.useCollection(p, cx)))
      .child(div().flex_1().min_w(0).truncate().child(panel.chosenTitle(p, this.folder) ?? tildePath(p)))
      .child(div().id(`bruno-forget-${i}`).flex_none().text_color(t.dim).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); this.keepChosen(this.chosen.filter((c) => c !== p)); cx.notify(); }).child(ui.icon("x", 12)));
  }

  browserRow(row, i, t) {
    const base = h_flex().id(`bruno-browse-${i}`).flex_none().pl(6 + row.depth * 14).pr(6).h(22).gap(6).items_center().rounded(5).text_size(12);
    if (row.type === "loading") return base.text_color(t.dim).child("Loading…");
    if (row.type === "error") return base.text_color(t.blocked).child(div().min_w(0).truncate().child(`Can't open: ${row.text}`));
    if (row.type === "empty") return base.text_color(t.dim).child("No folders here.");
    if (row.type === "more") return base.text_color(t.dim).child(`${row.count} more not shown.`);
    const folder = row.type === "folder";
    return base.cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.act(cx, (cx) => this.clickBrowserRow(row, cx)))
      .child(div().w(12).flex_none().text_color(t.dim).child(folder ? ui.icon(row.open ? "chevron-down" : "chevron-right", 12) : ""))
      .child(div().flex_1().min_w(0).truncate().font_family(mono()).text_color(folder ? t.muted : t.foreground).child(row.path === this.browser?.root ? `${row.name} (this folder)` : row.name))
      .when(row.type === "collection", (e) => e.child(ui.badge("Bruno", t)));
  }

  main(t) {
    const col = v_flex().flex_1().min_w(0).h_full();
    if (this.coll && this.envEdit) return col.child(this.envEditor(t));
    if (!this.coll) return col.child(div().p(16).child(this.small("Open a Bruno collection: its requests show on the left. Requests run with Bruno's own engine: scripts, tests and assertions included.", t)));
    if (!this.item) return col.child(div().p(16).child(this.small(this.busy || "Pick a request on the left.", t)));
    return col.child(this.requestPane(t)).child(this.responsePane(t));
  }

  // ------------------------------------------------------------ the request

  requestPane(t) {
    const r = this.req(), method = String(r?.method ?? "GET").toUpperCase(), d = this.draft();
    const methodBadge = div().id("bruno-method").px(8).h(24).flex().flex_none().items_center().rounded(5).font_semibold().text_size(11).font_family(mono()).cursor_pointer()
      .text_color(t[METHOD_COLOURS[method]] ?? t.foreground).bg(t.chrome ?? t.raised).tooltip("Click for the next method")
      .on_click((_e, cx) => { const i = panel.METHODS.indexOf(method); this.setMethod(panel.METHODS[(i + 1) % panel.METHODS.length]); cx.notify(); })
      .child(method);
    const top = ui.toolbar(t).gap(6)
      .child(methodBadge)
      .child(div().flex_1().min_w(0).h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).bg(t.chrome ?? t.surface).child(Input.new(this.url).w_full().font_family(mono()).text_size(12)))
      .when(!d && Date.now() - this.savedAt < 3000, (e) => e.child(div().text_size(11).text_color(t.ansi2).child("Saved")))
      .when(Boolean(d), (e) => e
        .child(ui.button("bruno-discard", "Discard", (_e, cx) => this.act(cx, (cx) => this.discardDraft(cx)), t, { kind: "ghost", tip: "Back to the request as its file has it" }))
        .child(ui.button("bruno-save", "Save", (_e, cx) => this.act(cx, (cx) => this.save(cx)), t, { tip: "Write it to the request's file (⌘S)" })));
    const count = (section) => this.rows(section).length;
    const items = REQ_TABS.map((id) => {
      const n = id === "Params" ? count("params") : id === "Headers" ? count("headers") : id === "Vars" ? count("vars.req") + count("vars.res") : id === "Assert" ? count("assertions") : 0;
      const dot = (id === "Script" && (r?.script?.req || r?.script?.res)) || (id === "Tests" && r?.tests) || (id === "Docs" && r?.docs) || (id === "Body" && r?.body?.mode && r.body.mode !== "none") || (id === "Auth" && r?.auth?.mode && r.auth.mode !== "none" && r.auth.mode !== "inherit");
      return { id, label: n ? `${id} ${n}` : id, dot: Boolean(dot) && !n };
    });
    const tabs = ui.toolbar(t).child(h_flex().id("bruno-req-tabs").flex_1().min_w(0).overflow_x_scroll().child(ui.segmented("bruno-req-tab", items, this.tab, (id, _e, cx) => { this.tab = id; cx.notify(); }, t)));
    return v_flex().h(Math.max(240, Math.round(this.size.height * 0.5))).flex_none().border_b(1).border_color(t.border)
      .child(top).when(this.conflict?.path === this.selected && Boolean(d), (e) => e.child(this.conflictBar(t)))
      .child(tabs).child(div().flex_1().min_h(0).relative().child(this.tabBody(t, r)));
  }

  // Its file changed on disk since the draft began (an agent, git or another
  // editor wrote it): save over it, or drop the edits and show the file.
  conflictBar(t) {
    return h_flex().id("bruno-conflict").flex_wrap().px(12).py(4).gap_x(8).items_center().border_b(1).border_color(t.border).bg(t.blocked + "22").text_size(12)
      .child(div().flex_1().min_w(160).py(2).child(this.conflict.unknown ? "Not saved: these edits began before the panel could tell whether the file changed since." : this.conflict.onDisk ? "The file changed on disk since you started editing." : "Not saved: the file changed on disk since you started editing."))
      .child(h_flex().gap(4).ml_auto()
        .child(ui.button("bruno-overwrite", "Overwrite", (_e, cx) => this.act(cx, (cx) => this.save(cx, { force: true })), t, { kind: "ghost", tip: "Save your edits over what is in the file now (an agent, git or another editor wrote it)" }))
        .child(ui.button("bruno-theirs", "Discard mine", (_e, cx) => this.act(cx, (cx) => this.discardDraft(cx)), t, { kind: "ghost", tip: "Drop your edits and show the file as it is now" })));
  }

  // One editable table: a switch, name and value per row, × to remove, + to add.
  table(section, t, { label = null, kinds = false } = {}) {
    const rows = this.rows(section);
    const set = (i, field, value) => { const next = clone(this.rows(section)); next[i] = { ...next[i], [field]: value }; this.setRows(section, next); };
    const box = (key) => { const s = this.inputs.get(key); return s ? this.field(s, t) : div().h(26).px(6).flex().items_center().text_size(12).text_color(t.dim).child("…"); };
    return v_flex().gap(4)
      .when(Boolean(label), (e) => e.child(this.small(label, t, t.muted)))
      .children(rows.map((row, i) => h_flex().gap(6).items_center()
        .child(div().id(`${section}-on-${i}`).size(16).flex_none().rounded(4).border_1().border_color(row.enabled !== false ? t.accent : t.border).cursor_pointer()
          .when(row.enabled !== false, (e) => e.bg(t.accent)).tooltip(row.enabled !== false ? "On: click to leave it out" : "Off: click to send it")
          .on_click((_e, cx) => { set(i, "enabled", row.enabled === false); this.refreshForms(section); cx.notify(); }))
        .when(kinds, (e) => e.child(div().w(40).flex_none().text_size(10).text_color(t.dim).child(row.type === "path" ? "path" : "query")))
        .child(box(`${section}:${i}:name`).flex_1().max_w(200))
        .child(box(`${section}:${i}:value`).flex_1())
        .child(ui.iconButton(`${section}-del-${i}`, "x", "Remove", (_e, cx) => { this.setRows(section, this.rows(section).filter((_r, k) => k !== i)); this.refreshForms(section); cx.notify(); }, t))))
      .child(h_flex().child(ui.button(`${section}-add`, [ui.icon("plus", 13), "Add"], (_e, cx) => { this.setRows(section, [...this.rows(section), { name: "", value: "", enabled: true, ...(kinds ? { type: "query" } : {}) }]); this.refreshForms(section); cx.notify(); }, t, { kind: "ghost" })));
  }

  field(input, t) {
    return div().h(26).px(6).flex().items_center().rounded(5).border_1().border_color(t.input ?? t.border).min_w(0).child(Input.new(input).w_full().text_size(12).font_family(mono()));
  }

  codeBox(key, t) {
    const s = this.editors.get(key);
    return div().flex_1().min_h(80).rounded(6).border_1().border_color(t.border).overflow_hidden().child(s ? Editor.new(s).size_full().text_size(12) : div().p(8).text_color(t.dim).child("…"));
  }

  tabBody(t, r) {
    const pad = v_flex().id(`bruno-tab-${this.tab}`).absolute().inset_0().overflow_y_scroll().p(12).gap(8);
    const fill = v_flex().absolute().inset_0().p(8).gap(6);
    switch (this.tab) {
      case "Params":
        return pad.child(this.table("params", t, { kinds: true, label: "Query rows follow the URL; :name in the URL is a path parameter." }));
      case "Headers":
        return pad.child(this.table("headers", t, { label: "This request's own. The collection's and its folders' are added when it is sent." }));
      case "Vars":
        return pad.child(this.table("vars.req", t, { label: "Pre-request: set before the request runs" }))
          .child(this.table("vars.res", t, { label: "Post-response: from the response (res.body.id, …)" }));
      case "Assert":
        return pad.child(this.table("assertions", t, { label: "Checked after the response: an expression and an operator with its value" }));
      case "Script":
        return fill.child(this.small("Pre-request", t, t.muted))
          .child(this.codeBox(`script.req:${this.selected}`, t))
          .child(this.small("Post-response", t, t.muted))
          .child(this.codeBox(`script.res:${this.selected}`, t));
      case "Tests":
        return fill.child(this.codeBox(`tests:${this.selected}`, t));
      case "Body": return this.bodyTab(t, r, fill, pad);
      case "Auth": return this.authTab(t, r, pad);
      case "Docs": {
        const shown = this.docsMode ?? (r?.docs ? "preview" : "edit");
        const bar = ui.segmented("bruno-docs-mode", [{ id: "edit", label: "Edit" }, { id: "preview", label: "Preview" }], shown, (id, _e, cx) => { this.docsMode = id; cx.notify(); }, t);
        if (shown === "edit") return fill.child(h_flex().child(bar)).child(this.small("Markdown, kept with the request.", t)).child(this.codeBox(`docs:${this.selected}`, t));
        return pad.child(h_flex().child(bar)).child(r?.docs ? TextView.markdown(`bruno-docs-${this.selected}`, String(r.docs)).raw_html(false).selectable(true) : this.small("No docs for this request.", t));
      }
      case "Settings": return this.settingsTab(t, pad);
    }
    return pad;
  }

  bodyTab(t, r, fill, pad) {
    const body = r?.body ?? { mode: "none" }, mode = body.mode ?? "none";
    const modes = h_flex().flex_wrap().gap(4).children(BODY_MODES.map(([id, label]) => this.chip(`bruno-body-${id}`, label, id === mode, () => this.setBodyMode(id), t)));
    if (RAW_BODIES[mode]) return fill.child(modes).child(this.codeBox(`body.${mode}:${this.selected}`, t));
    if (mode === "formUrlEncoded") return pad.child(modes).child(this.table("form", t));
    if (mode === "graphql") return fill.child(modes)
      .child(this.small("Query", t, t.muted)).child(this.codeBox(`body.gql.q:${this.selected}`, t))
      .child(this.small("Variables", t, t.muted)).child(this.codeBox(`body.gql.v:${this.selected}`, t));
    if (mode === "multipartForm") return pad.child(modes).child(this.multipartTable(t));
    if (mode === "file") return pad.child(modes).child(this.fileBody(t, body.file ?? []));
    return pad.child(modes).child(this.small("No body.", t));
  }

  // A switch: on (accent) or off.
  switchBox(id, on, tip, onClick, t) {
    return div().id(id).size(16).flex_none().rounded(4).border_1().border_color(on ? t.accent : t.border).cursor_pointer()
      .when(on, (e) => e.bg(t.accent)).tooltip(tip).on_click((_e, cx) => { onClick(); cx.notify(); });
  }

  labelled(label, control, t) {
    return h_flex().gap(8).items_center().min_h(26).child(div().w(150).flex_none().text_size(12).text_color(t.muted).child(label)).child(div().flex_1().min_w(0).child(control));
  }

  revealToggle(id, t) {
    return ui.iconButton(id, this.revealed ? "eye-off" : "eye", this.revealed ? "Hide secret values" : "Show secret values", (_e, cx) => { this.revealed = !this.revealed; this.refreshForms(); cx.notify(); }, t);
  }

  // The request's auth, every mode Bruno has; inherited auth is the nearest
  // folder's, else the collection's, and Bruno applies it when sending.
  authTab(t, r, pad) {
    const auth = r?.auth ?? { mode: "none" }, mode = auth.mode ?? "none", own = auth[mode] ?? {};
    pad.child(h_flex().flex_wrap().gap(4).children(panel.AUTH_MODES.map(([id, label]) => this.chip(`bruno-auth-${id}`, label, id === mode, () => this.setAuthMode(id), t))));
    if (mode === "inherit") return pad.child(this.small("Inherited: the nearest folder's auth, else the collection's. Bruno applies it when the request is sent.", t));
    if (mode === "none") return pad.child(this.small("No auth.", t));
    const fields = panel.authFields(auth);
    if (!fields.length) return pad.child(this.small(`${mode} auth is kept as the file has it; this panel can't edit it.`, t));
    const set = (key, value) => this.setAuthField(key, value);
    pad.children(fields.map((f) => {
      if (f.choices) return this.labelled(f.label, h_flex().flex_wrap().gap(4).children(f.choices.map(([id, label]) => this.chip(`bruno-auth-${f.key}-${id}`, label, (own[f.key] ?? f.choices[0][0]) === id, () => set(f.key, id), t))), t);
      if (f.flag) return this.labelled(f.label, this.switchBox(`bruno-auth-${f.key}`, Boolean(own[f.key]), own[f.key] ? "On" : "Off", () => set(f.key, !own[f.key]), t), t);
      const input = this.inputs.get(`auth:${mode}:${f.key}`);
      return this.labelled(f.label, input ? this.field(input, t) : this.small("…", t), t);
    }));
    if (fields.some((f) => f.secret)) pad.child(h_flex().gap(6).items_center().child(this.revealToggle("bruno-auth-reveal", t)).child(this.small(this.revealed ? "Secret values shown." : "Secret values hidden.", t)));
    if (mode === "oauth2") pad.child(this.small("Getting a token from here comes in a later step of this panel.", t));
    return pad;
  }

  // Bruno's request settings; written with the request when it is saved.
  settingsTab(t, pad) {
    const type = this.item?.type;
    const s = this.draft()?.settings ?? this.item?.settings ?? {};
    if (type !== "http-request" && type !== "graphql-request") {
      const entries = Object.entries(s);
      return pad.child(this.small("As the request has them.", t)).children(entries.map(([k, v]) => h_flex().gap(8).text_size(12).child(div().w(200).flex_none().font_family(mono()).child(k)).child(div().text_color(t.muted).child(String(v)))));
    }
    const flag = (k, label, on) => this.labelled(label, this.switchBox(`bruno-set-${k}`, on, on ? "On" : "Off", () => this.editSettings((x) => { x[k] = !on; }), t), t);
    const number = (k, label) => { const input = this.inputs.get(`settings:${k}`); return this.labelled(label, input ? this.field(input, t).w(120) : this.small("…", t), t); };
    return pad
      .child(flag("encodeUrl", "Encode the URL", s.encodeUrl === true))
      .child(flag("followRedirects", "Follow redirects", s.followRedirects !== false))
      .child(number("maxRedirects", "Most redirects"))
      .child(flag("forwardAuthorizationHeader", "Keep Authorization on redirects", s.forwardAuthorizationHeader !== false))
      .child(number("timeout", "Timeout (ms)"))
      .child(this.small("A timeout of 0 uses Bruno's own.", t));
  }

  // A multipart form: text fields and file fields (files by their path in the collection).
  multipartTable(t) {
    const rows = this.rows("multipart");
    const put = (i, change) => this.putMultipart(i, change);
    const box = (key) => { const s = this.inputs.get(key); return s ? this.field(s, t) : div().h(26).px(6).flex().items_center().text_size(12).text_color(t.dim).child("…"); };
    return v_flex().gap(4)
      .child(this.small("Text fields and files; a file inside the collection is kept by its path there.", t, t.muted))
      .children(rows.map((row, i) => {
        const files = Array.isArray(row.value) ? row.value : row.value ? [String(row.value)] : [];
        return h_flex().gap(6).items_center()
          .child(this.switchBox(`multipart-on-${i}`, row.enabled !== false, row.enabled !== false ? "On: click to leave it out" : "Off: click to send it", () => put(i, (x) => ({ ...x, enabled: row.enabled === false })), t))
          .child(box(`multipart:${i}:name`).flex_1().max_w(row.type === "file" ? 110 : 180))
          .child(row.type === "file"
            ? h_flex().flex_1().min_w(0).gap(6).items_center()
              .child(div().id(`multipart-files-${i}`).flex_1().min_w(60).truncate().text_size(12).font_family(mono()).text_color(files.length ? t.foreground : t.dim).tooltip(files.join("\n") || "No file chosen").child(files.length ? files.map((f) => f.split("/").pop()).join(", ") : "No file chosen"))
              .child(ui.button(`multipart-pick-${i}`, "Choose…", (_e, cx) => this.act(cx, async () => { const picked = await this.pickBodyFiles(); if (picked.length) put(i, (x) => ({ ...x, value: picked })); }), t, { kind: "ghost" }))
            : box(`multipart:${i}:value`).flex_1())
          .child(this.chip(`multipart-type-${i}`, row.type === "file" ? "File" : "Text", false, () => put(i, (x) => ({ ...x, type: row.type === "file" ? "text" : "file", value: row.type === "file" ? "" : [] })), t))
          .child(ui.iconButton(`multipart-del-${i}`, "x", "Remove", (_e, cx) => { this.setRows("multipart", this.rows("multipart").filter((_r, k) => k !== i)); this.refreshForms("multipart"); cx.notify(); }, t));
      }))
      .child(h_flex().gap(4)
        .child(ui.button("multipart-add", [ui.icon("plus", 13), "Text field"], (_e, cx) => { this.addMultipart(); cx.notify(); }, t, { kind: "ghost" }))
        .child(ui.button("multipart-add-file", [ui.icon("plus", 13), "File"], (_e, cx) => this.act(cx, async () => { const picked = await this.pickBodyFiles(); if (picked.length) this.addMultipart(picked); }), t, { kind: "ghost" })));
  }

  // A file body: the files on the list, the chosen one sent.
  fileBody(t, list) {
    const put = (next) => this.putFileBody(next);
    return v_flex().gap(4)
      .child(this.small("The chosen file is the body; a file inside the collection is kept by its path there.", t, t.muted))
      .children(list.map((f, i) => {
        const input = this.inputs.get(`file:${i}:contentType`);
        return h_flex().gap(6).items_center()
          .child(div().id(`file-pick-${i}`).size(16).flex_none().rounded(8).border_1().border_color(f.selected ? t.accent : t.border).cursor_pointer().when(Boolean(f.selected), (e) => e.bg(t.accent)).tooltip(f.selected ? "Sent" : "Click to send this one")
            .on_click((_e, cx) => { put(list.map((x, k) => ({ ...x, selected: k === i }))); cx.notify(); }))
          .child(div().id(`file-path-${i}`).flex_1().min_w(0).truncate().text_size(12).font_family(mono()).tooltip(f.filePath ?? "").child(f.filePath ?? ""))
          .child(input ? this.field(input, t).w(180) : div())
          .child(ui.iconButton(`file-del-${i}`, "x", "Remove", (_e, cx) => { put(list.filter((_x, k) => k !== i)); cx.notify(); }, t));
      }))
      .child(h_flex().child(ui.button("file-add", [ui.icon("plus", 13), "Add file"], (_e, cx) => this.act(cx, async () => { const picked = await this.pickBodyFiles(); if (picked.length) this.addFileBody(picked); }), t, { kind: "ghost" })));
  }

  // ------------------------------------------------------------ the response

  responsePane(t) {
    const j = this.job && this.job.path === this.selected ? this.job : null;
    const head = ui.toolbar(t).gap(10).px(12).text_size(12);
    if (!j) return v_flex().flex_1().min_h(0).child(head.child(this.small("No response yet: Send (⌘Enter).", t)));
    const res = j.result ?? [...j.events].reverse().find((e) => e.kind === "response-received")?.response ?? null;
    const tests = j.events.filter((e) => e.kind === "tests").flatMap((e) => e.results), asserts = j.events.filter((e) => e.kind === "assertions").flatMap((e) => e.results);
    const logs = j.events.filter((e) => e.kind === "console");
    const passed = [...tests, ...asserts].filter((x) => x.status === "pass").length, all = tests.length + asserts.length;
    const tone = panel.statusTone(res?.status), colour = { ok: t.ansi2, redirect: t.ansi4, client: t.ansi3, server: t.ansi1, failed: t.ansi1 }[tone];
    if (!j.done) head.child(this.small(`Sending… ${(j.ms / 1000).toFixed(1)} s`, t, t.muted));
    else head.child(div().px(8).h(22).flex().items_center().rounded(5).font_semibold().bg(colour + "33").text_color(colour).child(res?.status && tone !== "failed" ? `${res.status} ${res.statusText ?? ""}`.trim() : "Failed"))
      .child(div().text_color(t.muted).child(`${res?.duration ?? j.ms} ms`))
      .when(res?.size !== undefined, (e) => e.child(div().text_color(t.muted).child(panel.sizeText(res.size))))
      .when(all > 0, (e) => e.child(div().text_color(passed === all ? t.ansi2 : t.ansi1).child(`${passed}/${all} passed`)));
    head.child(h_flex().id("bruno-resp-tabs").flex_1().min_w(0).overflow_x_scroll().child(div().flex_1())
      .child(ui.segmented("bruno-resp-tab", RESP_TABS.map((id) => ({ id, label: id === "Tests" && all ? `Tests ${all}` : id === "Console" && logs.length ? `Console ${logs.length}` : id })), this.respTab, (id, _e, cx) => { this.respTab = id; cx.notify(); }, t)));
    const box = v_flex().id(`bruno-resp-${this.respTab}`).size_full().overflow_y_scroll().p(12).gap(4).text_size(12);
    const failure = j.error || (res?.isError || tone === "failed" ? res?.error || res?.statusText : null);
    let body;
    switch (this.respTab) {
      case "Headers":
        body = box.font_family(mono()).children(Object.entries(res?.headers ?? {}).map(([n, v]) => h_flex().gap(8).child(div().w(220).flex_none().text_color(t.ansi4).truncate().child(n)).child(div().flex_1().min_w(0).child(Array.isArray(v) ? v.join(", ") : String(v)))));
        break;
      case "Timeline": {
        const sent = j.events.find((e) => e.kind === "request-sent")?.requestSent;
        body = box.font_family(mono())
          .when(Boolean(sent), (e) => e.child(div().font_semibold().child(`${String(sent.method ?? "").toUpperCase()} ${sent.url ?? ""}`))
            .children(Object.entries(sent.headers ?? {}).map(([n, v]) => div().text_color(t.muted).child(`${n}: ${!this.revealed && panel.looksSecret(n) ? "••••" : v}`))))
          .when(Boolean(res), (e) => e.child(div().pt(8).font_semibold().child(`${res.status ?? ""} ${res.statusText ?? ""} · ${res.duration ?? j.ms} ms`)))
          .child(this.small("The URL is the one before variables were filled in. Use the eye in Runtime variables to show hidden values.", t));
        break;
      }
      case "Tests":
        body = box.children([...tests.map((x) => ({ label: x.description, status: x.status, error: x.error })), ...asserts.map((x) => ({ label: `${x.lhsExpr} ${x.operator ?? ""} ${x.rhsOperand ?? ""}`.trim(), status: x.status, error: x.error }))]
          .map((x) => h_flex().gap(8).items_start().child(div().w(36).flex_none().font_semibold().text_color(x.status === "pass" ? t.ansi2 : t.ansi1).child(x.status === "pass" ? "pass" : "fail"))
            .child(v_flex().flex_1().min_w(0).child(div().child(x.label)).when(Boolean(x.error), (e) => e.child(div().text_color(t.ansi1).child(String(x.error)))))))
          .when(!all, (e) => e.child(this.small("No tests or assertions ran.", t)));
        break;
      case "Console":
        body = box.font_family(mono()).children(logs.map((l) => div().text_color(l.type === "error" ? t.ansi1 : l.type === "warn" ? t.ansi3 : t.foreground).child(l.args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "))))
          .children(j.events.filter((e) => e.error && e.kind !== "console").map((e) => div().text_color(t.ansi1).child(`${e.kind}: ${e.error}`)))
          .when(!logs.length, (e) => e.child(this.small("Nothing logged.", t)));
        break;
      default: {
        if (failure) { body = box.child(div().text_color(t.ansi1).child(String(failure))); break; }
        body = this.respShown === j.id && this.respView ? div().size_full().child(Editor.new(this.respView).size_full().text_size(12)) : box.child(this.small(j.done ? "" : "Waiting for the response…", t));
      }
    }
    return v_flex().id("bruno-response").flex_1().min_h(0).child(head).child(div().flex_1().min_h(0).child(body))
      .when(Boolean(res?.truncated), (e) => e.child(div().px(12).py(4).text_size(11).text_color(t.dim).child("The body is longer than 4 MB: only its start is shown.")));
  }
}

// ------------------------------------------------------------ the filesystem, through exec

// The top of the git checkout a folder is in (a worktree's own), or null.
async function gitTop(folder) {
  if (!folder) return null;
  const r = await exec("git", ["-C", folder, "rev-parse", "--show-toplevel"], { timeout: 5000 }).catch(() => null);
  return r?.code === 0 ? r.stdout.trim() || null : null;
}

// The first of the folders holding a bruno.json or opencollection.yml, or null.
async function collectionRoot(dirs) {
  const r = await exec("sh", ["-c", 'for d in "$@"; do if [ -e "$d/bruno.json" ] || [ -e "$d/opencollection.yml" ]; then printf "%s" "$d"; exit 0; fi; done; exit 1', "sh", ...dirs], { timeout: 5000 }).catch(() => null);
  return r?.code === 0 ? r.stdout : null;
}

// One folder of the browser: its folders, and the bruno.json /
// opencollection.yml files one level down, which make those collections.
async function listFolder(dir) {
  const skip = ["-name", "node_modules", "-prune", "-o"];
  const find = async (args, strict) => {
    const r = await exec("find", [dir, "-mindepth", "1", ...args], { timeout: 10000 });
    if (strict && r.code !== 0 && !r.stdout.trim()) throw new Error(r.stderr.trim().split("\n")[0] || `find exited with ${r.code}`);
    return r.stdout.split("\n").filter((p) => p.startsWith(dir + "/"));
  };
  const [folders, markers] = await Promise.all([
    find(["-maxdepth", "1", ...skip, "-type", "d", "-print"], true),
    find(["-maxdepth", "2", ...skip, "-type", "f", "(", "-name", "bruno.json", "-o", "-name", "opencollection.yml", ")", "-print"], false),
  ]);
  return panel.folderEntries(dir, { folders, markers: [...markers] });
}

function tildePath(path) {
  const h = home();
  return h && path.startsWith(h + "/") ? "~" + path.slice(h.length) : path;
}
