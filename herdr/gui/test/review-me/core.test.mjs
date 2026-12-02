// Tests of the review mod's logic: node --test 'herdr/gui/test/**/*.test.mjs'
import { test } from "node:test";
import assert from "node:assert/strict";
import * as core from "../../mods/review-me/core.js";

const change = (path, status = "M", extra = {}) => ({ status, path, ...extra });
const labels = (rows) => rows.map((r) => `${"  ".repeat(r.depth)}${r.heading ? "# " : r.dir !== undefined ? "▸ " : ""}${r.label}`);

test("treeOrder puts staged changes first, then folders before files, each by name", () => {
  const order = core.treeOrder([change("z.txt"), change("a/b.txt"), change("a.txt"), change("y.txt", "M", { staged: true }), change("a/c/d.txt")]);
  assert.deepEqual(order.map((c) => c.path), ["y.txt", "a/c/d.txt", "a/b.txt", "a.txt", "z.txt"]);
});

test("treeRows lays a tree out, joining a folder that holds only one folder", () => {
  const changes = core.treeOrder([change("docs/guide/a.md"), change("docs/guide/b.md"), change("src/x.go"), change("README.md")]);
  assert.deepEqual(labels(core.treeRows(changes)), ["▸ docs/guide", "  a.md", "  b.md", "▸ src", "  x.go", "README.md"]);
});

test("treeRows leaves out what is inside a folded folder", () => {
  const changes = core.treeOrder([change("src/x.go"), change("src/y.go"), change("a.txt")]);
  const folded = new Set([core.rowKey("d", false, "src")]);
  assert.deepEqual(labels(core.treeRows(changes, folded)), ["▸ src", "a.txt"]);
});

test("treeRows splits staged and unstaged changes into sections with headings", () => {
  const changes = core.treeOrder([change("a.txt"), change("b.txt", "M", { staged: true }), change("a.txt", "M", { staged: true })]);
  assert.deepEqual(labels(core.treeRows(changes)), ["# Staged (2)", "a.txt", "b.txt", "# Changes (1)", "a.txt"]);
});

test("a renamed file shows the old name, or the old path when it moved", () => {
  assert.equal(core.fileLabel(change("src/new.go", "R", { old_path: "src/old.go" })), "old.go → new.go");
  assert.equal(core.fileLabel(change("lib/new.go", "R", { old_path: "src/old.go" })), "src/old.go → new.go");
});

test("filesUnder a folder, a heading and a file", () => {
  const changes = core.treeOrder([change("src/a.go", "M", { staged: true }), change("src/a.go"), change("src/b.go"), change("x.txt")]);
  const rows = core.treeRows(changes);
  const at = (label, staged) => rows.findIndex((r) => r.label === label && r.staged === staged);
  assert.deepEqual(core.filesUnder(rows, changes, at("src", false)).map((i) => changes[i].path), ["src/a.go", "src/b.go"]);
  assert.deepEqual(core.filesUnder(rows, changes, at("Staged (1)", true)).map((i) => changes[i].staged), [true]);
  assert.deepEqual(core.filesUnder(rows, changes, at("x.txt", false)).map((i) => changes[i].path), ["x.txt"]);
});

test("statusLetter shows an untracked file as A", () => {
  assert.equal(core.statusLetter("?"), "A");
  assert.equal(core.statusLetter("M"), "M");
});

// A hunk: context 1, removed 2 (old 2), added 2 and 3 (new 2, 3), context 4.
const hunk = {
  old_start: 1, old_lines: 3, new_start: 1, new_lines: 4,
  lines: [
    { k: 0, o: 1, n: 1, t: "one" },
    { k: 2, o: 2, t: "two" },
    { k: 1, n: 2, t: "TWO" },
    { k: 1, n: 3, t: "three" },
    { k: 0, o: 3, n: 4, t: "four" },
  ],
  pairs: [[0, 0], [1, 2], [-1, 3], [4, 4]],
};
const file = { path: "f.txt", one_sided: false, hunks: [hunk] };

