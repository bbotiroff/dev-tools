// review-me for the Herdr desktop app: the review-me plugin's diff review,
// as a pane beside your agent. Same scopes, list, diff, comments, staging,
// commit and send as the terminal pane, with the same keys; the mouse works
// too. Everything that touches the repository goes through the plugin's own
// binary (engine.js); this file draws and handles keys.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list, VirtualListScrollHandle, ScrollHandle, TextareaState, Textarea } from "gpui-base";
import { exec, focused, panes, agents, spaces, run, theme, settings, nextCommand, readTextFile, watchFolder, checking, window, props, layout } from "herdr";
import * as core from "./core.js";
import { makeUI } from "./ui.js";
import { clampWidth, keyName } from "./util.js";

const ui = makeUI("review-me");
import { Engine, EngineError, settingsOf } from "./engine.js";

// Turn starts seen by any copy: the first copy to see an agent start working
// records the turn, the others see the status already noted.
const TURNS = (globalThis[Symbol.for("review-me.turns.v1")] ??= { status: new Map(), busy: new Set() });

const SCOPES = [
  { kind: "uncommitted", key: "u", label: "Uncommitted" },
  { kind: "branch", key: "b", label: "Branch" },
  { kind: "last-turn", key: "t", label: "Last turn" },
  { kind: "commits", key: "g", label: "Commits" },
];
const VIEWS = ["auto", "unified", "split"];
const NARROW = 760; // below this the list and the diff take turns
const HELP = [
  ["j k ↓ ↑", "Move in the list or the diff"],
  ["PageDown PageUp, Home End", "Move a page; first and last"],
  ["Enter, Tab", "Into the diff; Tab also goes back. On a folder, Enter folds or unfolds it"],
  ["Space", "In the list, uncommitted scope: stage, or unstage what is staged"],
  ["Esc", "Drop a selection; back to the list"],
  ["] [", "Next and previous change"],
  ["f F", "Next and previous file"],
  ["← →", "In the list: fold or go up, unfold or go in. In the diff: scroll sideways"],
  ["|", "Diff view: auto, unified, split"],
  ["u b t g", "Scope: uncommitted, branch, last turn, commits"],
  ["B, G", "Pick the base branch; pick commits"],
  ["r", "Refresh"],
  ["v", "Select lines; in the list, several rows to stage together"],
  ["Mouse", "Drag over lines, or Shift-click, to comment on them; double-click comments on one line"],
  ["Swipe sideways, Shift+wheel", "Scroll the diff sideways"],
  ["Drag the divider", "Make the list narrower or wider; double-click it for the width that fits the names"],
  ["c", "Comment on the line or the selection: the box opens under the lines"],
  ["e, d", "Edit, delete the comment under the cursor"],
  ["n N", "Next and previous comment"],
  ["l", "List all comments"],
  ["s", "Send the unsent comments to the agent in this tab (pasted, not submitted)"],
  ["C", "Commit what is staged; p in its question picks another program. After a refused commit, C reopens your message"],
  ["s, in a refused commit's box", "Send what git and your hooks printed to the agent in this tab, to fix (pasted, not submitted)"],
  ["x", "Clear the comments already sent"],
  ["z", "Full width: fill the tab with the review, or put it back beside the agent"],
  ["?", "Show every key"],
  ["q", "Close the review"],
  ["⌘Enter", "In a comment or the commit message: save. Enter adds a line, Esc cancels"],
];

// In the side panel, q and z do what a panel can.
const PANEL_HELP = HELP.map(([k, what]) => k === "z" ? [k, "Full width: cover the terminals with the review, or put them back"]
  : k === "q" ? [k, "Close the side panel"]
  : k === "s" ? [k, "Send the unsent comments to the agent in the focused tab (pasted, not submitted)"] : [k, what]);

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// The comment box's buttons, drawn in a list row where nothing can listen for
// clicks: diffPress finds them by where they are. X: the row's padding (10),
// the box's left border (3) and padding (10).
const DRAFT_BUTTONS_X = 23, DRAFT_BUTTON_W = 104;

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

