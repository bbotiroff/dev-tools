// A small API client for the Herdr desktop app. It reads OpenAPI and Swagger
// files and Bruno collections, lists their requests, fills one in, and sends
// it with curl. Nothing is found or loaded for you: you choose each project's
// collections in a browser of its folder, and the project lists what you
// chose (projects.js). Variables ({{name}}) per collection; tokens in the
// macOS keychain. A Bruno collection shows as its folder tree, and its
// variables are weighed as Bruno does (bruno.variables), with the
// collection's .env read when a request is sent. Its scripts are not run:
// Herdr's mods can't run code from text.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, InputState, Input, EditorState, Editor, TextView } from "gpui-base";
import { exec, home, focused, panes, spaces, theme, settings, appHome, readTextFile, writeTextFile, pickFiles, pickFolder, checking, props, nextCommand } from "herdr";
import * as api from "./openapi.js";
import * as bruno from "./bruno.js";
import * as projects from "./projects.js";
import { makeUI } from "./ui.js";
import { getSecret, setSecret, deleteSecret } from "./keychain.js";

const KEYCHAIN = "herdr-api-client";
const ui = makeUI("api-client");
const METHOD_COLOURS = { GET: "ansi4", POST: "ansi2", PUT: "ansi3", PATCH: "ansi5", DELETE: "ansi1", HEAD: "ansi6", OPTIONS: "ansi6", TRACE: "ansi6" };
const TABS = ["Params", "Headers", "Body", "Auth", "Docs"];

const store = {
  get(key, fallback) { try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not kept */ } },
};

// The variables you set for a Bruno collection, by its folder: kept for this
// Herdr session only, as Bruno keeps its runtime variables, and never written
// anywhere (they may hold tokens).
const runtimeVars = new Map();

const mono = () => settings().font_family ?? "JetBrains Mono";
const syntaxColours = (t) => ({ keyword: t.ansi5, string: t.ansi2, number: t.ansi3, boolean: t.ansi3, constant: t.ansi3, comment: t.dim, function: t.ansi4, type: t.ansi6, property: t.ansi4, punctuation: t.muted, operator: t.muted });

