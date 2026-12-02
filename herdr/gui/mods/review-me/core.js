// The review pane's logic that needs neither the app nor git: the file tree,
// the diff's rows, comments and their lines, the text of a line in coloured
// pieces, and what the commit box shows. main.js draws it; the tests in
// herdr/gui/test/review-me run it under node. It imports nothing.
//
// It follows the terminal pane of the review-me plugin (internal/ui), so the
// two show the same list, the same diff and the same comments.

// ---------------------------------------------------------------- the list

// A change as the engine lists it: { status, path, old_path, staged }.
// A new file git does not track yet is "?", shown as "A" like any new file.
export const statusLetter = (status) => (status === "?" ? "A" : status);

const entry = (change) => change.path.replace(/\/$/, "");
const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);

// The order the list shows changes in: staged first, then in each part, in
// every folder its folders first, then its files, each by name.
export function treeOrder(changes) {
  const before = (x, y) => {
    if (x.staged !== y.staged) return x.staged ? -1 : 1;
    let a = entry(x), b = entry(y);
    for (;;) {
      const inA = a.indexOf("/"), inB = b.indexOf("/");
      if (inA < 0 && inB < 0) return a < b ? -1 : a > b ? 1 : 0;
      if (inA < 0 || inB < 0) return inB < 0 ? -1 : 1; // the one in a folder comes first
      const fa = a.slice(0, inA), fb = b.slice(0, inB);
      if (fa !== fb) return fa < fb ? -1 : 1;
      a = a.slice(inA + 1); b = b.slice(inB + 1);
    }
  };
  return changes.map((c, i) => [c, i]).sort((p, q) => before(p[0], q[0]) || p[1] - q[1]).map((p) => p[0]);
}

// A row's identity: kind, section and path. The same folder can be in both
// sections, folded in one and open in the other.
export const rowKey = (kind, staged, path) => `${kind}${staged ? "s" : "u"}\u0000${path}`;
export const fileKey = (change) => rowKey("f", Boolean(change.staged), change.path);

// A file's name in the tree; a renamed file shows where it came from.
export function fileLabel(change) {
  const path = entry(change);
  const name = baseName(path) + change.path.slice(path.length);
  if (!change.old_path) return name;
  let old = change.old_path;
  if (old.slice(0, old.length - baseName(old).length) === path.slice(0, path.length - baseName(path).length)) old = baseName(old);
  return `${old} → ${name}`;
}

// The rows of the list for changes in tree order. What is inside a folded
// folder is left out; a folder holding only one other folder shares its row.
// With something staged there are two sections, each under a heading.
export function treeRows(changes, folded = new Set()) {
  let staged = 0;
  while (staged < changes.length && changes[staged].staged) staged++;
  if (staged === 0) return appendTree([], changes, 0, changes.length, "", 0, folded);
  const rows = [{ key: rowKey("h", true, ""), heading: true, staged: true, label: `Staged (${staged})`, depth: 0, file: -1 }];
  appendTree(rows, changes, 0, staged, "", 0, folded);
  if (staged < changes.length) {
    rows.push({ key: rowKey("h", false, ""), heading: true, staged: false, label: `Changes (${changes.length - staged})`, depth: 0, file: -1 });
    appendTree(rows, changes, staged, changes.length, "", 0, folded);
  }
  return rows;
}

function appendTree(rows, changes, from, to, prefix, depth, folded) {
  const staged = from < to && Boolean(changes[from].staged);
  const inside = (k, dir) => entry(changes[k]).startsWith(dir);
  for (let i = from; i < to;) {
    const rest = entry(changes[i]).slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash < 0) {
      rows.push({ key: fileKey(changes[i]), label: fileLabel(changes[i]), depth, file: i, staged });
      i++;
      continue;
    }
    let dir = prefix + rest.slice(0, slash + 1);
    let end = i;
    while (end < to && inside(end, dir)) end++;
    for (;;) {
      const next = entry(changes[i]).slice(dir.length);
      const s = next.indexOf("/");
      if (s < 0 || !inside(end - 1, dir + next.slice(0, s + 1))) break;
      dir += next.slice(0, s + 1);
    }
    const path = dir.slice(0, -1);
    const key = rowKey("d", staged, path);
    rows.push({ key, dir: path, label: path.slice(prefix.length), depth, file: -1, staged });
    if (!folded.has(key)) appendTree(rows, changes, i, end, dir, depth + 1, folded);
    i = end;
  }
  return rows;
}

