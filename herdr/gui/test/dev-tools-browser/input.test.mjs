// dev-tools-browser helper: key mapping and the input queue's ordering rules (no Chrome).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { keyActions, InputQueue, ALT, CTRL, META, SHIFT } = require("../../mods/dev-tools-browser/helper/input.cjs");

const down = (actions) => actions[0].params;
const tick = () => new Promise((r) => setImmediate(r));

test("keyActions: a shifted letter types its capital, with the US code and Shift", () => {
  const a = keyActions({ key: "h", char: "H", mods: SHIFT, held: false });
  assert.equal(a.length, 2);
  assert.deepEqual(down(a), { type: "keyDown", key: "H", code: "KeyH", windowsVirtualKeyCode: 72, modifiers: SHIFT, autoRepeat: false, text: "H", unmodifiedText: "H" });
  assert.deepEqual(a[1].params, { type: "keyUp", key: "H", code: "KeyH", windowsVirtualKeyCode: 72, modifiers: SHIFT });
});

test("keyActions: Enter types a carriage return; ⌃Enter goes bare", () => {
  const p = down(keyActions({ key: "enter", char: null, mods: 0 }));
  assert.equal(p.type, "keyDown");
  assert.equal(p.text, "\r");
  assert.equal(p.windowsVirtualKeyCode, 13);
  const c = down(keyActions({ key: "enter", char: null, mods: CTRL }));
  assert.equal(c.type, "rawKeyDown");
  assert.equal(c.text, undefined);
});

test("keyActions: named keys are raw key downs with DOM names", () => {
  for (const [key, domKey, vk] of [["backspace", "Backspace", 8], ["left", "ArrowLeft", 37], ["escape", "Escape", 27], ["tab", "Tab", 9], ["f5", "F5", 116], ["pagedown", "PageDown", 34]]) {
    const p = down(keyActions({ key, char: null, mods: 0 }));
    assert.equal(p.type, "rawKeyDown", key);
    assert.equal(p.key, domKey);
    assert.equal(p.code, domKey);
    assert.equal(p.windowsVirtualKeyCode, vk);
  }
});

test("keyActions: ⌘ chords carry Chrome's editing commands", () => {
  assert.deepEqual(down(keyActions({ key: "a", char: "a", mods: META })).commands, ["selectAll"]);
  assert.deepEqual(down(keyActions({ key: "z", char: "z", mods: META })).commands, ["undo"]);
  assert.deepEqual(down(keyActions({ key: "z", char: "Z", mods: META | SHIFT })).commands, ["redo"]);
  assert.deepEqual(down(keyActions({ key: "backspace", char: null, mods: META })).commands, ["deleteToBeginningOfLine"]);
  assert.deepEqual(down(keyActions({ key: "left", char: null, mods: META }, { editable: true })).commands, ["moveToBeginningOfLine"]);
  assert.deepEqual(down(keyActions({ key: "right", char: null, mods: META | SHIFT }, { editable: true })).commands, ["moveToEndOfLineAndModifySelection"]);
  assert.deepEqual(down(keyActions({ key: "down", char: null, mods: META })).commands, ["scrollToEndOfDocument"]);
  const a = down(keyActions({ key: "a", char: "a", mods: META }));
  assert.equal(a.type, "rawKeyDown");
  assert.equal(a.text, undefined, "a ⌘ chord types nothing");
  assert.equal(a.modifiers, META);
  assert.equal(down(keyActions({ key: "b", char: "b", mods: META })).commands, undefined, "⌘B is the page's own");
  assert.equal(down(keyActions({ key: "a", char: "a", mods: META | ALT })).commands, undefined, "⌘⌥ chords go bare");
});

test("keyActions: ⌘← ⌘→ outside a text field step through history", () => {
  assert.deepEqual(keyActions({ key: "left", char: null, mods: META }), [{ nav: "back" }]);
  assert.deepEqual(keyActions({ key: "right", char: null, mods: META }), [{ nav: "forward" }]);
  assert.equal(keyActions({ key: "left", char: null, mods: META | SHIFT })[0].nav, undefined);
});

