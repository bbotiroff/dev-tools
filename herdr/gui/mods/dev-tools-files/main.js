// dev-tools: Herdr's Files (cloned with `mod.clone files`), turned into a small
// editor in the spirit of VS Code: the tree of the focused terminal's project
// beside the files you open, as tabs you can edit and save, plus new file, new
// folder, rename and delete (to the Trash). Herdr's tree is kept as it was
// (lazy listing, hidden files, git marks, the shared git scans); its refresh
// runs only while the panel is drawn. A Save never writes over a file that
// changed on disk since it was read, unless you choose Overwrite.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, writeTextFile, watchFolder, theme, settings, window, layout, run, checking, nextCommand, appHome } from "herdr";
import * as tabs from "./tabs.js";
import { makeUI } from "./ui.js";
import { clampWidth, keyName } from "./util.js";

const ui = makeUI("dev-tools-files");

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}

const PER_FOLDER = 500, TOTAL = 5000;

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows") return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

// ------------------------------------------------------------ dev-tools additions

// The project of a folder: its git top (each worktree its own), looked up once
// per folder and again in the background after 30 s (a folder can become a
// repository), else the folder itself.
const tops = new Map(); // `${on}\n${cwd}` -> { top: string | null | undefined, at, looking }
const MAX_CHARS = 400000;
const SYNTAX = (t) => ({ keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 });
const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);
const errText = (e) => String(e?.message ?? e);

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

// A file's permission bits and whether it is a symlink (macOS stat), or null.
async function fileInfo(path) {
  const r = await exec("stat", ["-f", "%Lp %HT", path], { timeout: 5000 }).catch(() => null);
  if (r?.code !== 0) return null;
  const [mode, ...type] = r.stdout.trim().split(" ");
  return { mode, link: type.join(" ") === "Symbolic Link" };
}

// Writes `text` only if the file still holds `expected` (null: only if it is
// not there). Through a symlink, the file it points to is written (the link
// stays); the file's mode is put back if the write changed it.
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

async function exists(path) {
  const r = await exec("sh", ["-c", 'test -e "$1" || test -L "$1"', "sh", path], { timeout: 5000 }).catch(() => null);
  return r?.code === 0;
}

const freshWorkspace = () => ({ tabs: [], active: null, selected: null, view: "tree" });
const TREE_WIDTH = 280; // the tree's width until it is dragged

// Review's keys, where Files has the same thing to do (shown by ? and the header's Keys).
const KEYS = [
  ["j k ↓ ↑", "Move in the tree"],
  ["← →", "Fold, or go up to the folder; unfold, or go into it"],
  ["Enter", "On a folder: fold or unfold it. On a file: open it and type in it"],
  ["Esc", "From the file back to the tree"],
  ["⌘S", "Save the file"],
  ["z", "Full width: cover the terminals with Files, or put them back"],
  ["?", "Show these keys"],
  ["Drag the divider", "Make the tree narrower or wider; double-click it for the usual width"],
];

