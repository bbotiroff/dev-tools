// The Env panel for the Herdr desktop app: the env files of the project you're
// in as tables, one tab per environment (.env.local → local, dev.env → dev) and
// one section per folder that holds them. Edit a value or a key, add, remove,
// turn a key off (# KEY=value) or on, and see the keys a file lacks that its
// siblings have. Edits are kept until Save, which never writes over a file
// that changed since it was read. The files are found with git (env.js has the
// rules for reading and writing them): never node_modules, an ignored folder
// or a nested checkout. Values are hidden until Show values.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, InputState, Input } from "gpui-base";
import { exec, focused, panes, spaces, theme, settings, readTextFile, writeTextFile, watchFolder, checking, window, props, nextCommand, appHome } from "herdr";
import * as env from "./env.js";
import { makeUI } from "./ui.js";

const ui = makeUI("env-editor");

const PATHSPECS = [":(glob)**/.env", ":(glob)**/.env.*", ":(glob)**/*.env"];
const MASK = "••••••••";
const mono = () => settings().font_family ?? "JetBrains Mono";
const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);
const errText = (e) => String(e?.message ?? e);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const store = {
  get(key, fallback) { try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not kept */ } },
};

// ------------------------------------------------------------ finding and writing files

async function gitTop(folder) {
  if (!folder) return null;
  const r = await exec("git", ["-C", folder, "rev-parse", "--show-toplevel"], { timeout: 5000 }).catch(() => null);
  return r?.code === 0 ? r.stdout.trim() || null : null;
}