// The files a row stands for: itself, everything in a folder, or a whole
// section. Indexes into changes.
export function filesUnder(rows, changes, at) {
  const row = rows[at];
  if (!row) return [];
  if (row.file >= 0) return [row.file];
  return changes.map((c, i) => i).filter((i) => {
    const c = changes[i];
    if (Boolean(c.staged) !== row.staged) return false;
    return row.heading || entry(c).startsWith(row.dir + "/");
  });
}

// ---------------------------------------------------------------- comments

// A line of a hunk as the engine sends it: { k: 0 context | 1 added | 2 removed,
// o, n, t, hl, iw }.
export const CONTEXT = 0, ADDED = 1, REMOVED = 2;
const signOf = (k) => (k === ADDED ? "+" : k === REMOVED ? "-" : " ");

// "line 12", "lines 12-14", "removed line 7".
export function lineLabel(c) {
  const what = c.side === "old" ? "removed line" : "line";
  return c.start === c.end ? `${what} ${c.start}` : `${what}s ${c.start}-${c.end}`;
}

export function covers(c, line) {
  if (c.side === "old") return line.k === REMOVED && line.o >= c.start && line.o <= c.end;
  return line.k !== REMOVED && line.n >= c.start && line.n <= c.end;
}

export function endsAt(c, line) {
  if (!covers(c, line)) return false;
  return c.side === "old" ? line.o === c.end : line.n === c.end;
}

// The lines a comment was written about have changed since: only their text
// counts, so a line that is added in one scope and context in another is the
// same line.
export function outdated(c, file) {
  const now = [];
  for (const hunk of file?.hunks ?? []) for (const line of hunk.lines) if (covers(c, line)) now.push(line.t);
  const then = [];
  for (const kept of c.snippet ?? []) {
    if (kept === "") continue;
    if ((kept[0] === "-") === (c.side === "old")) then.push(kept.slice(1));
  }
  return now.length !== then.length || now.some((t, i) => t !== then[i]);
}

// A new comment on some lines of one hunk, in order: numbered by the new
// version's lines wherever there are any, else by the old's.
export function commentFor(path, lines) {
  const c = { path, side: "old", start: 0, end: 0, snippet: [] };
  for (const line of lines) {
    c.snippet.push(signOf(line.k) + line.t);
    if (line.k !== REMOVED) c.side = "new";
  }
  for (const line of lines) {
    let n = line.o;
    if (c.side === "new") {
      if (line.k === REMOVED) continue;
      n = line.n;
    }
    if (c.start === 0 || n < c.start) c.start = n;
    c.end = Math.max(c.end, n);
  }
  return c;
}

export function unsentCounts(comments) {
  const counts = new Map();
  for (const c of comments) if (!c.sent) counts.set(c.path, (counts.get(c.path) ?? 0) + 1);
  return counts;
}

// ---------------------------------------------------------------- the diff

// The rows of a file's diff. Unified: one row per line. Split: one row per
// pair, the old line beside the new; a file added or deleted whole is never
// split. Comments follow the row that holds the last line they are about.
// Rows: { kind: "note", text } | { kind: "hunk", hunk } | { kind: "line",
// hunk, line, at } | { kind: "pair", hunk, left, right, at } | { kind:
// "comment", hunk, comment }. The comment being written or edited (draft,
// with the id of the comment it edits) goes where it will be saved, as two
// rows: { kind: "draft", hunk, comment } holds the text box and { kind:
// "draft-actions", hunk, comment } its buttons.
export function diffRows(file, comments, split, draft = null) {
  const rows = [];
  if (!file) return rows;
  for (const text of file.notes ?? []) rows.push({ kind: "note", text });
  if (file.notice) { rows.push({ kind: "note", text: file.notice, failed: file.failed }); return rows; }
  const mine = comments.filter((c) => c.path === file.path && !(draft && c.id === draft.id));
  if (draft && draft.path === file.path) mine.push(draft);
  const placed = new Set();
  const push = (row) => {
    if (row.comment !== draft) rows.push(row);
    else rows.push({ ...row, kind: "draft" }, { kind: "draft-actions", hunk: row.hunk, comment: draft });
  };
  const after = (hunk, lines) => {
    for (const c of mine) {
      if (placed.has(c.id) || !lines.some((l) => l && endsAt(c, l))) continue;
      placed.add(c.id);
      push({ kind: "comment", hunk, comment: c });
    }
  };
  const useSplit = split && !file.one_sided;
  file.hunks.forEach((h, hunk) => {
    if (file.hunks.length > 1 || file.partial) rows.push({ kind: "hunk", hunk, text: `@@ -${h.old_start},${h.old_lines} +${h.new_start},${h.new_lines} @@${h.section ?? ""}` });
    if (useSplit) {
      h.pairs.forEach(([l, r], at) => {
        const left = l >= 0 ? h.lines[l] : null, right = r >= 0 ? h.lines[r] : null;
        rows.push({ kind: "pair", hunk, left, right, at });
        after(hunk, [right, left]);
      });
    } else {
      h.lines.forEach((line, at) => {
        rows.push({ kind: "line", hunk, line, at });
        after(hunk, [line]);
      });
    }
  });
  // A comment whose lines are no longer in the diff still shows, at the end.
  for (const c of mine) if (!placed.has(c.id)) push({ kind: "comment", hunk: -1, comment: c, away: true });
  return rows;
}