test("keyActions: ⌥ characters type without the Alt bit; a dead key goes bare", () => {
  const p = down(keyActions({ key: "2", char: "™", mods: ALT }));
  assert.equal(p.type, "keyDown");
  assert.equal(p.text, "™");
  assert.equal(p.modifiers, 0);
  assert.equal(p.code, "Digit2");
  const dead = down(keyActions({ key: "e", char: null, mods: ALT }));
  assert.equal(dead.type, "rawKeyDown");
  assert.equal(dead.modifiers, ALT);
});

test("keyActions: ⌃ letters edit like macOS; held keys repeat; space types", () => {
  assert.deepEqual(down(keyActions({ key: "a", char: "a", mods: CTRL })).commands, ["moveToBeginningOfParagraph"]);
  assert.deepEqual(down(keyActions({ key: "k", char: "k", mods: CTRL })).commands, ["deleteToEndOfParagraph"]);
  assert.equal(down(keyActions({ key: "a", char: "a", mods: CTRL | SHIFT })).commands, undefined);
  assert.equal(down(keyActions({ key: "x", char: "x", mods: 0, held: true })).autoRepeat, true);
  const sp = down(keyActions({ key: "space", char: " ", mods: 0 }));
  assert.equal(sp.text, " ");
  assert.equal(sp.code, "Space");
  assert.deepEqual(keyActions({ key: "", char: null, mods: 0 }), []);
});

// A fake page: records calls; replies only when told to.
function fakePage() {
  const calls = [];
  const send = (method, params) => new Promise((resolve, reject) => { calls.push({ method, params, resolve, reject }); });
  const answer = (i = 0) => calls[i].resolve({});
  return { calls, send, answer, types: () => calls.map((c) => c.params.type) };
}

test("InputQueue: presses, releases and keys go out without waiting for replies", async () => {
  const page = fakePage();
  const acks = [];
  const q = new InputQueue({ send: page.send, ack: (s) => acks.push(s) });
  q.push(1, [{ k: "down", x: 10, y: 20, button: "left", clicks: 1, mods: 0 }, { k: "up", x: 10, y: 20, button: "left", clicks: 1, mods: 0 }]);
  q.push(2, [{ k: "key", key: "a", char: "a", mods: 0 }]);
  await tick();
  assert.deepEqual(page.types(), ["mouseMoved", "mousePressed", "mouseReleased", "keyDown", "keyUp"]);
  assert.equal(page.calls[1].params.buttons, 1);
  assert.equal(page.calls[2].params.buttons, 0, "the release carries the remaining buttons");
  assert.equal(page.calls[2].params.clickCount, 1);
  assert.deepEqual(acks, [], "nothing answered yet");
  page.answer(3); page.answer(4); // the key is answered first
  await tick();
  assert.deepEqual(acks, [], "an ack never runs ahead of an earlier unanswered input");
  for (let i = 0; i < 3; i++) page.answer(i);
  await tick();
  assert.deepEqual(acks, [2], "one ack covers every input before it");
});

test("InputQueue: at most one unanswered move; newer moves replace the held one", async () => {
  const page = fakePage();
  const acks = [];
  const q = new InputQueue({ send: page.send, ack: (s) => acks.push(s) });
  q.push(1, [{ k: "move", x: 1, y: 1, buttons: 0, mods: 0 }]);
  q.push(2, [{ k: "move", x: 2, y: 2, buttons: 0, mods: 0 }]);
  q.push(3, [{ k: "move", x: 3, y: 3, buttons: 0, mods: 0 }]);
  await tick();
  assert.equal(page.calls.length, 1);
  page.answer(0);
  await tick();
  assert.equal(page.calls.length, 2);
  assert.equal(page.calls[1].params.x, 3, "the held move is the newest");
  assert.deepEqual(acks, [2], "the replaced move counts as done");
  page.answer(1);
  await tick();
  assert.deepEqual(acks, [2, 3]);
});