export default class ApiClient extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    // "panel": the side panel of the dev-tools layout; it follows the project
    // of the terminal that has the focus (follow). Opened as a pane, it stays
    // in the project it was opened in.
    this.panel = props()?.home === "panel";
    this.folder = null;       // the project: a git checkout or a space's folder
    this.showList = false;    // narrow: the list of specs and operations instead of the request
    this.chosen = [];         // what you chose for the project: [{ path, kind: "openapi" | "bruno" }]
    this.tree = null;         // the browser of the project folder: { root, expanded, listings } (projects.treeRows)
    this.browsing = false;    // the browser shown, above the request
    this.specPath = null;     // the collection shown: a spec file, or a Bruno collection's folder
    this.spec = null;         // openapi.js's model, or bruno.js's (kind "bruno")
    this.environment = null;  // the Bruno environment in use, by name
    this.openFolders = new Set(); // a Bruno collection's folders shown open, by their path in it
    this.dotenv = null;       // a Bruno collection's .env, read when needed and only kept here: { NAME: value }, or null
    this.op = null;           // the operation shown, or null for a request of your own
    this.tab = "Params";
    this.respTab = "Body";
    this.filter = InputState.new({ placeholder: "Filter operations" });
    this.filter.on("change", (_e, cx) => cx.notify());
    this.url = InputState.new({ placeholder: "https://… ({{variables}} work)" });
    this.url.on("submit", (_e, cx) => this.act(cx, (cx) => this.send(cx)));
    this.method = "GET";
    this.body = EditorState.new({ language: "json", value: "", font_family: mono(), line_numbers: true, syntax: syntaxColours(theme()) });
    this.response = null;
    this.respView = EditorState.new({ language: "json", value: "", readonly: true, font_family: mono(), syntax: syntaxColours(theme()) });
    this.params = [];         // [{ param, input }]
    this.headers = [];        // [{ name: InputState, value: InputState }]
    this.vars = [];           // [{ name: InputState, value: InputState }]
    this.authInput = InputState.new({ placeholder: "token, user:password or key" });
    this.authInput.set_masked(true);
    this.authScheme = null;
    this.busy = false;
    this.flash = "";
    this.showVars = false;
    if (checking()) return;
    // Where dev-tools' brunoc.py is, for Open in Bruno (written by herdr/gui/install.sh).
    this.brunoc = null;
    cx.spawn(async () => {
      const text = await readTextFile(`${appHome()}/mods/api-client/config.json`).catch(() => null);
      try { this.brunoc = JSON.parse(text ?? "null")?.brunoc ?? null; } catch { this.brunoc = null; }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") this.handle.focus();
        else if (this.testing) {
          try { await this.testCommand(command, cx); } catch (e) { this.flash = String(e?.message ?? e); }
        }
        cx.notify();
      }
    });
    // Test commands (api-client.send, .op:<key>, .auth:<value>, .tab:<name>) only
    // when the app's data folder holds api-client/test-commands.
    cx.spawn(async () => { this.testing = (await readTextFile(`${appHome()}/data/api-client/test-commands`).catch(() => null)) !== null; });
    // The lists of earlier versions were shared by every project.
    for (const key of ["last", "opened"]) { try { localStorage.removeItem(key); } catch { /* none */ } }
    if (!this.panel) cx.spawn(async (cx) => {
      const start = props()?.folder || focused()?.cwd || spaces().find((s) => s.active)?.folder || null;
      await this.enterProject(projects.projectOf(await gitTop(start), null, start), cx);
      cx.notify();
    });
  }

  // ------------------------------------------------------------ projects

  // The panel's project: the focused terminal's checkout, else the active
  // space's folder. Checked on each frame, changed between requests only.
  follow(cx) {
    const f = focused(), pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    const cwd = pane?.cwd || f?.cwd || null, space = spaces().find((s) => s.active)?.folder || null;
    const key = `${cwd}\n${space}`;
    if (key === this.followed || this.switching || this.busy) return;
    this.followed = key;
    this.switching = true;
    this.act(cx, async (cx) => {
      try {
        await cx.sleep(1); // not from inside the drawing: entering a project notifies the view
        const folder = projects.projectOf(await gitTop(cwd), space, cwd);
        if (folder !== this.folder) await this.enterProject(folder, cx);
      } finally { this.switching = false; }
    });
  }

  // A project starts empty: no collection, no response, its own request of
  // your own, and the browser of its folder. Nothing is found or loaded for
  // you: the list holds only what you chose for this project.
  async enterProject(folder, cx) {
    this.saveDraft();
    this.folder = folder;
    this.spec = null; this.specPath = null; this.op = null; this.authScheme = null; this.environment = null; this.openFolders = new Set(); this.dotenv = null;
    this.response = null; this.flash = ""; this.info = "";
    this.chosen = folder ? projects.chosenOf(store.get(`project:${folder}`, {})) : [];
    this.tree = null; this.browsing = false;
    this.authInput.set_value(""); this.filter.set_value("");
    this.loadVars();
    this.newRequest();
    cx.notify();
    if (folder) await this.showBrowser(cx);
  }

  // What you chose for the project, most recent first: kept as { chosen }.
  choose(item) { this.keepChosen(projects.withChosen(this.chosen, item)); }
  unchoose(path) { this.keepChosen(this.chosen.filter((c) => c.path !== path)); }
  keepChosen(list) {
    this.chosen = list;
    if (this.folder) store.set(`project:${this.folder}`, { chosen: list });
  }

  // Back to no collection, and the browser.
  closeSpec(cx) {
    this.saveDraft();
    this.spec = null; this.specPath = null; this.op = null; this.authScheme = null; this.environment = null; this.openFolders = new Set(); this.dotenv = null;
    this.authInput.set_value("");
    this.loadVars();
    this.newRequest();
    this.note("");
    this.act(cx, (cx) => this.showBrowser(cx));
  }

  narrow() { return (this.size?.width ?? 1000) < 640; }

  note(text) { this.flash = text; this.info = text; }

  act(cx, work) {
    cx.spawn(async (cx) => {
      try { await work(cx); } catch (e) { this.flash = String(e?.message ?? e); }
      cx.notify();
    });
  }

  // ------------------------------------------------------------ specs

  // The browser of the project folder: its folders and .json/.yaml/.yml files,
  // a folder at a time, opened on click. Only names are listed; no file is
  // read until you choose it.
  async showBrowser(cx) {
    if (!this.folder) return;
    this.browsing = true;
    if (!this.tree) this.tree = { root: this.folder, expanded: new Set(), listings: new Map() };
    cx.notify();
    await this.list(this.tree, this.tree.root, cx);
  }

  rows() { return this.tree ? projects.treeRows(this.tree.root, this.tree.expanded, this.tree.listings) : []; }

  // Lists a folder again each time it opens; what was listed stays shown meanwhile.
  async list(tree, dir, cx) {
    if (!tree.listings.get(dir) || tree.listings.get(dir).error) tree.listings.set(dir, null);
    let listing;
    try { listing = await listFolder(dir); } catch (e) { listing = { error: String(e?.message ?? e) }; }
    if (this.tree !== tree) return; // another project meanwhile
    tree.listings.set(dir, listing);
    cx.notify();
  }

  // A click in the browser: a folder opens or closes; a file or a Bruno
  // collection is chosen.
  async clickRow(row, cx) {
    if (!row) return;
    if (row.type === "folder") {
      const tree = this.tree;
      if (tree.expanded.delete(row.path)) return;
      tree.expanded.add(row.path);
      cx.notify();
      await this.list(tree, row.path, cx);
    } else if (row.type === "collection") await this.useItem({ path: row.path, kind: "bruno" }, cx);
    else if (row.type === "file") await this.useItem({ path: row.path, kind: "openapi" }, cx);
  }

  // Opens what you chose (in the browser, the list, or with Open a file… or
  // Open a Bruno folder…). Only one that loads goes in the project's list.
  async useItem(item, cx) {
    if (!(await this.openItem(item, cx))) return;
    this.choose(item);
    this.browsing = false;
  }

  // Loads a spec or a Bruno collection; false if it could not.
  async openItem(item, cx) {
    return item.kind === "bruno" ? this.openCollection(item.path, cx) : this.openSpec(item.path, cx);
  }

  // A Bruno collection: its request, folder and environment files read as
  // text (never the files a request points to), then shown as its folder
  // tree. Its .env is read apart, when variables need it (loadDotenv).
  async openCollection(root, cx) {
    const folder = this.folder;
    let collection;
    try {
      const top = await readTextFile(`${root}/opencollection.yml`);
      const format = top !== null ? "yml" : "bru";
      const topText = top ?? await readTextFile(`${root}/bruno.json`);
      if (topText === null) throw new Error("no bruno.json or opencollection.yml");
      const list = await exec("find", [root, "-maxdepth", "8", "(", "-name", "node_modules", "-o", "-name", ".git", ")", "-prune", "-o", "-type", "f", "(", "-name", "*.bru", "-o", "-name", "*.yml", "-o", "-name", "*.yaml", "-o", "-name", "bruno.json", ")", "-size", "-1000k", "-print"], { timeout: 20000 });
      const rels = list.stdout.split("\n").filter((p) => p.startsWith(root + "/")).map((p) => p.slice(root.length + 1));
      const wanted = bruno.collectionFiles(format, rels, bruno.collectionIgnore(format, topText)).slice(0, 3000);
      const files = [];
      for (let i = 0; i < wanted.length; i += 24) {
        const texts = await Promise.all(wanted.slice(i, i + 24).map((rel) => readTextFile(`${root}/${rel}`).catch(() => null)));
        texts.forEach((text, k) => { if (text !== null) files.push({ rel: wanted[i + k], text }); });
      }
      collection = bruno.readCollection(files);
    } catch (e) {
      this.flash = `Could not read the Bruno collection in ${root}: ${e?.message ?? e}`;
      return false;
    }
    if (this.folder !== folder) return false; // the panel moved to another project meanwhile
    this.saveDraft();
    this.spec = collection;
    this.specPath = root;
    this.openFolders = new Set();
    this.loadVars();
    await this.loadDotenv();
    if (this.folder !== folder || this.specPath !== root) return false;
    this.newRequest();
    const skipped = collection.skipped.length ? ` · ${collection.skipped.length} file${collection.skipped.length === 1 ? "" : "s"} left out (${collection.skipped.slice(0, 2).map((s) => s.rel).join(", ")}${collection.skipped.length > 2 ? ", …" : ""})` : "";
    this.note(`${collection.title} · ${collection.version} · ${collection.operations.length} requests${skipped}`);
    return true;
  }

  // The Bruno collection shown, in a Bruno of its own that lists only it, so
  // its scripts run (brunoc.py open). Quitting that Bruno deletes its data.
  async openInBruno() {
    if (this.spec?.kind !== "bruno" || !this.specPath) return;
    if (!this.brunoc) { this.flash = "Run herdr/gui/install.sh of dev-tools once: it tells the API client where brunoc.py is."; return; }
    const r = await exec("/usr/bin/python3", ["-I", this.brunoc, "open", "collection", this.specPath], { timeout: 15000 }).catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
    if (r.code === 0) this.note(r.stdout.trim());
    else this.flash = r.stderr.trim().split("\n").pop() || `brunoc.py exited with ${r.code}`;
  }

  async openSpec(path, cx, opKey = null) {
    const folder = this.folder;
    let text, spec;
    try {
      if (/^https?:\/\//.test(path)) {
        const r = await exec("curl", ["-q", "-sSfL", "--proto", "=http,https", "--max-time", "30", "--max-filesize", "20000000", "--", path], { timeout: 40000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || `curl exited with ${r.code}`);
        text = r.stdout;
      } else {
        const r = await exec("cat", ["--", path], { timeout: 20000 });
        if (r.code !== 0) throw new Error(r.stderr.trim());
        text = r.stdout;
      }
      spec = api.readSpec(text);
    } catch (e) {
      this.flash = `Could not read ${path}: ${e?.message ?? e}`;
      return false;
    }
    if (this.folder !== folder) return false; // the panel moved to another project meanwhile
    this.saveDraft();
    this.spec = spec;
    this.specPath = path;
    this.environment = null;
    this.loadVars();
    const op = this.spec.operations.find((o) => o.key === opKey) ?? null;
    if (op) this.selectOp(op.key, cx); else this.newRequest();
    this.note(`${this.spec.title} ${this.spec.apiVersion} · ${this.spec.version} · ${this.spec.operations.length} operations`);
    return true;
  }

  // Outside the project: the system's pickers (they can't start in a folder).
  async pickSpec(cx) {
    const files = await pickFiles({ prompt: "Open an OpenAPI or Swagger file", multiple: false });
    if (files?.length) await this.useItem({ path: files[0], kind: "openapi" }, cx);
  }

  async chooseFolder(cx) {
    const folder = await pickFolder({ prompt: "Use this Bruno collection" });
    if (folder) await this.useItem({ path: folder, kind: "bruno" }, cx);
  }

  // ------------------------------------------------------------ variables

  envKey() { return `env:${projects.collectionId(this.specPath, this.folder)}`; }

  loadVars() {
    for (const v of this.vars) { v.name.release(); v.value.release(); }
    const saved = store.get(this.envKey(), null);
    let rows;
    if (this.spec?.kind === "bruno") {
      // Yours, from earlier in this session; the environment you chose last,
      // else the one the collection names. Only that name is kept (an older
      // build also kept the variables, values included: not any more).
      rows = runtimeVars.get(this.specPath) ?? [];
      const names = this.spec.environments.map((e) => e.name);
      this.environment = names.includes(saved?.environment) ? saved.environment : names.includes(this.spec.defaultEnvironment) ? this.spec.defaultEnvironment : null;
      if (saved?.vars) store.set(this.envKey(), { environment: saved.environment });
    } else {
      const base = this.spec?.servers[0]?.url ?? "http://localhost";
      rows = saved?.vars ?? [["baseUrl", base]];
      if (!rows.some(([n]) => n === "baseUrl")) rows.unshift(["baseUrl", base]);
    }
    this.vars = rows.map(([n, v]) => this.varRow(n, v));
  }

  // The environment to use for a Bruno collection; what it leaves unset
  // (a secret, a name the .env doesn't have) is said.
  async useEnvironment(env) {
    this.environment = env.name;
    this.saveVars();
    await this.loadDotenv();
    const v = this.brunoVars();
    const secrets = env.secrets.filter((s) => v.values[s] === undefined || v.values[s] === "");
    const missing = [...v.missingEnv.map((n) => `${n} (not in .env)`), ...secrets.map((s) => `${s} (a secret: set it under Variables)`)];
    if (missing.length) this.showVars = true;
    this.note(`Environment ${env.name}: ${env.vars.length} variable${env.vars.length === 1 ? "" : "s"}${missing.length ? `. Unset: ${missing.join(", ")}.` : "."}`);
  }

  environmentOf() { return this.spec?.environments?.find((e) => e.name === this.environment) ?? null; }

  // A Bruno collection's .env ({{process.env.NAME}}): read again each time
  // it is needed, kept only in memory, never shown.
  async loadDotenv() {
    const root = this.specPath;
    if (this.spec?.kind !== "bruno" || !root) { this.dotenv = null; return; }
    const text = await readTextFile(`${root}/.env`).catch(() => null);
    if (this.specPath === root) this.dotenv = text === null ? null : bruno.parseDotenv(text);
  }

  // A Bruno request's variables, as Bruno weighs them (bruno.variables).
  brunoVars() {
    return bruno.variables({
      collection: this.spec?.vars ?? [], environment: this.environmentOf(),
      folders: this.op?.bruno?.layers?.folders ?? [], request: this.op?.bruno?.layers?.request ?? [],
      yours: this.vars.map((v) => [v.name.value(), v.value.value()]), dotenv: this.dotenv,
    });
  }

  // The values {{name}} takes in a request: a Bruno collection's from its
  // layers; otherwise the list, each filled in with the others.
  requestVars() {
    if (this.spec?.kind === "bruno") return this.brunoVars().values;
    return api.resolveVars(this.varValues());
  }

  varRow(name, value) {
    const row = { name: InputState.new({ value: name, placeholder: "name" }), value: InputState.new({ value, placeholder: "value" }) };
    for (const input of [row.name, row.value]) input.on("change", () => this.saveVars());
    return row;
  }

  // A Bruno collection's: the environment's name kept, yours for this
  // session only. A spec's list is kept in the app's data folder.
  saveVars() {
    const rows = this.vars.map((v) => [v.name.value(), v.value.value()]);
    if (this.spec?.kind === "bruno") {
      runtimeVars.set(this.specPath, rows);
      store.set(this.envKey(), { environment: this.environment ?? undefined });
      return;
    }
    store.set(this.envKey(), { vars: rows.filter(([n]) => n.trim()) });
  }

  // Yours: a Bruno variable to set, under all the others' name.
  setYours(name, value) {
    const row = this.vars.find((v) => v.name.value().trim() === name);
    if (row) row.value.set_value(value); else this.vars.push(this.varRow(name, value));
    this.saveVars();
  }

  varValues() { return Object.fromEntries(this.vars.map((v) => [v.name.value().trim(), v.value.value()]).filter(([n]) => n)); }

  setServer(url) {
    const base = this.vars.find((v) => v.name.value() === "baseUrl");
    if (base) base.value.set_value(url); else this.vars.unshift(this.varRow("baseUrl", url));
    this.saveVars();
  }

  // ------------------------------------------------------------ the request

  draftKey() { return `draft:${projects.collectionId(this.specPath, this.folder)}:${this.op?.key ?? "custom"}`; }

  clearRequest() {
    for (const p of this.params) p.input.release();
    for (const h of this.headers) { h.name.release(); h.value.release(); }
    this.params = []; this.headers = [];
  }

  newRequest() {
    this.showList = false;
    this.saveDraft();
    this.clearRequest();
    this.op = null;
    const draft = store.get(this.draftKey(), null);
    this.method = draft?.method ?? "GET";
    this.url.set_value(draft?.url ?? "{{baseUrl}}/");
    this.headers = (draft?.headers ?? [["Accept", "application/json"]]).map(([n, v]) => this.headerRow(n, v));
    this.body.set_value(draft?.body ?? "");
    this.tab = "Params";
    this.draftOpen = true;
  }

  headerRow(name, value) {
    return { name: InputState.new({ value: name, placeholder: "Header" }), value: InputState.new({ value, placeholder: "value" }) };
  }

  selectOp(key, cx) {
    const op = this.spec?.operations.find((o) => o.key === key);
    if (!op) return;
    this.showList = false;
    this.saveDraft();
    this.clearRequest();
    this.op = op;
    // A Bruno request's folders open, so it shows in the tree.
    if (op.bruno) { const parts = key.split("/").slice(0, -1); parts.forEach((_, i) => this.openFolders.add(parts.slice(0, i + 1).join("/"))); }
    const draft = store.get(this.draftKey(), null);
    this.method = op.method;
    if (op.bruno) { this.selectBrunoRequest(op, draft, cx); return; }
    this.params = op.parameters.map((p) => ({ param: p, input: InputState.new({ placeholder: p.required ? "required" : "optional", value: draft?.values?.[`${p.in}:${p.name}`] ?? (p.example !== undefined && p.example !== null ? String(p.example) : "") }) }));
    for (const p of this.params) p.input.on("change", (_e, cx) => cx.notify());
    this.headers = (draft?.headers ?? [["Accept", "application/json"]]).map(([n, v]) => this.headerRow(n, v));
    this.body.set_value(draft?.body ?? op.body?.text ?? "");
    this.contentType = op.body?.contentType ?? "";
    this.tab = op.parameters.length ? "Params" : op.body ? "Body" : "Docs";
    this.authScheme = op.security.map((n) => this.spec.schemes[n]).find(Boolean) ?? null;
    this.authInput.set_value("");
    if (this.authScheme) cx?.spawn?.(async (cx) => { this.authInput.set_value((await getSecret(KEYCHAIN, this.authAccount())) ?? ""); cx.notify(); });
    this.draftOpen = true;
  }

  // A Bruno request as saved in the collection: its URL to edit, its path
  // parameters, headers, body, and the auth it uses. Your edits are kept as
  // a draft; the collection's files are never written.
  selectBrunoRequest(op, draft, cx) {
    const b = op.bruno;
    this.url.set_value(draft?.url ?? b.url);
    this.params = op.parameters.map((p) => ({ param: p, input: InputState.new({ placeholder: "required", value: draft?.values?.[`path:${p.name}`] ?? p.example ?? "" }) }));
    for (const p of this.params) p.input.on("change", (_e, cx) => cx.notify());
    this.headers = (draft?.headers ?? b.headers).map(([n, v]) => this.headerRow(n, v));
    this.body.set_value(draft?.body ?? op.body?.text ?? "");
    this.contentType = op.body?.contentType ?? "";
    this.tab = op.parameters.length ? "Params" : op.body ? "Body" : b.notes.length || op.description ? "Docs" : "Headers";
    // The token in the file to start with. One you type instead is kept in
    // your keychain for this request, and used next time.
    this.authScheme = b.auth?.scheme ?? null;
    this.authInput.set_value(b.auth?.value ?? "");
    this.authSaved = false;
    if (this.authScheme) cx?.spawn?.(async (cx) => {
      const saved = await getSecret(KEYCHAIN, this.authAccount());
      if (saved !== null && this.op === op) { this.authInput.set_value(saved); this.authSaved = true; cx.notify(); }
    });
    this.draftOpen = true;
  }

  authAccount() { return this.op?.bruno ? `${this.specPath}#${this.op.key}` : `${this.specPath}#${this.authScheme?.name ?? ""}`; }

  saveDraft() {
    if (!this.draftOpen) return; // nothing was loaded yet to save
    this.draftOpen = false;
    const draft = {
      method: this.method, url: !this.op || this.op.bruno ? this.url.value() : undefined,
      values: Object.fromEntries(this.params.map((p) => [`${p.param.in}:${p.param.name}`, p.input.value()])),
      headers: this.headers.map((h) => [h.name.value(), h.value.value()]),
      body: this.body.value(),
    };
    // A Bruno request you only looked at keeps no draft, so what changes in
    // its file (in Bruno, or by git) shows the next time.
    if (this.op?.bruno && bruno.sameAsCollection(this.op, draft)) { try { localStorage.removeItem(this.draftKey()); } catch { /* none */ } return; }
    store.set(this.draftKey(), draft);
  }

  request() {
    const vars = this.requestVars();
    const headers = this.headers.map((h) => [h.name.value(), h.value.value()]);
    if (this.op?.bruno) {
      // The URL as written, path parameters filled in, then the variables;
      // the query is part of it. Not trimmed: a trailing / can matter.
      const values = Object.fromEntries(this.params.map((p) => [p.param.name, api.substitute(p.input.value(), vars)]));
      const path = api.substitute(bruno.fillPathParams(this.url.value(), values), vars);
      const scheme = this.authScheme ? { ...this.authScheme, param: api.substitute(this.authScheme.param, vars) } : null;
      return api.buildRequest({
        op: { method: this.method, path, parameters: [], body: this.op.body }, base: "", vars, headers,
        body: ["GET", "HEAD"].includes(this.method) ? "" : this.body.value(), contentType: this.contentType,
        auth: scheme ? { scheme, value: this.authInput.value() } : null,
      });
    }
    if (!this.op) {
      const op = { method: this.method, path: "", parameters: [], body: null };
      const req = api.buildRequest({ op, base: this.url.value(), headers, body: ["GET", "HEAD"].includes(this.method) ? "" : this.body.value(), vars });
      return req;
    }
    return api.buildRequest({
      op: this.op, base: vars.baseUrl ?? this.spec.servers[0].url, vars, headers,
      values: Object.fromEntries(this.params.map((p) => [`${p.param.in}:${p.param.name}`, p.input.value()])),
      body: this.op.body ? this.body.value() : "", contentType: this.contentType,
      auth: this.authScheme ? { scheme: this.authScheme, value: this.authInput.value() } : null,
    });
  }

  async send(cx) {
    if (this.busy) return;
    const missing = this.params.filter((p) => p.param.required && !p.input.value().trim()).map((p) => p.param.name);
    if (missing.length) { this.flash = `Fill in ${missing.join(", ")} first.`; this.tab = "Params"; return; }
    const unsupported = this.op?.bruno?.unsupportedAuth;
    if (unsupported && !this.headers.some((h) => h.name.value().trim().toLowerCase() === "authorization")) {
      this.flash = `This request uses Bruno's ${unsupported} auth, which this client does not do. Add an Authorization header under Headers to send it.`;
      this.tab = "Headers";
      return;
    }
    if (this.spec?.kind === "bruno") await this.loadDotenv(); // as it is now
    let req;
    try { req = this.request(); } catch (e) { this.flash = String(e?.message ?? e); return; }
    const dynamic = api.dynamicVars([req.url, ...req.headers.map(([n, v]) => n + v), req.body, req.user]);
    if (dynamic.length) { this.flash = `This client does not fill in Bruno's dynamic variables ({{${dynamic.join("}}, {{")}}}): put a value in their place.`; return; }
    const unknown = api.missingVars([req.url, ...req.headers.map(([n, v]) => n + v), req.body, req.user], this.requestVars());
    if (unknown.length) {
      const fromEnv = unknown.filter((n) => n.startsWith("process.env.")).map((n) => n.slice(12));
      const other = unknown.filter((n) => !n.startsWith("process.env."));
      this.flash = [
        fromEnv.length ? `${fromEnv.join(", ")} ${fromEnv.length === 1 ? "is" : "are"} not in ${this.dotenv ? "" : "a "}.env in ${tildePath(this.specPath)} (Bruno reads it as process.env).` : "",
        other.length ? `No value for {{${other.join("}}, {{")}}}: set it under Variables.` : "",
      ].filter(Boolean).join(" ");
      this.showVars = true;
      return;
    }
    let config;
    try { config = api.curlConfig(req, { timeout: 60, insecure: Boolean(store.get("insecure", false)), follow: Boolean(store.get("follow", true)) }); } catch (e) { this.flash = String(e?.message ?? e); return; }
    this.saveDraft();
    if (this.authScheme && this.op?.bruno) {
      // Kept only when it is not the collection's own value; back to that one when it is again.
      const own = this.authInput.value() !== (this.op.bruno.auth?.value ?? "");
      if (own) { await setSecret(KEYCHAIN, this.authAccount(), this.authInput.value()).catch((e) => { this.flash = String(e.message); }); this.authSaved = true; }
      else if (this.authSaved) { await deleteSecret(KEYCHAIN, this.authAccount()).catch(() => {}); this.authSaved = false; }
    } else if (this.authScheme) await setSecret(KEYCHAIN, this.authAccount(), this.authInput.value()).catch((e) => { this.flash = String(e.message); });
    // The config holds the URL, headers and body, tokens included; it is
    // written under the app's own folder and removed as soon as curl is done.
    const file = `${appHome()}/data/api-client/run/request-${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}.curl`;
    this.busy = true; this.flash = ""; cx.notify();
    const started = Date.now();
    try {
      await writeTextFile(file, config, null);
      const r = await exec("curl", ["-q", "-K", file], { timeout: 70000 });
      this.response = { ...api.parseCurl(r.stdout, r.stderr), method: req.method, sentUrl: req.url, at: started };
      const view = api.prettyBody(this.response.body.slice(0, 4 << 20), this.response.contentType);
      this.respView.release();
      this.respView = EditorState.new({ language: view.language, value: view.text, readonly: true, font_family: mono(), syntax: syntaxColours(theme()) });
      this.respTab = this.response.ok ? "Body" : this.respTab;
      const history = store.get(this.historyKey(), []);
      history.unshift({ op: this.op?.key ?? null, method: req.method, url: bruno.hideValues(redact(req.url), [...Object.values(this.dotenv ?? {}), ...(this.spec?.kind === "bruno" ? this.vars.map((v) => v.value.value()) : [])]), status: this.response.status, ms: this.response.timeMs, at: started });
      store.set(this.historyKey(), history.slice(0, 30));
    } catch (e) {
      this.response = { ok: false, status: 0, error: String(e?.message ?? e), headers: [], body: "", timeMs: Date.now() - started, size: 0 };
    } finally {
      await exec("rm", ["-f", "--", file]).catch(() => {});
      this.busy = false;
    }
  }

  historyKey() { return `history:${projects.collectionId(this.specPath, this.folder)}`; }

  async testCommand(command, cx) {
    if (command === "send") await this.send(cx);
    else if (command.startsWith("op:")) this.selectOp(decodeURIComponent(command.slice(3)), cx);
    else if (command.startsWith("auth:")) this.authInput.set_value(decodeURIComponent(command.slice(5)));
    else if (command.startsWith("tab:")) this.tab = command.slice(4);
    else if (command.startsWith("rtab:")) this.respTab = command.slice(5);
    else if (command === "custom") this.newRequest();
    else if (command.startsWith("url:")) this.url.set_value(decodeURIComponent(command.slice(4)));
    else if (command === "choose") await this.showBrowser(cx);
    else if (command === "hide") this.browsing = false;
    else if (command.startsWith("row:")) await this.clickRow(this.rows()[Number(command.slice(4))], cx);
    else if (command.startsWith("chosen:")) { const c = this.chosen[Number(command.slice(7))]; if (c) await this.useItem(c, cx); }
    else if (command.startsWith("unchoose:")) { const c = this.chosen[Number(command.slice(9))]; if (c) this.unchoose(c.path); }
    // As Open a file… and Open a Bruno folder…, whose dialogs can't be driven.
    else if (command.startsWith("file:")) await this.useItem({ path: decodeURIComponent(command.slice(5)), kind: "openapi" }, cx);
    else if (command.startsWith("folder:")) await this.useItem({ path: decodeURIComponent(command.slice(7)), kind: "bruno" }, cx);
    else if (command.startsWith("env:")) { const env = this.spec?.environments?.find((e) => e.name === decodeURIComponent(command.slice(4))); if (env) await this.useEnvironment(env); }
    else if (command.startsWith("var:")) {
      const [name, ...rest] = decodeURIComponent(command.slice(4)).split("=");
      this.setYours(name, rest.join("="));
    }
    // A Bruno collection's tree: the nth row clicked; the nth variable row clicked.
    else if (command.startsWith("tree:")) { const row = this.treeRows()[Number(command.slice(5))]; if (row) this.clickTree(row, cx); }
    else if (command.startsWith("vrow:")) { const row = this.brunoVars().rows.filter((r) => r.source !== "yours")[Number(command.slice(5))]; if (row) this.setYoursFrom(row); }
    else if (command === "vars") this.showVars = !this.showVars;
    else if (command.startsWith("filter:")) this.filter.set_value(decodeURIComponent(command.slice(7)));
    else if (command === "bruno") await this.openInBruno();
    else if (command === "close") this.closeSpec(cx);
  }

  // ------------------------------------------------------------ drawing

  render(cx) {
    const t = theme();
    if (this.panel) this.follow(cx);
    const narrow = this.narrow();
    return ui.frame(t, this.panel).id("api-root")
      .track_focus(this.handle)
      .on_size_change((size, cx) => {
        const zoom = Number(settings().zoom) || 1;
        const next = { width: size.width / zoom, height: size.height / zoom };
        if (Math.abs(next.height - (this.size?.height ?? 0)) >= 1 || Math.abs(next.width - (this.size?.width ?? 0)) >= 1) { this.size = next; cx.notify(); }
      })
      .on_key_down((e, cx) => {
        if (e.keystroke === "cmd-enter" || e.keystroke === "ctrl-enter") { cx.stop_propagation(); this.act(cx, (cx) => this.send(cx)); }
      })
      .child(this.header(t, narrow))
      .child(h_flex().flex_1().min_h(0)
        .when(!narrow || this.showList, (e) => e.child(this.sidebar(t, narrow)))
        .when(!narrow || !this.showList, (e) => e.child(v_flex().flex_1().min_w(0).h_full().children(this.chooser(t)).child(this.requestPane(t, narrow)).child(this.responsePane(t)))));
  }

  // The one header: the project and collection; Choose…; Send.
  header(t, narrow) {
    const context = [this.folder?.split("/").pop(), this.spec?.title].filter(Boolean).join(" · ");
    return ui.header(t, {
      title: "API",
      context,
      busy: this.busy ? "Sending…" : "",
      view: [
        narrow && ui.iconButton("to-list", "list", this.showList ? "Show the request" : "Show the requests", (_e, cx) => { this.showList = !this.showList; cx.notify(); }, t, { on: this.showList }),
        Boolean(this.folder) && ui.iconButton("choose", "folder", "Choose a collection in the project", (_e, cx) => this.act(cx, (cx) => { this.showList = false; return this.showBrowser(cx); }), t, { on: this.browsing }),
      ],
      primary: ui.button("send", "Send", (_e, cx) => this.act(cx, (cx) => this.send(cx)), t, { kind: "primary", enabled: !this.busy, tip: "Send (⌘Enter)" }),
    });
  }

  // The browser of the project folder, above the request: while nothing is
  // loaded, or after Choose…. A folder opens on click; a file or a folder
  // marked Bruno is chosen and loaded.
  chooser(t) {
    if (!this.browsing || !this.folder) return [];
    const small = (text) => div().text_size(11).text_color(t.dim).child(text);
    return [v_flex().id("chooser").flex_none().px(12).py(8).gap(6).border_b(1).border_color(t.border).bg(t.raised)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(12).font_semibold().child(`Choose a collection in ${this.folder.split("/").pop()}`))
        .child(this.button("chooser-hide", this.spec ? "Cancel" : "Not now", () => { this.browsing = false; }, t, true, "ghost")))
      .child(small("An OpenAPI or Swagger file (.json, .yaml), or a folder marked Bruno."))
      .child(v_flex().id("tree").max_h(260).overflow_y_scroll().children(this.rows().map((row, i) => this.treeRow(row, i, t))))
      .child(h_flex().gap(10).items_center()
        .child(small("Not in the project?"))
        .child(this.link("chooser-file", "Open a file…", (cx) => this.pickSpec(cx), t))
        .child(this.link("chooser-folder", "Open a Bruno folder…", (cx) => this.chooseFolder(cx), t)))];
  }

  treeRow(row, i, t) {
    const base = h_flex().id(`tree-${i}`).flex_none().pl(6 + row.depth * 14).pr(6).h(22).gap(6).items_center().rounded(5).text_size(12);
    if (row.type === "loading") return base.text_color(t.dim).child("Loading…");
    if (row.type === "error") return base.text_color(t.blocked).child(div().min_w(0).truncate().child(`Can't open: ${row.text}`));
    if (row.type === "empty") return base.text_color(t.dim).child("No folders or .json/.yaml files here.");
    if (row.type === "more") return base.text_color(t.dim).child(`${row.count} more not shown.`);
    const folder = row.type === "folder";
    const name = folder ? `${row.name}/` : row.path === this.tree?.root ? `${row.name} (this whole folder)` : row.name;
    return base.cursor_pointer().when(row.path === this.specPath, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.act(cx, (cx) => this.clickRow(row, cx)))
      .child(div().flex_none().w(10).text_color(t.dim).child(folder ? (row.open ? "▾" : "▸") : ""))
      .child(div().flex_1().min_w(0).truncate().font_family(mono()).text_color(folder ? t.muted : t.foreground).child(name))
      .when(row.type === "collection", (e) => e.child(this.kindBadge({ kind: "bruno" }, t)));
  }

  // One of the collections you chose for the project: click to load it, × to
  // take it off the list (its files stay where they are).
  chosenRow(c, i, t) {
    return h_flex().id(`chosen-${i}`).pl(6).pr(2).h(22).gap(6).items_center().rounded(5).cursor_pointer().text_size(12)
      .when(c.path === this.specPath, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.act(cx, (cx) => this.useItem(c, cx)))
      .child(div().flex_1().min_w(0).truncate().child(projects.chosenTitle(c.path, this.folder) ?? tildePath(c.path)))
      .child(this.kindBadge(c, t))
      .child(div().id(`chosen-forget-${i}`).flex_none().px(4).text_color(t.dim).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); this.unchoose(c.path); cx.notify(); }).child("×"));
  }

  link(id, label, act, t) {
    return div().id(id).flex_none().text_size(11).text_color(t.accent).cursor_pointer().on_click((_e, cx) => this.act(cx, act)).child(label);
  }

  kindBadge(f, t) {
    return div().flex_none().px(5).rounded(4).text_size(10).text_color(t.dim).border_1().border_color(t.border).child(f.kind === "bruno" ? "Bruno" : "OpenAPI");
  }

  sidebar(t, narrow = false) {
    const filter = this.filter.value();
    const isBruno = this.spec?.kind === "bruno";
    const groups = this.spec && !isBruno ? api.groups(this.spec.operations, filter) : [];
    const ops = isBruno ? new Map(this.spec.operations.map((o) => [o.key, o])) : null;
    const brunoVars = isBruno ? this.brunoVars() : null;
    const history = this.folder ? store.get(this.historyKey(), []) : [];
    const small = (text, colour = t.dim) => div().text_size(11).text_color(colour).child(text);
    return v_flex().when(narrow, (e) => e.flex_1().min_w(0)).when(!narrow, (e) => e.w(300).flex_none()).h_full().border_r(1).border_color(t.border).bg(t.chrome ?? t.surface)
      .child(v_flex().px(10).py(8).gap(6).border_b(1).border_color(t.border)
        .child(small(this.folder ? `Chosen for ${this.folder.split("/").pop()}` : this.panel ? "Click a terminal to see its project." : "No project"))
        .when(Boolean(this.folder), (e) => e.child(v_flex().id("chosen-list").max_h(160).overflow_y_scroll()
          .children(this.chosen.length ? this.chosen.map((c, i) => this.chosenRow(c, i, t)) : [small("Nothing yet: Choose… a file or a Bruno collection in the project.")])))
        .when(Boolean(this.spec), (e) => e.child(h_flex().gap(6).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child([this.spec.title, this.spec.apiVersion, "·", this.spec.version].filter(Boolean).join(" ")))
          .when(this.spec.kind === "bruno", (e) => e.child(this.link("open-bruno", "Open in Bruno", () => this.openInBruno(), t)))
          .child(div().id("close-spec").text_size(11).text_color(t.accent).cursor_pointer().on_click((_e, cx) => { this.closeSpec(cx); cx.notify(); }).child("Close")))))
      .when(Boolean(this.spec), (e) => e.child(v_flex().px(10).py(6).gap(4).border_b(1).border_color(t.border)
        .when(this.spec.kind === "bruno", (e) => e.child(small("Environment"))
          .children(this.spec.environments.length ? this.spec.environments.map((env, i) => div().id(`env-${i}`).px(6).h(22).flex().items_center().rounded(5).truncate().text_size(12).cursor_pointer()
            .when(this.environment === env.name, (e) => e.bg(t.selected)).hover((st) => st.bg(t.hover))
            .on_click((_e, cx) => this.act(cx, () => this.useEnvironment(env))).child(env.name)) : [small("This collection has no environments.")]))
        .when(this.spec.kind !== "bruno", (e) => e.child(small("Server"))
          .children(this.spec.servers.map((s, i) => div().id(`server-${i}`).px(6).h(22).flex().items_center().rounded(5).truncate().text_size(12).cursor_pointer()
            .when(this.varValues().baseUrl === s.url, (e) => e.bg(t.selected)).hover((st) => st.bg(t.hover))
            .on_click((_e, cx) => { this.setServer(s.url); cx.notify(); }).child(s.url))))
        .child(div().id("vars-toggle").text_size(11).text_color(t.accent).cursor_pointer().on_click((_e, cx) => { this.showVars = !this.showVars; cx.notify(); })
          .child(this.showVars ? "Hide variables" : `Variables (${isBruno ? new Set(brunoVars.rows.map((r) => r.name)).size : this.vars.length})`))
        .when(this.showVars, (e) => e.child(isBruno ? this.brunoVarsPanel(brunoVars, t) : this.varsEditor(t)))))
      .child(div().px(10).py(6).child(div().h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.input ?? t.border).child(Input.new(this.filter).w_full().text_size(12))))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("ops").absolute().inset_0().overflow_y_scroll().px(6).pb(8)
          .child(div().id("new-request").px(6).h(24).flex().items_center().rounded(5).cursor_pointer().text_size(12).text_color(t.accent)
            .when(!this.op, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { this.newRequest(); cx.notify(); }).child("+ Request of your own"))
          .children(groups.flatMap((g) => [
            div().px(6).pt(8).pb(2).text_size(11).font_semibold().text_color(t.muted).child(g.tag),
            ...g.ops.map((op) => h_flex().id(`op-${op.key}`).px(6).h(24).gap(6).items_center().rounded(5).cursor_pointer()
              .when(this.op?.key === op.key, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => { this.selectOp(op.key, cx); cx.notify(); })
              .child(div().w(46).flex_none().text_size(10).font_semibold().text_color(t[METHOD_COLOURS[op.method]] ?? t.muted).child(op.method))
              .child(div().flex_1().min_w(0).truncate().text_size(12).when(op.deprecated, (e) => e.line_through()).child(op.summary || op.path))),
          ]))
          .when(isBruno, (e) => e.children(this.treeRows().map((row, i) => this.treeItem(row, i, ops, t))))
          .when(history.length > 0, (e) => e.child(div().px(6).pt(12).pb(2).text_size(11).font_semibold().text_color(t.muted).child("History"))
            .children(history.slice(0, 12).map((h, i) => h_flex().id(`hist-${i}`).px(6).h(22).gap(6).items_center().rounded(5).text_size(11).cursor_pointer()
              .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { if (h.op) this.selectOp(h.op, cx); cx.notify(); })
              .child(div().w(30).text_color(statusColour(h.status, t)).child(h.status ? String(h.status) : "—"))
              .child(div().w(46).text_color(t[METHOD_COLOURS[h.method]] ?? t.muted).child(h.method))
              .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(h.url))))))
        .child(Scrollbar.vertical("ops").absolute().inset_0()));
  }

  // A Bruno collection's tree: a folder opens or shuts; a request is shown.
  treeRows() { return this.spec?.kind === "bruno" ? bruno.treeRows(this.spec, this.openFolders, this.filter.value()) : []; }

  clickTree(row, cx) {
    if (row.type === "folder") { if (this.openFolders.has(row.dir)) this.openFolders.delete(row.dir); else this.openFolders.add(row.dir); }
    else this.selectOp(row.key, cx);
  }

  treeItem(row, i, ops, t) {
    const base = h_flex().id(`ctree-${i}`).pl(6 + row.depth * 12).pr(6).h(24).gap(6).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.clickTree(row, cx); cx.notify(); });
    if (row.type === "folder") return base
      .child(div().w(10).flex_none().text_size(11).text_color(t.dim).child(row.open ? "▾" : "▸"))
      .child(div().flex_1().min_w(0).truncate().text_size(12).child(row.name));
    const op = ops.get(row.key);
    return base.when(this.op?.key === row.key, (e) => e.bg(t.selected))
      .child(div().w(10).flex_none())
      .child(div().w(40).flex_none().text_size(10).font_semibold().text_color(t[METHOD_COLOURS[op.method]] ?? t.muted).child(op.method))
      .child(div().flex_1().min_w(0).truncate().text_size(12).child(op.summary));
  }

  // A Bruno request's variables: yours to set (over all the rest), then
  // every other one by where it is set, the one that wins first. Click one
  // to set your own. Values from the .env, secrets and names like password
  // are not shown.
  brunoVarsPanel(v, t) {
    const small = (text, colour = t.dim) => div().text_size(10).text_color(colour).child(text);
    const lines = [];
    let label = null;
    v.rows.filter((r) => r.source !== "yours").forEach((r, i) => {
      if (r.label !== label) { label = r.label; lines.push(div().pt(4).text_size(10).font_semibold().text_color(t.muted).child(label)); }
      const missing = r.fromDotenv ? [...r.value.matchAll(/process\.env\.([\w.-]+)/g)].map((m) => m[1]).filter((n) => this.dotenv?.[n] === undefined) : [];
      const shown = r.fromDotenv ? (missing.length ? `not in .env (${missing.join(", ")})` : "from .env")
        : r.secret ? (r.value ? "•••• secret" : "secret: not set") : looksSecret(r.name) && r.value ? "••••" : r.value || "(empty)";
      lines.push(h_flex().id(`vrow-${i}`).px(4).h(20).gap(6).items_center().rounded(4).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.setYoursFrom(r); cx.notify(); })
        .child(div().w(120).flex_none().truncate().font_family(mono()).text_size(11).text_color(r.overridden ? t.dim : t.foreground).when(r.overridden, (e) => e.line_through()).child(r.name))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(missing.length && !r.overridden ? t.blocked : t.dim).child(shown)));
    });
    return v_flex().gap(4)
      .child(small("Yours: over all the rest, until Herdr quits, never saved (Bruno's runtime variables). Click a variable below to set your own."))
      .child(this.varsEditor(t, false))
      .child(small(this.dotenv ? `.env: ${Object.keys(this.dotenv).length} name${Object.keys(this.dotenv).length === 1 ? "" : "s"}, read again when you send.` : `.env: none in ${tildePath(this.specPath)}.`, t.muted))
      .when(v.missingEnv.length > 0, (e) => e.child(small(`Not in .env: ${v.missingEnv.join(", ")}`, t.blocked)))
      .child(v_flex().id("var-rows").max_h(240).overflow_y_scroll().children(lines.length ? lines : [small("No other variables for this request.")]));
  }

  // Yours, from a variable set elsewhere: its value to start with, except
  // one from the .env or a secret. One you have already is left as it is.
  setYoursFrom(r) {
    if (this.vars.some((v) => v.name.value().trim() === r.name)) return;
    this.setYours(r.name, r.fromDotenv || r.secret || looksSecret(r.name) ? "" : r.value);
  }

  varsEditor(t, hint = true) {
    return v_flex().gap(4).children(this.vars.map((v, i) => h_flex().gap(4)
      .child(this.field(v.name, t).w(90))
      .child(this.field(v.value, t).flex_1())
      .child(ui.iconButton(`var-del-${i}`, "x", "Remove variable", (_e, cx) => this.act(cx, () => { v.name.release(); v.value.release(); this.vars.splice(i, 1); this.saveVars(); }), t))))
      .child(this.button("var-add", [ui.icon("plus", 13), "Variable"], () => { this.vars.push(this.varRow("", "")); }, t, true, "ghost"))
      .when(hint, (e) => e.child(div().text_size(10).text_color(t.dim).child("Use {{name}} in the URL, parameters, headers and body. Kept in the app's data folder, in plain text: put tokens under Auth instead.")));
  }

  field(input, t) {
    return div().h(26).px(6).flex().items_center().rounded(5).border_1().border_color(t.input ?? t.border).min_w(0).child(Input.new(input).w_full().text_size(12));
  }

  // A shared-look button whose click runs `act` as a task; `kind` as ui.button's.
  button(id, label, act, t, enabled = true, kind = "secondary") {
    return ui.button(id, label, (_e, cx) => { cx.stop_propagation(); this.act(cx, act); }, t, { enabled, kind });
  }

  requestPane(t, narrow = false) {
    let preview = "";
    try { preview = this.op && !this.op.bruno ? this.request().url : ""; } catch { preview = ""; }
    const methodBadge = div().px(8).h(24).flex().flex_none().items_center().rounded(5).font_semibold().text_size(11).font_family(mono()).text_color(t[METHOD_COLOURS[this.method]] ?? t.foreground).bg(t.chrome ?? t.raised);
    const urlBox = (child) => div().flex_1().min_w(0).h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).bg(t.chrome ?? t.surface).font_family(mono()).text_size(12).child(child);
    const top = ui.toolbar(t).gap(6);
    if (this.op && !this.op.bruno) top.child(methodBadge.child(this.method)).child(urlBox(div().min_w(0).truncate().child(preview)));
    else if (this.op) top.child(methodBadge.child(this.method)).child(urlBox(Input.new(this.url).w_full().font_family(mono()).text_size(12)));
    else top.child(methodBadge.id("method").cursor_pointer().on_click((_e, cx) => { const all = api.METHODS.map((m) => m.toUpperCase()); this.method = all[(all.indexOf(this.method) + 1) % all.length]; cx.notify(); }).child(`${this.method} ▾`))
      .child(urlBox(Input.new(this.url).w_full().font_family(mono()).text_size(12)));
    const tabItems = TABS.map((name) => {
      const count = name === "Params" ? this.params.length : name === "Headers" ? this.headers.length : 0;
      return { id: name, label: count ? `${name} ${count}` : name };
    });
    const tabs = ui.toolbar(t).child(ui.segmented("req-tab", tabItems, this.tab, (name, _e, cx) => { this.tab = name; cx.notify(); }, t))
      .child(div().flex_1())
      .when((this.size?.width ?? 1000) - (this.narrow() ? 0 : 300) >= 560, (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child("⌘Enter sends")));
    return v_flex().h(Math.round(this.size?.height ? this.size.height * 0.5 : 380)).min_h(220).flex_none().border_b(1).border_color(t.border)
      .child(top).child(tabs).child(div().flex_1().min_h(0).relative().child(this.tabBody(t)))
      .when(Boolean(this.flash), (e) => e.child(div().px(12).py(4).text_size(12).text_color(this.flash === this.info ? t.muted : t.blocked).child(this.flash)));
  }

  tabBody(t) {
    const pad = v_flex().id(`tab-body-${this.tab}`).absolute().inset_0().overflow_y_scroll().p(12).gap(6);
    switch (this.tab) {
      case "Params":
        if (!this.op) return pad.child(div().text_color(t.dim).child("A request of your own: write the whole URL above, query included."));
        if (this.op.bruno && !this.params.length) return pad.child(div().text_color(t.dim).child("The query is part of the URL above: edit it there."));
        if (!this.params.length) return pad.child(div().text_color(t.dim).child("This operation has no parameters."));
        if (this.op.bruno) pad.child(div().text_size(11).text_color(t.dim).child("Path parameters (:name in the URL). The query is part of the URL above."));
        {
          // The request side's width: the descriptions only where they leave the field room.
          const width = (this.size?.width ?? 1000) - (this.narrow() ? 0 : 300);
          return pad.children(this.params.map((p) => h_flex().gap(8).items_center()
            .child(v_flex().w(width < 520 ? 120 : 200).flex_none()
              .child(h_flex().gap(4).child(div().text_size(12).font_semibold().truncate().child(p.param.name)).when(p.param.required, (e) => e.child(div().text_color(t.ansi1).child("*"))))
              .child(div().text_size(10).text_color(t.dim).truncate().child(`${p.param.in}${p.param.schema?.type ? " · " + p.param.schema.type : ""}${p.param.schema?.enum ? " · " + p.param.schema.enum.join("|") : ""}`)))
            .child(this.field(p.input, t).flex_1().min_w(80))
            .when(width >= 760, (e) => e.child(div().w(220).flex_none().text_size(11).text_color(t.dim).truncate().child(p.param.description)))));
        }
      case "Headers":
        return pad.children(this.headers.map((h, i) => h_flex().gap(6)
          .child(this.field(h.name, t).w(220)).child(this.field(h.value, t).flex_1())
          .child(ui.iconButton(`h-del-${i}`, "x", "Remove header", (_e, cx) => this.act(cx, () => { h.name.release(); h.value.release(); this.headers.splice(i, 1); }), t))))
          .child(h_flex().child(this.button("h-add", [ui.icon("plus", 13), "Header"], () => { this.headers.push(this.headerRow("", "")); }, t, true, "ghost")));
      case "Body": {
        const types = this.op?.body?.contentTypes ?? [];
        return v_flex().absolute().inset_0().p(8).gap(6)
          .when(types.length > 0, (e) => e.child(h_flex().gap(6).items_center().child(div().text_size(11).text_color(t.dim).child("Content-Type"))
            .children(types.map((type, i) => div().id(`ct-${i}`).px(8).h(22).flex().items_center().rounded(5).text_size(11).cursor_pointer()
              .when(type === this.contentType, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.contentType = type; cx.notify(); }).child(type)))))
          .when(!this.op?.body && Boolean(this.op), (e) => e.child(div().text_size(11).text_color(t.dim).child(this.op.bruno ? "No body in the collection for this request." : "This operation takes no body.")))
          .child(div().flex_1().min_h(0).rounded(6).border_1().border_color(t.border).overflow_hidden().child(Editor.new(this.body).size_full()));
      }
      case "Auth": {
        const b = this.op?.bruno;
        if (b?.unsupportedAuth) return pad.child(div().text_color(t.dim).child(`This request uses Bruno's ${b.unsupportedAuth} auth, which this client does not do. ${bruno.TOKEN_HINT}`));
        if (b && !this.authScheme) return pad.child(div().text_color(t.dim).child(`This request sends no auth of its own. ${bruno.TOKEN_HINT}`));
        if (b) {
          const s = this.authScheme;
          return pad.child(div().text_size(12).text_color(t.muted).child(`${s.type === "apiKey" ? `API key in the ${s.in} as "${s.param}"` : s.type === "basic" ? "Basic: user:password" : "Bearer token"}, from ${b.auth.from}`))
            .child(this.field(this.authInput, t))
            .child(div().text_size(11).text_color(t.dim).child("As the collection has it. A value you type instead is kept in your macOS keychain (herdr-api-client) for this request. {{variables}} work here too."));
        }
        const schemes = Object.values(this.spec?.schemes ?? {});
        if (!schemes.length) return pad.child(div().text_color(t.dim).child("The spec defines no auth. Add an Authorization header under Headers if you need one."));
        return pad.child(div().text_size(12).text_color(t.muted).child(this.op?.security.length ? `This operation uses: ${this.op.security.join(", ")}` : "This operation needs no auth; pick a scheme to send one anyway."))
          .children(schemes.map((s) => h_flex().id(`scheme-${s.name}`).gap(8).px(8).h(26).items_center().rounded(6).cursor_pointer()
            .when(this.authScheme?.name === s.name, (e) => e.bg(t.selected)).hover((st) => st.bg(t.hover))
            .on_click((_e, cx) => this.act(cx, async (cx) => { this.authScheme = this.authScheme?.name === s.name ? null : s; this.authInput.set_value((this.authScheme && (await getSecret(KEYCHAIN, this.authAccount()))) ?? ""); }))
            .child(div().font_semibold().text_size(12).child(s.name))
            .child(div().text_size(11).text_color(t.dim).child(s.type === "apiKey" ? `API key in ${s.in} "${s.param}"` : s.type === "basic" ? "Basic: user:password" : `Bearer token${s.original !== "http" ? ` (${s.original})` : ""}`))))
          .when(Boolean(this.authScheme), (e) => e.child(this.field(this.authInput, t))
            .child(div().text_size(11).text_color(t.dim).child("Kept in your macOS keychain (herdr-api-client) when you send. {{variables}} work here too.")));
      }
      case "Docs": {
        const op = this.op;
        if (!op) return pad.child(div().text_color(t.dim).child("Pick an operation on the left to see its documentation."));
        if (op.bruno) {
          const md = [`### ${op.method} ${op.bruno.url}`, `**${op.summary}**`, op.description, op.bruno.notes.map((n) => `- ${n}`).join("\n"), `From \`${op.key}\` in ${this.spec.title}.`].filter(Boolean).join("\n\n");
          return pad.child(TextView.markdown(`docs-${op.key}`, md).raw_html(false).selectable(true));
        }
        const md = [`### ${op.method} ${op.path}`, op.summary, op.operationId ? `\`${op.operationId}\`` : "", op.deprecated ? "**Deprecated.**" : "", op.description,
          op.parameters.length ? "**Parameters**\n\n" + op.parameters.map((p) => `- \`${p.name}\` (${p.in}${p.required ? ", required" : ""}) ${p.description}`).join("\n") : "",
          op.responses.length ? "**Responses**\n\n" + op.responses.map((r) => `- \`${r.code}\` ${r.description}`).join("\n") : ""].filter(Boolean).join("\n\n");
        return pad.child(TextView.markdown(`docs-${op.key}`, md).raw_html(false).selectable(true));
      }
    }
    return pad;
  }

  responsePane(t) {
    const r = this.response;
    const head = ui.toolbar(t).gap(10).px(12).text_size(12);
    if (!r) return v_flex().flex_1().min_h(0).child(head.child(div().text_color(t.dim).child(this.busy ? "Sending…" : "No response yet. Send a request.")));
    head.child(div().px(8).h(22).flex().items_center().rounded(5).font_semibold().bg(statusColour(r.status, t) + "33").text_color(statusColour(r.status, t)).child(r.status ? String(r.status) : "Failed"))
      .child(div().text_color(t.muted).child(`${r.timeMs} ms`))
      .child(div().text_color(t.muted).child(api.sizeText(r.size ?? 0)))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).font_family(mono()).text_size(11).child(`${r.method ?? ""} ${r.sentUrl ? redact(r.sentUrl) : ""}`))
      .child(ui.segmented("resp-tab", [{ id: "Body", label: "Body" }, { id: "Headers", label: `Headers ${r.headers.length}` }], this.respTab, (name, _e, cx) => { this.respTab = name; cx.notify(); }, t));
    const body = r.error && !r.status
      ? div().p(12).text_color(t.ansi1).child(r.error)
      : this.respTab === "Headers"
        ? v_flex().id("resp-headers").size_full().overflow_y_scroll().p(12).gap(2).font_family(mono()).text_size(12).children(r.headers.map(([n, v]) => h_flex().gap(8).child(div().w(220).flex_none().text_color(t.ansi4).truncate().child(n)).child(div().flex_1().min_w(0).child(v))))
        : div().size_full().child(Editor.new(this.respView).size_full());
    return v_flex().id("response").flex_1().min_h(0).child(head).child(div().flex_1().min_h(0).child(body))
      .when(Boolean(r.error && r.status), (e) => e.child(div().px(12).py(4).text_size(11).text_color(t.blocked).child(r.error)));
  }
}