// The lines selected for a comment, to mark them while it is written: a
// removed line among added ones is in the selection though not in the
// comment's numbers.
export const marksOf = (lines) => lines.map((l) => ({ k: l.k, o: l.o, n: l.n }));

export function inDraft(draft, line) {
  if (!draft.marks) return covers(draft, line);
  return draft.marks.some((m) => m.k === line.k && m.o === line.o && m.n === line.n);
}

// The row at a height y in a list of rows of these heights, or -1 outside it.
export function rowAtY(heights, y) {
  if (y < 0) return -1;
  let top = 0;
  for (let i = 0; i < heights.length; i++) {
    top += heights[i];
    if (y < top) return i;
  }
  return -1;
}

// Where a drag from the row anchor to the row to may end: to itself when it
// is a line of the anchor's hunk, else the last line of that hunk on the way
// back to the anchor (a comment is about the lines of one hunk).
export function clampToHunk(rows, anchor, to) {
  const hunk = rows[anchor]?.hunk;
  const dir = to < anchor ? 1 : -1;
  for (let i = to; i !== anchor + dir; i += dir) {
    if (isLineRow(rows[i]) && rows[i].hunk === hunk) return i;
  }
  return anchor;
}

// How many line rows there are from the row a to the row b, both included.
export function lineRowsBetween(rows, a, b) {
  let n = 0;
  for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (isLineRow(rows[i])) n++;
  return n;
}

// The lines a row shows, for comments and selections: both sides of a pair.
export function rowLines(row) {
  if (row.kind === "line") return [row.line];
  if (row.kind === "pair") return [row.left, row.right].filter((l, i, all) => l && (i === 0 || l !== all[0]));
  return [];
}

export const isChange = (row) => rowLines(row).some((l) => l.k !== CONTEXT);

// The index of the next row that starts a block of changes, after (dir 1)
// or before (dir -1) a row.
export function nextChange(rows, from, dir) {
  const starts = (i) => isChange(rows[i]) && !(i > 0 && isChange(rows[i - 1]) && rows[i - 1].hunk === rows[i].hunk);
  for (let i = from + dir; i >= 0 && i < rows.length; i += dir) if (starts(i)) return i;
  return -1;
}

export const isLineRow = (row) => row && (row.kind === "line" || row.kind === "pair");

// Moves from a row by some line rows, skipping notes, headers and comments.
export function stepLines(rows, from, by) {
  const dir = by < 0 ? -1 : 1;
  let left = Math.abs(by), at = from;
  for (let i = from + dir; i >= 0 && i < rows.length && left > 0; i += dir) {
    if (isLineRow(rows[i])) { at = i; left--; }
  }
  return at;
}

// The first line row showing a change, else the first line row.
export function firstChangeRow(rows) {
  const change = rows.findIndex((r) => isLineRow(r) && isChange(r));
  return change >= 0 ? change : Math.max(0, rows.findIndex(isLineRow));
}