test("InputQueue: wheel deltas add up while one is unanswered", async () => {
  const page = fakePage();
  const q = new InputQueue({ send: page.send, ack: () => {} });
  q.push(1, [{ k: "wheel", x: 5, y: 5, dx: 0, dy: 10, mods: 0 }]);
  q.push(2, [{ k: "wheel", x: 5, y: 5, dx: 0, dy: 20, mods: 0 }, { k: "wheel", x: 5, y: 5, dx: 3, dy: 30, mods: 0 }]);
  await tick();
  assert.equal(page.calls.length, 1);
  page.answer(0);
  await tick();
  assert.equal(page.calls[1].params.deltaY, 50);
  assert.equal(page.calls[1].params.deltaX, 3);
});

test("InputQueue: a press goes out even while a move is unanswered, behind a move to its point", async () => {
  const page = fakePage();
  const q = new InputQueue({ send: page.send, ack: () => {} });
  q.push(1, [{ k: "move", x: 1, y: 1, buttons: 0, mods: 0 }, { k: "move", x: 2, y: 2, buttons: 0, mods: 0 }, { k: "down", x: 9, y: 9, button: "left", clicks: 1, mods: 0 }]);
  await tick();
  assert.deepEqual(page.calls.map((c) => [c.params.type, c.params.x]), [["mouseMoved", 1], ["mouseMoved", 9], ["mousePressed", 9]]);
});

test("InputQueue: a dropdown select swallows the press and its release", async () => {
  const page = fakePage();
  const opened = [];
  const acks = [];
  const q = new InputQueue({ send: page.send, ack: (s) => acks.push(s), detectSelect: async () => ({ options: [] }), onSelect: (i) => opened.push(i) });
  q.push(1, [{ k: "down", x: 5, y: 5, button: "left", clicks: 1, mods: 0 }, { k: "up", x: 5, y: 5, button: "left", clicks: 1, mods: 0 }]);
  await tick(); await tick();
  assert.equal(opened.length, 1);
  assert.deepEqual(page.types(), ["mouseMoved"], "no press or release reached the page");
  page.answer(0);
  await tick();
  assert.deepEqual(acks, [1]);
});

test("InputQueue: releaseAll (a dialog opened) acks everything outstanding; late replies change nothing", async () => {
  const page = fakePage();
  const acks = [];
  let dialog = false;
  const q = new InputQueue({ send: page.send, ack: (s) => acks.push(s), blocked: () => dialog });
  q.push(1, [{ k: "down", x: 1, y: 1, button: "left", clicks: 1, mods: 0 }, { k: "up", x: 1, y: 1, button: "left", clicks: 1, mods: 0 }]);
  await tick();
  dialog = true;
  q.releaseAll();
  assert.deepEqual(acks, [1]);
  q.push(2, [{ k: "key", key: "a", char: "a", mods: 0 }]);
  assert.deepEqual(acks, [1, 2], "input during a dialog is dropped and acked");
  const before = page.calls.length;
  page.calls.forEach((c) => c.resolve({}));
  await tick();
  assert.equal(page.calls.length, before);
  assert.equal(q.pending(), 0);
});

test("InputQueue: stalled() reports a call unanswered for longer than the limit", async () => {
  let now = 0;
  const page = fakePage();
  const q = new InputQueue({ send: page.send, ack: () => {}, now: () => now });
  q.push(1, [{ k: "key", key: "a", char: "a", mods: 0 }]);
  now = 500;
  assert.equal(q.stalled(1000), false);
  now = 1500;
  assert.equal(q.stalled(1000), true);
  page.calls.forEach((c) => c.resolve({}));
  await tick();
  assert.equal(q.stalled(1000), false);
});

