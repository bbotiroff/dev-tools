// dev-tools-browser: where the page is drawn in the panel and where a pointer lands on it. Plain
// functions (no Herdr imports), so node tests them.
//
// Units (the design's §4): Herdr reports sizes (on_size_change) and pointers (local_position) in
// window px. The page's CSS px are window px: pages render at Chrome's 100% whatever Herdr's
// zoom, at the screen's device scale (2 on Retina), so a 2x frame drawn cssW window px wide is
// 1:1. Element sizes (.w, .h, .left, .top) take window px ÷ zoom.

// Headless Chrome keeps a page at least this big (CSS px); a smaller panel draws it scaled down.
export const FLOOR = { w: 500, h: 288 };

const num = (n, d = 0) => (Number.isFinite(n) ? n : d);
const zoomOf = (z) => (Number(z) > 0 ? Number(z) : 1);

// The viewport to ask the helper for, for a page area of `area` window px: its size, rounded.
// Below the floor the helper lays the page out at the floor and reports the real size.
export function viewport(area) {
  return { w: Math.max(1, Math.round(num(area?.width, 1))), h: Math.max(1, Math.round(num(area?.height, 1))) };
}

// How much the page is drawn scaled: 1, or less in an area under the floor (a 400 px wide
// panel shows a 500 px page at 0.8).
export function scaleFor(area) {
  const w = num(area?.width), h = num(area?.height);
  if (!(w > 0) || !(h > 0)) return 1;
  return Math.min(1, w / FLOOR.w, h / FLOOR.h);
}

// Where a frame is drawn, for .left/.top/.w/.h (window px ÷ zoom): from the top left of the page
// area (`off`, window px), cssW·f window px wide, never stretched.
export function drawBox(layer, f = 1, zoom = 1, off = { x: 0, y: 0 }) {
  const z = zoomOf(zoom);
  return { left: num(off?.x) / z, top: num(off?.y) / z, w: (num(layer?.cssW) * f) / z, h: (num(layer?.cssH) * f) / z };
}

// The page's size in CSS px as it is drawn now: the newest frame's, else the viewport asked for
// (the floor applied), so a press before the first frame still maps.
export function pageSize(frame, area) {
  if (frame?.cssW > 0 && frame?.cssH > 0) return { w: frame.cssW, h: frame.cssH };
  const v = viewport(area);
  return { w: Math.max(v.w, FLOOR.w), h: Math.max(v.h, FLOOR.h) };
}

const round2 = (n) => Math.round(n * 100) / 100;

// A pointer's local position (window px, against the page area) as a point of the page (CSS px):
// null outside the drawn page, or, with `clamp`, kept at its nearest edge (a drag that left it).
export function toPage(local, { f = 1, w, h, off = { x: 0, y: 0 } } = {}, { clamp = false } = {}) {
  if (!Number.isFinite(local?.x) || !Number.isFinite(local?.y) || !(f > 0) || !(w > 0) || !(h > 0)) return null;
  let x = (local.x - num(off?.x)) / f, y = (local.y - num(off?.y)) / f;
  const inside = x >= 0 && y >= 0 && x < w && y < h;
  if (!inside && !clamp) return null;
  if (!inside) { x = Math.min(Math.max(x, 0), w - 1); y = Math.min(Math.max(y, 0), h - 1); }
  return { x: round2(x), y: round2(y) };
}

// Where the select list goes (window px against the page area): under the select, or over it when
// there is more room there; as wide as the select (at least `minW`), at most `maxH` tall, kept
// inside the area. `rect` is the select's box in page CSS px.
export function listBox(rect, { f = 1, off = { x: 0, y: 0 }, area }, rows, { rowH = 28, pad = 6, maxH = 320, minW = 160 } = {}) {
  const aw = Math.max(0, num(area?.width)), ah = Math.max(0, num(area?.height));
  const x = num(rect?.x) * f + num(off?.x), y = num(rect?.y) * f + num(off?.y);
  const rw = Math.max(0, num(rect?.w)) * f, rh = Math.max(0, num(rect?.h)) * f;
  const width = Math.min(Math.max(rw, minW), Math.max(aw, minW));
  const want = Math.min(Math.max(1, rows) * rowH + 2 * pad, maxH);
  const below = Math.max(0, ah - (y + rh)), above = Math.max(0, y);
  const up = want > below && above > below;
  const height = Math.min(want, Math.max(up ? above : below, rowH + 2 * pad));
  const left = Math.min(Math.max(0, x), Math.max(0, aw - width));
  const top = up ? Math.max(0, y - height) : Math.min(y + rh, Math.max(0, ah - height));
  return { left, top, width, height, above: up };
}

// The page's CSS cursor as one of GPUI's (cursor_<name>), default for the rest.
const CURSORS = {
  auto: "default", default: "default", pointer: "pointer", text: "text", "vertical-text": "vertical_text",
  crosshair: "crosshair", cell: "crosshair", move: "move", "all-scroll": "move", grab: "grab", grabbing: "grabbing",
  "not-allowed": "not_allowed", "no-drop": "no_drop", copy: "copy", alias: "alias", "context-menu": "context_menu",
  "col-resize": "col_resize", "row-resize": "row_resize", "ew-resize": "ew_resize", "ns-resize": "ns_resize",
  "nesw-resize": "nesw_resize", "nwse-resize": "nwse_resize", "ne-resize": "nesw_resize", "sw-resize": "nesw_resize",
  "nw-resize": "nwse_resize", "se-resize": "nwse_resize", "n-resize": "n_resize", "s-resize": "s_resize",
  "e-resize": "e_resize", "w-resize": "w_resize",
};

export function cursorName(css) {
  return CURSORS[String(css ?? "").trim().toLowerCase()] ?? "default";
}
