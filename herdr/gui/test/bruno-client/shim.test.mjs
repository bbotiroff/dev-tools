// Tests of the stand-in for the `vscode` module the Bruno extension runs on: its file watcher must
// report what VS Code's does, files in a folder that moved included, or the extension misses changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { makeVscode } = require("../../mods/bruno-client/engine/vscode-shim.cjs");
const settle = () => new Promise((r) => setTimeout(r, 400));

test("watcher: a renamed folder's files are deleted at the old path and created at the new; a write there is then a change", async () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bruno-shim-")));
  let w = null;
  try {
    fs.mkdirSync(path.join(base, "people"));
    fs.writeFileSync(path.join(base, "people", "get.yml"), "a");
    const { vscode } = makeVscode();
    w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(base, "**/*.yml"));
    const seen = [];
    w.onDidCreate((u) => seen.push(`created ${path.relative(base, u.fsPath)}`));
    w.onDidChange((u) => seen.push(`changed ${path.relative(base, u.fsPath)}`));
    w.onDidDelete((u) => seen.push(`deleted ${path.relative(base, u.fsPath)}`));
    await settle(); await settle();
    seen.length = 0; // macOS can hand over the write made just before watching, late
    fs.renameSync(path.join(base, "people"), path.join(base, "team"));
    await settle();
    assert.deepEqual([...new Set(seen)].sort(), ["created team/get.yml", "deleted people/get.yml"]);
    seen.length = 0;
    fs.writeFileSync(path.join(base, "team", "get.yml"), "b");
    await settle();
    assert.deepEqual([...new Set(seen)], ["changed team/get.yml"]);
    seen.length = 0;
    fs.rmSync(path.join(base, "team"), { recursive: true });
    await settle();
    assert.deepEqual([...new Set(seen)], ["deleted team/get.yml"]);
  } finally { w?.dispose(); fs.rmSync(base, { recursive: true, force: true }); }
});