// Where a line is, to find it again after the diff is reloaded.
export const positionOf = (row) => {
  const lines = rowLines(row);
  const line = lines.find((l) => l.k !== REMOVED) ?? lines[0];
  return line ? { old: line.o ?? 0, new: line.k === REMOVED ? 0 : line.n ?? 0 } : null;
};

export function rowAt(rows, pos) {
  if (pos) {
    for (let i = 0; i < rows.length; i++) {
      for (const l of rowLines(rows[i])) {
        if (pos.new > 0 && l.k !== REMOVED && l.n === pos.new) return i;
        if (pos.new === 0 && pos.old > 0 && l.k === REMOVED && l.o === pos.old) return i;
      }
    }
  }
  return firstChangeRow(rows);
}

// The lines of a selection of rows, in order, or null when the rows are in
// more than one hunk.
export function selectedLines(rows, from, to) {
  const [a, b] = from <= to ? [from, to] : [to, from];
  const lines = [];
  let hunk = null;
  for (let i = a; i <= b; i++) {
    const row = rows[i];
    if (!isLineRow(row)) continue;
    if (hunk !== null && row.hunk !== hunk) return null;
    hunk = row.hunk;
    // In a pair the old line goes first, as in the unified view.
    for (const line of rowLines(row)) if (!lines.includes(line)) lines.push(line);
  }
  return lines;
}

// The comment under a row: one whose range includes a line of it.
export function commentsAt(row, comments) {
  const lines = rowLines(row);
  return comments.filter((c) => lines.some((l) => covers(c, l)));
}

// ---------------------------------------------------------------- text

// How many columns a line takes, tabs to the next stop (as segments draws them).
function columnsOf(text, tab = 4) {
  let column = 0;
  for (const ch of text ?? "") column += ch === "\t" ? tab - (column % tab) : 1;
  return column;
}

// The widest line of the diff's rows in columns (both sides of a pair): how
// far the diff can be scrolled sideways.
export function widestColumns(rows) {
  let widest = 0;
  for (const row of rows) {
    if (row.kind === "line") widest = Math.max(widest, columnsOf(row.line?.t));
    else if (row.kind === "pair") widest = Math.max(widest, columnsOf(row.left?.t), columnsOf(row.right?.t));
  }
  return widest;
}

// A sideways wheel step: `px` more pixels to the right (negative: left) turn
// into whole columns, and the pixels short of a column wait for the next step
// (a trackpad sends small ones). Held within 0..max; at an end the rest goes.
export function sideways({ cols, rest }, px, charW, max) {
  const total = rest + px, steps = Math.trunc(total / charW), want = cols + steps;
  const held = Math.max(0, Math.min(Math.max(0, max), want));
  return { cols: held, rest: held === want ? total - steps * charW : 0 };
}


// A line's text in pieces, each one colour: the syntax runs ([length,
// colour, italic], in UTF-16 units) cut where the words that changed begin
// and end. Tabs become spaces to the next stop, since the text draws a tab
// as nothing. from and width cut the line to the columns that show.
export function segments(line, { tab = 4, from = 0, width = Infinity } = {}) {
  const text = line.t ?? "";
  const cuts = new Set([0, text.length]);
  const runs = [];
  let at = 0;
  for (const [length, colour, italic] of line.hl ?? []) {
    runs.push({ start: at, end: at + length, colour, italic });
    cuts.add(at); at += length; cuts.add(at);
  }
  if (!runs.length || at !== text.length) runs.splice(0, runs.length, { start: 0, end: text.length, colour: "", italic: false });
  const words = line.iw ?? [];
  for (const [s, e] of words) { cuts.add(s); cuts.add(e); }
  const points = [...cuts].filter((p) => p >= 0 && p <= text.length).sort((a, b) => a - b);
  const out = [];
  let column = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const s = points[i], e = points[i + 1];
    if (s === e) continue;
    const run = runs.find((r) => s >= r.start && s < r.end) ?? { colour: "", italic: false };
    const strong = words.some(([ws, we]) => s >= ws && s < we);
    let piece = "";
    for (const ch of text.slice(s, e)) {
      if (ch === "\t") { const n = tab - (column % tab); piece += " ".repeat(n); column += n; }
      else { piece += ch; column += 1; }
    }
    out.push({ text: piece, colour: run.colour, italic: run.italic, strong });
  }
  if (from <= 0 && width === Infinity) return out;
  // Keep the columns [from, from + width).
  const kept = [];
  let col = 0;
  for (const seg of out) {
    const s = col, e = col + seg.text.length;
    col = e;
    const a = Math.max(s, from), b = Math.min(e, from + width);
    if (a >= b) continue;
    kept.push({ ...seg, text: seg.text.slice(a - s, b - s) });
  }
  return kept;
}

