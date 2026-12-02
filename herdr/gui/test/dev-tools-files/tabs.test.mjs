// Tests of the Files panel's tabs and paths: which files are open and which one shows, what follows a
// rename, how open files are named, and which names a new file or folder may take.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as tabs from "../../mods/dev-tools-files/tabs.js";

test("languageOf: Herdr's Files' mapping (TypeScript as js, TOML as yaml, …), else the extension", () => {
  assert.equal(tabs.languageOf("src/app.ts"), "js");
  assert.equal(tabs.languageOf("src/App.tsx"), "js");
  assert.equal(tabs.languageOf("pyproject.toml"), "yaml");
  assert.equal(tabs.languageOf("tsconfig.jsonc"), "json");
  assert.equal(tabs.languageOf("App.vue"), "html");
  assert.equal(tabs.languageOf("main.go"), "go");
  assert.equal(tabs.languageOf("README.md"), "md");
  assert.equal(tabs.languageOf("Makefile"), "txt");
  assert.equal(tabs.languageOf("web.v2/Dockerfile"), "txt");
  assert.equal(tabs.languageOf(".env.local"), "local");
});

test("validName: a name for a new file, folder or rename; empty when fine, else why not", () => {
  assert.equal(tabs.validName("notes.md"), "");
  assert.equal(tabs.validName(".env.local"), "");
  assert.equal(tabs.validName(""), "Type a name.");
  assert.equal(tabs.validName("   "), "Type a name.");
  assert.equal(tabs.validName("a/b"), "A name can't hold a /.");
  assert.equal(tabs.validName("a\0b"), "A name can't hold a NUL.");
  assert.equal(tabs.validName("."), "Not . or ..");
  assert.equal(tabs.validName(".."), "Not . or ..");
});

test("under: a path is under a folder when it is that folder or inside it", () => {
  assert.equal(tabs.under("src/app.ts", "src"), true);
  assert.equal(tabs.under("src", "src"), true);
  assert.equal(tabs.under("src2/app.ts", "src"), false);
  assert.equal(tabs.under("app.ts", ""), true);
});

test("openTab: an open file only becomes active; a new one opens right after the active tab", () => {
  assert.deepEqual(tabs.openTab([], null, "a"), { tabs: ["a"], active: "a" });
  assert.deepEqual(tabs.openTab(["a", "b", "c"], "a", "d"), { tabs: ["a", "d", "b", "c"], active: "d" });
  assert.deepEqual(tabs.openTab(["a", "b", "c"], "a", "c"), { tabs: ["a", "b", "c"], active: "c" });
  assert.deepEqual(tabs.openTab(["a", "b"], null, "c"), { tabs: ["a", "b", "c"], active: "c" });
});

test("closeTab: closing the active tab shows the one to its right, else to its left, else none", () => {
  assert.deepEqual(tabs.closeTab(["a", "b", "c"], "b", "b"), { tabs: ["a", "c"], active: "c" });
  assert.deepEqual(tabs.closeTab(["a", "b", "c"], "c", "c"), { tabs: ["a", "b"], active: "b" });
  assert.deepEqual(tabs.closeTab(["a"], "a", "a"), { tabs: [], active: null });
  assert.deepEqual(tabs.closeTab(["a", "b", "c"], "a", "c"), { tabs: ["a", "b"], active: "a" });
  assert.deepEqual(tabs.closeTab(["a"], "a", "zz"), { tabs: ["a"], active: "a" });
});

test("renamePaths: the paths at or under a renamed file or folder, with their new paths", () => {
  const moved = tabs.renamePaths(["web/.env", "web/src/a.ts", "website/x", "web"], "web", "app");
  assert.deepEqual([...moved], [["web/.env", "app/.env"], ["web/src/a.ts", "app/src/a.ts"], ["web", "app"]]);
  assert.deepEqual([...tabs.renamePaths(["a.ts", "b.ts"], "a.ts", "c.ts")], [["a.ts", "c.ts"]]);
});

test("displayNames: a tab shows its file's name, with as much of its folder as tells two apart", () => {
  const names = tabs.displayNames(["packages/web/.env.local", "packages/site/.env.local", "README.md", "a/x/y.ts", "b/x/y.ts"]);
  assert.equal(names.get("packages/web/.env.local"), "web/.env.local");
  assert.equal(names.get("packages/site/.env.local"), "site/.env.local");
  assert.equal(names.get("README.md"), "README.md");
  assert.equal(names.get("a/x/y.ts"), "a/x/y.ts");
  assert.equal(names.get("b/x/y.ts"), "b/x/y.ts");
});

