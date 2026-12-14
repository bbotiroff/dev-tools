// Tests of the browser panel's geometry: the viewport it asks for, how the page is drawn and
// where a pointer lands on the page (CSS px), at Herdr zoom 1 and 1.2.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FLOOR, viewport, scaleFor, drawBox, pageSize, toPage, listBox, cursorName } from "../../mods/dev-tools-browser/geometry.js";

test("viewport: rounds window px", () => {
  assert.deepEqual(viewport({ width: 1200.4, height: 800.6 }), { w: 1200, h: 801 });
  assert.deepEqual(viewport({ width: 0, height: -3 }), { w: 1, h: 1 });
  assert.deepEqual(viewport(null), { w: 1, h: 1 });
});

test("scaleFor: one above the floor", () => {
  assert.equal(scaleFor({ width: 1200, height: 800 }), 1);
  assert.equal(scaleFor({ width: FLOOR.w, height: FLOOR.h }), 1);
});

test("scaleFor: shrinks below the floor", () => {
  assert.equal(scaleFor({ width: 400, height: 800 }), 0.8);
  assert.equal(scaleFor({ width: 1000, height: 144 }), 0.5);
  assert.equal(scaleFor({ width: 250, height: 144 }), 0.5);
  assert.equal(scaleFor({ width: 0, height: 100 }), 1);
});

test("drawBox: divides by zoom", () => {
  const layer = { cssW: 1200, cssH: 600 };
  assert.deepEqual(drawBox(layer, 1, 1), { left: 0, top: 0, w: 1200, h: 600 });
  const z = drawBox(layer, 1, 1.2);
  assert.ok(Math.abs(z.w - 1000) < 1e-9 && Math.abs(z.h - 500) < 1e-9);
  const small = drawBox({ cssW: 500, cssH: 288 }, 0.8, 1, { x: 0, y: 0 });
  assert.deepEqual(small, { left: 0, top: 0, w: 400, h: 230.4 });
  assert.deepEqual(drawBox(layer, 1, 0), { left: 0, top: 0, w: 1200, h: 600 }, "a zoom of 0 reads as 1");
});

test("pageSize: frame else viewport with floor", () => {
  assert.deepEqual(pageSize({ cssW: 900, cssH: 700 }, { width: 10, height: 10 }), { w: 900, h: 700 });
  assert.deepEqual(pageSize(null, { width: 1200, height: 800 }), { w: 1200, h: 800 });
  assert.deepEqual(pageSize(null, { width: 300, height: 100 }), { w: 500, h: 288 });
});

test("toPage: window px are css px at any zoom", () => {
  // local_position is window px: Herdr's zoom doesn't enter the mapping.
  assert.deepEqual(toPage({ x: 100, y: 50 }, { f: 1, w: 1200, h: 800 }), { x: 100, y: 50 });
  assert.deepEqual(toPage({ x: 120, y: 60 }, { f: 1, w: 1200, h: 800 }), { x: 120, y: 60 });
});

test("toPage: scaled page below the floor", () => {
  assert.deepEqual(toPage({ x: 200, y: 100 }, { f: 0.8, w: 500, h: 288 }), { x: 250, y: 125 });
  assert.deepEqual(toPage({ x: 10.333, y: 0 }, { f: 1, w: 500, h: 288 }), { x: 10.33, y: 0 });
});

test("toPage: outside is null unless clamped", () => {
  const box = { f: 1, w: 500, h: 300 };
  assert.equal(toPage({ x: 600, y: 10 }, box), null);
  assert.equal(toPage({ x: -1, y: 10 }, box), null);
  assert.deepEqual(toPage({ x: 600, y: -20 }, box, { clamp: true }), { x: 499, y: 0 });
  assert.equal(toPage({ x: NaN, y: 1 }, box), null);
  assert.equal(toPage({ x: 1, y: 1 }, { f: 1, w: 0, h: 10 }), null);
});

test("toPage: offset", () => {
  assert.deepEqual(toPage({ x: 110, y: 40 }, { f: 1, w: 500, h: 300, off: { x: 10, y: 20 } }), { x: 100, y: 20 });
});

test("listBox: below the select when there is room", () => {
  const box = listBox({ x: 100, y: 50, w: 200, h: 30 }, { f: 1, area: { width: 1000, height: 800 } }, 5);
  assert.deepEqual(box, { left: 100, top: 80, width: 200, height: 5 * 28 + 12, above: false });
});

test("listBox: above when below is short", () => {
  const box = listBox({ x: 100, y: 700, w: 200, h: 30 }, { f: 1, area: { width: 1000, height: 800 } }, 20);
  assert.equal(box.above, true);
  assert.equal(box.height, 320);
  assert.equal(box.top, 700 - 320);
});

test("listBox: kept inside and at least min wide", () => {
  const box = listBox({ x: 950, y: 10, w: 40, h: 20 }, { f: 1, area: { width: 1000, height: 800 } }, 3);
  assert.equal(box.width, 160);
  assert.equal(box.left, 1000 - 160);
});

test("cursorName: the page's CSS cursor as GPUI's", () => {
  assert.equal(cursorName("pointer"), "pointer");
  assert.equal(cursorName("not-allowed"), "not_allowed");
  assert.equal(cursorName("se-resize"), "nwse_resize");
  assert.equal(cursorName("auto"), "default");
  assert.equal(cursorName("wait"), "default");
  assert.equal(cursorName(undefined), "default");
});
