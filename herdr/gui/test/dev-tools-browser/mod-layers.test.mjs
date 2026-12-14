// Tests of the browser panel's settle stack: a new frame is drawn over frames that are surely
// loaded, the two newest stay drawn, and every drawn file is held.
import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyLayers, pushFrame, settleLayers, nextDue, drawnLayers, heldFiles, topLayer, trimToStill, sameSize, SETTLE_MS } from "../../mods/dev-tools-browser/layers.js";

const frame = (seq, w = 1000, h = 600, still = false) => ({ file: `f/${seq}.jpeg`, cssW: w, cssH: h, still, seq });
const files = (s) => drawnLayers(s).map((l) => l.file);
const push = (s, seq, at, w, h, still) => pushFrame(s, frame(seq, w, h, still), at);

test("pushFrame: the first frame is mid", () => {
  const s = push(emptyLayers(), 1, 0);
  assert.equal(s.stacks.length, 1);
  assert.equal(s.stacks[0].mid.file, "f/1.jpeg");
  assert.deepEqual(files(s), ["f/1.jpeg"]);
});

test("pushFrame: the two newest stay drawn over mid, newest last", () => {
  let s = push(emptyLayers(), 1, 0);
  s = push(s, 2, 10);
  s = push(s, 3, 20);
  s = push(s, 4, 30);
  assert.deepEqual(files(s), ["f/1.jpeg", "f/3.jpeg", "f/4.jpeg"]);
  assert.equal(topLayer(s).seq, 4);
});

test("pushFrame: a frame announced again is drawn once", () => {
  let s = push(emptyLayers(), 1, 0);
  s = push(s, 2, 10);
  assert.equal(push(s, 2, 20), s);
  assert.equal(push(s, 1, 20), s);
});

test("settleLayers: mid becomes base after SETTLE, the older of the newest becomes mid", () => {
  let s = push(emptyLayers(), 1, 0);
  s = push(s, 2, 100);
  s = push(s, 3, 200);
  assert.equal(settleLayers(s, SETTLE_MS - 1), s, "nothing due yet");
  s = settleLayers(s, SETTLE_MS);
  const st = s.stacks[0];
  assert.equal(st.base.file, "f/1.jpeg");
  assert.equal(st.mid.file, "f/2.jpeg");
  assert.deepEqual(st.recent.map((l) => l.file), ["f/3.jpeg"]);
  assert.equal(nextDue(s), 100 + SETTLE_MS);
  assert.deepEqual(files(s), ["f/1.jpeg", "f/2.jpeg", "f/3.jpeg"]);
});

test("settleLayers: catches up several steps", () => {
  let s = push(emptyLayers(), 1, 0);
  s = push(s, 2, 10);
  s = settleLayers(s, 5000);
  assert.equal(s.stacks[0].base.file, "f/2.jpeg");
  assert.equal(s.stacks[0].mid, null);
  assert.equal(nextDue(s), null);
  assert.deepEqual(files(s), ["f/2.jpeg"]);
});

test("settleLayers: a custom SETTLE", () => {
  let s = push(emptyLayers(), 1, 0);
  s = settleLayers(s, 250, 250);
  assert.equal(s.stacks[0].base.file, "f/1.jpeg");
});

test("pushFrame: a new size starts its own stack over the old, which goes once the new one has a base", () => {
  let s = push(emptyLayers(), 1, 0);
  s = settleLayers(s, SETTLE_MS);
  s = push(s, 2, 2000, 800, 600);
  assert.equal(s.stacks.length, 2);
  assert.deepEqual(files(s), ["f/1.jpeg", "f/2.jpeg"]);
  assert.equal(settleLayers(s, 2500).stacks.length, 2, "not before the new one is surely loaded");
  s = settleLayers(s, 2000 + SETTLE_MS);
  assert.equal(s.stacks.length, 1);
  assert.deepEqual(files(s), ["f/2.jpeg"]);
});

test("pushFrame: sizes changing in a row keep a stack that is surely loaded and the one drawn last", () => {
  let s = push(emptyLayers(), 1, 0);
  s = settleLayers(s, SETTLE_MS);   // 1 is a base
  s = push(s, 2, 2000, 900, 600);   // 2 loading
  s = push(s, 3, 2010, 800, 600);   // 3 loading
  assert.deepEqual(files(s), ["f/1.jpeg", "f/2.jpeg", "f/3.jpeg"]);
  s = push(s, 4, 2020, 700, 600);
  assert.deepEqual(files(s), ["f/1.jpeg", "f/3.jpeg", "f/4.jpeg"]);
  assert.ok(s.stacks.length <= 3);
});

test("sameSize: allows a pixel of rounding", () => {
  assert.equal(sameSize({ cssW: 1000, cssH: 600 }, { cssW: 1001, cssH: 599 }), true);
  assert.equal(sameSize({ cssW: 1000, cssH: 600 }, { cssW: 1002, cssH: 600 }), false);
  assert.equal(sameSize(null, { cssW: 1, cssH: 1 }), false);
});

test("heldFiles: every drawn layer", () => {
  let s = push(emptyLayers(), 1, 0);
  s = push(s, 2, 10);
  assert.deepEqual(heldFiles(s), ["f/1.jpeg", "f/2.jpeg"]);
  assert.deepEqual(heldFiles(emptyLayers()), []);
});

test("trimToStill: keeps the newest still", () => {
  let s = push(emptyLayers(), 1, 0, 1000, 600, true);
  s = settleLayers(s, SETTLE_MS);
  s = push(s, 2, 2000);
  s = push(s, 3, 2010);
  const t = trimToStill(s);
  assert.deepEqual(files(t), ["f/1.jpeg"]);
  assert.equal(t.stacks[0].base.file, "f/1.jpeg");
});

test("trimToStill: without a still, the newest base", () => {
  let s = push(emptyLayers(), 1, 0);
  s = push(s, 2, 10);
  s = settleLayers(s, SETTLE_MS);       // 1 is the base, 2 still loading
  assert.deepEqual(files(trimToStill(s)), ["f/1.jpeg"]);
  s = settleLayers(s, 10 + SETTLE_MS);  // now 2 is
  s = push(s, 3, 2000);
  assert.deepEqual(files(trimToStill(s)), ["f/2.jpeg"]);
  assert.deepEqual(trimToStill(emptyLayers()), emptyLayers());
});