// The top of the git checkout a folder is in (a worktree's own), or null.
async function gitTop(folder) {
  if (!folder) return null;
  const r = await exec("git", ["-C", folder, "rev-parse", "--show-toplevel"], { timeout: 5000 }).catch(() => null);
  return r?.code === 0 ? r.stdout.trim() || null : null;
}

// One folder of the browser (projects.folderEntries): its folders, its
// .json/.yaml/.yml files, and the bruno.json/opencollection.yml files in its
// folders, which make those Bruno collections. Names only; hidden folders are
// listed, node_modules and hidden files are left out.
async function listFolder(dir) {
  const skip = ["-name", "node_modules", "-prune", "-o"];
  const find = async (args, strict) => {
    const r = await exec("find", [dir, "-mindepth", "1", ...args], { timeout: 10000 });
    if (strict && r.code !== 0 && !r.stdout.trim()) throw new Error(r.stderr.trim().split("\n")[0] || `find exited with ${r.code}`);
    return r.stdout.split("\n").filter((p) => p.startsWith(dir + "/"));
  };
  const [folders, files, markers] = await Promise.all([
    find(["-maxdepth", "1", ...skip, "-type", "d", "-print"], true),
    find(["-maxdepth", "1", ...skip, "-type", "f", "(", "-name", "*.json", "-o", "-name", "*.yaml", "-o", "-name", "*.yml", ")", "-print"], true),
    find(["-maxdepth", "2", ...skip, "-type", "f", "(", "-name", "bruno.json", "-o", "-name", "opencollection.yml", ")", "-print"], false),
  ]);
  return projects.folderEntries(dir, { folders, files, markers });
}

// A path with the home folder as ~.
function tildePath(path) {
  const h = home();
  return h && path.startsWith(h + "/") ? "~" + path.slice(h.length) : path;
}

function statusColour(status, t) {
  if (!status) return t.ansi1;
  if (status < 300) return t.ansi2;
  if (status < 400) return t.ansi4;
  if (status < 500) return t.ansi3;
  return t.ansi1;
}

// A variable whose value isn't shown: a password, secret, token or key.
function looksSecret(name) {
  return /pass(word)?|secret|token|api.?key|private/i.test(name);
}

// A URL as kept in the history: query values that look like keys are hidden.
function redact(url) {
  return String(url).replace(/([?&](?:[^=&]*(?:key|token|secret|password|sig|auth)[^=&]*)=)[^&]*/gi, "$1•••");
}