test("parentOf and joinPath: paths relative to the root, the root being empty", () => {
  assert.equal(tabs.parentOf("src/app.ts"), "src");
  assert.equal(tabs.parentOf("app.ts"), "");
  assert.equal(tabs.joinPath("src", "app.ts"), "src/app.ts");
  assert.equal(tabs.joinPath("", "app.ts"), "app.ts");
});

test("targetDir: a new file or folder goes into the selected folder, beside the selected file, or at the top", () => {
  assert.equal(tabs.targetDir({ path: "src", dir: true }), "src");
  assert.equal(tabs.targetDir({ path: "src/app.ts", dir: false }), "src");
  assert.equal(tabs.targetDir({ path: "app.ts", dir: false }), "");
  assert.equal(tabs.targetDir(null), "");
});

test("splitMode: the tree beside the editor from 720 px, else they take turns", () => {
  assert.equal(tabs.splitMode(tabs.SPLIT_MIN), "split");
  assert.equal(tabs.splitMode(tabs.SPLIT_MIN - 1), "turns");
});

// The tree as drawn, for the keys: folders listed in `entries` (path -> [{ name, dir }]), open ones in `folders`.
const tree = () => new Map([
  ["", [{ name: "src", dir: true }, { name: "docs", dir: true }, { name: "README.md", dir: false }]],
  ["src", [{ name: "lib", dir: true }, { name: "main.js", dir: false }]],
  ["src/lib", [{ name: "a.js", dir: false }]],
  ["docs", [{ name: "x.md", dir: false }]],
]);

test("visibleRows: the rows in drawing order, an open folder's rows under it, a closed folder's hidden", () => {
  const rows = tabs.visibleRows(tree(), new Set(["src", "src/lib"]));
  assert.deepEqual(rows.map((r) => `${r.depth}:${r.path}`), ["0:src", "1:src/lib", "2:src/lib/a.js", "1:src/main.js", "0:docs", "0:README.md"]);
  assert.deepEqual(rows[0], { path: "src", name: "src", dir: true, depth: 0, open: true });
  assert.equal(rows[4].open, false);
});

test("visibleRows: stops at the total, as the tree drawing does", () => {
  assert.equal(tabs.visibleRows(tree(), new Set(["src", "src/lib", "docs"]), { total: 3 }).length, 3);
});

test("moveFrom: the row `by` away, held at the ends; nothing selected (or gone) starts at the first row", () => {
  const rows = tabs.visibleRows(tree(), new Set(["src"]));
  assert.equal(tabs.moveFrom(rows, "src", 1), "src/lib");
  assert.equal(tabs.moveFrom(rows, "src/main.js", 2), "README.md");
  assert.equal(tabs.moveFrom(rows, "README.md", 1), "README.md");
  assert.equal(tabs.moveFrom(rows, "src", -1), "src");
  assert.equal(tabs.moveFrom(rows, null, 1), "src");
  assert.equal(tabs.moveFrom(rows, "gone.txt", -1), "src");
  assert.equal(tabs.moveFrom([], null, 1), null);
});

test("leftOf: an open folder folds; anything else goes up to its folder; at the top, nothing", () => {
  const folders = new Set(["src", "src/lib"]), rows = tabs.visibleRows(tree(), folders);
  assert.deepEqual(tabs.leftOf(rows, "src/lib", folders), { fold: "src/lib" });
  assert.deepEqual(tabs.leftOf(rows, "src/lib/a.js", folders), { select: "src/lib" });
  assert.deepEqual(tabs.leftOf(rows, "docs", folders), null);
  assert.deepEqual(tabs.leftOf(rows, "README.md", folders), null);
});

test("rightOf: a closed folder unfolds; an open one goes to its first row; a file or an empty folder, nothing", () => {
  const folders = new Set(["src"]), rows = tabs.visibleRows(tree(), folders);
  assert.deepEqual(tabs.rightOf(rows, "docs", folders), { unfold: "docs" });
  assert.deepEqual(tabs.rightOf(rows, "src", folders), { select: "src/lib" });
  assert.deepEqual(tabs.rightOf(rows, "README.md", folders), null);
  const empty = new Map([["", [{ name: "e", dir: true }]]]);
  assert.deepEqual(tabs.rightOf(tabs.visibleRows(empty, new Set(["e"])), "e", new Set(["e"])), null);
});