// Columns a line takes, tabs expanded.
export function columns(text, tab = 4) {
  let column = 0;
  for (const ch of text ?? "") column += ch === "\t" ? tab - (column % tab) : 1;
  return column;
}

// Wraps text into lines of at most width characters, at spaces where it can.
export function wrap(text, width) {
  const out = [];
  for (const paragraph of String(text).split("\n")) {
    let line = "";
    for (const word of paragraph.split(/(\s+)/)) {
      if ((line + word).length <= width) { line += word; continue; }
      if (line.trim()) out.push(line.trimEnd());
      line = word.trimStart();
      while (line.length > width) { out.push(line.slice(0, width)); line = line.slice(width); }
    }
    out.push(line.trimEnd());
  }
  return out;
}

// ---------------------------------------------------------------- the commit box

export const COMMIT_HOOKS = ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "post-index-change", "reference-transaction"];
const COMMIT_COMMAND = ["commit", "--cleanup=whitespace", "-F", "-"];
const INTERPRETERS = new Set(["node", "python", "python3", "ruby", "perl", "sh", "bash", "zsh", "dash", "bun", "deno"]);

// `ps -A -o pid=,ppid=,etime=,command=` as records.
export function parsePs(text) {
  const out = [];
  for (const line of String(text).split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (m) out.push({ pid: +m[1], ppid: +m[2], etime: m[3], command: m[4] });
  }
  return out;
}

// Every process started, directly or not, by root.
export function descendants(processes, root) {
  const children = new Map();
  for (const p of processes) {
    if (!children.has(p.ppid)) children.set(p.ppid, []);
    children.get(p.ppid).push(p);
  }
  const out = [];
  const queue = [...(children.get(root) ?? [])];
  while (queue.length) {
    const p = queue.shift();
    out.push(p);
    queue.push(...(children.get(p.pid) ?? []));
  }
  return out;
}

export const isTheCommit = (words) => words.length > COMMIT_COMMAND.length
  && baseName(words[0]) === "git" && COMMIT_COMMAND.every((w, i) => words[words.length - COMMIT_COMMAND.length + i] === w);

// A program named the way you would: a hook by its name, a script by its
// own name rather than its interpreter's, anything else by its file name,
// each followed by its arguments.
export function programLabel(command) {
  const words = String(command).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "a program";
  let script = words[0], rest = words.slice(1);
  const base = baseName(words[0]);
  if (INTERPRETERS.has(base) || base.startsWith("python")) {
    const i = words.slice(1).findIndex((w) => !w.startsWith("-"));
    if (i >= 0) { script = words[i + 1]; rest = words.slice(i + 2); }
  }
  const name = baseName(script);
  if (COMMIT_HOOKS.includes(name)) return `${name} hook`;
  return [name, ...rest].join(" ");
}

// What git and the hooks printed: the last lines, with terminal escape
// sequences taken out and a line rewritten after a carriage return showing
// its latest text.
export function outputLines(text, keep = 6) {
  const clean = String(text)
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[\]PX^_][\s\S]*?(\x07|\x1b\\)/g, "")
    .replace(/\x1b./g, "");
  const lines = [];
  for (const raw of clean.split("\n")) {
    const parts = raw.split("\r").filter((p, i, all) => p !== "" || i === all.length - 1);
    const line = parts.length ? parts[parts.length - 1] : "";
    if (line.trim()) lines.push(line.slice(0, 4096));
  }
  return lines.slice(-keep);
}