// A repository's env files, as git's two NUL-separated lists: the tracked and
// untracked ones, and the ignored ones (an ignored folder is listed as dir/
// and never entered, nor is a nested checkout).
async function repoLists(dir) {
  const git = async (args) => {
    const r = await exec("git", ["-C", dir, "--no-optional-locks", "-c", "core.fsmonitor=false", "ls-files", "-z", ...args, "--", ...PATHSPECS], { timeout: 15000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || "git ls-files failed");
    return r.stdout;
  };
  return Promise.all([git(["--cached", "--others", "--exclude-standard"]), git(["--others", "--ignored", "--exclude-standard", "--directory"])]);
}

// The env files of a folder, relative to it. A repository: git's lists. Any
// other folder: its own env files and those of each repository right inside it.
async function scanFolder(root, isRepo) {
  if (isRepo) return env.envFilesFrom(await repoLists(root));
  const find = async (args) => {
    const r = await exec("find", [root, ...args, "-print0"], { timeout: 15000 });
    return r.code === 0 ? r.stdout.split("\0").filter(Boolean) : [];
  };
  const outputs = [(await find(["-mindepth", "1", "-maxdepth", "1", "-type", "f"])).map(baseName).join("\0")];
  for (const dotGit of await find(["-mindepth", "2", "-maxdepth", "2", "-name", ".git"])) {
    const child = baseName(dotGit.slice(0, dotGit.lastIndexOf("/")));
    const lists = await repoLists(`${root}/${child}`).catch(() => []);
    for (const list of lists) outputs.push(list.split("\0").filter(Boolean).map((p) => `${child}/${p}`).join("\0"));
  }
  return env.envFilesFrom(outputs);
}

// A file's permission bits and whether it is a symlink (macOS stat), or null.
async function fileInfo(path) {
  const r = await exec("stat", ["-f", "%Lp %HT", path], { timeout: 5000 }).catch(() => null);
  if (r?.code !== 0) return null;
  const [mode, ...type] = r.stdout.trim().split(" ");
  return { mode, link: type.join(" ") === "Symbolic Link" };
}

// Writes `text` only if the file still holds `expected`. Through a symlink, the
// file it points to is written (the link stays); the file's mode is put back if
// the write changed it (a 0600 .env stays 0600).
async function writeKeeping(path, text, expected) {
  let target = path, info = await fileInfo(path);
  if (info?.link) {
    const r = await exec("realpath", [path], { timeout: 5000 }).catch(() => null);
    if (r?.code === 0 && r.stdout.trim()) { target = r.stdout.trim(); info = await fileInfo(target); }
  }
  await writeTextFile(target, text, expected);
  const after = info ? await fileInfo(target) : null;
  if (after && after.mode !== info.mode) await exec("chmod", [info.mode, target], { timeout: 5000 }).catch(() => null);
}

export default class EnvEditor extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    // "panel": the dev-tools layout's side panel; it follows the focused
    // terminal's project (follow). As a pane, it stays on the folder it opened in.
    this.panel = props()?.home === "panel";
    this.root = null;          // the project folder (a repository's top, else a folder)
    this.remote = false;       // the space is on another machine
    this.recs = new Map();     // path relative to root -> { text (as read, null if not readable), doc, error }
    this.paths = [];
    this.more = 0;
    this.drafts = new Map();   // absolute path -> { base (the text the edits started from), draft, changed }
    this.conflicts = new Set(); // absolute paths with a draft whose file changed on disk
    this.tab = null;
    this.shown = false;        // values shown in clear
    this.gapsOpen = new Set(); // `${dir}|${env}` whose missing keys are unfolded
    this.closed = new Set();   // `${dir}` sections folded
    this.editing = null;       // { rel, index, field: "key" | "value", base, was }
    this.adding = null;        // { rel }
    this.flash = ""; this.error = "";
    this.gen = 0; this.loading = false; this.queued = false; this.saving = false; this.switching = false;
    this.dirtyAt = null; this.loadedAt = null; this.loadMs = 0; this.nudgedAt = 0;
    this.followed = null; this.watching = null;
    this.width = 720;
    this.cell = InputState.new({});
    this.cell.on("submit", (_e, cx) => this.commit(cx));
    this.cell.on("blur", (_e, cx) => { if (this.editing) this.commit(cx); });
    this.addKey = InputState.new({ placeholder: "KEY" });
    this.addValue = InputState.new({ placeholder: "value" });
    this.addDesc = InputState.new({ placeholder: "description (optional)" });
    for (const s of [this.addKey, this.addValue, this.addDesc]) s.on("submit", (_e, cx) => this.addSubmit(cx));
    if (checking()) return;
    cx.timer.every(1000, (cx) => this.nudge(cx));
    if (!this.panel) {
      const start = props()?.folder || focused()?.cwd || spaces().find((s) => s.active)?.folder || null;
      this.act(cx, (cx) => this.enter(start, null, null, cx));
    }
    cx.spawn(async (cx) => {
      this.testing = (await readTextFile(`${appHome()}/data/env-editor/test-commands`).catch(() => null)) !== null;
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") this.handle.focus();
        else if (this.testing) {
          try { await this.testCommand(command, cx); } catch (e) { this.flash = errText(e); }
        }
        cx.notify();
      }
    });
  }

  // Runs an event's work in a task: a handler's cx is gone after an await.
  act(cx, work) {
    cx.spawn(async (cx) => {
      try { await work(cx); } catch (e) { this.flash = errText(e); }
      cx.notify();
    });
  }

  // ------------------------------------------------------------ the project

  // The panel's project: the focused terminal's checkout, else the active
  // space's folder. Changed only while nothing is being edited or saved.
  follow(cx) {
    const f = focused(), pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    const space = spaces().find((s) => s.active) ?? null;
    const cwd = pane?.cwd || f?.cwd || null;
    const key = `${cwd}\n${space?.folder}\n${space?.machine ?? ""}`;
    if (key === this.followed || this.switching || this.saving || this.editing || this.adding) return;
    this.followed = key;
    this.switching = true;
    this.act(cx, async (cx) => {
      try {
        await cx.sleep(1); // not from inside the drawing: entering a project notifies the view
        await this.enter(cwd || space?.folder || null, space?.folder ?? null, space?.machine ?? null, cx);
      } finally { this.switching = false; }
    });
  }

  async enter(start, spaceFolder, machine, cx) {
    const top = machine ? null : await gitTop(start);
    const folder = machine ? null : top || spaceFolder || start;
    if (folder === this.root && Boolean(machine) === this.remote) return;
    this.stopWatch();
    this.gen++;
    Object.assign(this, { root: folder, isRepo: Boolean(top) && top === folder, remote: Boolean(machine), recs: new Map(), paths: [], more: 0,
      editing: null, adding: null, flash: "", error: "", loading: false, queued: false, dirtyAt: null, loadedAt: null, loadMs: 0 });
    this.tab = folder ? store.get(`tab:${folder}`, null) : null;
    cx.notify();
    if (!folder) return;
    this.watch(folder, cx);
    await this.load(cx);
  }

  // Changes under the folder mark it dirty: only env files and .gitignore
  // files matter (a returned root means "anything may have changed"). A
  // refused watch leaves the 10 s poll.
  watch(root, cx) {
    const w = { live: true, pending: null };
    this.watching = w;
    cx.spawn(async (cx) => {
      try {
        while (w.live) {
          w.pending = watchFolder(root);
          const paths = await w.pending;
          if (!w.live) return;
          if (!paths.length) { this.dirtyAt ??= Date.now(); await cx.sleep(1000); continue; } // reclaimed
          if (paths.some((p) => p === root || baseName(p) === ".gitignore" || env.envNameOf(baseName(p)) !== null)) this.dirtyAt ??= Date.now();
        }
      } catch { /* refused: the poll covers this folder */ }
    });
  }

  stopWatch() {
    if (!this.watching) return;
    this.watching.live = false;
    this.watching.pending?.cancel();
    this.watching = null;
  }

  // Finds the env files and reads them. A file with unsaved edits keeps them;
  // if it changed on disk meanwhile, it is marked so (Save then leaves it).
  async load(cx) {
    if (this.loading || !this.root || this.remote) return;
    const gen = this.gen, root = this.root, started = Date.now();
    this.loading = true; this.dirtyAt = null; this.nudgedAt = 0;
    console.log("[env-editor] reading the env files"); // counted in scratch tests; names and values are never logged
    try {
      const { files, more } = await scanFolder(root, this.isRepo);
      const recs = new Map();
      for (const rel of files) {
        let text = null, error = "";
        try { text = await readTextFile(`${root}/${rel}`); if (text === null) error = "This file is gone."; }
        catch { error = "Too large or unreadable (Env reads files up to 1 MiB)."; }
        recs.set(rel, { text, error, doc: null });
      }
      if (gen !== this.gen) return;
      for (const [rel, rec] of recs) {
        const abs = `${root}/${rel}`, d = this.drafts.get(abs);
        if (d && rec.text !== d.base) this.conflicts.add(abs);
        rec.doc = rec.text === null ? null : env.parseEnv(d ? d.draft : rec.text);
      }
      this.paths = files; this.more = more; this.recs = recs; this.error = "";
    } catch (e) {
      if (gen === this.gen) this.error = errText(e);
    } finally {
      if (gen === this.gen) { this.loading = false; this.loadedAt = Date.now(); this.loadMs = this.loadedAt - started; }
      cx.notify();
    }
  }

  // A read is due and nothing would be disturbed by it; the window can be seen.
  reloadDue() {
    return Boolean(this.root) && !this.remote && !this.loading && !this.queued && !this.saving && !this.editing && !this.adding
      && window()?.visible !== false && env.reloadDue(this, Date.now());
  }

  // From the timer: draw when a read is due; render does the read, and is
  // called only while the panel is on screen, so a hidden panel reads nothing.
  nudge(cx) {
    if (!this.reloadDue() || Date.now() - this.nudgedAt < 5000) return;
    this.nudgedAt = Date.now();
    cx.notify();
  }

  // ------------------------------------------------------------ edits

  abs(rel) { return `${this.root}/${rel}`; }
  textOf(rel) { const d = this.drafts.get(this.abs(rel)); return d ? d.draft : this.recs.get(rel)?.text ?? null; }

  setDraft(rel, text) {
    const abs = this.abs(rel), rec = this.recs.get(rel);
    const base = this.drafts.get(abs)?.base ?? rec.text;
    if (text === base) { this.drafts.delete(abs); this.conflicts.delete(abs); }
    else this.drafts.set(abs, { base, draft: text, changed: env.changedKeys(base, text) });
    rec.doc = env.parseEnv(text);
  }

  // Applies one edit to a file's text; a refused one says why.
  edit(rel, change, what, cx) {
    const text = this.textOf(rel);
    if (text === null) return false;
    try { this.setDraft(rel, change(text)); return true; }
    catch (e) { this.flash = `${what}: ${errText(e)}`; return false; }
    finally { cx.notify(); }
  }

  startEdit(rel, index, field, cx) {
    this.settle(cx);
    const e = this.recs.get(rel)?.doc?.entries[index];
    if (!e) return;
    if (field === "value" && e.end - e.line > 1) { this.flash = `${e.key} spans several lines: edit it in the file.`; cx.notify(); return; }
    this.editing = { rel, index, field, base: this.textOf(rel), was: field === "key" ? e.key : e.value };
    this.cell.set_value(this.editing.was);
    this.cell.focus();
    this.flash = "";
    cx.notify();
  }

  commit(cx) {
    const ed = this.editing;
    if (!ed) return;
    this.editing = null;
    this.cell.blur();
    const value = this.cell.value();
    if (value === ed.was) { cx.notify(); return; }
    if (this.textOf(ed.rel) !== ed.base) { this.flash = "The file changed while you were editing it: nothing was changed."; cx.notify(); return; }
    this.edit(ed.rel, (text) => (ed.field === "key" ? env.renameKey(text, ed.index, value) : env.setValue(text, ed.index, value)),
      ed.field === "key" ? "Key not renamed" : "Value not changed", cx);
  }

  // Before anything that changes the table or takes a field off the screen
  // (a tab, a fold, another row's action): an open value or key edit is kept,
  // as a click away keeps it, and an open add form is dropped. Not left to the
  // fields' blur, which may not come when a field leaves the screen.
  settle(cx) {
    if (this.editing) this.commit(cx);
    if (this.adding) this.cancelAdd(cx);
  }

  cancelEdit(cx) {
    this.editing = null;
    this.cell.blur();
    cx.notify();
  }

  toggle(rel, index, cx) {
    this.settle(cx);
    const e = this.recs.get(rel)?.doc?.entries[index];
    if (e) this.edit(rel, (text) => env.setOn(text, index, !e.on), e.on ? "Not turned off" : "Not turned on", cx);
  }

  remove(rel, index, cx) { this.settle(cx); this.edit(rel, (text) => env.removeEntry(text, index), "Not removed", cx); }

  // A key the file lacks: added with an empty value, then the value is edited.
  addGap(rel, key, cx) {
    this.settle(cx);
    if (this.edit(rel, (text) => env.addEntry(text, key, ""), "Not added", cx)) this.startEdit(rel, this.recs.get(rel).doc.entries.length - 1, "value", cx);
  }

  startAdd(rel, cx) {
    this.settle(cx);
    this.adding = { rel };
    for (const s of [this.addKey, this.addValue, this.addDesc]) s.set_value("");
    this.addKey.focus();
    cx.notify();
  }

  addSubmit(cx) {
    const a = this.adding;
    if (!a) return;
    const key = this.addKey.value().trim();
    if (!key) { this.addKey.focus(); return; }
    if (this.edit(a.rel, (text) => env.addEntry(text, key, this.addValue.value(), this.addDesc.value().trim()), "Not added", cx)) {
      this.adding = null;
      for (const s of [this.addKey, this.addValue, this.addDesc]) s.blur();
    }
  }

  cancelAdd(cx) {
    this.adding = null;
    for (const s of [this.addKey, this.addValue, this.addDesc]) s.blur();
    cx.notify();
  }

  discard(rel, cx) {
    this.settle(cx);
    const abs = this.abs(rel), rec = this.recs.get(rel);
    this.drafts.delete(abs); this.conflicts.delete(abs);
    if (rec?.text != null) rec.doc = env.parseEnv(rec.text);
    this.flash = "";
    this.dirtyAt = Date.now() - env.QUIET_MS;
    cx.notify();
  }

  unsaved() { return [...this.drafts.keys()].filter((abs) => abs.startsWith(`${this.root}/`)); }

  // Writes every file of the project with unsaved edits, each only if it still
  // holds what the edits started from; one that changed on disk is left.
  async save(cx) {
    if (this.saving || !this.root) return;
    this.settle(cx);
    const todo = this.unsaved();
    if (!todo.length) return;
    this.saving = true; this.flash = ""; cx.notify();
    const saved = [], left = [], rel = (abs) => abs.slice(this.root.length + 1);
    try {
      for (const abs of todo) {
        const d = this.drafts.get(abs);
        if (this.conflicts.has(abs)) { left.push(`${rel(abs)} changed on disk`); continue; }
        try {
          await writeKeeping(abs, d.draft, d.base);
          this.drafts.delete(abs);
          saved.push(rel(abs));
        } catch (e) {
          const now = await readTextFile(abs).catch(() => null);
          if (now !== d.base) { this.conflicts.add(abs); left.push(`${rel(abs)} changed on disk`); }
          else left.push(`${rel(abs)}: ${errText(e)}`);
        }
      }
    } finally {
      this.saving = false;
    }
    this.flash = [saved.length ? `Saved ${saved.join(", ")}.` : "", left.length ? `Not saved: ${left.join("; ")}.` : ""].filter(Boolean).join(" ");
    await this.load(cx);
  }

  async create(rel, cx) {
    this.settle(cx);
    try { await writeTextFile(this.abs(rel), "", null); this.flash = `Created ${rel}.`; }
    catch (e) { this.flash = `${rel} not created: ${errText(e)}`; }
    await this.load(cx);
  }

  // ------------------------------------------------------------ test commands

  // Only while $HERDR_APP_HOME/data/env-editor/test-commands exists (a scratch
  // app's): env-editor.<name>:<args>, each argument URL-encoded.
  async testCommand(command, cx) {
    const [name, ...args] = command.split(":"), a = args.map(decodeURIComponent);
    const index = (rel, key) => (this.recs.get(rel)?.doc?.entries ?? []).findLastIndex((e) => e.key === key);
    switch (name) {
      case "tab": this.settle(cx); this.setTab(a[0]); break;
      case "show": this.shown = !this.shown; break;
      case "edit": this.startEdit(a[0], index(a[0], a[1]), "value", cx); this.cell.set_value(a[2]); this.commit(cx); break;
      case "rename": this.startEdit(a[0], index(a[0], a[1]), "key", cx); this.cell.set_value(a[2]); this.commit(cx); break;
      case "click": this.startEdit(a[0], index(a[0], a[1]), "value", cx); break;
      case "clickkey": this.startEdit(a[0], index(a[0], a[1]), "key", cx); break;
      case "openadd": this.startAdd(a[0], cx); break;
      case "fold": this.settle(cx); if (this.closed.has(a[0])) this.closed.delete(a[0]); else this.closed.add(a[0]); break;
      case "type": this.cell.set_value(a[0]); break;
      case "toggle": this.toggle(a[0], index(a[0], a[1]), cx); break;
      case "delete": this.remove(a[0], index(a[0], a[1]), cx); break;
      case "add": this.startAdd(a[0], cx); this.addKey.set_value(a[1]); this.addValue.set_value(a[2] ?? ""); this.addDesc.set_value(a[3] ?? ""); this.addSubmit(cx); break;
      case "gap": this.addGap(a[0], a[1], cx); this.cell.set_value(a[2] ?? ""); this.commit(cx); break;
      case "gaps": this.settle(cx); this.foldGaps(a[0], a[1]); break;
      case "create": await this.create(a[0], cx); break;
      case "discard": this.discard(a[0], cx); break;
      case "save": await this.save(cx); break;
      case "state": console.log("[env-editor] state", JSON.stringify({ root: this.root, tab: this.tab, files: this.paths.length, unsaved: this.unsaved().length, conflicts: this.conflicts.size, editing: Boolean(this.editing), flash: this.flash })); break;
      default: throw new Error(`unknown test command ${name}`);
    }
  }

  setTab(name) { this.tab = name; if (this.root) store.set(`tab:${this.root}`, name); }
  foldGaps(dir, name) { const k = `${dir}|${name}`; if (this.gapsOpen.has(k)) this.gapsOpen.delete(k); else this.gapsOpen.add(k); }

  // ------------------------------------------------------------ drawing

  render(cx) {
    if (this.panel) this.follow(cx);
    if (this.reloadDue()) {
      this.queued = true;
      cx.spawn(async (cx) => { await cx.sleep(1); this.queued = false; await this.load(cx); });
    }
    const t = theme();
    return ui.frame(t, this.panel).id("env-root")
      .track_focus(this.handle)
      .on_mouse_down("left", () => { if (!this.editing && !this.adding) this.handle.focus(); })
      .on_size_change((size, cx) => {
        const width = size.width / (Number(settings().zoom) || 1);
        if (Math.abs(width - this.width) >= 1) { this.width = width; cx.notify(); }
      })
      .on_key_down((e, cx) => {
        if (e.keystroke === "cmd-s" || e.keystroke === "ctrl-s") { cx.stop_propagation(); this.act(cx, (cx) => this.save(cx)); }
        else if (e.key === "escape" && this.editing) { cx.stop_propagation(); this.cancelEdit(cx); }
        else if (e.key === "escape" && this.adding) { cx.stop_propagation(); this.cancelAdd(cx); }
      })
      .child(this.header(t))
      .child(this.body(t))
      .when(Boolean(this.flash), (el) => el.child(div().px(14).py(6).border_t(1).border_color(t.border).text_size(12).text_color(t.muted).child(this.flash)));
  }

  // A shared-look button whose click runs `act` as a task.
  button(id, label, act, t, opts = {}) {
    return ui.button(id, label, (_e, cx) => { cx.stop_propagation(); this.act(cx, act); }, t, opts);
  }

  header(t) {
    const unsaved = this.unsaved().length;
    return ui.header(t, {
      title: "Env",
      context: this.root ? baseName(this.root) : "",
      busy: this.loading ? "reading…" : "",
      view: [ui.iconButton("env-show", this.shown ? "eye-off" : "eye", this.shown ? "Hide values" : "Show values",
        (_e, cx) => { this.settle(cx); this.shown = !this.shown; cx.notify(); }, t, { on: this.shown })],
      primary: this.button("env-save", this.saving ? "Saving…" : unsaved ? `Save ${plural(unsaved, "file")}` : "Save", (cx) => this.save(cx), t,
        { kind: "primary", enabled: unsaved > 0 && !this.saving }),
    });
  }

  // The model of what the files say: { projects, tabs, tab }.
  model() {
    const projects = env.projectsOf(this.paths);
    const tabs = env.tabOrder(projects.flatMap((p) => Object.keys(p.files)));
    const tab = tabs.includes(this.tab) ? this.tab : tabs[0] ?? null;
    return { projects, tabs, tab };
  }

  note(text, t) { return div().p(14).text_size(12).text_color(t.dim).child(text); }

  body(t) {
    if (this.remote) return this.note("Env works on this computer's folders only: this space is on another machine.", t);
    if (!this.root) return this.note("No folder: click a terminal in a project.", t);
    if (this.error) return this.note(`Can't list the env files: ${this.error}`, t);
    const { projects, tabs, tab } = this.model();
    if (!tabs.length) return this.note(this.loadedAt === null ? "Looking for env files…"
      : `No env files in ${baseName(this.root)}. Env lists .env, .env.<name> and <name>.env files, not those in node_modules, ignored folders or nested checkouts.`, t);
    const unsavedEnvs = new Set(projects.flatMap((p) => Object.entries(p.files).filter(([, rel]) => this.drafts.has(this.abs(rel))).map(([name]) => name)));
    const tabBar = ui.toolbar(t).child(h_flex().id("env-tabs").flex_1().min_w(0).overflow_x_scroll()
      .child(ui.segmented("env-tab", tabs.map((name) => ({ id: name, label: name, dot: unsavedEnvs.has(name) })), tab,
        (name, _e, cx) => { this.settle(cx); this.setTab(name); cx.notify(); }, t)));
    const items = [];
    const have = projects.filter((p) => p.files[tab]), lacking = projects.filter((p) => !p.files[tab]);
    for (const p of have) items.push(this.section(p, tab, t));
    if (lacking.length) items.push(this.lackingLine(lacking, tab, t));
    if (this.more) items.push(this.note(`Showing the first ${this.paths.length} env files; ${this.more} more not shown.`, t));
    return v_flex().flex_1().min_h(0)
      .child(tabBar)
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("env-body").absolute().inset_0().overflow_y_scroll().px(8).py(10).gap(16).children(items))
        .child(Scrollbar.vertical("env-body").absolute().inset_0()));
  }

  // Projects without a file for this environment: one line, each with Create.
  lackingLine(lacking, tab, t) {
    const name = baseName(this.root);
    return h_flex().flex_wrap().gap(8).px(8).py(6).items_center().text_size(12).text_color(t.dim)
      .child(div().child(`Not in ${tab}:`))
      .children(lacking.map((p) => {
        const rel = (p.dir ? `${p.dir}/` : "") + env.createNameOf(p.files, tab), label = env.labelOf(p.dir, name);
        return h_flex().gap(6).items_center()
          .child(div().text_color(t.muted).child(label.lead + label.last))
          .child(this.button(`env-create-${rel}`, "Create", (cx) => this.create(rel, cx), t, { kind: "secondary" }));
      }));
  }

  section(p, tab, t) {
    const rel = p.files[tab], rec = this.recs.get(rel), abs = this.abs(rel), label = env.labelOf(p.dir, baseName(this.root));
    const open = !this.closed.has(p.dir), draft = this.drafts.get(abs), conflict = this.conflicts.has(abs);
    const head = ui.row(`env-sec-${rel}`, t).cursor_pointer()
      .on_click((_e, cx) => { this.settle(cx); if (open) this.closed.add(p.dir); else this.closed.delete(p.dir); cx.notify(); })
      .child(div().w(12).flex_none().text_color(t.dim).child(ui.icon(open ? "chevron-down" : "chevron-right", 12)))
      .child(h_flex().min_w(0).truncate().child(div().text_color(t.dim).child(label.lead)).child(div().font_semibold().child(label.last)))
      .child(div().flex_1())
      .when(Boolean(draft) && !conflict, (el) => el.child(div().text_size(11).text_color(t.accent).child("unsaved"))
        .child(this.button(`env-discard-${rel}`, "Discard", (cx) => this.discard(rel, cx), t, { kind: "ghost" })))
      .when(conflict, (el) => el.child(div().text_size(11).text_color(t.blocked).child("changed on disk"))
        .child(this.button(`env-reload-${rel}`, "Reload (drops your edits)", (cx) => this.discard(rel, cx), t, { kind: "danger" })))
      .child(div().flex_none().text_size(11).font_family(mono()).text_color(t.dim).child(baseName(rel)));
    const box = v_flex().child(head);
    if (!open) return box;
    if (!rec?.doc) return box.child(this.note(rec?.error || "Not read yet.", t));
    const doc = rec.doc;
    if (doc.header) box.child(v_flex().px(26).pb(4).text_size(11).text_color(t.dim).children(doc.header.split("\n").map((l) => div().child(l || " "))));
    doc.entries.forEach((e, i) => box.child(this.row(rel, e, i, draft, t)));
    if (!doc.entries.length) box.child(div().px(26).py(4).text_size(12).text_color(t.dim).child("No keys yet."));
    const byEnv = {};
    for (const [name, path] of Object.entries(p.files)) {
      const d = this.recs.get(path)?.doc;
      if (d) byEnv[name] = { live: d.entries.filter((x) => x.on).map((x) => x.key), off: d.entries.filter((x) => !x.on).map((x) => x.key) };
    }
    const gaps = byEnv[tab] ? env.gapsOf(byEnv, tab) : [], fold = `${p.dir}|${tab}`, unfolded = this.gapsOpen.has(fold);
    if (gaps.length) {
      box.child(ui.row(`env-gaps-${rel}`, t, { depth: 1 }).cursor_pointer().text_size(12).text_color(t.muted)
        .on_click((_e, cx) => { this.settle(cx); this.foldGaps(p.dir, tab); cx.notify(); })
        .child(div().w(12).flex_none().text_color(t.dim).child(ui.icon(unfolded ? "chevron-down" : "chevron-right", 12)))
        .child(`${plural(gaps.length, "key")} only in other files`));
      if (unfolded) for (const g of gaps) box.child(this.gapRow(rel, g, t));
    }
    box.child(this.adding?.rel === rel ? this.addForm(t)
      : h_flex().pl(16).py(2).child(this.button(`env-add-${rel}`, [ui.icon("plus", 13), "Add key"], (cx) => this.startAdd(rel, cx), t, { kind: "ghost" })));
    return box;
  }

  keyWidth() { return Math.max(140, Math.min(320, Math.round(this.width * 0.36))); }

  // grow: in a row, take the room left; in a column, the full width.
  field(state, t, { grow = true } = {}) {
    return div().h(28).flex_none().px(8).flex().items_center().rounded(6).border_1().border_color(t.accent).bg(t.background).min_w(0)
      .when(grow, (el) => el.flex_1()).when(!grow, (el) => el.w_full())
      .child(Input.new(state).w_full().text_size(12).font_family(mono()));
  }

  row(rel, e, i, draft, t) {
    const ed = this.editing?.rel === rel && this.editing.index === i ? this.editing.field : null;
    const changed = Boolean(draft?.changed.has(e.key));
    const multi = e.end - e.line > 1;
    const shownValue = e.value === "" ? "(empty)" : this.shown ? (multi ? e.value.split("\n")[0] + " …" : e.value) : MASK;
    const keyCell = ed === "key" ? this.field(this.cell, t, { grow: false })
      : div().id(`env-k-${rel}-${i}`).min_w(0).truncate().font_family(mono()).text_size(12).cursor_pointer()
        .text_color(e.on ? (e.overridden ? t.dim : t.foreground) : t.dim).when(!e.on || e.overridden, (el) => el.line_through())
        .on_click((_e, cx) => this.startEdit(rel, i, "key", cx)).child(e.key);
    const valueCell = ed === "value" ? this.field(this.cell, t, { grow: false })
      : div().id(`env-v-${rel}-${i}`).flex_1().min_w(0).truncate().font_family(mono()).text_size(12).cursor_pointer()
        .text_color(e.value === "" || !e.on ? t.dim : t.foreground).hover((s) => s.bg(t.hover)).rounded(4).px(4)
        .on_click((_e, cx) => this.startEdit(rel, i, "value", cx)).child(shownValue);
    const notes = [e.overridden ? "overridden below" : "", !e.on ? "off" : "", multi ? "several lines" : ""].filter(Boolean).join(" · ");
    return h_flex().pl(8).pr(4).py(4).gap(8).items_start().rounded(6).when(ed !== null, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
      .child(div().w(12).h(20).flex().flex_none().items_center().justify_center()
        .child(changed ? div().size(7).rounded(4).bg(t.accent) : e.on ? div() : div().size(7).rounded(4).border_1().border_color(t.dim)))
      .child(v_flex().w(this.keyWidth()).flex_none().min_w(0).gap(1).pt(ed === "key" ? 0 : 3)
        .child(keyCell)
        .when(Boolean(e.description), (el) => el.children(e.description.split("\n").map((l) => div().whitespace_normal().text_size(11).text_color(t.dim).child(l || " ")))))
      .child(v_flex().flex_1().min_w(0).gap(1).pt(ed === "value" ? 0 : 2)
        .child(valueCell)
        .when(Boolean(notes), (el) => el.child(div().px(4).text_size(10).text_color(t.dim).child(notes))))
      .child(h_flex().flex_none().gap(2).items_center()
        .when(!multi || !e.on, (el) => el.child(this.button(`env-on-${rel}-${i}`, e.on ? "Turn off" : "Turn on", (cx) => this.toggle(rel, i, cx), t, { kind: "ghost" })))
        .child(ui.iconButton(`env-x-${rel}-${i}`, "x", "Remove key", (_e, cx) => { cx.stop_propagation(); this.act(cx, (cx) => this.remove(rel, i, cx)); }, t)));
  }

  gapRow(rel, g, t) {
    return h_flex().pl(8).pr(4).py(2).gap(8).items_center().rounded(6)
      .child(div().w(12).flex_none())
      .child(div().w(this.keyWidth()).flex_none().min_w(0).truncate().font_family(mono()).text_size(12).text_color(t.dim).child(g.key))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(`missing here (in ${g.in.join(", ")})`))
      .child(this.button(`env-gap-${rel}-${g.key}`, [ui.icon("plus", 13), "Add"], (cx) => this.addGap(rel, g.key, cx), t, { kind: "ghost" }));
  }

  addForm(t) {
    return v_flex().mx(8).p(8).gap(8).rounded(6).bg(t.raised).border_1().border_color(t.border)
      .child(h_flex().gap(6).items_center()
        .child(div().w(this.keyWidth()).flex_none().child(this.field(this.addKey, t, { grow: false })))
        .child(this.field(this.addValue, t)))
      .child(h_flex().gap(6).items_center()
        .child(this.field(this.addDesc, t))
        .child(this.button("env-add-cancel", "Cancel", (cx) => this.cancelAdd(cx), t, { kind: "ghost" }))
        .child(this.button("env-add-ok", "Add", (cx) => this.addSubmit(cx), t, { kind: "primary" })));
  }
}