test("commentFor numbers by the new lines when the selection has any", () => {
  const c = core.commentFor("f.txt", hunk.lines.slice(1, 4));
  assert.deepEqual(c, { path: "f.txt", side: "new", start: 2, end: 3, snippet: ["-two", "+TWO", "+three"] });
  assert.equal(core.lineLabel(c), "lines 2-3");
});

test("commentFor on removed lines only uses the old numbers", () => {
  const c = core.commentFor("f.txt", [hunk.lines[1]]);
  assert.equal(c.side, "old");
  assert.equal(core.lineLabel(c), "removed line 2");
});

test("a comment is outdated when the text of its lines changed, not when their kind did", () => {
  const c = core.commentFor("f.txt", [hunk.lines[2]]);
  assert.equal(core.outdated(c, file), false);
  const asContext = { ...file, hunks: [{ ...hunk, lines: hunk.lines.map((l) => (l === hunk.lines[2] ? { k: 0, o: 9, n: 2, t: "TWO" } : l)) }] };
  assert.equal(core.outdated(c, asContext), false);
  const edited = { ...file, hunks: [{ ...hunk, lines: hunk.lines.map((l) => (l === hunk.lines[2] ? { ...l, t: "Two!" } : l)) }] };
  assert.equal(core.outdated(c, edited), true);
});

test("diffRows unified: one row per line, a comment after its last line", () => {
  const c = { id: 1, ...core.commentFor("f.txt", hunk.lines.slice(2, 4)), text: "x" };
  const rows = core.diffRows(file, [c], false);
  assert.deepEqual(rows.map((r) => r.kind), ["line", "line", "line", "line", "comment", "line"]);
});

test("diffRows split: pairs side by side, never for a one-sided file", () => {
  assert.deepEqual(core.diffRows(file, [], true).map((r) => r.kind), ["pair", "pair", "pair", "pair"]);
  const added = { ...file, one_sided: true };
  assert.deepEqual(core.diffRows(added, [], true).map((r) => r.kind), ["line", "line", "line", "line", "line"]);
});

test("diffRows shows a comment whose lines are gone at the end", () => {
  const away = { id: 2, path: "f.txt", side: "new", start: 40, end: 40, snippet: ["+x"], text: "y" };
  const rows = core.diffRows(file, [away], false);
  assert.equal(rows.at(-1).kind, "comment");
  assert.equal(rows.at(-1).away, true);
});

test("diffRows shows a notice instead of lines", () => {
  assert.deepEqual(core.diffRows({ path: "b", notice: "Binary file.", hunks: [] }, [], false), [{ kind: "note", text: "Binary file.", failed: undefined }]);
});

test("nextChange jumps between blocks of changes", () => {
  const rows = core.diffRows(file, [], false);
  assert.equal(core.nextChange(rows, 0, 1), 1);
  assert.equal(core.nextChange(rows, 1, 1), -1); // rows 2 and 3 belong to the same block
  assert.equal(core.nextChange(rows, 4, -1), 1);
});

test("selectedLines refuses a selection across hunks", () => {
  const two = { ...file, hunks: [hunk, { ...hunk }] };
  const rows = core.diffRows(two, [], false);
  assert.equal(core.selectedLines(rows, 1, rows.length - 1), null);
  assert.equal(core.selectedLines(rows, 2, 3).length, 2);
});

test("rowAt finds a remembered line, else the first change", () => {
  const rows = core.diffRows(file, [], false);
  assert.equal(core.rowAt(rows, { old: 3, new: 4 }), 4);
  assert.equal(core.rowAt(rows, { old: 0, new: 99 }), 1);
  assert.equal(core.rowAt(rows, core.positionOf(rows[3])), 3);
});

