// dev-tools-browser helper: which Chrome it shows in the panel (browserc's panel mode) and which
// it leaves alone (a window: casting it would resize it to the panel).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { panelCommand, profileOf } = require("../../mods/dev-tools-browser/helper/browser.cjs");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/p --remote-debugging-port=9400";

test("panelCommand: headless on browserc's virtual screen is the panel's", () => {
  assert.equal(panelCommand(`${CHROME} --headless=new --screen-info={0,0 5120x2400 devicePixelRatio=1} --restore-last-session`), true);
  assert.equal(panelCommand(`${CHROME} --headless --screen-info={0,0 7680x4800 devicePixelRatio=2}`), true);
});

test("panelCommand: a window (no flags, or the tests' headless window without a screen) isn't", () => {
  assert.equal(panelCommand(`${CHROME} --no-first-run --restore-last-session`), false);
  assert.equal(panelCommand(`${CHROME} --headless=new --restore-last-session`), false);
  assert.equal(panelCommand(`${CHROME} --screen-info={0,0 100x100 devicePixelRatio=1}`), false);
  assert.equal(panelCommand(`${CHROME} --headless-mode-x --screen-info={0,0 1x1 devicePixelRatio=1}`), false);
  assert.equal(panelCommand(""), false);
  assert.equal(panelCommand(null), false);
});

test("profileOf: the profile folder a Chrome command line names, spaces and all", () => {
  const live = "/Users/u/Library/Application Support/dev-tools/browser/dev-tools-de3e2f49d54a";
  const app = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  assert.equal(profileOf(`${app} --user-data-dir=${live} --remote-debugging-port=9389 --no-first-run`), live);
  assert.equal(profileOf(`${app} --user-data-dir=${live}`), live, "last on the line");
  assert.equal(profileOf(`${app} --user-data-dir=/tmp/hrt/browser/shop-0123456789ab/ --headless=new`), "/tmp/hrt/browser/shop-0123456789ab", "a trailing slash");
  assert.equal(profileOf(`${app} --remote-debugging-port=9389`), null);
  assert.equal(profileOf(`${app} --x-user-data-dir=/p`), null, "only the flag itself");
  assert.equal(profileOf(null), null);
});
