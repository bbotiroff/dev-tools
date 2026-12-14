// Tests of the browser panel's keys: which chords are held back from Herdr, which are the
// browser's or the page's, and key presses as protocol events.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONTEXT, parseChord, canonical, keyPlan, keysStamp, glyphs, describeAction, heldNotice,
  modBits, keyEvent, pageAction, keyFromChord, keysForText, actionFor, HELD_ALWAYS,
  selectRows, stepOption, jumpOption,
} from "../../mods/dev-tools-browser/keys.js";

// A slice of a real keys() answer (global and layout:dev-tools sections).
const KEYS = [
  { section: "global", keys: "cmd-q", action: "app.quit" },
  { section: "global", keys: "cmd-t", action: "tab.new" },
  { section: "global", keys: "cmd-w", action: "tab.close" },
  { section: "global", keys: "cmd-1", action: "tab.select:1" },
  { section: "global", keys: "ctrl-1", action: "space.select:1" },
  { section: "global", keys: "cmd-]", action: "agent.next" },
  { section: "global", keys: "cmd-shift-]", action: "tab.next" },
  { section: "global", keys: "cmd-d", action: "pane.split:right" },
  { section: "global", keys: "cmd-alt-shift-left", action: "pane.swap:left" },
  { section: "global", keys: "cmd-b", action: "layout.toggle:sidebar" },
  { section: "global", keys: "cmd-k", action: "terminal.clear" },
  { section: "global", keys: "f2", action: "tab.rename" },
  { section: "global", keys: "cmd-=", action: "zoom.in" },
  { section: "layout:dev-tools", keys: "cmd-g", action: "pane.zoom" },
  { section: "terminal", keys: "cmd-c", action: "terminal.copy" },
  { section: "terminal", keys: "cmd-y", action: "pane.split:down" },
];

test("parseChord: mods and key", () => {
  const p = parseChord("cmd-alt-shift-left");
  assert.deepEqual([...p.mods].sort(), ["alt", "cmd", "shift"]);
  assert.equal(p.key, "left");
  assert.equal(parseChord("cmd--").key, "-");
  assert.equal(parseChord("-").key, "-");
  assert.equal(parseChord("ctrl-k ctrl-s"), null, "sequences are skipped");
  assert.equal(parseChord("hyper-x"), null);
  assert.equal(parseChord(""), null);
});

test("canonical: gpui order", () => {
  assert.equal(canonical("cmd-alt-shift-left"), "alt-cmd-shift-left");
  assert.equal(canonical("shift-ctrl-tab"), "ctrl-shift-tab");
  assert.equal(canonical("cmd-shift-["), "cmd-shift-[");
  assert.equal(canonical("CMD-W"), "cmd-w");
  assert.equal(canonical("cmd--"), "cmd--");
});

test("keyPlan: holds back pane tab terminal and the fixed list", () => {
  const { bindings, actions } = keyPlan(KEYS);
  const held = new Set([...actions.values()].filter((a) => a.kind === "held").map((a) => a.chord));
  for (const c of ["cmd-w", "cmd-t", "cmd-1", "cmd-9", "ctrl-tab", "ctrl-shift-tab", "cmd-shift-[", "cmd-shift-]", "cmd-d", "cmd-shift-d", "cmd-shift-w", "cmd-shift-enter", "alt-cmd-left", "alt-cmd-shift-down", "f2"]) {
    assert.ok(held.has(c), `${c} held`);
  }
  assert.ok(held.has("cmd-g"), "a layout:dev-tools pane.* chord is held");
  assert.ok(!held.has("cmd-y"), "the terminal section isn't read");
  assert.ok(!held.has("cmd-q") && !held.has("cmd-]") && !held.has("ctrl-1") && !held.has("cmd-="), "Herdr keeps its own");
  for (const b of bindings) assert.equal(b.context, CONTEXT);
  assert.equal(new Set(bindings.map((b) => b.action)).size, bindings.length, "one action per chord");
});

test("keyPlan: browser and page chords", () => {
  const { actions } = keyPlan(KEYS);
  const byChord = new Map([...actions.values()].map((a) => [a.chord, a]));
  assert.equal(byChord.get("cmd-l").kind, "browser");
  assert.equal(byChord.get("cmd-l").name, "address");
  assert.equal(byChord.get("cmd-r").name, "reload");
  assert.equal(byChord.get("cmd-shift-r").name, "hardReload");
  assert.equal(byChord.get("cmd-b").kind, "page", "⌘B goes to the page");
  assert.equal(byChord.get("cmd-k").kind, "page", "a page editing chord Herdr binds to terminal.* goes to the page");
  assert.equal(byChord.get("cmd-w").herdr, "tab.close");
  assert.equal(byChord.get("cmd-shift-w").herdr, null, "not bound in this keymap");
});

test("keyPlan: empty keys still holds the fixed list", () => {
  const { actions } = keyPlan([]);
  const held = [...actions.values()].filter((a) => a.kind === "held").map((a) => a.chord);
  assert.deepEqual(new Set(held), new Set(HELD_ALWAYS));
});

test("actionFor: safe names", () => {
  for (const { action } of keyPlan(KEYS).bindings) assert.match(action, /^[a-z0-9_]+$/);
  assert.notEqual(actionFor("held", "cmd-["), actionFor("held", "cmd-]"));
});

test("keysStamp: changes with the keymap", () => {
  assert.equal(keysStamp(KEYS), keysStamp([...KEYS].reverse()));
  assert.notEqual(keysStamp(KEYS), keysStamp(KEYS.slice(1)));
  assert.equal(keysStamp([{ section: "terminal", keys: "cmd-c", action: "x" }]), "");
});