test("diffRows puts the comment being written under its last line, as a box and its buttons", () => {
  const saved = { id: 1, ...core.commentFor("f.txt", hunk.lines.slice(2, 4)), text: "x" };
  const draft = { id: "draft", ...core.commentFor("f.txt", hunk.lines.slice(1, 4)) };
  const rows = core.diffRows(file, [saved], false, draft);
  assert.deepEqual(rows.map((r) => r.kind), ["line", "line", "line", "line", "comment", "draft", "draft-actions", "line"]);
  assert.equal(rows[5].comment, draft);
  assert.equal(rows[6].comment, draft);
});

test("diffRows shows a comment being edited in its place, once", () => {
  const saved = { id: 1, ...core.commentFor("f.txt", hunk.lines.slice(2, 4)), text: "x" };
  const rows = core.diffRows(file, [saved], false, { ...saved });
  assert.deepEqual(rows.map((r) => r.kind), ["line", "line", "line", "line", "draft", "draft-actions", "line"]);
});

test("diffRows leaves out a comment being written on another file", () => {
  const draft = { id: "draft", ...core.commentFor("g.txt", hunk.lines.slice(1, 2)) };
  assert.deepEqual(core.diffRows(file, [], false, draft).map((r) => r.kind), ["line", "line", "line", "line", "line"]);
});

test("inDraft marks the lines that were selected, a removed one too", () => {
  const lines = hunk.lines.slice(1, 4);
  const draft = { id: "draft", ...core.commentFor("f.txt", lines), marks: core.marksOf(lines) };
  assert.deepEqual(hunk.lines.map((l) => core.inDraft(draft, l)), [false, true, true, true, false]);
  // A comment being edited has no marks: its lines are the ones it covers.
  const editing = { id: 1, ...core.commentFor("f.txt", lines) };
  assert.deepEqual(hunk.lines.map((l) => core.inDraft(editing, l)), [false, false, true, true, false]);
});

test("rowAtY finds the row under a point, by the rows' heights", () => {
  const heights = [20, 20, 60, 20];
  assert.equal(core.rowAtY(heights, 0), 0);
  assert.equal(core.rowAtY(heights, 19.5), 0);
  assert.equal(core.rowAtY(heights, 20), 1);
  assert.equal(core.rowAtY(heights, 99), 2);
  assert.equal(core.rowAtY(heights, 100), 3);
  assert.equal(core.rowAtY(heights, 500), -1);
  assert.equal(core.rowAtY(heights, -1), -1);
  assert.equal(core.rowAtY([], 0), -1);
});

test("clampToHunk keeps a drag on the lines of the hunk it started in", () => {
  const two = { ...file, hunks: [hunk, { ...hunk }] };
  const rows = core.diffRows(two, [], false); // hunk, 5 lines, hunk, 5 lines
  assert.equal(core.clampToHunk(rows, 1, 3), 3);
  assert.equal(core.clampToHunk(rows, 2, 9), 5); // past its end: its last line
  assert.equal(core.clampToHunk(rows, 2, 6), 5); // on the next hunk's header
  assert.equal(core.clampToHunk(rows, 8, 0), 7); // before its start: its first line
  assert.equal(core.clampToHunk(rows, 8, 8), 8);
});

test("clampToHunk steps over the comments inside a hunk", () => {
  const c = { id: 1, ...core.commentFor("f.txt", hunk.lines.slice(2, 4)), text: "x" };
  const rows = core.diffRows(file, [c], false); // line, line, line, line, comment, line
  assert.equal(core.clampToHunk(rows, 0, 4), 3);
  assert.equal(core.clampToHunk(rows, 0, 5), 5);
});

test("lineRowsBetween counts the line rows of a range, either way round", () => {
  const c = { id: 1, ...core.commentFor("f.txt", hunk.lines.slice(2, 4)), text: "x" };
  const rows = core.diffRows(file, [c], false); // line, line, line, line, comment, line
  assert.equal(core.lineRowsBetween(rows, 2, 2), 1);
  assert.equal(core.lineRowsBetween(rows, 5, 3), 2);
  assert.equal(core.lineRowsBetween(rows, 0, 5), 5);
});