// How long, to a tenth of a second under ten seconds.
export function shortDuration(ms) {
  const s = Math.max(0, ms) / 1000;
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.floor(s)}s`;
  return `${Math.floor(s / 60)}m${String(Math.floor(s) % 60).padStart(2, "0")}s`;
}

// "1 file", "3 files".
export const files = (n) => (n === 1 ? "1 file" : `${n} files`);

// The first of several files, and how many more there are.
export const someOf = (paths) => (paths.length === 1 ? paths[0] : `${paths[0]} and ${paths.length - 1} more`);

// ---------------------------------------------------------------- sending

// The agents the comments may go to: in the review's tab, not the review.
export function sendTargets(agents, tab) {
  return agents.filter((a) => a.tab === tab);
}

// What one y may do with an agent in a state: send, refuse, or ask again.
export function sendDecision(status) {
  if (status === "blocked") return "refuse";
  if (status === "idle" || status === "done" || status === "working") return "send";
  return "ask";
}

// Whether a status change starts an agent's turn. Going from blocked back to
// working is the person answering a prompt in the middle of a turn.
export const startsTurn = (previous, status) => status === "working" && previous !== "working" && previous !== "blocked";

// A random token for the engine's files: 16 lowercase letters and digits.
export function token(random = Math.random) {
  let out = "";
  while (out.length < 16) out += Math.floor(random() * 36).toString(36);
  return out;
}

// The side panel's review follows the terminal that has the focus: its folder
// and its tab (whose agents a send goes to). A mod pane has no folder, so the
// review stays where it is (cwd null).
export function followed(focus, panes) {
  const pane = focus?.pane ? panes.find((p) => p.pane === focus.pane) : null;
  return { tab: focus?.tab ?? null, cwd: (pane ? pane.cwd : focus?.cwd) || null };
}

// Whether a folder is the repository's root or under it.
export function insideRepo(root, cwd) {
  if (!root || !cwd) return false;
  return cwd === root || cwd.startsWith(root.endsWith("/") ? root : root + "/");
}

// Whether the panel should open the focused folder now. A new folder, yes.
// The folder it last tried, only when that open failed (failedAt: not a
// repository yet, or the engine did not answer) at least RETRY_MS ago: a
// folder that becomes a repository (git init) then opens without focusing
// another folder first, and one that stays outside a repository costs at most
// one engine run per RETRY_MS.
export const RETRY_MS = 3000;
export function openDue(cwd, followedCwd, failedAt, now) {
  if (!cwd) return false;
  if (cwd !== followedCwd) return true;
  return failedAt != null && now - failedAt >= RETRY_MS;
}

// What a scope asks the engine. A list in the branch scope sends only the
// base picked with B: with none, the engine finds it again each time
// (base_branch, the branch below in a gh-stack stack, origin/HEAD...), so a
// branch switch gets its own base. scope.base is what that list compared
// with: a file's diff (forFile), one more engine run, must name it.
export function scopeParams(scope, { forFile = false } = {}) {
  const s = { kind: scope.kind };
  if (s.kind === "branch") s.base = (forFile ? scope.base : scope.picked) || "";
  if (s.kind === "commits") { s.from = scope.from; s.to = scope.to; }
  return s;
}

// A folder path with "." and ".." resolved.
function normalPath(path) {
  const parts = [];
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return "/" + parts.join("/");
}

// The git folder of a checkout: what its .git file names ("gitdir: <path>",
// a linked worktree or a submodule), else root/.git. A worktree's index and
// HEAD live there, outside the worktree, so the review watches it too.
export function gitDirOf(root, dotGitText) {
  const named = /^gitdir: *(.+?)\s*$/m.exec(dotGitText ?? "")?.[1];
  if (!named) return `${root}/.git`;
  return normalPath(named.startsWith("/") ? named : `${root}/${named}`);
}

// Whether the review should reload by itself now. After a change in the
// folder (dirtyAt): once it has been quiet for QUIET_MS (an agent writes
// files in bursts), and at least MIN_GAP_MS and three loads' time after the
// last load ended, so an agent that writes non-stop costs a bounded share of
// the engine. Without one, every POLL_MS, for what a watch cannot see.
export const QUIET_MS = 300, MIN_GAP_MS = 1000, POLL_MS = 10000;
export function reloadDue({ dirtyAt, loadedAt, loadMs }, now) {
  if (loadedAt == null) return false;
  const since = now - loadedAt;
  if (since >= POLL_MS) return true;
  return dirtyAt != null && now - dirtyAt >= QUIET_MS && since >= Math.max(MIN_GAP_MS, 3 * (loadMs || 0));
}

// The list row with this key, -1 when it is gone.
export function indexOfKey(rows, key) {
  return key === undefined ? -1 : rows.findIndex((r) => r.key === key);
}