export default class Review extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    this.noticeScroll = ScrollHandle.new(); // a notice's lines, which a refused commit opens at their end
    // "pane": opened beside the agent (pane.split), it reviews that pane's folder
    // for good. "panel": the side panel of the dev-tools layout (props
    // {home: "panel"}); one copy lives as long as the layout, so it follows the
    // terminal that has the focus.
    this.panel = props()?.home === "panel";
    const space = spaces().find((s) => s.active);
    const focus = focused();
    const here = this.panel ? core.followed(focus, panes()) : { tab: focus?.tab ?? null, cwd: focus?.cwd ?? null };
    this.origin = { tab: here.tab, cwd: props()?.folder || here.cwd || space?.folder || null };
    this.followedCwd = this.origin.cwd;
    this.me = null;
    this.size = { width: 1000, height: 700 };
    this.folded = new Set();
    this.drag = null; // a mouse selection in the diff, while the button is down
    this.heights = []; // the diff rows' heights, as last drawn
    this.lastMessage = "";
    this.sending = 0;
    this.resetRepo();
    if (checking()) { this.problem = "Checking: the engine is not run."; return; }
    cx.spawn(async (cx) => {
      this.settings = await settingsOf();
      // Turns are noted for any folder, whether or not this review's own
      // repository opened, and every second, shown or not (a hidden copy's
      // timers keep running).
      this.turns = new Engine(this.settings, null);
      cx.timer.every(1000, (cx) => { this.watchTurns(cx); this.nudge(cx); });
      if (!this.origin.cwd) { this.problem = this.panel ? "No folder to review: click a terminal in a git repository." : "No folder to review: open the review from your agent's pane."; cx.notify(); return; }
      this.probing = true;
      try { await this.openRepo(this.origin.cwd, cx); } finally { this.probing = false; }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") { this.focusHere(); this.refreshSoon(cx); }
        else if (this.testing) {
          try { await this.testCommand(command, cx); } catch (e) { this.flash = this.errorText(e); }
        }
        cx.notify();
      }
    });
    cx.spawn(async () => {
      // Test commands (review-me.key:<key>) only where the config folder has a file gui-test-commands.
      const s = await settingsOf().catch(() => null);
      this.testing = Boolean(s && (await readTextFile(`${s.config_dir}/gui-test-commands`).catch(() => null)) !== null);
    });
    this.windowActive = window()?.active !== false;
  }

  // ------------------------------------------------------------ loading

  // Everything that belongs to one repository.
  resetRepo() {
    if (this.watching) { this.watching.live = false; for (const w of this.watching.pending) w.cancel(); }
    this.watching = null; // the folder watches of watchRepo
    this.dirtyAt = null; // the first change seen in the folder since the last load
    this.loadedAt = null; // when the last load ended, and how long it took (core.reloadDue)
    this.loadMs = 0;
    this.reloadQueued = false; // refreshSoon's reload is on its way
    this.nudgedAt = 0;
    this.engine = null;
    this.opened = null;
    this.problem = null;
    this.failedAt = null; // when the open of origin.cwd failed (core.openDue)
    this.area = "list";
    this.scope = { kind: "uncommitted" };
    this.view = "auto";
    this.base = "";
    this.lastBase = undefined;
    this.commitRange = null;
    this.changes = [];
    this.stagedPrint = "";
    this.turn = null;
    this.notice = "";
    this.listAt = 0;
    this.listAnchor = null;
    this.open = null; // key of the file whose diff shows
    this.diff = null; // the engine's answer for it
    this.diffJSON = "";
    this.rows = [];
    this.cursor = 0;
    this.anchor = null;
    this.hscroll = 0;
    this.hrest = 0; // pixels of a sideways swipe short of a column
    this.widest = 0; // the widest line of the diff, in columns
    this.textCols = 80; // columns of text the diff shows (drawn)
    // The list's width as dragged (null: sized by its names), kept over a restart.
    this.split = { want: Number(localStorage.getItem("listWidth")) || null, drag: null };
    this.comments = [];
    this.modal = null;
    this.flash = "";
    this.loading = false;
    this.reloadPending = false;
    this.jobs = 0;
  }

  // Opens the repository a folder is in. In the panel, a folder of the
  // repository already shown changes nothing; another repository replaces
  // everything, but only while nothing is asked of the engine and no question
  // or editor is open and no send runs (else a later render tries again), so an answer meant
  // for one repository never lands in the other.
  async openRepo(cwd, cx) {
    const engine = new Engine(this.settings, cwd);
    let opened = null, problem = null;
    try { opened = await engine.ask("open"); } catch (e) {
      problem = e.kind === "not_a_repo" ? `Not a git repository: ${cwd}` : e.message;
    }
    if (opened && this.opened && opened.root === this.opened.root) return;
    if (this.engine && (this.modal || this.loading || this.engine.pending || this.sending)) { this.followedCwd = null; return; }
    this.resetRepo();
    this.origin.cwd = cwd;
    if (problem) { this.problem = problem; this.failedAt = Date.now(); cx.notify(); return; }
    engine.repo = opened.root;
    this.engine = engine;
    this.opened = opened;
    this.watchRepo(opened.root, cx);
    const config = opened.config;
    this.view = config.diff_view || "auto";
    this.scope = { kind: config.default_scope || "uncommitted" };
    this.base = config.base_branch || "";
    await this.load(cx);
  }

  // The panel's review: the tab and folder of the terminal that has the focus.
  // A folder that failed to open is tried again when drawn (core.openDue).
  follow(cx) {
    const here = core.followed(focused(), panes());
    if (here.tab) this.origin.tab = here.tab;
    if (!this.settings || this.probing || !core.openDue(here.cwd, this.followedCwd, this.failedAt, Date.now())) return;
    if (core.insideRepo(this.opened?.root, here.cwd)) { this.followedCwd = here.cwd; return; }
    if (this.modal || this.loading || this.engine?.pending || this.sending) return;
    this.followedCwd = here.cwd;
    this.probing = true;
    this.act(cx, async (cx) => {
      try { await this.openRepo(here.cwd, cx); } finally { this.probing = false; }
    });
  }

  // forFile: for a file's diff, with the base its list was made with.
  scopeParams(forFile = false) { return core.scopeParams(this.scope, { forFile }); }

  // A folder whose open failed, opened again (r, Refresh, the window coming
  // back): it may be a repository now (git init), or the engine was rebuilt.
  async reopen(cx) {
    if (!this.settings || this.probing || !this.origin.cwd) return;
    this.probing = true;
    try { await this.openRepo(this.origin.cwd, cx); } finally { this.probing = false; }
  }

  // Lists the changes of the scope, then shows the selected file's diff.
  // auto: a reload the review made by itself (core.reloadDue), which keeps
  // where the diff is scrolled.
  async load(cx, { keepFlash = false, auto = false } = {}) {
    this.reloadQueued = false;
    if (!this.engine) return this.reopen(cx);
    if (this.loading) { this.reloadPending = true; return; }
    this.dirtyAt = null; // a change from now on is seen by the next load
    this.nudgedAt = 0;
    const started = Date.now();
    if (this.scope.kind === "commits" && !this.scope.from) { this.changes = []; this.setDiff(null); this.notice = "Pick commits with G."; this.loadedAt = Date.now(); cx.notify(); return; }
    this.loading = true;
    cx.notify();
    try {
      const listed = await this.engine.ask("changes", { scope: this.scopeParams() });
      if (listed.base) this.scope.base = listed.base;
      // The highlighted row stays on its file or folder when rows come or go
      // above it, so Space never stages the neighbour. Not after a scope or
      // base change (open is null then): those start at the top.
      const atKey = this.open === null ? undefined : this.listRows()[this.listAt]?.key;
      this.changes = core.treeOrder(listed.changes);
      this.stagedPrint = listed.staged_print ?? "";
      this.turn = listed.turn ?? null;
      this.notice = this.changes.length ? "" : this.emptyMessage();
      this.comments = (await this.engine.ask("comments")) ?? [];
      const keys = this.changes.map(core.fileKey), rows = this.listRows();
      const back = core.indexOfKey(rows, atKey);
      this.listAt = back >= 0 ? back : Math.min(this.listAt, Math.max(0, rows.length - 1));
      // The file shown is gone (committed, reverted): show the one now highlighted.
      if (!this.open || !keys.includes(this.open)) this.open = rows[this.listAt]?.file >= 0 ? core.fileKey(this.changes[rows[this.listAt].file]) : keys[0] ?? null;
      if (back < 0 && (!rows[this.listAt] || rows[this.listAt].file < 0)) {
        const at = rows.findIndex((r) => r.file >= 0 && core.fileKey(this.changes[r.file]) === this.open);
        if (at >= 0) this.listAt = at;
      }
      await this.loadDiff({ keepScroll: auto });
      if (!keepFlash) this.flash = "";
    } catch (e) {
      this.changes = []; this.setDiff(null);
      this.notice = this.errorText(e);
    } finally {
      this.loading = false;
      this.loadedAt = Date.now();
      this.loadMs = this.loadedAt - started;
      cx.notify();
    }
    if (this.reloadPending) { this.reloadPending = false; await this.load(cx, { keepFlash: true }); }
  }

  emptyMessage() {
    switch (this.scope.kind) {
      case "uncommitted": return "No uncommitted changes.";
      case "branch": return `No changes since ${this.scope.base}.`;
      case "last-turn": return `Nothing has changed since the last turn started${this.turn ? " at " + clock(this.turn.started_at) : ""}.`;
      default: return "These commits changed no files.";
    }
  }

  errorText(e) {
    if (e instanceof EngineError) {
      if (e.kind === "no_turn") return "No turn is recorded for this checkout yet. Turns are recorded while a review pane is open in the Herdr app, or by the review-me plugin in Herdr.";
      if (e.kind === "no_base") return "No base branch found. Press B to pick one.";
      if (e.kind === "no_engine") return `The review-me binary did not answer: ${e.message}. Build it with make build in herdr/plugins/review-me.`;
    }
    return String(e?.message ?? e);
  }

  openChange() { return this.changes.find((c) => core.fileKey(c) === this.open) ?? null; }

  async loadDiff({ keepScroll = false } = {}) {
    const change = this.openChange();
    if (!change) { this.setDiff(null); return; }
    const pos = this.rows.length && this.diff?.path === change.path ? core.positionOf(this.rows[this.cursor]) : null;
    const answer = await this.engine.ask("diff", { scope: this.scopeParams(true), change });
    const json = JSON.stringify(answer);
    if (json === this.diffJSON && this.diff) return;
    this.diffJSON = json;
    this.setDiff(answer, pos, { keepScroll: keepScroll && pos !== null });
  }

  // keepScroll: the same file again, reloaded by itself: the view stays where
  // it was scrolled, rather than jumping to the cursor.
  setDiff(file, pos = null, { keepScroll = false } = {}) {
    this.diff = file;
    if (!file) this.diffJSON = "";
    this.layout();
    this.cursor = core.rowAt(this.rows, pos);
    this.anchor = null;
    if (!pos) this.hscroll = 0;
    if (!keepScroll) this.scroll.scroll_to_item(this.cursor, "center");
  }

  // The diff's rows, after a change of view, comments or size.
  layout() {
    this.rows = core.diffRows(this.diff, this.comments, this.isSplit(), this.modal?.inline ? this.modal.draft : null);
    this.widest = core.widestColumns(this.rows);
    let largest = 1;
    for (const h of this.diff?.hunks ?? []) for (const l of h.lines) largest = Math.max(largest, l.o ?? 0, l.n ?? 0);
    this.numChars = String(largest).length;
    this.cursor = Math.min(this.cursor, Math.max(0, this.rows.length - 1));
  }

  // Also called from render (the window came back): load notifies, which
  // render may not, so it waits for the frame to end.
  refreshSoon(cx, { auto = false } = {}) {
    if ((!this.engine && this.failedAt == null) || this.loading || this.modal?.kind === "watch") return;
    this.reloadQueued = true;
    cx.spawn(async (cx) => { await cx.sleep(1); await this.load(cx, { keepFlash: true, auto }); });
  }

  // ------------------------------------------------------------ keeping current

  // Watches the repository's folder and, apart, its git folder (for a linked
  // worktree that is in the main checkout, where staging, commits and branch
  // switches land; apart also because Herdr refuses a watch on a very large
  // tree). A change only notes dirtyAt: render reloads (core.reloadDue). A
  // refused watch is left to the poll.
  watchRepo(root, cx) {
    const watch = { live: true, pending: new Set() };
    this.watching = watch;
    const loop = (cx, dir) => cx.spawn(async (cx) => {
      try {
        while (watch.live) {
          const pending = watchFolder(dir);
          watch.pending.add(pending);
          const paths = await pending;
          watch.pending.delete(pending);
          if (!watch.live) return;
          this.dirtyAt ??= Date.now();
          // [] while still watched: Herdr reclaimed it for another folder.
          // Watching again, what changed meanwhile is unknown: reload.
          if (!paths.length) await cx.sleep(1000);
        }
      } catch { /* refused: the poll covers this folder */ }
    });
    loop(cx, root);
    cx.spawn(async (cx) => {
      const dotGit = await readTextFile(`${root}/.git`).catch(() => null); // a folder: null
      if (watch.live) loop(cx, core.gitDirOf(root, dotGit));
    });
  }

  // Whether the review may reload by itself now: one is due, nothing is going
  // on that a reload would disturb (a comment, a question, a selection, a
  // commit, a send), and the window can be seen (minimized, covered or on
  // another Space it waits; coming back reloads anyway).
  autoReloadDue() {
    return Boolean(this.engine) && !this.loading && !this.probing && !this.sending && !this.reloadQueued && !this.modal
      && this.listAnchor === null && this.anchor === null && !this.drag && window()?.visible !== false
      && core.reloadDue(this, Date.now());
  }

  // From the timer: a reload is due, so draw. render does the reload, and is
  // called only while the review is on screen: a hidden side panel reloads
  // when it is shown again. Every 5 s at most while nothing draws.
  nudge(cx) {
    if (!this.autoReloadDue() || Date.now() - this.nudgedAt < 5000) return;
    this.nudgedAt = Date.now();
    cx.notify();
  }

  // Runs an event's work in a task: a handler's cx is gone after an await.
  act(cx, work) {
    cx.spawn(async (cx) => {
      try { await work(cx); } catch (e) { this.flash = this.errorText(e); }
      cx.notify();
    });
  }

  // ------------------------------------------------------------ geometry

  fontSize() { return Number(settings().font_size) || 13; }
  rowH() { return Math.ceil(this.fontSize() * 1.7); }
  charW() { return this.fontSize() * 0.6; }
  narrow() { return this.size.width < NARROW; }
  listWidth() {
    if (this.narrow()) return this.size.width;
    if (this.split.want) return clampWidth(this.split.want, this.size.width);
    const longest = Math.max(20, ...this.listRows().map((r) => r.label.length + 2 * r.depth + 4));
    return Math.round(Math.min(this.size.width / 3, Math.max(240, longest * 7.4 + 40)));
  }
  diffWidth() { return this.narrow() ? this.size.width : this.size.width - this.listWidth(); }
  isSplit() {
    if (this.view === "split") return true;
    if (this.view === "unified") return false;
    return this.diffWidth() >= 120 * this.charW();
  }
  gutterW() { return Math.ceil(this.numChars * this.charW()) + 10; }
  // How far the diff scrolls sideways: until its widest line's end shows.
  maxSideways() { return Math.max(0, this.widest - this.textCols + 4); }

  // ------------------------------------------------------------ the divider and sideways scrolling

  // The list's width, dragged (or set by a test command); the diff lays out
  // again when that turns it between split and unified.
  setListWidth(px) {
    const wasSplit = this.isSplit();
    this.split.want = clampWidth(px, this.size.width);
    if (wasSplit !== this.isSplit()) this.relayout();
  }

  resetListWidth() {
    const wasSplit = this.isSplit();
    this.split = { want: null, drag: null };
    try { localStorage.removeItem("listWidth"); } catch { /* not kept */ }
    if (wasSplit !== this.isSplit()) this.relayout();
  }

  splitPress(e) {
    if (e.click_count === 2) { this.resetListWidth(); return; }
    this.split.drag = { x: e.position?.x ?? 0, from: this.listWidth() };
  }

  splitMove(e, cx) {
    const d = this.split.drag;
    if (!d) return;
    if (e.pressed_button !== "left") { this.splitRelease(cx); return; } // let go outside the window
    const zoom = Number(settings().zoom) || 1;
    this.setListWidth(d.from + ((e.position?.x ?? d.x) - d.x) / zoom);
    cx.notify();
  }

  splitRelease(cx) {
    if (!this.split.drag) return;
    this.split.drag = null;
    if (this.split.want) try { localStorage.setItem("listWidth", String(this.split.want)); } catch { /* not kept */ }
    cx.notify();
  }

  // A trackpad's sideways swipe, or Shift with a mouse wheel, scrolls the diff
  // sideways; an up-and-down one is the list's own, so the event goes on.
  wheel(e, cx) {
    const dx = e.delta?.x ?? 0, dy = e.delta?.y ?? 0;
    const px = Math.abs(dx) > Math.abs(dy) ? -dx : e.modifiers?.shift && !dx ? -dy : 0;
    if (px) this.scrollSideways(px, cx);
  }

  scrollSideways(px, cx) {
    const next = core.sideways({ cols: this.hscroll, rest: this.hrest }, px, this.charW(), this.maxSideways());
    const moved = next.cols !== this.hscroll;
    this.hscroll = next.cols; this.hrest = next.rest;
    if (moved) cx.notify();
  }

  // ------------------------------------------------------------ the list

  listRows() { return core.treeRows(this.changes, this.folded); }

  moveList(by, cx) {
    const rows = this.listRows();
    if (!rows.length) return;
    this.listAt = Math.max(0, Math.min(rows.length - 1, this.listAt + by));
    const row = rows[this.listAt];
    if (row.file >= 0) this.show(core.fileKey(this.changes[row.file]), cx);
  }

  show(key, cx) {
    if (this.open === key) return;
    this.open = key;
    this.flash = "";
    cx.spawn(async (cx) => {
      try { await this.loadDiff(); } catch (e) { this.setDiff({ path: this.openChange()?.path, notice: this.errorText(e), failed: true, hunks: [] }); }
      cx.notify();
    });
  }

  listEnter(cx) {
    const row = this.listRows()[this.listAt];
    if (!row) return;
    if (row.dir !== undefined) { this.toggleFold(row.key); return; }
    if (row.file >= 0) { this.show(core.fileKey(this.changes[row.file]), cx); this.area = "diff"; }
  }

  toggleFold(key) { if (this.folded.has(key)) this.folded.delete(key); else this.folded.add(key); }

  listLeft() {
    const rows = this.listRows(), row = rows[this.listAt];
    if (!row) return;
    if (row.dir !== undefined && !this.folded.has(row.key)) { this.folded.add(row.key); return; }
    for (let i = this.listAt - 1; i >= 0; i--) if (rows[i].depth < row.depth && !rows[i].heading) { this.listAt = i; return; }
  }

  listRight(cx) {
    const rows = this.listRows(), row = rows[this.listAt];
    if (row?.dir === undefined) return;
    if (this.folded.has(row.key)) this.folded.delete(row.key);
    else this.moveList(1, cx);
  }

  // ------------------------------------------------------------ staging

  async stageKey(cx) {
    if (this.scope.kind !== "uncommitted") { this.flash = "Staging works in the uncommitted scope. Press u to go there."; return; }
    const rows = this.listRows();
    const [from, to] = this.listAnchor === null ? [this.listAt, this.listAt] : [Math.min(this.listAnchor, this.listAt), Math.max(this.listAnchor, this.listAt)];
    const staged = rows[this.listAnchor ?? this.listAt]?.staged;
    const files = [];
    for (let i = from; i <= to; i++) {
      const row = rows[i];
      if (!row || row.staged !== staged) continue;
      if ((row.heading || row.dir !== undefined) && from !== to && !(row.dir !== undefined && this.folded.has(row.key))) continue;
      for (const f of core.filesUnder(rows, this.changes, i)) if (!files.includes(f)) files.push(f);
    }
    if (!files.length) return;
    // What is listed must still be what is there: otherwise nothing is done.
    const listedEntries = (changes, named) => changes.filter((c) => named.has(c.path)).map((c) => `${c.staged ? "s" : "u"}${c.status} ${c.path} ${c.old_path ?? ""}`).sort().join("\n");
    const named = new Set(files.map((i) => this.changes[i].path));
    try {
      const fresh = await this.engine.ask("changes", { scope: this.scopeParams() });
      let moved = listedEntries(this.changes, named) !== listedEntries(fresh.changes, named);
      const shown = this.openChange();
      if (!moved && shown && named.has(shown.path) && this.diffJSON) {
        moved = JSON.stringify(await this.engine.ask("diff", { scope: this.scopeParams(true), change: shown })) !== this.diffJSON;
      }
      if (moved) {
        await this.load(cx);
        this.flash = "These files changed since they were last read, so nothing was staged or unstaged. They are shown as they are now; press Space again if that is still what you want.";
        cx.notify();
        return;
      }
    } catch (e) { this.flash = "Nothing was staged or unstaged: " + this.errorText(e); cx.notify(); return; }
    const unstage = Boolean(this.changes[files[0]].staged);
    const other = new Set(this.changes.filter((c) => Boolean(c.staged) !== unstage).map((c) => c.path));
    const both = files.map((i) => this.changes[i].path).filter((p) => other.has(p));
    const apply = () => this.applyStaging(files, unstage, cx);
    if (!both.length) return apply();
    const what = core.someOf(both);
    this.modal = unstage
      ? { kind: "confirm", title: "Unstage", question: `${what} has changes staged and changes not staged. Unstaging discards what is staged of it; the file itself is not touched.`, keys: "y unstages · any other key cancels", yes: apply }
      : { kind: "confirm", title: "Stage", question: `${what} has changes staged and changes not staged. Staging replaces what is staged of it.`, keys: "y stages · any other key cancels", yes: apply };
    cx.notify();
  }

  async applyStaging(files, unstage, cx) {
    const paths = [];
    for (const i of files) {
      paths.push(this.changes[i].path);
      if (unstage && this.changes[i].old_path) paths.push(this.changes[i].old_path);
    }
    const ordinal = this.changes.slice(0, files[0]).filter((c) => Boolean(c.staged) === unstage).length;
    const [done, not] = unstage ? ["Unstaged", "Not unstaged"] : ["Staged", "Not staged"];
    let refused;
    try {
      refused = await this.engine.ask(unstage ? "unstage" : "stage", { paths });
    } catch (e) {
      await this.load(cx);
      this.flash = `${not}: ${this.errorText(e)}`;
      cx.notify();
      return;
    }
    this.listAnchor = null;
    await this.load(cx);
    // The cursor stays in place among the changes it came from.
    const rows = this.listRows();
    const same = this.changes.map((c, i) => [c, i]).filter(([c]) => Boolean(c.staged) === unstage);
    const target = same[Math.min(ordinal, same.length - 1)]?.[1];
    const at = rows.findIndex((r) => r.file === target);
    if (at >= 0) { this.listAt = at; this.show(core.fileKey(this.changes[target]), cx); }
    const message = [];
    const n = paths.length - refused.length;
    if (n > 1 || (n === 1 && refused.length)) message.push(`${done} ${plural(n, "file")}.`);
    if (refused.length) message.push(`${not}: ${refused[0].path} ${refused[0].reason}.${refused.length > 1 ? ` And ${refused.length - 1} more.` : ""}`);
    this.flash = message.join(" ");
    cx.notify();
  }

  // ------------------------------------------------------------ the diff

  moveDiff(by) {
    if (!this.rows.length) return;
    this.cursor = core.stepLines(this.rows, this.cursor, by);
    this.scroll.scroll_to_item(this.cursor);
  }

  page() { return Math.max(1, Math.floor((this.size.height - 120) / this.rowH()) - 2); }

  jumpChange(dir) {
    const at = core.nextChange(this.rows, this.cursor, dir);
    if (at >= 0) { this.cursor = at; this.scroll.scroll_to_item(at, "center"); }
    else this.flash = dir > 0 ? "No more changes in this file." : "No earlier changes in this file.";
  }

  stepFile(dir, cx) {
    const keys = this.changes.map(core.fileKey);
    const at = keys.indexOf(this.open);
    const next = keys[at + dir];
    if (!next) { this.flash = dir > 0 ? "This is the last file." : "This is the first file."; return; }
    const rowAt = this.listRows().findIndex((r) => r.file >= 0 && core.fileKey(this.changes[r.file]) === next);
    if (rowAt >= 0) this.listAt = rowAt;
    this.show(next, cx);
  }

  // ------------------------------------------------------------ comments

  // A comment is written in a box under the lines it is about (openInline).
  startComment(cx) {
    if (!this.diff || !core.isLineRow(this.rows[this.cursor])) return;
    if (!this.leaveDraft()) return;
    const lines = core.selectedLines(this.rows, this.anchor ?? this.cursor, this.cursor);
    if (lines === null) { this.flash = "A comment must stay inside one hunk."; return; }
    if (!lines.length) return;
    const comment = core.commentFor(this.diff.path, lines);
    this.anchor = null;
    this.openInline(`Comment on ${core.lineLabel(comment)}`, "", { ...comment, id: "draft", marks: core.marksOf(lines) }, async (text, cx) => {
      if (!text.trim()) return;
      try {
        await this.engine.ask("comment-add", { comment: { ...comment, text } });
      } catch (e) { this.flash = "The comment was not saved: " + this.errorText(e); }
      await this.reloadComments(cx);
    }, cx);
  }

  // The comment box in the diff: an editor (this.modal, kind "editor", so the
  // keys and the repository switch wait for it as for any editor) drawn
  // under the lines instead of over the review.
  openInline(title, value, draft, save, cx) {
    const state = TextareaState.new({ value, rows: 4, placeholder: "Your comment" });
    const box = { kind: "editor", inline: true, title, state, save, draft };
    state.on("submit", (_e, cx) => this.act(cx, (cx) => this.finishEditor(box, cx)));
    this.modal = box;
    this.placeRows();
    const at = this.rows.findIndex((r) => r.kind === "draft-actions");
    if (at >= 0) this.scroll.scroll_to_item(at);
    this.area = "diff";
    state.focus();
    cx?.notify?.();
  }

  // Where the keyboard goes when the review gets it: the comment box, if one is open.
  focusHere() {
    if (this.modal?.inline) this.modal.state.focus();
    else this.handle.focus();
  }

  // Before a click does something else while a comment box is open: an empty
  // box goes, a box with text in it stays and keeps the keyboard. False: stay.
  leaveDraft() {
    const m = this.modal;
    if (!m?.inline) return true;
    if (m.state.value().trim()) {
      m.state.focus();
      this.flash = "Save the comment (⌘Enter) or cancel it (Esc) first.";
      return false;
    }
    this.cancelEditor(m);
    return true;
  }

  commentUnderCursor() {
    const here = core.commentsAt(this.rows[this.cursor] ?? {}, this.comments.filter((c) => c.path === this.diff?.path));
    const row = this.rows[this.cursor];
    if (row?.kind === "comment") return row.comment;
    return here[here.length - 1] ?? null;
  }

  editComment(cx) {
    if (!this.leaveDraft()) return;
    const c = this.commentUnderCursor();
    if (!c) { this.flash = "No comment on this line."; return; }
    this.openInline(`Edit the comment on ${core.lineLabel(c)}`, c.text, { ...c }, async (text, cx) => {
      try { await this.engine.ask("comment-update", { id: c.id, text }); } catch (e) { this.flash = this.errorText(e); }
      await this.reloadComments(cx);
    }, cx);
  }

  deleteComment(cx) {
    const c = this.commentUnderCursor();
    if (!c) { this.flash = "No comment on this line."; return; }
    this.modal = { kind: "confirm", title: "Delete comment", question: `Delete the comment on ${c.path}, ${core.lineLabel(c)}?`, lines: core.wrap(c.text, 70).slice(0, 6), keys: "y deletes · any other key keeps it",
      yes: async (cx) => { try { await this.engine.ask("comment-delete", { id: c.id }); } catch (e) { this.flash = this.errorText(e); } await this.reloadComments(cx); } };
  }

  async reloadComments(cx) {
    try { this.comments = (await this.engine.ask("comments")) ?? []; } catch (e) { this.flash = this.errorText(e); }
    this.placeRows();
    cx.notify();
  }

  goToComment(c, cx) {
    const key = this.changes.map(core.fileKey).find((k) => this.changes.find((x) => core.fileKey(x) === k)?.path === c.path);
    if (!key) { this.flash = `${c.path} is not in this scope.`; return; }
    const target = () => {
      const at = this.rows.findIndex((r) => r.kind === "comment" && r.comment.id === c.id);
      if (at >= 0) { this.cursor = Math.max(0, at - 1); this.scroll.scroll_to_item(at, "center"); }
      this.area = "diff";
    };
    if (key === this.open) { target(); return; }
    this.open = key;
    cx.spawn(async (cx) => { try { await this.loadDiff(); target(); } catch (e) { this.flash = this.errorText(e); } cx.notify(); });
  }

  stepComment(dir, cx) {
    const inScope = new Set(this.changes.map((c) => c.path));
    const list = this.comments.filter((c) => inScope.has(c.path)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.end - b.end));
    if (!list.length) { this.flash = "No comments in this scope."; return; }
    const path = this.diff?.path ?? "";
    const line = core.positionOf(this.rows[this.cursor] ?? {})?.new ?? 0;
    const after = (c) => c.path > path || (c.path === path && c.end > line);
    const next = dir > 0 ? list.find(after) ?? list[0] : [...list].reverse().find((c) => !after(c) && !(c.path === path && c.end === line)) ?? list[list.length - 1];
    this.goToComment(next, cx);
  }

  listComments() {
    if (!this.comments.length) { this.flash = "No comments yet. Press c on a line."; return; }
    const items = this.comments.map((c) => ({ label: `${c.sent ? "sent  " : ""}${c.path}, ${core.lineLabel(c)} · ${c.text.split("\n")[0]}`, value: c }));
    this.modal = { kind: "picker", title: "Comments", items, filter: "", at: 0, choose: ([c], cx) => this.goToComment(c, cx) };
  }

  // ------------------------------------------------------------ sending

  myTab() {
    if (this.panel) return this.origin.tab;
    if (this.me) return panes().find((p) => p.pane === this.me)?.tab ?? this.origin.tab;
    return this.origin.tab;
  }

  sendKey(cx) {
    const unsent = this.comments.filter((c) => !c.sent);
    if (!unsent.length) { this.flash = "No unsent comments."; return; }
    const ids = unsent.map((c) => c.id);
    this.offer({
      title: "Send",
      ask: (agent) => `Send ${plural(unsent.length, "comment")} to ${agentName(agent)} (${agent.status})? They are pasted into its input. Nothing is submitted: read them there and press Enter yourself.`,
      pick: "Send to which agent?",
      text: () => this.engine.ask("payload", { ids }),
      done: async (agent, cx) => {
        try { await this.engine.ask("comments-mark-sent", { ids }); } catch (e) { this.flash = `Sent, but not marked as sent: ${this.errorText(e)}`; }
        this.flash = `Pasted ${plural(unsent.length, "comment")} into ${agentName(agent)}'s input. Press Enter there to send them; they are also on the clipboard.`;
        await this.reloadComments(cx);
      },
    });
  }

  // The one way anything reaches an agent: the comments, or what the hooks
  // printed when they refused a commit. d says what goes and what follows;
  // nothing is pasted before a y. d.back, when set, runs whenever nothing was
  // sent, to go back to where the send began.
  offer(d) {
    const targets = core.sendTargets(agents(), this.myTab());
    if (!targets.length) {
      this.flash = this.panel ? "No agent in this tab to send to. Click your agent's pane first." : "No agent in this tab to send to. Open the review from your agent's tab.";
      d.back?.();
      return;
    }
    const ask = (agent) => {
      this.modal = { kind: "confirm", title: d.title, question: d.ask(agent), keys: "y sends · any other key cancels",
        yes: (cx) => this.send(agent.address, d, false, cx), cancel: () => d.back?.() };
    };
    if (targets.length === 1) { ask(targets[0]); return; }
    this.modal = { kind: "picker", title: d.pick, items: targets.map((a) => ({ label: `${agentName(a)} · ${a.status} · ${a.title}`, value: a })), filter: "", at: 0,
      choose: ([a], cx) => { ask(a); cx.notify(); }, cancel: () => d.back?.() };
  }

  // While a send runs the panel's review stays on its repository: the focus
  // moves to the agent's pane, and what follows the paste runs afterwards.
  async send(address, d, evenIfUnknown, cx) {
    this.sending++;
    try { await this.sendOnce(address, d, evenIfUnknown, cx); } finally { this.sending--; }
  }

  async sendOnce(address, d, evenIfUnknown, cx) {
    // The agent's state is read again at the moment of sending.
    const now = agents().find((a) => a.address === address);
    if (!now || now.tab !== this.myTab()) { this.flash = "That agent is no longer in this tab; nothing was sent."; d.back?.(); return; }
    switch (core.sendDecision(now.status)) {
      case "refuse":
        this.modal = { kind: "notice", title: "Not sent", lines: ["The agent is at a permission prompt or a question. Pasted text could answer it, so nothing was sent.", "", "Answer it in the agent's pane, then press s again."], onClose: () => d.back?.() };
        return;
      case "ask":
        if (!evenIfUnknown) {
          this.modal = { kind: "confirm", title: d.title, question: `Herdr cannot tell what ${agentName(now)} is doing. Send anyway? If it is at a prompt, the paste could answer it.`, keys: "y sends · any other key cancels",
            yes: (cx) => this.send(address, d, true, cx), cancel: () => d.back?.() };
          return;
        }
    }
    let text;
    try { text = await d.text(); } catch (e) { this.flash = "Nothing was sent: " + this.errorText(e); d.back?.(); cx.notify(); return; }
    if (!text) return;
    // You read the text in the agent's input and press Enter there: a
    // full-width review shows the terminals again first.
    if (this.panel && this.isWide()) this.toggleWide();
    // The paste goes to whatever terminal has the keyboard, so the agent's
    // must have it first: otherwise nothing is pasted.
    run("pane.focus", { terminal: address });
    for (let i = 0; i < 20 && focused()?.terminal !== address; i++) await cx.sleep(50);
    if (focused()?.terminal !== address) { this.flash = `Nothing was sent: ${agentName(now)}'s pane did not take the focus.`; d.back?.(); return; }
    // Pasted through the clipboard, which the app pastes as one bracketed
    // paste: it stays in the agent's input, unsubmitted. The clipboard holds
    // the text afterwards.
    cx.write_to_clipboard(text);
    run("terminal.paste");
    await d.done(now, cx);
  }

  // ------------------------------------------------------------ committing

  stagedCount() { return this.changes.filter((c) => c.staged).length; }

  async commitKey(cx) {
    if (this.scope.kind !== "uncommitted") { this.flash = "Committing works in the uncommitted scope. Press u to go there."; return; }
    if (!this.stagedCount()) { this.flash = "Nothing is staged. Stage files with Space first."; return; }
    // The message of a commit that did not go through (your hooks refused
    // it, say) is offered again as it was. Emptying the box and pressing Esc
    // lets the next C ask for a new one.
    if (this.lastMessage) { this.openCommitBox("your message from the last try · ⌘Enter when done, Esc cancels", cx); cx.notify(); return; }
    let found;
    try { found = await this.engine.ask("programs"); } catch (e) { this.openCommitBox(`Write the message: ${this.errorText(e)}`, cx); return; }
    if (!found.programs.length) { this.openCommitBox(`No ${found.known.join(" or ")} on your PATH: write the message.`, cx); return; }
    const chosen = found.programs.find((p) => p.name === found.chosen);
    if (chosen) await this.askForMessage(chosen, found.programs, cx);
    else this.pickProgram(found.programs, cx);
    cx.notify();
  }

  pickProgram(programs, cx) {
    this.modal = { kind: "picker", title: "Which program writes your commit messages?", items: programs.map((p) => ({ label: `${p.name.padEnd(7)} ${p.title} · it sends the staged changes to ${p.provider}`, value: p })), filter: "", at: 0,
      choose: async ([p], cx) => {
        try { await this.engine.ask("choose", { name: p.name }); } catch (e) { this.flash = "Could not keep the choice: " + this.errorText(e); }
        await this.askForMessage(p, programs, cx);
        cx.notify();
      } };
  }

  async askForMessage(p, programs, cx) {
    const token = core.token();
    let prepared;
    try { prepared = await this.engine.ask("prepare", { token }); } catch (e) { this.openCommitBox(`Write the message: the staged changes could not be read (${this.errorText(e)}).`, cx); return; }
    const discard = () => this.engine.ask("discard", { token }).catch(() => {});
    const n = this.stagedCount();
    const size = `${plural(prepared.lines, "line")}${prepared.cut ? "; the first 100 KB are sent" : ""}`;
    this.modal = { kind: "confirm", title: "Commit",
      question: `Commit ${n} staged ${n === 1 ? "file" : "files"}. Ask ${p.name} for a message? It is given the staged changes (${size}) and sends them to ${p.provider}.`,
      keys: "y asks · n you write it · p another program · any other key cancels",
      yes: (cx) => { this.openCommitBox("", cx); this.startSuggest(p, token, cx); },
      no: (cx) => { discard(); this.openCommitBox("", cx); },
      otherKey: "p", other: (cx) => { discard(); this.pickProgram(programs, cx); },
      cancel: () => discard() };
  }

  openCommitBox(note, cx) {
    const n = this.stagedCount();
    this.openEditor(note ? `Commit message · ${note}` : `Commit message for ${core.files(n)} · ⌘Enter when done, Esc cancels`, this.lastMessage, (text, cx) => {
      this.lastMessage = text;
      return this.askToCommit(text, cx);
    }, cx, { commit: true, onCancel: (text) => { this.lastMessage = text; this.job = 0; } });
  }

  startSuggest(p, token, cx) {
    const job = ++this.jobs;
    this.job = job;
    const box = this.modal;
    if (box?.kind !== "editor") return;
    box.awaitFill = !box.state.value();
    box.title = `Commit message · ${p.name} is writing… you can type meanwhile; Esc cancels`;
    cx.spawn(async (cx) => {
      let message = null, error = null;
      try { message = await this.engine.ask("suggest", { token, name: p.name }); } catch (e) { error = this.errorText(e); }
      if (job !== this.job) return; // cancelled, or superseded
      this.job = 0;
      const open = this.modal === box;
      if (error) {
        if (open) box.title = `Commit message · no suggestion: ${error}`;
      } else if (!open && !this.lastMessage && !this.modal) {
        this.lastMessage = message;
        this.flash = `${p.name}'s suggestion arrived; press C to read it.`;
      } else if (!open || !box.awaitFill || box.state.value() !== "") {
        this.flash = `${p.name}'s suggestion arrived after you started writing, so your text was kept.`;
      } else {
        box.state.set_value(message);
        box.title = `Commit message · suggested by ${p.name}; read it, edit it, ⌘Enter when done`;
      }
      cx.notify();
    });
  }

  async askToCommit(text, cx) {
    if (!text.trim()) { this.flash = "The message is empty; nothing was committed."; return; }
    let confirmed;
    try { confirmed = await this.engine.ask("staged-print"); } catch (e) { this.flash = "Not committed: what is staged could not be read again: " + this.errorText(e); return; }
    if (confirmed !== this.stagedPrint) {
      await this.load(cx);
      this.openCommitBox("The staged files changed while the message was written; check the list, then press ⌘Enter.", cx);
      return;
    }
    const n = this.stagedCount();
    const message = text.trim().split("\n");
    const q = { kind: "confirm", title: "Commit", question: `${core.files(n)} as "${truncate(message[0].trim(), 60)}"`, keys: "y commits · any other key goes back to the message",
      yes: (cx) => this.startCommit(text, confirmed, n, cx), cancel: (cx) => this.openCommitBox("", cx), lines: [], warnings: [], items: [] };
    const shown = 12;
    if (message.length > 1) q.lines = message.slice(1, shown);
    if (message.length > shown) q.warnings.push(`The message has ${message.length} lines; only the first ${shown} are shown here. Any other key goes back to the box to read it all.`);
    let report = null;
    try { report = await this.engine.ask("hooks"); } catch (e) { q.warnings.push("The programs this commit would run could not be listed: " + this.errorText(e)); }
    if (report?.Changed?.length) q.warnings.push(`${core.someOf(report.Changed)} has changes that are not committed. An agent may have edited it, and your hooks run now.`);
    if (report?.Touched?.length) q.warnings.push(`${core.someOf(report.Touched)} was changed since the agent's last turn began, and your hooks run now.`);
    const items = [...(report?.Hooks ?? []).map((h) => h.Name), ...(report?.Programs ?? [])];
    if (items.length) { q.itemsHead = "Programs this commit runs"; q.items = items; }
    else if (report) q.itemsHead = "No hooks or other programs will run.";
    this.modal = q;
    cx.notify();
  }

  startCommit(text, confirmed, n, cx) {
    const token = core.token();
    const watch = { kind: "watch", files: n, started: Date.now(), running: new Map(), finished: [], output: [], ticks: 0 };
    this.modal = watch;
    const poll = cx.timer.every(250, (cx) => this.pollCommit(watch, token, cx));
    cx.spawn(async (cx) => {
      let done = null, error = null;
      try { done = await this.engine.ask("commit", { message: text, confirmed, token }); } catch (e) { error = e; }
      poll.cancel();
      const took = Date.now() - watch.started;
      const ran = watch.running.size + watch.finished.length;
      const summary = ran === 0 ? "" : ` · ${plural(ran, "program")} ran in ${core.shortDuration(took)}`;
      this.modal = null;
      await this.load(cx);
      if (error) {
        const box = { kind: "notice", title: "Not committed", lines: [this.errorText(error)], note: "Your message is kept: press C." };
        if (error instanceof EngineError && error.kind === "exit" && error.stderr.trim()) {
          box.lines = [`git commit stopped (exit ${error.code}). What it printed:`, "", ...error.stderr.trimEnd().split("\n")];
          box.endFirst = true; // what a refusing hook said last explains it
          if (error.fix) box.action = this.hookFix(box, error.fix, error.stderr, n);
        }
        this.modal = box;
      } else {
        this.lastMessage = "";
        const short = done.hash.slice(0, 7);
        if (!done.differs?.length && !done.warning) this.flash = `Committed ${short}: ${done.subject}${summary}`;
        else {
          const lines = [];
          if (done.differs?.length) lines.push("The commit is not exactly what you confirmed: these files were changed while git ran, by a hook or another program:", "", ...done.differs.map((p) => "  " + p), "");
          if (done.warning) lines.push(done.warning, "");
          lines.push(`Look at it with git show ${short}.`);
          this.modal = { kind: "notice", title: `Committed ${short}`, lines, note: done.subject };
        }
      }
      cx.notify();
    });
  }

  // The s key of the box that says your hooks refused a commit: it offers what
  // they printed (as the engine wrote it up, in fix) to the agent in the tab,
  // so that it can fix what they found. Pasted only after a y; nothing is
  // submitted.
  hookFix(box, fix, output, staged) {
    const lines = output.replace(/^\n+|\n+$/g, "").split("\n").length;
    let what = `what git and the hooks printed (${plural(lines, "line")})`;
    if (staged === 1) what += " and the staged file's name";
    else if (staged > 1) what += ` and the ${staged} staged file names`;
    return { key: "s", label: "Send to the agent", run: () => this.offer({
      title: "Send to the agent",
      ask: (agent) => `Send ${what} to ${agentName(agent)} (${agent.status}), so that it can fix what they found? They are pasted into its input. Nothing is submitted: read them there and press Enter yourself.`,
      pick: "Send what the hooks printed to which agent?",
      text: async () => fix,
      done: async (agent) => { this.flash = `Pasted into ${agentName(agent)}'s input; press Enter there. It is also on the clipboard. When the fix is in, stage it with Space and press C: your message is kept.`; },
      back: () => { this.modal = box; },
    }) };
  }

  // While the commit runs: what your hooks are running, and what they print.
  async pollCommit(watch, token, cx) {
    if (this.modal !== watch) return;
    watch.ticks++;
    const elapsed = Date.now() - watch.started;
    try {
      const ps = await exec("ps", ["-A", "-o", "pid=,ppid=,etime=,command="], { timeout: 5000 });
      const all = core.parsePs(ps.stdout);
      const engine = all.find((p) => p.command.includes(" engine commit ") && p.command.includes(token));
      const now = new Set();
      for (const p of engine ? core.descendants(all, engine.pid) : []) {
        if (core.isTheCommit(p.command.trim().split(/\s+/))) continue;
        now.add(p.pid);
        if (!watch.running.has(p.pid)) watch.running.set(p.pid, { pid: p.pid, label: core.programLabel(p.command), since: elapsed });
      }
      for (const [pid, seen] of watch.running) {
        if (!now.has(pid)) { watch.running.delete(pid); watch.finished.push({ ...seen, took: elapsed - seen.since }); }
      }
    } catch { /* the list is a courtesy; the commit goes on */ }
    const log = await readTextFile(this.engine.commitLog(token)).catch(() => null);
    if (log) watch.output = core.outputLines(log.slice(-16384));
    cx.notify();
  }

  // ------------------------------------------------------------ scopes

  setScope(kind, cx) {
    if (kind === "commits" && !this.scope.from && this.scope.kind !== "commits") { this.pickCommits(cx); return; }
    // picked: the base chosen with B (core.scopeParams); base: what is shown until the engine answers.
    if (kind === "branch") this.scope = this.scope.kind === "branch" ? { kind, picked: this.scope.picked, base: this.scope.base } : { kind, picked: this.lastBase, base: this.lastBase || this.base || "" };
    else if (kind === "commits") this.scope = { kind, from: this.commitRange?.from, to: this.commitRange?.to };
    else this.scope = { kind };
    this.folded.clear();
    this.listAt = 0; this.open = null; this.area = "list";
    this.load(cx);
  }

  async pickBase(cx) {
    let branches;
    try { branches = await this.engine.ask("branches"); } catch (e) { this.flash = this.errorText(e); cx.notify(); return; }
    this.modal = { kind: "picker", title: "Compare the branch with", freeText: true, items: (branches ?? []).map((b) => ({ label: b, value: b })), filter: "", at: 0,
      choose: ([base], cx) => { this.lastBase = base; this.scope = { kind: "branch", picked: base, base }; this.listAt = 0; this.open = null; this.load(cx); } };
    cx.notify();
  }

  async pickCommits(cx) {
    let commits;
    try { commits = await this.engine.ask("log", { limit: 200 }); } catch (e) { this.flash = this.errorText(e); cx.notify(); return; }
    if (!commits?.length) { this.flash = "This repository has no commits yet."; cx.notify(); return; }
    this.modal = { kind: "picker", title: "Pick a commit · Tab marks one end of a range", ranged: true, items: commits.map((c) => ({ label: `${c.short}  ${c.date}  ${c.subject}`, value: c })), filter: "", at: 0,
      choose: (picked, cx) => {
        // The list is newest first, so a range arrives as newest, oldest.
        const to = picked[0], from = picked[picked.length - 1];
        this.commitRange = { from: from.hash, to: to.hash, label: from.short + (from.hash !== to.hash ? ".." + to.short : "") };
        this.scope = { kind: "commits", from: from.hash, to: to.hash };
        this.listAt = 0; this.open = null; this.load(cx);
      } };
    cx.notify();
  }

  scopeLabel(s) {
    if (s.kind === "branch" && this.scope.kind === "branch" && this.scope.base) return `Branch · ${this.scope.base}`;
    if (s.kind === "commits" && this.commitRange) return `Commits · ${this.commitRange.label}`;
    if (s.kind === "last-turn" && this.scope.kind === "last-turn" && this.turn) return `Last turn · ${clock(this.turn.started_at)}`;
    return s.label;
  }

  // ------------------------------------------------------------ keys

  openEditor(title, value, save, cx, { commit = false, onCancel = null } = {}) {
    const state = TextareaState.new({ value, rows: commit ? 8 : 5, placeholder: commit ? "Commit message" : "Your comment" });
    const box = { kind: "editor", title, state, save, commit, onCancel };
    state.on("submit", (_e, cx) => this.act(cx, (cx) => this.finishEditor(box, cx)));
    this.modal = box;
    state.focus();
    cx?.notify?.();
  }

  async finishEditor(box, cx) {
    if (this.modal !== box) return;
    const text = box.state.value();
    this.modal = null;
    // A comment box leaves the rows before its text box is freed.
    if (box.inline) this.placeRows();
    box.state.release();
    this.handle.focus();
    await box.save(text, cx);
    cx.notify();
  }

  cancelEditor(box) {
    if (this.modal !== box) return;
    const text = box.state.value();
    this.modal = null;
    if (box.inline) this.placeRows();
    box.onCancel?.(text);
    box.state.release();
    this.handle.focus();
  }

  key(name, cx) {
    if (this.modal) return this.modalKey(name, cx);
    this.flash = "";
    if (name === "?") { this.modal = { kind: "help" }; return; }
    if (name === "q" || name === "ctrl-c") {
      if (this.panel) {
        if (this.isWide()) this.toggleWide();
        run("layout.hide", { id: "panel" });
      } else if (this.myPane()) run("pane.close", { pane: this.myPane() });
      return;
    }
    if (name === "z") { this.toggleWide(); return; }
    if (name === "r") { this.load(cx); return; }
    if (name === "|") { this.cycleView(); return; }
    const scope = SCOPES.find((s) => s.key === name);
    if (scope) { this.setScope(scope.kind, cx); return; }
    if (name === "B") { this.pickBase(cx); return; }
    if (name === "G") { this.pickCommits(cx); return; }
    if (name === "s") { this.sendKey(cx); return; }
    if (name === "C") { this.commitKey(cx); return; }
    if (name === "x") { this.clearSent(cx); return; }
    if (name === "l") { this.listComments(); return; }
    if (name === "n" || name === "N") { this.stepComment(name === "n" ? 1 : -1, cx); return; }
    if (name === "f" || name === "F") { this.stepFile(name === "f" ? 1 : -1, cx); return; }
    if (name === "tab") { this.area = this.area === "list" ? "diff" : "list"; return; }
    if (this.area === "list") return this.listKey(name, cx);
    return this.diffKey(name, cx);
  }

  listKey(name, cx) {
    const rows = this.listRows();
    switch (name) {
      case "j": case "down": this.moveList(1, cx); break;
      case "k": case "up": this.moveList(-1, cx); break;
      case "pagedown": this.moveList(this.page(), cx); break;
      case "pageup": this.moveList(-this.page(), cx); break;
      case "home": this.moveList(-rows.length, cx); break;
      case "end": this.moveList(rows.length, cx); break;
      case "enter": this.listEnter(cx); break;
      case "left": this.listLeft(); break;
      case "right": this.listRight(cx); break;
      case "space": this.stageKey(cx); break;
      case "v": this.listAnchor = this.listAnchor === null ? this.listAt : null; break;
      case "escape": this.listAnchor = null; break;
      case "]": case "[": case "c": case "e": case "d":
        this.area = "diff"; this.diffKey(name, cx); break;
    }
  }

  diffKey(name, cx) {
    switch (name) {
      case "j": case "down": this.moveDiff(1); break;
      case "k": case "up": this.moveDiff(-1); break;
      case "pagedown": this.moveDiff(this.page()); break;
      case "pageup": this.moveDiff(-this.page()); break;
      case "home": this.cursor = Math.max(0, this.rows.findIndex(core.isLineRow)); this.scroll.scroll_to_item(0); break;
      case "end": this.moveDiff(this.rows.length); break;
      case "]": this.jumpChange(1); break;
      case "[": this.jumpChange(-1); break;
      case "left": this.hscroll = Math.max(0, this.hscroll - 8); this.hrest = 0; break;
      case "right": this.hscroll = Math.min(this.maxSideways(), this.hscroll + 8); this.hrest = 0; break;
      case "v": this.anchor = this.anchor === null ? this.cursor : null; break;
      case "escape": if (this.anchor !== null) this.anchor = null; else this.area = "list"; break;
      case "enter": break;
      case "c": this.startComment(cx); break;
      case "e": this.editComment(cx); break;
      case "d": this.deleteComment(cx); break;
      case "space": this.flash = "Space stages from the list: press Tab or Esc to go there."; break;
    }
  }

  modalKey(name, cx) {
    const m = this.modal;
    switch (m.kind) {
      case "help": this.modal = null; return;
      case "notice":
        // Any key closes it, and is not acted on, unless it is the one key
        // the box offers.
        this.modal = null;
        if (m.action && name === m.action.key) return m.action.run(cx);
        return m.onClose?.(cx);
      case "watch": return; // keys wait until the commit is done
      case "editor":
        if (name === "escape") this.cancelEditor(m);
        else if (name === "cmd-enter" || name === "ctrl-enter") this.finishEditor(m, cx);
        return;
      case "confirm": {
        this.modal = null;
        if (name === "y") return m.yes?.(cx);
        if (name === "n" && m.no) return m.no(cx);
        if (m.otherKey && name === m.otherKey) return m.other?.(cx);
        return m.cancel?.(cx);
      }
      case "picker": return this.pickerKey(m, name, cx);
    }
  }

  pickerItems(m) {
    const f = m.filter.toLowerCase();
    return m.items.filter((it) => it.label.toLowerCase().includes(f));
  }

  pickerKey(m, name, cx) {
    const items = this.pickerItems(m);
    switch (name) {
      case "escape": this.modal = null; return m.cancel?.(cx);
      case "down": m.at = Math.min(items.length - 1, m.at + 1); return;
      case "up": m.at = Math.max(0, m.at - 1); return;
      case "backspace": m.filter = m.filter.slice(0, -1); m.at = 0; return;
      case "ctrl-u": m.filter = ""; m.at = 0; return;
      case "tab":
        if (m.ranged && items[m.at]) m.marked = m.marked === items[m.at].value ? null : items[m.at].value;
        return;
      case "enter": {
        let chosen = items[m.at]?.value;
        if (chosen === undefined) {
          if (m.freeText && m.filter.trim()) chosen = m.filter.trim();
          else return;
        }
        let values = [chosen];
        if (m.ranged && m.marked && m.marked !== chosen) {
          const all = m.items.map((it) => it.value);
          values = [m.marked, chosen].sort((a, b) => all.indexOf(a) - all.indexOf(b));
        }
        this.modal = null;
        m.choose(values, cx);
        return;
      }
      case "space": m.filter += " "; m.at = 0; return;
    }
    if ([...name].length === 1) { m.filter += name; m.at = 0; }
  }

  // The rows again (comments, a comment box, the view changed), the cursor
  // staying on its line.
  placeRows() {
    const pos = core.positionOf(this.rows[this.cursor] ?? {});
    this.layout();
    this.cursor = core.rowAt(this.rows, pos);
  }

  cycleView() {
    this.view = VIEWS[(VIEWS.indexOf(this.view) + 1) % VIEWS.length];
    this.relayout();
    this.flash = `Diff view: ${this.view}`;
  }

  relayout() {
    this.placeRows();
    this.scroll.scroll_to_item(this.cursor, "center");
  }

  // ------------------------------------------------------------ full width

  // In the side panel, full width hides the terminals (the layout's "main")
  // and lets the panel take their room; Herdr keeps that over a restart, so
  // it is read from the layout. In a pane, it is the pane's zoom.
  isWide() {
    if (!this.panel) return spaces().flatMap((s) => s.tabs ?? []).find((t) => t.id === this.origin.tab)?.zoomed === true;
    return findNode(layout(), "main")?.hidden === true;
  }

  toggleWide() {
    if (!this.panel) { if (this.myPane()) run("pane.zoom", { pane: this.myPane() }); return; }
    const root = layout(), main = findNode(root, "main"), panel = findNode(root, "panel");
    if (!main || !panel) { this.flash = "This layout has no terminals for the review to cover."; return; }
    if (main.hidden) {
      run("layout.show", { id: "main" });
      // Back to the width it had, leaving the terminals at least 360 px.
      const px = Math.round(Math.min(this.panelWidth ?? 600, Math.max(280, this.size.width - 360)));
      run("layout.resize", { id: "panel", px });
    } else {
      this.panelWidth = panel.size?.px ?? null;
      run("layout.hide", { id: "main" });
      run("layout.resize", { id: "panel", weight: 1 });
    }
  }

  // ------------------------------------------------------------ the mouse in the diff

  // The diff row under a pointer event, by the rows' heights and the scroll;
  // clamp: a point above or below the rows gives the first or the last.
  rowUnder(e, clamp = false) {
    const p = e.local_position;
    if (!p) return -1;
    const zoom = Number(settings().zoom) || 1;
    let y = p.y / zoom + this.scroll.offset().y;
    if (clamp) y = Math.max(0, Math.min(y, this.heights.reduce((a, b) => a + b, 0) - 1));
    return core.rowAtY(this.heights, y);
  }

  diffPress(e, cx) {
    const zoom = Number(settings().zoom) || 1;
    // The scrollbar's strip is the scrollbar's.
    if (e.bounds && e.local_position && e.local_position.x > e.bounds.width - 14 * zoom) return;
    const i = this.rowUnder(e);
    const kind = this.rows[i]?.kind;
    if (kind === "draft") { cx.stop_propagation(); return; } // the text box's own
    if (kind === "draft-actions") {
      cx.stop_propagation();
      const x = (e.local_position?.x ?? 0) / zoom - DRAFT_BUTTONS_X;
      this.draftButton(x >= 0 && x < DRAFT_BUTTON_W ? "save" : x >= DRAFT_BUTTON_W + 8 && x < 2 * DRAFT_BUTTON_W + 8 ? "cancel" : null, cx);
      return;
    }
    // A press elsewhere while a box is open only closes an empty one (the rows
    // move up under the pointer as it goes) or keeps a written one.
    if (this.modal?.inline) {
      if (!this.leaveDraft()) cx.stop_propagation();
      cx.notify();
      return;
    }
    this.pressRow(i, { shift: Boolean(e.modifiers?.shift), twice: e.click_count === 2 }, cx);
  }

  diffDrag(e, cx) {
    if (!this.drag) return;
    if (e.pressed_button !== "left") { this.releaseDrag(cx); return; } // let go outside the window
    this.dragTo(this.rowUnder(e, true), cx);
  }

  // A press on a line: the cursor goes there and a selection starts (Shift
  // keeps the one there was). A double-click comments on the line.
  pressRow(i, { shift = false, twice = false } = {}, cx) {
    const row = this.rows[i];
    if (row?.kind === "comment") { this.cursor = Math.max(0, i - 1); this.area = "diff"; cx.notify(); return; }
    if (!core.isLineRow(row)) return;
    if (twice) { this.anchor = null; this.cursor = i; this.area = "diff"; this.startComment(cx); cx.notify(); return; }
    if (shift && this.area === "diff") { if (this.anchor === null) this.anchor = this.cursor; }
    else this.anchor = i;
    this.cursor = core.clampToHunk(this.rows, this.anchor, i);
    this.area = "diff";
    this.drag = { from: i };
    cx.notify();
  }

  dragTo(i, cx) {
    if (!this.drag || i < 0) return;
    if (this.anchor === null) { this.drag = null; return; } // the diff was reloaded under it
    const to = core.clampToHunk(this.rows, this.anchor, i);
    if (to === this.cursor) return;
    this.cursor = to;
    this.scroll.scroll_to_item(to);
    cx.notify();
  }

  // Letting go: a selection of two lines or more opens the comment box under them.
  releaseDrag(cx) {
    if (!this.drag) return;
    this.drag = null;
    if (this.anchor !== null && core.lineRowsBetween(this.rows, this.anchor, this.cursor) >= 2) this.startComment(cx);
    else this.anchor = null;
    cx.notify();
  }

  draftButton(which, cx) {
    const m = this.modal;
    if (!m?.inline) return;
    if (which === "save") this.act(cx, (cx) => this.finishEditor(m, cx));
    else if (which === "cancel") { this.cancelEditor(m); cx.notify(); }
    else m.state.focus();
  }

  // review-me.key:<name> drives the keys from `herdr-app do`, for tests,
  // only while the config folder holds a file named gui-test-commands.
  testCommand(command, cx) {
    if (command.startsWith("key:")) this.key(command.slice(4), cx);
    else if (command.startsWith("width:")) {
      // width:<px> as a drag of the divider would set it (then let go), width:reset as a double-click.
      const arg = command.slice(6);
      if (arg === "reset") this.resetListWidth();
      else { this.split.drag = { x: 0, from: this.listWidth() }; this.setListWidth(Number(arg)); this.splitRelease(cx); }
    } else if (command.startsWith("wheel:")) {
      // wheel:<dx>:<dy>[:shift], a wheel or trackpad step over the diff, through wheel().
      const [dx, dy, shift] = command.slice(6).split(":");
      this.wheel({ delta: { x: Number(dx), y: Number(dy) }, modifiers: { shift: shift === "shift" } }, cx);
    } else if (command === "state") console.log("[review-me] state", JSON.stringify({ size: this.size, list: this.listWidth(), want: this.split.want, split: this.isSplit(), hscroll: this.hscroll, widest: this.widest, textCols: this.textCols, max: this.maxSideways(), area: this.area, open: this.open }));
    else if (command.startsWith("drag:")) {
      // drag:<from row>:<to row>, as a mouse drag would (pressRow, dragTo, releaseDrag).
      const [from, to] = command.slice(5).split(":").map(Number);
      if (this.leaveDraft()) { this.pressRow(from, {}, cx); this.dragTo(to, cx); this.releaseDrag(cx); }
    } else if (command.startsWith("press:")) {
      // press:<x>:<y>, a click at that point of the diff's box, in window px, through diffPress.
      const [x, y] = command.slice(6).split(":").map(Number);
      this.diffPress({ button: "left", click_count: 1, modifiers: {}, local_position: { x, y } },
        { stop_propagation() {}, notify: () => cx.notify(), spawn: (f) => cx.spawn(f) });
      this.releaseDrag(cx);
    } else if (command.startsWith("draft:")) this.draftButton(command.slice(6), cx);
    else if (command.startsWith("text:") && this.modal?.kind === "editor") this.modal.state.set_value(decodeURIComponent(command.slice(5)));
    else if (command === "submit" && this.modal?.kind === "editor") this.finishEditor(this.modal, cx);
  }

  myPane() {
    if (this.me && panes().some((p) => p.pane === this.me)) return this.me;
    const mine = panes().filter((p) => p.mod === "review-me" && (!this.origin.tab || p.tab === this.origin.tab));
    const claimed = (globalThis[Symbol.for("review-me.panes.v1")] ??= new Set());
    const free = mine.find((p) => p.focused && !claimed.has(p.pane)) ?? mine.find((p) => !claimed.has(p.pane));
    if (free) { this.me = free.pane; claimed.add(free.pane); }
    return this.me;
  }

  async close() {
    (globalThis[Symbol.for("review-me.panes.v1")] ??= new Set()).delete(this.me);
  }

  // ------------------------------------------------------------ turns

  // A turn begins when an agent starts working. The working tree is recorded
  // then, for the last-turn scope, by the plugin's own snapshot code.
  watchTurns(cx) {
    if (!this.turns) return;
    for (const a of agents()) {
      if (a.address.includes("/")) continue; // on another machine
      const previous = TURNS.status.get(a.address);
      if (previous === a.status) continue;
      TURNS.status.set(a.address, a.status);
      if (previous === undefined || !core.startsTurn(previous, a.status) || TURNS.busy.has(a.address)) continue;
      const cwd = panes().find((p) => p.terminal === a.address)?.cwd;
      if (!cwd) continue;
      TURNS.busy.add(a.address);
      cx.spawn(async () => {
        try { await this.turns.ask("start-turn", { pane: a.address }, cwd); } catch { /* not a repository, or busy */ }
        finally { TURNS.busy.delete(a.address); }
      });
    }
  }

  // ------------------------------------------------------------ drawing

  render(cx) {
    this.watchTurns(cx);
    const active = window()?.active !== false;
    if (active && !this.windowActive) this.refreshSoon(cx);
    this.windowActive = active;
    if (this.panel) this.follow(cx);
    if (this.autoReloadDue()) this.refreshSoon(cx, { auto: true });
    if (!this.panel) {
      this.myPane();
      // When the pane gets the focus (opened, clicked, pane.go), the keys come here.
      const paneFocused = Boolean(this.me) && focused()?.pane === this.me;
      // A task runs at once up to its first await: the focus moves after this frame.
      if (paneFocused && !this.paneFocused && (!this.modal || this.modal.inline)) cx.spawn(async (cx) => { await cx.sleep(1); this.focusHere(); });
      this.paneFocused = paneFocused;
    }
    const t = theme();
    const root = ui.frame(t, this.panel).id("review-root").relative()
      .track_focus(this.handle)
      .on_size_change((size, cx) => {
        const zoom = Number(settings().zoom) || 1;
        const next = { width: size.width / zoom, height: size.height / zoom };
        if (Math.abs(next.width - this.size.width) < 1 && Math.abs(next.height - this.size.height) < 1) return;
        const wasSplit = this.isSplit();
        this.size = next;
        if (wasSplit !== this.isSplit()) this.relayout();
        cx.notify();
      })
      .on_key_down((e, cx) => {
        const name = keyName(e);
        if (this.modal?.kind === "editor" && !["escape", "cmd-enter", "ctrl-enter"].includes(name)) return;
        cx.stop_propagation();
        this.act(cx, (cx) => this.key(name, cx));
      })
      // The keyboard comes here, or to the comment box when one is open (a
      // press in its text box stops in diffPress before reaching this).
      .on_mouse_down("left", () => this.focusHere())
      .on_window_mouse_move((e, cx) => this.splitMove(e, cx))
      .on_window_mouse_up("left", (_e, cx) => this.splitRelease(cx));
    if (this.problem) return root.child(this.header(t)).child(div().p(16).text_color(t.muted).child(this.problem));
    const body = h_flex().flex_1().min_h(0).w_full().relative();
    const narrow = this.narrow();
    if (!narrow || this.area === "list") body.child(this.list(t));
    if (!narrow || this.area === "diff") body.child(this.diffPane(t));
    if (!narrow) body.child(ui.splitHandle("review-split", t, { at: this.listWidth(), active: Boolean(this.split.drag), onDown: (e, cx) => { this.splitPress(e); cx.notify(); } }));
    root.child(this.header(t)).child(body).child(this.footer(t));
    if (this.modal && !this.modal.inline) root.child(this.modalView(t));
    return root;
  }

  header(t) {
    const unsent = this.comments.filter((c) => !c.sent).length;
    // A click that would take the review elsewhere waits for an open comment
    // box (leaveDraft); the view, refresh and full width leave it be.
    const click = (act, keepsDraft = false) => (_e, cx) => this.act(cx, (cx) => (keepsDraft || this.leaveDraft()) && act(cx));
    const wide = this.isWide();
    const viewIcon = this.view === "unified" ? "rows" : "columns";
    const head = ui.header(t, {
      title: "Review",
      context: this.opened?.name ?? "",
      busy: this.loading ? "Loading…" : "",
      view: [
        ui.iconButton("view", viewIcon, `View: ${this.view} (|)`, click(() => this.cycleView(), true), t),
        ui.iconButton("refresh", "refresh", "Refresh (r)", click((cx) => this.load(cx), true), t),
        ui.iconButton("wide", wide ? "exit-full" : "full", wide ? "Exit full width (z)" : "Full width (z)", click(() => this.toggleWide(), true), t),
        ui.iconButton("help", "help", "Keys (?)", click(() => { this.modal = { kind: "help" }; }), t),
      ],
      secondary: ui.button("send", unsent ? `Send ${unsent}` : "Send", click((cx) => this.sendKey(cx)), t, { enabled: unsent > 0, tip: "Paste the comments into the agent (s)" }),
      primary: ui.button("commit", "Commit", click((cx) => this.commitKey(cx)), t,
        { kind: "primary", enabled: this.scope.kind === "uncommitted" && this.stagedCount() > 0, tip: "Commit what is staged (C)" }),
    });
    const scopes = ui.segmented("scope", SCOPES.map((sc) => ({ id: sc.kind, label: this.scopeLabel(sc) })), this.scope.kind,
      (kind, _e, cx) => this.act(cx, (cx) => this.leaveDraft() && this.setScope(kind, cx)), t);
    return v_flex().flex_none().child(head).child(ui.toolbar(t).child(h_flex().id("scope-scroll").flex_1().min_w(0).overflow_x_scroll().child(scopes)));
  }

  list(t) {
    const rows = this.listRows();
    const counts = core.unsentCounts(this.comments);
    const width = this.listWidth();
    const focusedHere = this.area === "list";
    const [selFrom, selTo] = this.listAnchor === null ? [-1, -1] : [Math.min(this.listAnchor, this.listAt), Math.max(this.listAnchor, this.listAt)];
    const folderCount = (row) => [...counts].filter(([p]) => p.startsWith(row.dir + "/")).reduce((n, [, k]) => n + k, 0);
    return div().w(width).h_full().flex_none().relative().border_r(1).border_color(t.border)
      .child(v_flex().id("review-list").absolute().inset_0().overflow_y_scroll().p(6).children(rows.map((row, i) => {
        const change = row.file >= 0 ? this.changes[row.file] : null;
        const isOpen = change && core.fileKey(change) === this.open;
        const cursor = i === this.listAt;
        const selected = i >= selFrom && i <= selTo;
        const el = h_flex().id(`row-${i}`).h(28).flex_none().pl(8 + row.depth * 16).pr(6).gap(6).items_center().rounded(6).cursor_pointer()
          .when(cursor && focusedHere, (e) => e.bg(t.selected))
          .when(selected && !cursor, (e) => e.bg(t.hover))
          .when(!cursor || !focusedHere, (e) => e.hover((s) => s.bg(t.hover)))
          .on_click((_e, cx) => this.act(cx, (cx) => {
            if (!this.leaveDraft()) return;
            this.listAt = i; this.area = "list";
            if (row.dir !== undefined) this.toggleFold(row.key);
            else if (change) this.show(core.fileKey(change), cx);
            this.handle.focus();
          }));
        if (row.heading) return el.child(div().text_size(11).font_semibold().text_color(t.dim).child(row.label.toUpperCase()));
        if (row.dir !== undefined) {
          const n = folderCount(row);
          return el.child(div().w(12).flex_none().text_color(t.dim).child(ui.icon(this.folded.has(row.key) ? "chevron-right" : "chevron-down", 12)))
            .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(row.label))
            .when(n > 0 && this.folded.has(row.key), (e) => e.child(div().text_size(11).text_color(t.accent).child(`●${n}`)));
        }
        const letter = core.statusLetter(change.status);
        const n = counts.get(change.path) ?? 0;
        return el.child(div().w(12).flex_none().text_size(11).font_semibold().font_family(settings().font_family ?? "JetBrains Mono").text_color(statusColour(letter, t)).child(letter))
          .child(div().flex_1().min_w(0).truncate().when(isOpen && !focusedHere, (e) => e.font_semibold()).child(row.label))
          .when(n > 0, (e) => e.child(div().text_size(11).text_color(t.accent).child(`●${n}`)))
          .when(this.scope.kind === "uncommitted", (e) => e.child(div().id(`stage-${i}`).w(20).h(20).flex().flex_none().items_center().justify_center().rounded(4).text_size(12).text_color(t.dim)
            .tooltip(change.staged ? "Unstage (Space)" : "Stage (Space)")
            .hover((s) => s.bg(t.raised).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); this.act(cx, (cx) => { if (!this.leaveDraft()) return; this.listAt = i; this.listAnchor = null; return this.stageKey(cx); }); })
            .child(change.staged ? "−" : "+")));
      })).when(!rows.length, (e) => e.child(div().p(10).text_color(t.dim).child(this.loading ? "Loading…" : this.notice || ""))))
      .child(Scrollbar.vertical("review-list").absolute().inset_0());
  }

  diffPane(t) {
    const change = this.openChange();
    const size = this.fontSize(), rowH = this.rowH(), charW = this.charW();
    const width = this.diffWidth();
    const split = this.isSplit() && !this.diff?.one_sided;
    const gutter = this.gutterW();
    const textCols = Math.max(10, Math.floor((split ? (width - 2) / 2 - gutter - 18 : width - (this.diff?.one_sided ? gutter : 2 * gutter) - 22) / charW));
    this.textCols = textCols;
    if (this.hscroll > this.maxSideways()) { this.hscroll = this.maxSideways(); this.hrest = 0; }
    const commentCols = Math.max(20, Math.floor((width - 60) / charW));
    const lh = Math.ceil(size * 1.5);
    // The comment box: a heading and a text box of four lines, then a row of buttons.
    const textH = 4 * lh + 8, draftH = 34 + lh + textH, actionsH = 48;
    const heights = this.rows.map((r) => (r.kind === "comment" ? (core.wrap(r.comment.text, commentCols).length + 1) * lh + 12
      : r.kind === "draft" ? draftH : r.kind === "draft-actions" ? actionsH : rowH));
    this.heights = heights;
    const [selFrom, selTo] = this.anchor === null ? [-1, -1] : [Math.min(this.anchor, this.cursor), Math.max(this.anchor, this.cursor)];
    // The lines a comment box is about stay marked while it is open.
    const draft = this.modal?.inline && this.modal.draft.path === this.diff?.path ? this.modal.draft : null;
    const drafted = (row) => Boolean(draft) && core.rowLines(row).some((l) => core.inDraft(draft, l));
    const dark = settings().dark !== false;
    const title = change ? `${core.statusLetter(change.status)}  ${change.path}${change.old_path ? `  (from ${change.old_path})` : ""}${this.scope.kind === "uncommitted" && this.changes.filter((c) => c.path === change.path).length > 1 ? (change.staged ? "  · the staged part" : "  · the part not staged") : ""}` : "";
    const ctx = { t, size, rowH, charW, gutter, textCols, commentCols, split, dark, lh, textH, draftH, actionsH };
    return v_flex().flex_1().min_w(0).h_full()
      .child(h_flex().h(36).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border).text_size(12)
        .child(div().flex_1().min_w(0).truncate().text_color(this.area === "diff" ? t.foreground : t.muted).child(title || (this.loading ? "Loading…" : this.notice || "")))
        .when(this.hscroll > 0, (e) => e.child(div().text_color(t.dim).child(`→ ${this.hscroll}`))))
      .child(div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        .child(v_virtual_list("review-diff", this.rows.length, heights, (i) => `${i}`, (range) => this.rows.slice(range.start, range.end).map((row, k) => {
          const i = range.start + k;
          return this.diffRow(row, ctx, i === this.cursor, (i >= selFrom && i <= selTo) || drafted(row));
        })).size_full().track_scroll(this.scroll))
        .child(Scrollbar.vertical("review-diff").absolute().inset_0())
        // Clicks, drags and the comment box's buttons: rows can't listen
        // themselves, so the list's box finds the row by where the pointer is.
        .on_mouse_down("left", (e, cx) => this.diffPress(e, cx))
        .on_scroll_wheel((e, cx) => this.wheel(e, cx))
        .on_window_mouse_move((e, cx) => this.diffDrag(e, cx))
        .on_window_mouse_up("left", (_e, cx) => this.releaseDrag(cx)));
  }

  diffRow(row, c, isCursor, isSelected) {
    const { t, rowH } = c;
    if (row.kind === "note") return div().h(rowH).px(12).flex().items_center().text_size(12).text_color(row.failed ? t.ansi1 : t.dim).italic().child(row.text);
    if (row.kind === "hunk") return div().h(rowH).px(12).flex().items_center().bg(t.raised).text_color(t.dim).truncate().child(row.text);
    if (row.kind === "comment") return this.commentRow(row, c);
    if (row.kind === "draft") return this.draftRow(row, c);
    if (row.kind === "draft-actions") return this.draftActions(c);
    const mark = isCursor && this.area === "diff" ? t.accent : isSelected ? t.muted : null;
    const el = h_flex().h(rowH).w_full().overflow_hidden()
      .when(isCursor, (e) => e.bg(t.selected)).when(isSelected && !isCursor, (e) => e.bg(t.hover))
      .child(div().w(3).h_full().flex_none().when(Boolean(mark), (e) => e.bg(mark)));
    if (row.kind === "pair") {
      return el.child(this.half(row.left, "old", c, isCursor || isSelected)).child(div().w(1).h_full().bg(t.border)).child(this.half(row.right, "new", c, isCursor || isSelected));
    }
    const line = row.line;
    const tint = this.tint(line, c, isCursor || isSelected);
    const num = (n) => div().w(c.gutter).flex_none().pr(6).text_right().text_color(t.dim).child(n ? String(n) : "");
    return el.when(Boolean(tint), (e) => e.bg(tint))
      .when(!this.diff.one_sided, (e) => e.child(num(line.k === core.ADDED ? 0 : line.o)))
      .child(num(line.k === core.REMOVED ? 0 : line.n))
      .child(this.sign(line, c))
      .child(this.text(line, c, c.textCols));
  }

  half(line, side, c, highlighted) {
    const { t } = c;
    const box = h_flex().flex_1().min_w(0).h_full().overflow_hidden();
    if (!line) return box.bg(t.surface);
    const tint = line.k === core.CONTEXT ? null : this.tint(line, c, highlighted);
    const n = side === "old" ? line.o : line.n;
    return box.when(Boolean(tint), (e) => e.bg(tint))
      .child(div().w(c.gutter).flex_none().pr(6).text_right().text_color(t.dim).child(n ? String(n) : ""))
      .child(this.sign(line, c))
      .child(this.text(line, c, c.textCols));
  }

  tint(line, c, highlighted) {
    if (line.k === core.ADDED) return c.t.ansi2 + (highlighted ? "40" : "22");
    if (line.k === core.REMOVED) return c.t.ansi1 + (highlighted ? "40" : "22");
    return null;
  }

  sign(line, c) {
    const s = line.k === core.ADDED ? "+" : line.k === core.REMOVED ? "−" : " ";
    return div().w(c.charW * 2).flex_none().text_color(line.k === core.ADDED ? c.t.ansi2 : line.k === core.REMOVED ? c.t.ansi1 : c.t.dim).child(s);
  }

  text(line, c, cols) {
    const { t } = c;
    const strong = line.k === core.ADDED ? t.ansi2 + "66" : t.ansi1 + "66";
    const segs = core.segments(line, { from: this.hscroll, width: cols });
    return h_flex().flex_1().min_w(0).overflow_hidden().children(segs.map((s) => div().flex_none()
      .text_color(c.dark && s.colour ? s.colour : t.foreground)
      .when(s.italic && c.dark, (e) => e.italic())
      .when(s.strong, (e) => e.bg(strong))
      .child(s.text)));
  }

  commentRow(row, c) {
    const { t, size } = c;
    const comment = row.comment;
    const stale = core.outdated(comment, this.diff);
    const heading = `${core.lineLabel(comment)}${row.away ? " · its lines are not shown" : ""}${stale ? " · outdated" : comment.sent ? " · sent" : ""}`;
    const lh = Math.ceil(size * 1.5);
    return div().w_full().px(10).py(6).child(v_flex().w_full().px(10).py(2).rounded(6).bg(t.raised).border_l(3)
      .border_color(stale ? t.blocked : comment.sent ? t.dim : t.ansi5)
      .child(div().h(lh).text_size(size - 1).text_color(stale ? t.blocked : t.dim).child(heading))
      .children(core.wrap(comment.text, c.commentCols).map((line) => div().h(lh).text_color(comment.sent ? t.muted : t.foreground).child(line || " "))));
  }

  // The comment box, under the lines it is about. Its height is draftH:
  // padding 6 + 8, the heading, a gap of 6, the text box with its padding and border.
  draftRow(row, c) {
    const { t, size, lh, textH, draftH } = c;
    const m = this.modal;
    if (!m?.inline) return div().h(draftH);
    return div().w_full().h(draftH).px(10).pt(6).child(v_flex().w_full().h_full().px(10).pt(8).gap(6).rounded_t(6).bg(t.raised).border_l(3).border_color(t.accent)
      .child(div().h(lh).flex_none().text_size(size - 1).text_color(t.dim).truncate().child(`${m.title}${row.away ? " · its lines are not shown" : ""}`))
      .child(div().flex_none().rounded(6).border_1().border_color(t.accent).bg(t.background).p(6).child(Textarea.new(m.state).h(textH))));
  }

  // Its buttons, a row of their own: diffPress finds them at DRAFT_BUTTONS_X.
  draftActions(c) {
    const { t, actionsH } = c;
    const b = (label, strong) => div().w(DRAFT_BUTTON_W).h(26).flex_none().flex().items_center().justify_center().rounded(6).text_size(12)
      .border_1().border_color(strong ? t.accent : t.border).text_color(t.foreground).child(label);
    return div().w_full().h(actionsH).px(10).pb(6).child(h_flex().w_full().h_full().px(10).gap(8).items_center().rounded_b(6).bg(t.raised).border_l(3).border_color(t.accent)
      .child(b("Save  ⌘Enter", true)).child(b("Cancel  Esc", false))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child("Enter adds a line")));
  }

  footer(t) {
    const hints = this.area === "list"
      ? "j k move · Enter open · Space stage · c comment · s send · C commit · ? keys"
      : this.modal?.inline ? "⌘Enter saves the comment · Esc cancels · Enter adds a line"
      : "j k move · ] [ changes · drag or v select · c comment · e edit · ? keys";
    return h_flex().min_h(26).flex_none().px(12).py(4).gap(8).items_center().border_t(1).border_color(t.border).text_size(12)
      .child(div().flex_1().min_w(0).text_color(this.flash ? t.foreground : t.dim).child(this.flash || hints))
      .when(this.listAnchor !== null || this.anchor !== null, (e) => e.child(div().text_color(t.accent).child("selecting")));
  }

  modalView(t) {
    const m = this.modal;
    const box = v_flex().w(Math.max(260, Math.min(640, this.size.width - 32))).max_h(this.size.height - 40).min_w(0).overflow_hidden().p(16).gap(8).rounded(10).bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_lg();
    const keys = (text) => div().text_size(11).text_color(t.dim).child(text);
    let content;
    switch (m.kind) {
      case "help":
        content = box.child(div().font_semibold().child("Keys"))
          .child(v_flex().id("help-keys").gap(4).overflow_y_scroll().max_h(this.size.height - 150).children((this.panel ? PANEL_HELP : HELP).map(([k, what]) => h_flex().gap(12).text_size(12).items_start()
            .child(div().w(this.size.width < 600 ? 90 : 160).flex_none().text_color(t.accent).child(k)).child(div().flex_1().min_w(0).text_color(t.foreground).child(what)))))
          .child(keys("Any key closes this."));
        break;
      case "notice":
        // A new notice opens at its start, or at its end when that is what
        // explains it (a refused commit); after that it scrolls as you scroll it.
        if (!m.placed) { m.placed = true; this.noticeScroll.scroll_to_item(m.endFirst ? Math.max(0, m.lines.length - 1) : 0); }
        content = box.child(div().font_semibold().child(m.title)).child(v_flex().id("notice-lines").overflow_y_scroll().track_scroll(this.noticeScroll).max_h(this.size.height - 200).font_family(settings().font_family ?? "JetBrains Mono").text_size(12)
          .children(m.lines.map((l) => div().child(l || " ")))).when(Boolean(m.note), (e) => e.child(div().text_size(12).text_color(t.muted).child(m.note)))
          .when(Boolean(m.action), (e) => e.child(h_flex().gap(8).pt(4)
            .child(this.modalButton("notice-action", m.action.key, `${m.action.label} (${m.action.key})`, t, (cx) => this.key(m.action.key, cx)))
            .child(this.modalButton("notice-close", "escape", "Close (Esc)", t, (cx) => this.key("escape", cx)))))
          .child(keys(m.action ? `${m.action.key} sends this to the agent · any other key closes this` : "Any key closes this."));
        break;
      case "confirm":
        content = box.child(div().font_semibold().child(m.title)).child(div().child(m.question))
          .children((m.lines ?? []).map((l) => div().font_family(settings().font_family ?? "JetBrains Mono").text_size(12).text_color(t.muted).child(l || " ")))
          .children((m.warnings ?? []).map((w) => div().text_size(12).text_color(t.blocked).child("⚠ " + w)))
          .when(Boolean(m.itemsHead), (e) => e.child(div().text_size(12).font_semibold().text_color(t.muted).child(m.itemsHead)))
          .children((m.items ?? []).map((it) => div().text_size(12).pl(10).child("· " + it)))
          .child(h_flex().gap(8).pt(4)
            .child(this.modalButton("confirm-yes", "y", m.keys.split(" · ")[0], t, (cx) => this.key("y", cx)))
            .when(Boolean(m.no), (e) => e.child(this.modalButton("confirm-no", "n", "n", t, (cx) => this.key("n", cx))))
            .when(Boolean(m.otherKey), (e) => e.child(this.modalButton("confirm-other", m.otherKey, m.otherKey, t, (cx) => this.key(m.otherKey, cx))))
            .child(this.modalButton("confirm-cancel", "escape", "Cancel", t, (cx) => this.key("escape", cx))))
          .child(keys(m.keys));
        break;
      case "editor":
        content = box.child(div().text_size(12).text_color(t.muted).child(m.title))
          .child(div().rounded(6).border_1().border_color(t.accent).p(6).child(Textarea.new(m.state).h(m.commit ? 170 : 110)))
          .child(h_flex().gap(8)
            .child(this.modalButton("editor-save", "cmd-enter", m.commit ? "Done (⌘Enter)" : "Save (⌘Enter)", t, (cx) => this.finishEditor(m, cx)))
            .child(this.modalButton("editor-cancel", "escape", "Cancel (Esc)", t, () => this.cancelEditor(m))))
          .child(keys("⌘Enter saves · Enter adds a line · Esc cancels"));
        break;
      case "picker": {
        const items = this.pickerItems(m);
        m.at = Math.min(m.at, Math.max(0, items.length - 1));
        content = box.child(div().font_semibold().child(m.title))
          .child(div().px(8).h(28).flex().items_center().rounded(6).border_1().border_color(t.input ?? t.border).text_color(m.filter ? t.foreground : t.dim).child(m.filter || "Type to filter"))
          .child(v_flex().id("picker-items").overflow_y_scroll().max_h(Math.max(120, this.size.height - 240)).children(items.slice(0, 400).map((it, i) =>
            div().id(`pick-${i}`).px(8).h(24).flex().items_center().rounded(5).truncate().cursor_pointer().text_size(12)
              .when(i === m.at, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
              .when(m.marked !== undefined && m.marked === it.value, (e) => e.text_color(t.accent))
              .on_click((_e, cx) => this.act(cx, (cx) => { m.at = i; return this.key("enter", cx); }))
              .child(it.label))))
          .child(keys(m.freeText ? "↑ ↓ move · Enter chooses, or uses what you typed · Esc cancels" : m.ranged ? "↑ ↓ move · Tab marks one end · Enter chooses · Esc cancels" : "↑ ↓ move · Enter chooses · Esc cancels"));
        break;
      }
      case "watch": {
        const elapsed = Date.now() - m.started;
        const running = [...m.running.values()].sort((a, b) => a.since - b.since || a.pid - b.pid);
        content = box.child(div().font_semibold().child(`Committing ${core.files(m.files)} · ${core.shortDuration(elapsed)}`))
          .child(div().text_size(12).font_semibold().text_color(t.muted).child(`Running now · ${running.length}`))
          .children(running.slice(0, 8).map((p) => h_flex().gap(8).text_size(12).child(div().text_color(t.working).frames(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"], 90)).child(div().flex_1().truncate().child(p.label)).child(div().text_color(t.dim).child(core.shortDuration(elapsed - p.since)))))
          .when(m.finished.length > 0, (e) => e.child(div().text_size(12).font_semibold().text_color(t.muted).child(`Finished · ${m.finished.length}`))
            .children(m.finished.slice(-4).map((p) => h_flex().gap(8).text_size(12).child(div().child("·")).child(div().flex_1().truncate().child(p.label)).child(div().text_color(t.dim).child(core.shortDuration(p.took))))))
          .when(m.output.length > 0, (e) => e.child(div().text_size(12).font_semibold().text_color(t.muted).child("Output"))
            .children(m.output.map((l) => div().font_family(settings().font_family ?? "JetBrains Mono").text_size(11).truncate().child(l))))
          .child(keys("Keys wait until the commit is done."));
        break;
      }
    }
    return div().absolute().inset_0().flex().items_center().justify_center().bg("#00000066")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(content);
  }

  modalButton(id, key, label, t, act) {
    return div().id(id).px(10).h(26).flex().items_center().rounded(6).text_size(12).cursor_pointer().border_1().border_color(t.border)
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.act(cx, act)).child(label);
  }
}

// A change's letter in the shared look's status colours: added is git's green,
// modified is working, deleted and conflicted are blocked; renames stay plain.
function statusColour(letter, t) {
  switch (letter) {
    case "A": return t.ansi2 ?? t.done;
    case "M": case "T": return t.working;
    case "D": case "U": return t.blocked;
    case "R": case "C": return t.muted;
    default: return t.dim;
  }
}

function agentName(a) { return a.pane_name || a.program?.name || a.app || a.address; }

function truncate(s, n) { return s.length > n ? s.slice(0, n - 1) + "…" : s; }

function clock(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === now.toDateString()) return hm;
  return `${d.toLocaleString("en", { month: "short" })} ${d.getDate()} ${hm}`;
}
