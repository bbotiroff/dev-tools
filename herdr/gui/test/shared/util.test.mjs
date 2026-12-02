// Tests of the panels' shared plain helpers (shared/util.js, copied into each mod): how wide a
// dragged list may be, and how a key press is named.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clampWidth, keyName } from "../../shared/util.js";

test("clampWidth: the width asked for, when the list and the content both fit", () => {
  assert.equal(clampWidth(300, 1200), 300);
  assert.equal(clampWidth(300.6, 1200), 301);
});

test("clampWidth: never narrower than the list's minimum", () => {
  assert.equal(clampWidth(40, 1200), 180);
  assert.equal(clampWidth(40, 1200, { min: 120 }), 120);
});

test("clampWidth: the content keeps its minimum, so a width saved at full width can't swallow it in a narrower panel", () => {
  assert.equal(clampWidth(1000, 1200), 840);
  assert.equal(clampWidth(1000, 900, { content: 300 }), 600);
});

test("clampWidth: in a panel too narrow for both, the list keeps its minimum", () => {
  assert.equal(clampWidth(300, 400), 180);
});

test("keyName: a character as typed, a named key by name, a chord with cmd or ctrl as the whole chord", () => {
  assert.equal(keyName({ key: "j", key_char: "j", modifiers: {} }), "j");
  assert.equal(keyName({ key: "c", key_char: "C", modifiers: { shift: true } }), "C");
  assert.equal(keyName({ key: "/", key_char: "?", modifiers: { shift: true } }), "?");
  assert.equal(keyName({ key: "down", modifiers: {} }), "down");
  assert.equal(keyName({ key: "escape", modifiers: {} }), "escape");
  assert.equal(keyName({ key: "s", keystroke: "cmd-s", modifiers: { platform: true } }), "cmd-s");
  assert.equal(keyName({ key: "enter", keystroke: "alt-enter", modifiers: { alt: true } }), "alt-enter");
});