test("glyphs: mac order", () => {
  assert.equal(glyphs("alt-cmd-shift-left"), "⌥⇧⌘←");
  assert.equal(glyphs("cmd-w"), "⌘W");
  assert.equal(glyphs("ctrl-shift-tab"), "⌃⇧⇥");
  assert.equal(glyphs("f2"), "F2");
});

test("heldNotice: says what it would have done", () => {
  assert.equal(heldNotice("cmd-w", "tab.close"), "⌘W closes a Herdr tab, so it's off while the browser has the keyboard");
  assert.match(heldNotice("cmd-shift-w", null), /^⇧⌘W is one of Herdr's tab and pane keys/);
  assert.equal(describeAction("pane.split:right"), "splits a terminal pane");
  assert.equal(describeAction("tab.select:3"), "shows Herdr tab 3");
});

test("modBits: cdp bits", () => {
  assert.equal(modBits({ alt: true }), 1);
  assert.equal(modBits({ control: true }), 2);
  assert.equal(modBits({ platform: true }), 4);
  assert.equal(modBits({ shift: true }), 8);
  assert.equal(modBits({ alt: true, control: true, platform: true, shift: true, function: true }), 15);
  assert.equal(modBits(undefined), 0);
});

test("keyEvent: protocol shape", () => {
  assert.deepEqual(keyEvent({ key: "a", keystroke: "a", key_char: "a", modifiers: { shift: false }, is_held: false }), { k: "key", key: "a", char: "a", mods: 0, held: false });
  assert.deepEqual(keyEvent({ key: "enter", keystroke: "enter", modifiers: {}, is_held: true }), { k: "key", key: "enter", char: null, mods: 0, held: true });
  assert.deepEqual(keyEvent({ key: "a", keystroke: "cmd-a", key_char: "", modifiers: { platform: true } }), { k: "key", key: "a", char: null, mods: 4, held: false });
});

test("pageAction: clipboard and browser chords", () => {
  assert.deepEqual(pageAction({ keystroke: "cmd-c" }), { kind: "copy" });
  assert.deepEqual(pageAction({ keystroke: "cmd-x" }), { kind: "cut" });
  assert.deepEqual(pageAction({ keystroke: "cmd-v" }), { kind: "paste" });
  assert.deepEqual(pageAction({ keystroke: "cmd-shift-r" }), { kind: "browser", name: "hardReload" });
  assert.equal(pageAction({ keystroke: "cmd-a" }), null);
  assert.equal(pageAction({ keystroke: "a" }), null);
});

test("keyFromChord: like gpui events", () => {
  assert.deepEqual(keyFromChord("cmd-a"), { key: "a", keystroke: "cmd-a", modifiers: { shift: false, control: false, alt: false, platform: true, function: false }, is_held: false });
  assert.equal(keyFromChord("shift-a").key_char, "A");
  assert.equal(keyFromChord("shift-1").key_char, "!");
  assert.equal(keyFromChord("space").key_char, " ");
  assert.equal(keyFromChord("enter").key_char, undefined);
  assert.equal(keyFromChord("alt-cmd-shift-left").keystroke, "alt-cmd-shift-left");
  assert.equal(keyFromChord("é").key_char, "é");
});

test("keysForText: one press per character", () => {
  const keys = keysForText("Hi!\n");
  assert.deepEqual(keys.map((k) => k.key), ["h", "i", "1", "enter"]);
  assert.deepEqual(keys.map((k) => k.key_char), ["H", "i", "!", undefined]);
  assert.equal(keys[0].modifiers.shift, true);
  assert.equal(keysForText("ü")[0].key_char, "ü");
});

const OPTIONS = [
  { label: "Apple", disabled: false, group: null },
  { label: "Banana", disabled: true, group: "Yellow" },
  { label: "Bean", disabled: false, group: "Yellow" },
  { label: "Cherry", disabled: false, group: "Red" },
  { label: "Cranberry", disabled: false, group: "Red" },
  { label: "Date", disabled: true, group: null },
];

test("selectRows: a header before each group's first option", () => {
  const rows = selectRows(OPTIONS);
  assert.deepEqual(rows.map((r) => (r.kind === "group" ? `[${r.label}]` : r.label)), ["Apple", "[Yellow]", "Banana", "Bean", "[Red]", "Cherry", "Cranberry", "Date"]);
  assert.equal(rows.find((r) => r.label === "Banana").disabled, true);
  assert.equal(rows.find((r) => r.label === "Cherry").index, 3);
  assert.deepEqual(selectRows(null), []);
});

test("stepOption: arrows, Home and End skip disabled options", () => {
  assert.equal(stepOption(OPTIONS, 0, "down"), 2);
  assert.equal(stepOption(OPTIONS, 2, "up"), 0);
  assert.equal(stepOption(OPTIONS, 4, "down"), 4, "nothing usable below");
  assert.equal(stepOption(OPTIONS, 3, "home"), 0);
  assert.equal(stepOption(OPTIONS, 0, "end"), 4);
  assert.equal(stepOption([], 0, "down"), 0);
});

test("jumpOption: typing jumps; one letter again cycles", () => {
  assert.equal(jumpOption(OPTIONS, 0, "c"), 3);
  assert.equal(jumpOption(OPTIONS, 3, "cc"), 4);
  assert.equal(jumpOption(OPTIONS, 4, "c"), 3);
  assert.equal(jumpOption(OPTIONS, 0, "cr"), 4);
  assert.equal(jumpOption(OPTIONS, 0, "b"), 2, "a disabled option is skipped");
  assert.equal(jumpOption(OPTIONS, 0, "z"), 0);
});