export default class Files extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.ws = freshWorkspace(); // this root's tabs, active tab, selected row, and (narrow) which side shows
    this.docs = new Map();      // `${on}\n${absolute path}` -> an open file (see openFile)
    this.width = 900; this.flash = "";
    this.naming = null;         // { kind: "file" | "folder" | "rename", dir, from }
    this.confirming = null;     // { path, dir }: delete, waiting for Move to Trash
    this.closing = null;        // a tab with edits, waiting for Save / Discard / Cancel
    this.handle = cx.focus_handle();
    this.treeScroll = ScrollHandle.new();
    this.editing = false;       // an editor has the keyboard (the tree's keys wait)
    this.keysOpen = false;      // the box of keys (?)
    // The tree's width as dragged (null: TREE_WIDTH), kept over a restart.
    this.split = { want: Number(localStorage.getItem("treeWidth")) || null, drag: null };
    this.nameInput = InputState.new({ placeholder: "name" });
    this.nameInput.on("submit", (_e, cx) => this.act(cx, (cx) => this.submitName(cx)));
    if (checking()) return;
    // Herdr's Files refreshes from this timer; here the timer only asks for a
    // drawing when a refresh is due, and render refreshes: a hidden panel reads nothing.
    cx.timer.every(500, (cx) => { this.trackWindow(); if (this.refreshDue()) cx.notify(); });
    cx.spawn(async (cx) => {
      this.testing = (await readTextFile(`${appHome()}/data/dev-tools-files/test-commands`).catch(() => null)) !== null;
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

  // ------------------------------------------------------------ where: the project of the focused folder

  // The panel's place once its project is known ({ key, root, on }), else null
  // (the lookup has started). Herdr's Files roots at the pane's folder.
  place(cx) {
    const loc = location();
    if (!loc.cwd) return { key: JSON.stringify({ root: null, on: loc.on, space: loc.space }), root: null, on: loc.on };
    const k = `${loc.on ?? ""}\n${loc.cwd}`;
    let hit = tops.get(k);
    if (!hit) { hit = { top: undefined, at: 0, looking: false }; tops.set(k, hit); }
    if (!hit.looking && Date.now() - hit.at > 30000) {
      hit.looking = true;
      cx.spawn(async (cx) => {
        const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: loc.cwd, on: loc.on, timeout: 5000 }).catch(() => null);
        const top = r?.code === 0 ? r.stdout.trim() || null : null, changed = top !== hit.top;
        Object.assign(hit, { top, at: Date.now(), looking: false });
        if (changed) cx.notify();
      });
    }
    if (hit.top === undefined) return null;
    const root = hit.top || loc.cwd;
    return { key: JSON.stringify({ root, on: loc.on, space: loc.space }), root, on: loc.on };
  }

  // The key of where the panel should be now, without starting a lookup.
  keyNow() {
    const loc = location();
    if (!loc.cwd) return JSON.stringify({ root: null, on: loc.on, space: loc.space });
    const top = tops.get(`${loc.on ?? ""}\n${loc.cwd}`)?.top;
    if (top === undefined) return `?${loc.cwd}`;
    return JSON.stringify({ root: top || loc.cwd, on: loc.on, space: loc.space });
  }

  // ------------------------------------------------------------ Herdr's tree (refresh made render-driven)

  trackWindow() {
    const active = window()?.active !== false, context = this.context;
    if (context && active && this.windowActive === false && (context.dirtyAt || !context.watch)) context.catchUp = true;
    this.windowActive = active;
  }

  refreshDue() {
    const context = this.context;
    if (!context || window()?.active === false || this.loading) return false;
    const now = Date.now();
    return Boolean(context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt);
  }

  refreshIfDue(cx) {
    this.trackWindow();
    if (this.refreshDue()) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async (cx) => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            cx.notify(); // render refreshes, if the panel is drawn
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && this.keyNow() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? `${root}/${path}` : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const place = this.place(cx);
    if (!place) return; // looking up the project
    const { root: cwd, on } = place, next = place.key;
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, ws: this.ws });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.error = null; this.limited = false;
      this.ws = saved?.ws ?? freshWorkspace();
      this.naming = null; this.confirming = null; this.closing = null;
      this.loading = false;
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    console.log("[dev-tools-files] refresh"); // counted in scratch tests; no paths or contents
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[`${root}/${entry.slice(3)}`] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
        await this.recheckDocs(context);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  // Lists the open folders again soon (after a file operation).
  reloadTree(cx) {
    if (!this.context) return;
    this.context.dirtyAt = Date.now() + 1;
    this.context.catchUp = true;
    cx.notify();
  }

  // ------------------------------------------------------------ open files

  docKey(path) { return `${this.on ?? ""}\n${this.root}/${path}`; }
  docOf(path) { return path === null ? null : this.docs.get(this.docKey(path)) ?? null; }
  unsavedDocs() { return this.ws.tabs.map((p) => this.docOf(p)).filter((d) => d?.dirty); }

  // Opens a file in a tab (or shows its tab). A doc: { rel, abs, on, state
  // (EditorState), base (the text as read, the Save's expected), shown (what
  // the editor was given), readonly, note, error, disk: "same" | "changed" |
  // "deleted", dirty }.
  async openFile(path, cx) {
    this.ws = { ...this.ws, ...tabs.openTab(this.ws.tabs, this.ws.active, path), view: "editor" };
    this.closing = null;
    const key = this.docKey(path);
    if (this.docs.has(key)) { cx.notify(); return; }
    const doc = { key, rel: path, abs: `${this.root}/${path}`, on: this.on, state: null, base: null, shown: null, readonly: true, note: "", error: "", disk: "same", dirty: false, loading: true };
    this.docs.set(key, doc);
    cx.notify();
    const text = await readTextFile(doc.abs, { on: doc.on }).catch(() => undefined);
    doc.loading = false;
    if (text === undefined) { doc.error = "Can't open this file: larger than 1 MiB (what Herdr reads) or unreadable."; return; }
    if (text === null) { doc.error = "This file is no longer there."; return; }
    if (text.includes("\0")) { doc.error = "Binary file · no text view."; return; }
    const truncated = text.length > MAX_CHARS;
    doc.base = text;
    doc.shown = truncated ? text.slice(0, MAX_CHARS) + "\n… (file truncated)" : text;
    doc.readonly = Boolean(doc.on) || truncated;
    doc.note = doc.on ? "Read-only: editing works on this computer's folders only." : truncated ? "Read-only: only the first 400,000 characters are shown." : "";
    doc.state = EditorState.new({ language: tabs.languageOf(path), value: doc.shown, readonly: doc.readonly, font_family: settings().font_family, syntax: SYNTAX(theme()) });
    doc.state.on("focus", () => { this.editing = true; });
    doc.state.on("blur", () => { this.editing = false; });
    doc.state.on("change", (_e, cx) => {
      const dirty = !doc.readonly && doc.state.value() !== doc.shown;
      if (dirty !== doc.dirty) { doc.dirty = dirty; cx.notify(); }
    });
  }

  // After each refresh of the tree: a tab without edits takes what is on disk
  // now; a tab with edits whose file changed (or went) is marked so.
  async recheckDocs(context) {
    for (const path of [...this.ws.tabs]) {
      const doc = this.docOf(path);
      if (!doc || !doc.state || doc.error) continue;
      const text = await readTextFile(doc.abs, { on: doc.on }).catch(() => undefined);
      if (text === undefined || this.context !== context || this.docOf(path) !== doc) continue;
      if (text === null) { doc.disk = "deleted"; continue; }
      if (text === doc.base) { doc.disk = "same"; continue; }
      if (!doc.dirty && !doc.readonly && doc.state.value() !== doc.shown) doc.dirty = true; // a change event missed
      if (doc.dirty) { doc.disk = "changed"; continue; }
      const truncated = text.length > MAX_CHARS;
      doc.base = text;
      doc.shown = truncated ? text.slice(0, MAX_CHARS) + "\n… (file truncated)" : text;
      doc.disk = "same";
      doc.state.set_value(doc.shown);
      doc.dirty = false;
    }
  }

  // Writes the tab's text if the file still holds what was read (or, with
  // overwrite, whatever it holds now). A file deleted on disk is created again.
  async save(path, cx, { overwrite = false } = {}) {
    const doc = this.docOf(path);
    if (!doc?.state || doc.readonly) return false;
    if (doc.disk === "changed" && !overwrite) { this.flash = `${doc.rel} changed on disk: Reload, or Overwrite to keep yours.`; return false; }
    const text = doc.state.value();
    let expected = doc.disk === "deleted" ? null : doc.base;
    if (overwrite) expected = await readTextFile(doc.abs).catch(() => null);
    try {
      await writeKeeping(doc.abs, text, expected);
    } catch (e) {
      const now = await readTextFile(doc.abs).catch(() => undefined);
      if (now !== undefined && now !== expected) { doc.disk = now === null ? "deleted" : "changed"; this.flash = `${doc.rel} changed on disk: not saved.`; }
      else this.flash = `${doc.rel} not saved: ${errText(e)}`;
      return false;
    }
    doc.base = text; doc.shown = text; doc.disk = "same"; doc.dirty = false;
    this.flash = `Saved ${doc.rel}.`;
    this.reloadTree(cx); // its git mark
    return true;
  }

  async saveAll(cx) {
    const saved = [];
    for (const doc of this.unsavedDocs()) if (await this.save(doc.rel, cx)) saved.push(doc.rel);
    if (saved.length > 1) this.flash = `Saved ${saved.join(", ")}.`;
  }

  // Drops the tab's edits for what is on disk now.
  async reload(path, cx) {
    const doc = this.docOf(path);
    if (!doc?.state) return;
    const text = await readTextFile(doc.abs, { on: doc.on }).catch(() => undefined);
    if (text === undefined || text === null) { this.flash = `${doc.rel} can't be read now.`; return; }
    doc.base = text;
    doc.shown = text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) + "\n… (file truncated)" : text;
    doc.state.set_value(doc.shown);
    doc.disk = "same"; doc.dirty = false;
    cx.notify();
  }

  // Closes a tab; one with edits asks first (Save / Discard / Cancel).
  closeTab(path, cx, { force = false } = {}) {
    const doc = this.docOf(path);
    if (doc?.dirty && !force) { this.ws.active = path; this.closing = path; cx.notify(); return; }
    this.ws = { ...this.ws, ...tabs.closeTab(this.ws.tabs, this.ws.active, path) };
    if (doc) { doc.state?.release(); this.docs.delete(doc.key); }
    if (this.closing === path) this.closing = null;
    if (!this.ws.tabs.length) this.ws.view = "tree";
    cx.notify();
  }

  // ------------------------------------------------------------ new, rename, delete

  startName(kind, cx) {
    if (this.on) { this.flash = "Files can be changed on this computer's folders only."; return; }
    const sel = this.ws.selected;
    if (kind === "rename" && !sel) return;
    this.confirming = null;
    this.naming = { kind, dir: kind === "rename" ? tabs.parentOf(sel.path) : tabs.targetDir(sel), from: kind === "rename" ? sel.path : null, wasDir: kind === "rename" && sel.dir };
    this.nameInput.set_value(kind === "rename" ? baseName(sel.path) : "");
    this.nameInput.focus();
    this.flash = "";
    cx.notify();
  }

  cancelName(cx) {
    this.naming = null;
    this.nameInput.blur();
    cx.notify();
  }

  async submitName(cx) {
    const n = this.naming;
    if (!n) return;
    const name = this.nameInput.value().trim(), bad = tabs.validName(name);
    if (bad) { this.flash = bad; return; }
    const rel = tabs.joinPath(n.dir, name), abs = `${this.root}/${rel}`;
    if (n.kind === "rename" && rel === n.from) { this.cancelName(cx); return; }
    if (await exists(abs)) { this.flash = `${rel} is already there: nothing was changed.`; return; }
    try {
      if (n.kind === "file") await writeTextFile(abs, "", null);
      else if (n.kind === "folder") {
        const r = await exec("mkdir", [abs], { timeout: 5000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || "mkdir failed");
      } else {
        const from = `${this.root}/${n.from}`;
        const r = await exec("mv", ["-n", "--", from, abs], { timeout: 10000 });
        if (r.code !== 0 || !(await exists(abs)) || (await exists(from))) throw new Error(r.stderr.trim() || "the rename didn't happen");
        this.retarget(n.from, rel);
      }
    } catch (e) {
      this.flash = `${n.kind === "rename" ? "Not renamed" : "Not created"}: ${errText(e)}`;
      return;
    }
    this.naming = null;
    this.nameInput.blur();
    for (let d = n.dir; d; d = tabs.parentOf(d)) this.folders.add(d); // show where it is
    this.ws.selected = { path: rel, dir: n.kind === "folder" || n.wasDir };
    this.flash = n.kind === "rename" ? `Renamed ${n.from} to ${rel}.` : `Created ${rel}.`;
    this.reloadTree(cx);
    if (n.kind === "file") await this.openFile(rel, cx);
  }

  // After a rename: tabs, open files, open folders and the selection at or
  // under the old path take the new one (open files keep their edits).
  retarget(from, to) {
    const moved = tabs.renamePaths(this.ws.tabs, from, to);
    for (const [oldPath, newPath] of moved) {
      const doc = this.docOf(oldPath);
      if (!doc) continue;
      this.docs.delete(doc.key);
      Object.assign(doc, { rel: newPath, abs: `${this.root}/${newPath}`, key: this.docKey(newPath) });
      this.docs.set(doc.key, doc);
    }
    this.ws.tabs = this.ws.tabs.map((p) => moved.get(p) ?? p);
    if (moved.has(this.ws.active)) this.ws.active = moved.get(this.ws.active);
    if (moved.has(this.closing)) this.closing = moved.get(this.closing);
    const folders = tabs.renamePaths([...this.folders], from, to);
    for (const [oldPath, newPath] of folders) { this.folders.delete(oldPath); this.folders.add(newPath); this.entries.delete(oldPath); }
  }

  startDelete(cx) {
    if (this.on) { this.flash = "Files can be changed on this computer's folders only."; return; }
    const sel = this.ws.selected;
    if (!sel) return;
    const edited = this.unsavedDocs().filter((d) => tabs.under(d.rel, sel.path));
    if (edited.length) { this.flash = `Save or discard the edits in ${edited.map((d) => d.rel).join(", ")} first.`; cx.notify(); return; }
    this.naming = null;
    this.confirming = { path: sel.path, dir: sel.dir };
    cx.notify();
  }

  async confirmDelete(cx) {
    const c = this.confirming;
    if (!c) return;
    const edited = this.unsavedDocs().filter((d) => tabs.under(d.rel, c.path));
    if (edited.length) { this.confirming = null; this.flash = `Save or discard the edits in ${edited.map((d) => d.rel).join(", ")} first.`; return; }
    const r = await exec("/usr/bin/trash", ["-s", `${this.root}/${c.path}`], { timeout: 30000 }).catch((e) => ({ code: 1, stderr: errText(e) }));
    if (r.code !== 0) { this.flash = `Not moved to the Trash: ${r.stderr?.trim() || `trash exited with ${r.code}`}`; return; }
    for (const path of this.ws.tabs.filter((p) => tabs.under(p, c.path))) this.closeTab(path, cx, { force: true });
    for (const folder of [...this.folders]) if (tabs.under(folder, c.path)) { this.folders.delete(folder); this.entries.delete(folder); }
    this.confirming = null;
    this.ws.selected = null;
    this.flash = `Moved ${c.path} to the Trash.`;
    this.reloadTree(cx);
  }

  // ------------------------------------------------------------ full width (as review-me does it)

  isWide() { return findNode(layout(), "main")?.hidden === true; }

  toggleWide() {
    const root = layout(), main = findNode(root, "main"), panel = findNode(root, "panel");
    if (!main || !panel) { this.flash = "This layout has no terminals to cover."; return; }
    if (main.hidden) {
      run("layout.show", { id: "main" });
      const px = Math.round(Math.min(this.panelWidth ?? 900, Math.max(280, this.width - 360)));
      run("layout.resize", { id: "panel", px });
    } else {
      this.panelWidth = panel.size?.px ?? null;
      run("layout.hide", { id: "main" });
      run("layout.resize", { id: "panel", weight: 1 });
    }
  }

  // ------------------------------------------------------------ test commands

  // Only while $HERDR_APP_HOME/data/dev-tools-files/test-commands exists (a
  // scratch app's): dev-tools-files.<name>:<argument>, URL-encoded.
  async testCommand(command, cx) {
    const cut = command.indexOf(":"), name = cut < 0 ? command : command.slice(0, cut), arg = cut < 0 ? "" : decodeURIComponent(command.slice(cut + 1));
    const active = this.ws.active;
    switch (name) {
      case "open": await this.openFile(arg, cx); break;
      case "folder": this.ws.selected = { path: arg, dir: true }; if (!this.folders.has(arg)) this.toggle(arg, cx); break;
      case "select": this.ws.selected = arg ? { path: arg, dir: this.entriesDir(arg) } : null; break;
      case "tab": this.ws = { ...this.ws, active: arg, view: "editor" }; break;
      case "type": { const doc = this.docOf(active); if (doc?.state) { doc.state.set_value(arg); doc.dirty = !doc.readonly && arg !== doc.shown; } break; }
      case "typing": { const doc = this.docOf(active); if (doc?.state) doc.state.replace(arg); break; } // as typing would: the change event sets dirty
      case "save": await this.save(active, cx); break;
      case "saveall": await this.saveAll(cx); break;
      case "overwrite": await this.save(active, cx, { overwrite: true }); break;
      case "reload": await this.reload(active, cx); break;
      case "close": this.closeTab(arg || active, cx); break;
      case "discard": this.closeTab(this.closing, cx, { force: true }); break;
      case "keep": this.closing = null; break;
      case "newfile": this.startName("file", cx); this.nameInput.set_value(arg); await this.submitName(cx); break;
      case "newfolder": this.startName("folder", cx); this.nameInput.set_value(arg); await this.submitName(cx); break;
      case "rename": this.startName("rename", cx); this.nameInput.set_value(arg); await this.submitName(cx); break;
      case "ask": this.startName(arg || "file", cx); break;
      case "delete": this.startDelete(cx); break;
      case "confirm": await this.confirmDelete(cx); break;
      case "cancel": this.naming = null; this.confirming = null; break;
      case "view": this.ws.view = arg; break;
      case "wide": this.toggleWide(); break;
      case "key": if (!this.key(arg, cx)) throw new Error(`not a tree key: ${arg}`); break;
      case "width": if (arg === "reset") this.resetTreeWidth(); else { this.split.drag = { x: 0, from: this.treeWidth() }; this.setTreeWidth(Number(arg)); this.splitRelease(cx); } break;
      case "editfocus": {
        // As a click into the open file: the editor takes the keyboard; the tree's keys must then wait.
        this.docOf(active)?.state?.focus();
        await cx.sleep(50);
        console.log("[dev-tools-files] editfocus", JSON.stringify({ panelFocused: this.handle.is_focused(), editing: this.editing }));
        break;
      }
      case "treefocus": this.focusPanel(); await cx.sleep(50); console.log("[dev-tools-files] treefocus", JSON.stringify({ panelFocused: this.handle.is_focused(), editing: this.editing })); break;
      case "state": {
        const docs = this.ws.tabs.map((p) => { const d = this.docOf(p); return { p, dirty: d?.dirty, disk: d?.disk, ro: d?.readonly, err: d?.error || undefined }; });
        console.log("[dev-tools-files] state", JSON.stringify({ root: this.root, active: this.ws.active, selected: this.ws.selected, docs, naming: Boolean(this.naming), confirming: Boolean(this.confirming), closing: this.closing, flash: this.flash, width: Math.round(this.width), tree: this.treeWidth(), want: this.split.want, keysOpen: this.keysOpen, editing: this.editing, open: [...this.folders] }));
        break;
      }
      default: throw new Error(`unknown test command ${name}`);
    }
  }

  entriesDir(path) {
    return (this.entries.get(tabs.parentOf(path)) ?? []).find((e) => e.name === baseName(path))?.dir ?? false;
  }

  // ------------------------------------------------------------ drawing

  // The panel takes the keyboard (for its keys) from a click in the header or
  // the tree; never from a click into an editor, which keeps it, nor while the
  // name box is open.
  focusPanel() {
    if (this.naming) return;
    this.editing = false; // the editor gives the keyboard up (a closed tab's editor sends no blur)
    this.handle.focus();
  }

  // ------------------------------------------------------------ the tree's keys

  treeRows() { return tabs.visibleRows(this.entries, this.folders, { total: TOTAL }); }

  // A key while the tree has the keyboard: true when it was one of the tree's.
  key(name, cx) {
    const rows = this.treeRows(), at = this.ws.selected?.path ?? null;
    switch (name) {
      case "j": case "down": this.selectRow(tabs.moveFrom(rows, at, 1), rows); return true;
      case "k": case "up": this.selectRow(tabs.moveFrom(rows, at, -1), rows); return true;
      case "left": {
        const to = tabs.leftOf(rows, at, this.folders);
        if (to?.fold) this.toggle(to.fold, cx); else if (to?.select) this.selectRow(to.select, rows);
        return true;
      }
      case "right": {
        const to = tabs.rightOf(rows, at, this.folders);
        if (to?.unfold) this.toggle(to.unfold, cx); else if (to?.select) this.selectRow(to.select, rows);
        return true;
      }
      case "enter": {
        const row = rows.find((r) => r.path === at);
        if (row?.dir) this.toggle(row.path, cx);
        else if (row) this.act(cx, (cx) => this.openAndEdit(row.path, cx));
        return true;
      }
      case "z": this.toggleWide(); return true;
      case "?": this.keysOpen = true; return true;
      default: return false;
    }
  }

  selectRow(path, rows) {
    const i = rows.findIndex((r) => r.path === path);
    if (i < 0) return;
    this.ws.selected = { path, dir: rows[i].dir };
    this.treeScroll.scroll_to_item(i);
  }

  // Enter on a file: open it, and once it has drawn, type in it (a file that
  // can't be shown keeps the keyboard in the tree).
  async openAndEdit(path, cx) {
    await this.openFile(path, cx);
    await cx.sleep(1);
    const doc = this.docOf(path);
    if (doc?.state && !doc.error && this.ws.active === path) doc.state.focus();
  }

  // ------------------------------------------------------------ the divider

  treeWidth() { return clampWidth(this.split.want ?? TREE_WIDTH, this.width); }
  setTreeWidth(px) { this.split.want = clampWidth(px, this.width); }

  resetTreeWidth() {
    this.split = { want: null, drag: null };
    try { localStorage.removeItem("treeWidth"); } catch { /* not kept */ }
  }

  splitPress(e) {
    if (e.click_count === 2) { this.resetTreeWidth(); return; }
    this.split.drag = { x: e.position?.x ?? 0, from: this.treeWidth() };
  }

  splitMove(e, cx) {
    const d = this.split.drag;
    if (!d) return;
    if (e.pressed_button !== "left") { this.splitRelease(cx); return; } // let go outside the window
    const zoom = Number(settings().zoom) || 1;
    this.setTreeWidth(d.from + ((e.position?.x ?? d.x) - d.x) / zoom);
    cx.notify();
  }

  splitRelease(cx) {
    if (!this.split.drag) return;
    this.split.drag = null;
    if (this.split.want) try { localStorage.setItem("treeWidth", String(this.split.want)); } catch { /* not kept */ }
    cx.notify();
  }

  // The tree's rows, drawn in tabs.visibleRows' order (a row's index is its
  // place for treeScroll).
  rows(t) {
    return this.treeRows().map((entry) => {
      const { path, open, depth } = entry, mark = this.marks[`${this.root}/${path}`];
      const selected = this.ws.selected?.path === path, edited = !entry.dir && this.docOf(path)?.dirty;
      return ui.row(`file-${path}`, t, { selected, depth }).cursor_pointer()
        .on_click((_e, cx) => {
          this.ws.selected = { path, dir: entry.dir };
          if (entry.dir) this.toggle(path, cx);
          else this.act(cx, (cx) => this.openFile(path, cx));
        })
        .child(entry.dir ? div().w(12).flex_none().text_color(t.dim).child(ui.icon(open ? "chevron-down" : "chevron-right", 12)) : div().w(12).flex_none())
        .child(div().flex_none().text_color(t.dim).child(ui.icon(entry.dir ? "folder" : "file", 14)))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(edited), el => el.child(div().size(7).rounded(4).bg(t.accent)))
        .when(Boolean(mark), el => el.child(div().w(12).flex_none().text_size(11).font_family(settings().font_family).text_color(ui.statusColor(mark, t)).child(mark)));
    });
  }

  // A shared-look button whose click runs `act` as a task.
  button(id, label, act, t, opts = {}) {
    return ui.button(id, label, (_e, cx) => { cx.stop_propagation(); this.act(cx, act); }, t, opts);
  }

  // A message across the editor with its choices (unsaved edits, changed on disk).
  bar(t, colour, text, buttons) {
    return h_flex().flex_none().min_h(44).px(12).py(6).gap(8).items_center().border_b(1).border_color(t.border).bg(t.raised).text_size(12)
      .child(div().flex_1().min_w(0).text_color(colour).child(text)).children(buttons);
  }

  render(cx) {
    if (this.keyNow() !== this.context?.key && !this.naming && !this.confirming) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme(), mode = tabs.splitMode(this.width);
    const showTree = mode === "split" || this.ws.view !== "editor" || !this.ws.tabs.length;
    const showEditor = mode === "split" || !showTree;
    return ui.frame(t, true).id("files").relative()
      .track_focus(this.handle)
      .on_size_change((size, cx) => {
        const width = size.width / (Number(settings().zoom) || 1);
        if (Math.abs(width - this.width) >= 1) { this.width = width; cx.notify(); }
      })
      .on_key_down((e, cx) => {
        if (e.keystroke === "cmd-s" || e.keystroke === "ctrl-s") { cx.stop_propagation(); this.act(cx, (cx) => this.save(this.ws.active, cx)); }
        else if (e.key === "escape" && (this.naming || this.confirming || this.closing)) { cx.stop_propagation(); this.naming = null; this.confirming = null; this.closing = null; this.nameInput.blur(); cx.notify(); }
        else if (this.keysOpen) { cx.stop_propagation(); this.keysOpen = false; cx.notify(); }
        // Esc in a file goes back to the tree (when the editor lets Esc through):
        // inside the panel but not on it, with no name box or question open, is an editor.
        else if (e.key === "escape" && !this.handle.is_focused()) { cx.stop_propagation(); this.focusPanel(); cx.notify(); }
        // The tree's keys only while the panel itself has the keyboard: never
        // what is typed into a file or the name box, which reaches here too.
        else if (this.handle.is_focused() && !this.editing && !this.naming && !this.confirming && !this.closing && this.key(keyName(e), cx)) { cx.stop_propagation(); cx.notify(); }
      })
      .on_window_mouse_move((e, cx) => this.splitMove(e, cx))
      .on_window_mouse_up("left", (_e, cx) => this.splitRelease(cx))
      .child(this.header(t))
      .child(h_flex().flex_1().min_h(0).relative()
        .when(showTree, (el) => el.child(this.treeColumn(t, mode)))
        .when(showEditor, (el) => el.child(this.editorColumn(t, mode)))
        .when(mode === "split", (el) => el.child(ui.splitHandle("files-split", t, { at: this.treeWidth(), active: Boolean(this.split.drag), onDown: (e, cx) => { this.splitPress(e); cx.notify(); } }))))
      .when(Boolean(this.flash), (el) => el.child(div().px(14).py(6).border_t(1).border_color(t.border).text_size(12).text_color(t.muted).child(this.flash)))
      .when(this.keysOpen, (el) => el.child(this.keysBox(t)));
  }

  // The keys, over the panel, as Review shows its own; any key or a click closes it.
  keysBox(t) {
    const narrow = this.width < 600;
    return div().absolute().inset_0().p(16).flex().items_center().justify_center().bg("#00000066")
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.keysOpen = false; this.focusPanel(); cx.notify(); })
      .child(v_flex().w(Math.max(260, Math.min(560, this.width - 32))).min_w(0).p(16).gap(8).rounded(10).bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_lg()
        .child(div().font_semibold().child("Keys"))
        .child(v_flex().gap(4).children(KEYS.map(([k, what]) => h_flex().gap(12).text_size(12).items_start()
          .child(div().w(narrow ? 90 : 140).flex_none().text_color(t.accent).child(k))
          .child(div().flex_1().min_w(0).text_color(t.foreground).child(what)))))
        .child(div().text_size(11).text_color(t.dim).child("Any key closes this.")));
  }

  header(t) {
    const active = this.docOf(this.ws.active), unsaved = this.unsavedDocs().length;
    const wide = this.isWide(), canWide = Boolean(findNode(layout(), "main"));
    return ui.header(t, {
      title: "Files",
      context: this.root?.split(/[\\/]/).pop() ?? "",
      view: [
        canWide && ui.iconButton("files-wide", wide ? "exit-full" : "full", wide ? "Exit full width (z)" : "Full width (z)", () => this.toggleWide(), t),
        ui.iconButton("files-keys", "help", "Keys (?)", (_e, cx) => { this.keysOpen = true; cx.notify(); }, t),
      ],
      secondary: unsaved > 1 ? this.button("files-save-all", `Save all (${unsaved})`, (cx) => this.saveAll(cx), t) : null,
      primary: this.button("files-save", "Save", (cx) => this.save(this.ws.active, cx), t,
        { kind: "primary", enabled: Boolean(active?.state && !active.readonly && (active.dirty || active.disk === "deleted")) }),
    }).on_mouse_down("left", () => this.focusPanel());
  }

  treeColumn(t, mode) {
    const sel = this.ws.selected, local = !this.on && Boolean(this.root);
    const tool = (id, name, tip, act, enabled = true) => ui.iconButton(id, name, tip, (_e, cx) => this.act(cx, act), t, { enabled: enabled && local });
    const column = v_flex().min_h(0).h_full()
      .on_mouse_down("left", () => this.focusPanel())
      .when(mode === "split", (el) => el.w(this.treeWidth()).flex_none().border_r(1).border_color(t.border))
      .when(mode !== "split", (el) => el.flex_1().min_w(0))
      .child(ui.toolbar(t)
        .child(tool("files-new", "file-plus", "New file", (cx) => this.startName("file", cx)))
        .child(tool("files-new-folder", "folder-plus", "New folder", (cx) => this.startName("folder", cx)))
        .child(div().flex_1())
        .child(tool("files-rename", "pencil", "Rename", (cx) => this.startName("rename", cx), Boolean(sel)))
        .child(tool("files-delete", "trash", "Move to Trash", (cx) => this.startDelete(cx), Boolean(sel))));
    if (this.naming) {
      const n = this.naming, where = n.dir || this.root?.split("/").pop() || "";
      column.child(v_flex().flex_none().p(8).gap(8).border_b(1).border_color(t.border).bg(t.raised)
        .child(div().text_size(12).text_color(t.muted).child(n.kind === "rename" ? `Rename ${n.from}` : `New ${n.kind} in ${where}`))
        .child(div().h(28).w_full().px(8).flex().items_center().rounded(6).border_1().border_color(t.accent).bg(t.background)
          .child(Input.new(this.nameInput).w_full().text_size(13)))
        .child(h_flex().gap(6).items_center().child(div().flex_1())
          .child(this.button("files-name-cancel", "Cancel", (cx) => this.cancelName(cx), t, { kind: "ghost" }))
          .child(this.button("files-name-ok", n.kind === "rename" ? "Rename" : "Create", (cx) => this.submitName(cx), t, { kind: "primary" }))));
    }
    if (this.confirming) {
      const c = this.confirming;
      column.child(v_flex().flex_none().p(8).gap(8).border_b(1).border_color(t.border).bg(t.raised)
        .child(div().text_size(12).child(`Move ${c.path}${c.dir ? " and everything in it" : ""} to the Trash?`))
        .child(h_flex().gap(6).items_center().child(div().flex_1())
          .child(this.button("files-trash-cancel", "Cancel", () => { this.confirming = null; }, t, { kind: "ghost" }))
          .child(this.button("files-trash-ok", "Move to Trash", (cx) => this.confirmDelete(cx), t, { kind: "danger" }))));
    }
    return column.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).track_scroll(this.treeScroll).children(this.rows(t))
      .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
      .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total"))));
  }

  editorColumn(t, mode) {
    const names = tabs.displayNames(this.ws.tabs), doc = this.docOf(this.ws.active), font = settings();
    const tabBar = ui.toolbar(t).id("files-tabs").overflow_x_scroll()
      .when(mode !== "split", (el) => el.child(this.button("files-back", [ui.icon("chevron-left", 12), "Files"], () => { this.ws.view = "tree"; }, t, { kind: "ghost" })))
      .children(this.ws.tabs.map((p) => ui.tab(`files-tab-${p}`, names.get(p) ?? p, t, {
        active: p === this.ws.active, dirty: Boolean(this.docOf(p)?.dirty),
        onClick: (_e, cx) => { this.ws = { ...this.ws, active: p, view: "editor" }; this.closing = null; cx.notify(); },
        onClose: (_e, cx) => this.closeTab(p, cx),
      })));
    const column = v_flex().flex_1().min_w(0).min_h(0).h_full().child(tabBar);
    if (!doc) return column.child(div().p(16).text_size(12).text_color(t.dim).child(this.ws.tabs.length ? "" : "Open a file from the tree."));
    if (this.closing === doc.rel) column.child(this.bar(t, t.foreground, `${baseName(doc.rel)} has unsaved edits.`, [
      this.button("files-close-cancel", "Cancel", () => { this.closing = null; }, t, { kind: "ghost" }),
      this.button("files-close-discard", "Discard", (cx) => this.closeTab(doc.rel, cx, { force: true }), t),
      this.button("files-close-save", "Save", async (cx) => { if (await this.save(doc.rel, cx)) this.closeTab(doc.rel, cx, { force: true }); }, t, { kind: "primary" })]));
    if (doc.disk === "changed") column.child(this.bar(t, t.blocked, "This file changed on disk since you opened it.", [
      this.button("files-reload", "Reload (drop mine)", (cx) => this.reload(doc.rel, cx), t),
      this.button("files-overwrite", "Overwrite (keep mine)", (cx) => this.save(doc.rel, cx, { overwrite: true }), t, { kind: "danger" })]));
    if (doc.disk === "deleted") column.child(this.bar(t, t.blocked, "This file was deleted on disk. Save creates it again.", []));
    if (doc.note) column.child(div().flex_none().px(12).py(6).border_b(1).border_color(t.border).text_size(11).text_color(t.dim).child(doc.note));
    if (doc.loading) return column.child(div().p(16).text_size(12).text_color(t.dim).child("Loading file…"));
    if (doc.error) return column.child(div().p(16).text_size(12).text_color(t.dim).child(doc.error));
    return column.child(Editor.new(doc.state).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0));
  }
}