test("segments cut syntax runs where changed words begin and end, and expand tabs", () => {
  const line = { t: "\tx := \"hi\"", hl: [[1, "", false], [1, "#aaaaaa", false], [4, "", false], [4, "#00ff00", false]], iw: [[7, 9]] };
  const segs = core.segments(line);
  assert.equal(segs.map((s) => s.text).join(""), "    x := \"hi\"");
  assert.deepEqual(segs.filter((s) => s.strong).map((s) => s.text), ["hi"]);
  assert.equal(segs.find((s) => s.text === "x").colour, "#aaaaaa");
});

test("segments keep only the columns that show", () => {
  const segs = core.segments({ t: "abcdefgh", hl: [[4, "#111111", false], [4, "#222222", true]] }, { from: 2, width: 4 });
  assert.deepEqual(segs.map((s) => [s.text, s.colour]), [["cd", "#111111"], ["ef", "#222222"]]);
});

test("segments without colours give the whole line", () => {
  assert.deepEqual(core.segments({ t: "plain" }).map((s) => s.text), ["plain"]);
  assert.equal(core.columns("\tab"), 6);
});

test("wrap breaks at spaces and keeps blank lines", () => {
  assert.deepEqual(core.wrap("one two three\n\nfour", 7), ["one two", "three", "", "four"]);
  assert.deepEqual(core.wrap("abcdefghij", 4), ["abcd", "efgh", "ij"]);
});

test("programLabel names hooks, scripts and programs as you would", () => {
  assert.equal(core.programLabel("/repo/.git/hooks/pre-commit"), "pre-commit hook");
  assert.equal(core.programLabel("/usr/bin/python3 -u /x/lint.py --fix a.py"), "lint.py --fix a.py");
  assert.equal(core.programLabel("node_modules/.bin/eslint --fix a.ts"), "eslint --fix a.ts");
});

test("isTheCommit recognises the engine's commit only", () => {
  assert.equal(core.isTheCommit(["/usr/bin/git", "-c", "x=y", "commit", "--cleanup=whitespace", "-F", "-"]), true);
  assert.equal(core.isTheCommit(["git", "commit", "-m", "x"]), false);
});

test("parsePs and descendants follow the process tree", () => {
  const ps = core.parsePs("  10     1 01:02 /bin/review-me engine commit\n  11    10 00:01 git commit\n  12    11 00:01 sh .git/hooks/pre-commit\n  13     1 00:01 other\n");
  assert.deepEqual(core.descendants(ps, 10).map((p) => p.pid), [11, 12]);
});

test("outputLines drops escape sequences and keeps the latest text of a rewritten line", () => {
  assert.deepEqual(core.outputLines("\x1b[32mok\x1b[0m\nprogress 10%\rprogress 100%\n\x1b]0;title\x07done\n\n"), ["ok", "progress 100%", "done"]);
  assert.equal(core.outputLines(Array.from({ length: 10 }, (_, i) => `l${i}`).join("\n"), 3).join(","), "l7,l8,l9");
});

test("sendDecision refuses a blocked agent and asks again for an unknown state", () => {
  assert.equal(core.sendDecision("blocked"), "refuse");
  for (const s of ["idle", "done", "working"]) assert.equal(core.sendDecision(s), "send");
  assert.equal(core.sendDecision(undefined), "ask");
});

test("startsTurn: working after anything but working or blocked", () => {
  assert.equal(core.startsTurn("idle", "working"), true);
  assert.equal(core.startsTurn(undefined, "working"), true);
  assert.equal(core.startsTurn("blocked", "working"), false);
  assert.equal(core.startsTurn("working", "working"), false);
  assert.equal(core.startsTurn("idle", "done"), false);
});

test("token is 16 lowercase letters and digits", () => {
  assert.match(core.token(), /^[a-z0-9]{16}$/);
});

test("shortDuration", () => {
  assert.equal(core.shortDuration(1234), "1.2s");
  assert.equal(core.shortDuration(42000), "42s");
  assert.equal(core.shortDuration(125000), "2m05s");
});

