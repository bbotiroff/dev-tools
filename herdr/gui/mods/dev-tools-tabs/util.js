// dev-tools: the panels' shared plain helpers (no Herdr imports, so node tests
// them). The source is herdr/gui/shared/util.js; herdr/gui/sync-ui.sh copies
// it into each mod beside ui.js, and a test keeps every copy identical.

// The width to draw a list beside content (Files' tree, Review's file list)
// at, from the width the user dragged it to: never under `min`, and the
// content keeps `content` px. Applied when drawing, not when saving, so a
// width chosen at full width doesn't swallow the content in a narrower panel.
export function clampWidth(want, total, { min = 180, content = 360 } = {}) {
  return Math.round(Math.max(min, Math.min(want, total - content)));
}

// A key press as one name: the character it types ("j", "J", "|"), or the
// key ("down", "enter", "escape", "space"), or the whole chord with cmd/ctrl.
const NAMED_KEYS = new Set(["space", "enter", "tab", "escape", "backspace", "delete", "up", "down", "left", "right", "pageup", "pagedown", "home", "end"]);

export function keyName(e) {
  const m = e.modifiers ?? {};
  if (m.platform || m.control || (m.alt && NAMED_KEYS.has(e.key))) return e.keystroke;
  if (NAMED_KEYS.has(e.key)) return e.key;
  // A printable character, as typed: "C" for shift-c, "?" and "|" as they are.
  const ch = e.key_char;
  if (ch && [...ch].length === 1 && ch >= " ") return ch;
  if ([...(e.key ?? "")].length === 1) return m.shift ? e.key.toUpperCase() : e.key;
  return e.key;
}