test("InputQueue: a move or a wheel step a busy page hasn't answered isn't a stall; a click is", async () => {
  let now = 0;
  const page = fakePage();
  const q = new InputQueue({ send: page.send, ack: () => {}, now: () => now });
  q.push(1, [{ k: "move", x: 10, y: 10, buttons: 0, mods: 0 }]);
  q.push(2, [{ k: "wheel", x: 10, y: 10, dx: 0, dy: 40, mods: 0 }]);
  now = 5000;
  assert.equal(q.pending(), 2);
  assert.equal(q.stalled(1000), false, "the pointer resting on a busy page isn't a stall");
  q.push(3, [{ k: "down", x: 10, y: 10, button: "left", clicks: 1, mods: 0 }]);
  now = 6500;
  assert.equal(q.stalled(1000), true, "a click waiting 1.5 s is");
  page.calls.forEach((c) => c.resolve({}));
  await tick();
  assert.equal(q.stalled(1000), false);
});

test("InputQueue: back and forward buttons step through history", async () => {
  const page = fakePage();
  const navs = [];
  const q = new InputQueue({ send: page.send, ack: () => {}, nav: (a) => navs.push(a) });
  q.push(1, [{ k: "down", x: 1, y: 1, button: "back", clicks: 1, mods: 0 }, { k: "up", x: 1, y: 1, button: "back", clicks: 1, mods: 0 }]);
  await tick();
  assert.deepEqual(navs, ["back"]);
  assert.equal(page.calls.length, 0);
});

test("InputQueue: ops (insert, copy) keep their place behind a select check", async () => {
  const page = fakePage();
  const order = [];
  let release;
  const q = new InputQueue({ send: page.send, ack: () => {}, detectSelect: () => new Promise((r) => { release = r; }) });
  q.push(1, [{ k: "down", x: 1, y: 1, button: "left", clicks: 1, mods: 0 }]);
  q.op(() => order.push("op"));
  await tick();
  assert.deepEqual(order, []);
  release(null);
  await tick(); await tick();
  assert.deepEqual(order, ["op"]);
  assert.ok(page.types().includes("mousePressed"));
});

test("InputQueue: an op that returns a promise (cut reading first) holds the input after it", async () => {
  const page = fakePage();
  const acks = [];
  let done;
  const q = new InputQueue({ send: page.send, ack: (s) => acks.push(s) });
  q.op(() => new Promise((r) => { done = r; }));
  q.push(1, [{ k: "key", key: "a", char: "a", mods: 0 }]);
  await tick();
  assert.equal(page.calls.length, 0, "the key waits for the op");
  done();
  await tick(); await tick();
  assert.deepEqual(page.types(), ["keyDown", "keyUp"]);
  page.answer(0); page.answer(1);
  await tick();
  assert.deepEqual(acks, [1]);
  q.op(() => Promise.reject(new Error("x"))); // a failed op lets the input go too
  q.push(2, [{ k: "key", key: "b", char: "b", mods: 0 }]);
  await tick(); await tick();
  assert.equal(page.calls.length, 4);
});

test("InputQueue: a swallowed press's release is swallowed even while the select list is open", async () => {
  const page = fakePage();
  let listOpen = false;
  const q = new InputQueue({
    send: page.send, ack: () => {},
    detectSelect: async (x) => (x === 5 ? { options: [] } : null), onSelect: () => { listOpen = true; },
    blocked: (ev) => listOpen && ev.k !== "down",
  });
  q.push(1, [{ k: "down", x: 5, y: 5, button: "left", clicks: 1, mods: 0 }, { k: "up", x: 5, y: 5, button: "left", clicks: 1, mods: 0 }]);
  await tick(); await tick();
  listOpen = false; // the panel chose an option
  q.push(2, [{ k: "down", x: 9, y: 9, button: "left", clicks: 1, mods: 0 }, { k: "up", x: 9, y: 9, button: "left", clicks: 1, mods: 0 }]);
  await tick(); await tick();
  assert.deepEqual(page.types().filter((t) => t !== "mouseMoved"), ["mousePressed", "mouseReleased"], "the next click is whole");
});