test("followed: the focused terminal's folder and tab; a mod pane has no folder", () => {
  const panes = [{ pane: "p1", tab: "t1", cwd: "/r/a/sub" }, { pane: "p2", tab: "t2", mod: "api-client", cwd: null }];
  assert.deepEqual(core.followed({ tab: "t1", pane: "p1", cwd: "/elsewhere" }, panes), { tab: "t1", cwd: "/r/a/sub" });
  assert.deepEqual(core.followed({ tab: "t1", pane: null, cwd: "/r/b" }, panes), { tab: "t1", cwd: "/r/b" });
  assert.deepEqual(core.followed({ tab: "t2", pane: "p2", cwd: null }, panes), { tab: "t2", cwd: null });
  assert.deepEqual(core.followed(null, panes), { tab: null, cwd: null });
});

test("insideRepo: the root and the folders under it, not a sibling that starts the same", () => {
  assert.equal(core.insideRepo("/r/a", "/r/a"), true);
  assert.equal(core.insideRepo("/r/a", "/r/a/src/x"), true);
  assert.equal(core.insideRepo("/r/a", "/r/ab"), false);
  assert.equal(core.insideRepo("/r/a", "/r"), false);
  assert.equal(core.insideRepo(null, "/r/a"), false);
  assert.equal(core.insideRepo("/r/a", null), false);
});

test("openDue: a new folder opens; the same folder only after its open failed and RETRY_MS passed", () => {
  assert.equal(core.openDue("/r/b", "/r/a", null, 0), true);
  assert.equal(core.openDue(null, "/r/a", null, 0), false);
  // Opened (failedAt null): focusing it again changes nothing.
  assert.equal(core.openDue("/r/a", "/r/a", null, 1e9), false);
  // "Not a git repository" at 1000, then git init: tried again, but not on every frame.
  assert.equal(core.openDue("/r/a", "/r/a", 1000, 1000 + core.RETRY_MS - 1), false);
  assert.equal(core.openDue("/r/a", "/r/a", 1000, 1000 + core.RETRY_MS), true);
});

test("scopeParams: a list sends only the base picked with B; a file's diff, the base its list was made with", () => {
  // Shown: what the engine compared with last time. Sent again, a branch switch
  // (gh stack up) would keep comparing with the old branch's base.
  assert.deepEqual(core.scopeParams({ kind: "branch", base: "chore/layered-arch" }), { kind: "branch", base: "" });
  assert.deepEqual(core.scopeParams({ kind: "branch", base: "dev", picked: "main" }), { kind: "branch", base: "main" });
  // A file's diff is one more engine run: it names the base its list was made with.
  assert.deepEqual(core.scopeParams({ kind: "branch", base: "chore/layered-arch" }, { forFile: true }), { kind: "branch", base: "chore/layered-arch" });
  assert.deepEqual(core.scopeParams({ kind: "branch", base: "main", picked: "main" }, { forFile: true }), { kind: "branch", base: "main" });
  assert.deepEqual(core.scopeParams({ kind: "uncommitted", base: "x" }), { kind: "uncommitted" });
  assert.deepEqual(core.scopeParams({ kind: "commits", from: "a1", to: "b2" }), { kind: "commits", from: "a1", to: "b2" });
});

test("gitDirOf: a worktree's .git file names its git folder; else root/.git", () => {
  assert.equal(core.gitDirOf("/r/wt", "gitdir: /main/.git/worktrees/wt\n"), "/main/.git/worktrees/wt");
  assert.equal(core.gitDirOf("/r/wt", "gitdir: ../main/.git/worktrees/wt"), "/r/main/.git/worktrees/wt");
  assert.equal(core.gitDirOf("/r/sub", "gitdir: ../.git/modules/sub\r\n"), "/r/.git/modules/sub");
  // .git is a folder (readTextFile fails: null), or not what git writes.
  assert.equal(core.gitDirOf("/r/a", null), "/r/a/.git");
  assert.equal(core.gitDirOf("/r/a", "junk"), "/r/a/.git");
});

