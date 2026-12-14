// The panels' shared look lives once in herdr/gui/shared and is copied into each mod (Herdr mods can't
// import from another mod's folder). These tests keep the copies identical to the source and check that
// every icon a mod asks for exists.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const GUI = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SHARED = join(GUI, "shared");
export const UI_MODS = ["dev-tools-tabs", "dev-tools-files", "env-editor", "review-me", "api-client", "db-client", "dev-tools-spaces", "dev-tools-agents", "bruno-client", "dev-tools-browser"];
const icons = readdirSync(join(SHARED, "icons")).filter((f) => f.endsWith(".svg")).sort();

test("every mod with the shared look has ui.js exactly as shared/ui.js (run herdr/gui/sync-ui.sh after editing it)", () => {
  const source = readFileSync(join(SHARED, "ui.js"), "utf8");
  for (const mod of UI_MODS) {
    const copy = join(GUI, "mods", mod, "ui.js");
    assert.ok(existsSync(copy), `${mod}/ui.js is missing`);
    assert.equal(readFileSync(copy, "utf8"), source, `${mod}/ui.js differs from shared/ui.js`);
  }
});

test("every mod with the shared look has util.js exactly as shared/util.js (run herdr/gui/sync-ui.sh after editing it)", () => {
  const source = readFileSync(join(SHARED, "util.js"), "utf8");
  for (const mod of UI_MODS) {
    const copy = join(GUI, "mods", mod, "util.js");
    assert.ok(existsSync(copy), `${mod}/util.js is missing`);
    assert.equal(readFileSync(copy, "utf8"), source, `${mod}/util.js differs from shared/util.js`);
  }
});

test("every mod with the shared look has the shared icons, unchanged", () => {
  for (const mod of UI_MODS) {
    const dir = join(GUI, "mods", mod, "icons");
    assert.ok(existsSync(dir), `${mod}/icons is missing`);
    for (const name of icons) assert.equal(readFileSync(join(dir, name), "utf8"), readFileSync(join(SHARED, "icons", name), "utf8"), `${mod}/icons/${name}`);
  }
});

test("every icon a mod names (icon(\"…\"), iconButton(id, \"…\", …)) is one of the shared icons", () => {
  const have = new Set(icons.map((f) => f.replace(/\.svg$/, "")));
  for (const mod of UI_MODS) {
    const src = readdirSync(join(GUI, "mods", mod)).filter((f) => f.endsWith(".js") && f !== "ui.js" && f !== "util.js").map((f) => readFileSync(join(GUI, "mods", mod, f), "utf8")).join("\n");
    const names = [...src.matchAll(/\bicon\("([a-z-]+)"/g), ...src.matchAll(/\biconButton\([^,()]+,\s*"([a-z-]+)"/g)].map((m) => m[1]);
    for (const name of names) assert.ok(have.has(name), `${mod} uses icon "${name}", which shared/icons lacks`);
  }
});