test("reloadDue: a change waits QUIET_MS and a gap after the last load; with none, a poll every POLL_MS", () => {
  const { QUIET_MS, MIN_GAP_MS, POLL_MS } = core;
  const loaded = { dirtyAt: null, loadedAt: 1000, loadMs: 100 };
  assert.equal(core.reloadDue(loaded, 1000 + POLL_MS - 1), false);
  assert.equal(core.reloadDue(loaded, 1000 + POLL_MS), true);
  // A change at 5000: not before QUIET_MS (more files usually follow).
  const dirty = { dirtyAt: 5000, loadedAt: 1000, loadMs: 100 };
  assert.equal(core.reloadDue(dirty, 5000 + QUIET_MS - 1), false);
  assert.equal(core.reloadDue(dirty, 5000 + QUIET_MS), true);
  // Just loaded: at least MIN_GAP_MS, and 3 loads' time, between loads.
  assert.equal(core.reloadDue({ dirtyAt: 1000, loadedAt: 1000, loadMs: 100 }, 1000 + MIN_GAP_MS - 1), false);
  assert.equal(core.reloadDue({ dirtyAt: 1000, loadedAt: 1000, loadMs: 100 }, 1000 + MIN_GAP_MS), true);
  assert.equal(core.reloadDue({ dirtyAt: 1000, loadedAt: 1000, loadMs: 2000 }, 1000 + 6000 - 1), false);
  assert.equal(core.reloadDue({ dirtyAt: 1000, loadedAt: 1000, loadMs: 2000 }, 1000 + 6000), true);
  // Never loaded yet: nothing to time from, so nothing is due.
  assert.equal(core.reloadDue({ dirtyAt: 5, loadedAt: null, loadMs: 0 }, 1e9), false);
});

test("indexOfKey: the row with that key, -1 when it is gone", () => {
  const rows = core.treeRows(core.treeOrder([change("a.txt"), change("b.txt")]), new Set());
  const b = rows.findIndex((r) => r.label === "b.txt");
  assert.equal(core.indexOfKey(rows, rows[b].key), b);
  assert.equal(core.indexOfKey(rows, "nope"), -1);
  assert.equal(core.indexOfKey(rows, undefined), -1);
});

test("widestColumns: the longest line of the diff in columns, tabs to the next stop of 4, both sides of a pair", () => {
  const rows = [
    { kind: "note", text: "x".repeat(200) },
    { kind: "line", line: { t: "abc" } },
    { kind: "line", line: { t: "\tab" } },
    { kind: "pair", left: { t: "a\tb" }, right: null },
    { kind: "pair", left: null, right: { t: "123456" } },
  ];
  assert.equal(core.widestColumns(rows), 6);
  assert.equal(core.widestColumns([{ kind: "line", line: { t: "ab\tc" } }]), 5);
  assert.equal(core.widestColumns([]), 0);
});

test("sideways: pixels become whole columns, the rest is kept for the next step, held within 0..max", () => {
  assert.deepEqual(core.sideways({ cols: 0, rest: 0 }, 20, 8, 100), { cols: 2, rest: 4 });
  assert.deepEqual(core.sideways({ cols: 2, rest: 4 }, 4, 8, 100), { cols: 3, rest: 0 });
  assert.deepEqual(core.sideways({ cols: 3, rest: 0 }, 3, 8, 100), { cols: 3, rest: 3 });
  assert.deepEqual(core.sideways({ cols: 3, rest: 0 }, -20, 8, 100), { cols: 1, rest: -4 });
  assert.deepEqual(core.sideways({ cols: 98, rest: 0 }, 80, 8, 100), { cols: 100, rest: 0 });
  assert.deepEqual(core.sideways({ cols: 1, rest: 0 }, -80, 8, 100), { cols: 0, rest: 0 });
  assert.deepEqual(core.sideways({ cols: 5, rest: 0 }, 8, 8, 0), { cols: 0, rest: 0 });
});
