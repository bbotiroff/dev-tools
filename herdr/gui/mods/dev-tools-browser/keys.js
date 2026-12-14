// dev-tools-browser: which keys the page gets, which stay Herdr's, and which do nothing while the
// panel has the keyboard (plain, so node tests it).
//
// Herdr's own key bindings run before a mod's on_key_down, so the panel binds the chords it must
// take back with cx.bind_keys in its key context ("DevToolsBrowser"), deeper than Herdr's keymap:
// - held back (do nothing; the first press of each says what it would have done): every chord
//   Herdr binds (sections global and layout:dev-tools) to pane.*, tab.* or terminal.*, and ⌘W ⌘T
//   ⌘1–9 ⌃Tab ⌃⇧Tab ⌘⇧[ ⌘⇧] ⌘D ⌘⇧D ⌘⇧W ⌘⇧Enter ⌘⌥arrows ⌘⌥⇧arrows F2: at full width the
//   terminals are hidden, and a Chrome habit (⌘W, ⌘⇧W) would close one unseen;
// - the browser's: ⌘L (the address field), ⌘R (reload), ⌘⇧R (reload, skipping the cache);
// - the page's: ⌘B (bold in editors; Herdr's sidebar toggle stays in the menu), and any editing
//   chord the page needs (⌘A ⌘C ⌘V …) if Herdr's keymap binds it globally;
// - Herdr keeps ⌘[ ⌘] (agents), the spaces' keys, ⌘Q ⌘H ⌘M ⌘N ⌘P ⌘⇧P ⌘, ⌘= ⌘− ⌘0.
// Everything else Herdr doesn't bind reaches the page element's on_key_down.

export const CONTEXT = "DevToolsBrowser";
export const SECTIONS = ["global", "layout:dev-tools"];

const MOD_NAMES = { cmd: "cmd", command: "cmd", super: "cmd", win: "cmd", platform: "cmd", ctrl: "ctrl", control: "ctrl", alt: "alt", option: "alt", opt: "alt", shift: "shift", fn: "fn", function: "fn" };
// GPUI's spelling order (Keystroke::unparse): what event.keystroke says.
const ORDER = ["fn", "ctrl", "alt", "cmd", "shift"];

// "cmd-alt-shift-left" -> { mods: Set, key }; null for a sequence ("ctrl-k ctrl-s") or nonsense.
export function parseChord(text) {
  const s = String(text ?? "").trim().toLowerCase();
  if (!s || /\s/.test(s)) return null;
  let key, rest;
  if (s === "-") { key = "-"; rest = ""; }
  else if (s.endsWith("--")) { key = "-"; rest = s.slice(0, -2); }
  else { const i = s.lastIndexOf("-"); key = i < 0 ? s : s.slice(i + 1); rest = i < 0 ? "" : s.slice(0, i); }
  if (!key) return null;
  const mods = new Set();
  for (const m of rest ? rest.split("-") : []) {
    const name = MOD_NAMES[m];
    if (!name) return null;
    mods.add(name);
  }
  return { mods, key };
}

// One spelling per chord, the one GPUI's events use: "cmd-alt-shift-left" -> "alt-cmd-shift-left".
export function canonical(text) {
  const p = parseChord(text);
  return p ? [...ORDER.filter((m) => p.mods.has(m)), p.key].join("-") : null;
}

const range = (n) => Array.from({ length: n }, (_, i) => i + 1);
const ARROWS = ["left", "right", "up", "down"];

export const HELD_ALWAYS = [
  "cmd-w", "cmd-t", ...range(9).map((n) => `cmd-${n}`), "ctrl-tab", "ctrl-shift-tab", "cmd-shift-[", "cmd-shift-]",
  "cmd-d", "cmd-shift-d", "cmd-shift-w", "cmd-shift-enter", ...ARROWS.map((a) => `cmd-alt-${a}`), ...ARROWS.map((a) => `cmd-alt-shift-${a}`), "f2",
].map(canonical);

export const HERDR_KEEPS = new Set(["cmd-[", "cmd-]", "cmd-q", "cmd-h", "cmd-m", "cmd-n", "cmd-p", "cmd-shift-p", "cmd-,", "cmd-=", "cmd-+", "cmd--", "cmd-0"].map(canonical));

export const BROWSER_KEYS = new Map([["cmd-l", "address"], ["cmd-r", "reload"], ["cmd-shift-r", "hardReload"]].map(([k, v]) => [canonical(k), v]));

// The page's own chords: taken back from Herdr when its keymap binds one globally (⌘B always).
export const PAGE_KEYS = new Set([
  "cmd-a", "cmd-c", "cmd-x", "cmd-v", "cmd-z", "cmd-shift-z", "cmd-b", "cmd-i", "cmd-u", "cmd-k", "cmd-e", "cmd-f", "cmd-enter",
  ...ARROWS.map((a) => `cmd-${a}`), ...ARROWS.map((a) => `cmd-shift-${a}`), "cmd-backspace", "cmd-delete", "alt-left", "alt-right", "alt-backspace",
].map(canonical));
const PAGE_ALWAYS = [canonical("cmd-b")];

const HELD_PREFIXES = ["pane.", "tab.", "terminal."];

// An action name for a chord: letters, digits and _ only.
const enc = (chord) => [...chord].map((c) => (/[a-z0-9]/.test(c) ? c : c === "-" ? "_" : `x${c.charCodeAt(0).toString(16)}`)).join("");
export const actionFor = (kind, chord) => `dev_tools_browser_${kind}_${enc(chord)}`;

// From Herdr's keys() ({ section, keys, action }), the panel's plan:
//   bindings: for cx.bind_keys, in CONTEXT;
//   actions: action name -> { kind: "held" | "browser" | "page", chord, herdr (the action Herdr
//            binds it to, or null), name (a browser action: address | reload | hardReload) }.
export function keyPlan(list) {
  const herdr = new Map(); // chord -> Herdr's action (the first binding wins, as in a section)
  for (const b of list ?? []) {
    if (!SECTIONS.includes(b?.section) || typeof b.keys !== "string" || typeof b.action !== "string") continue;
    const chord = canonical(b.keys);
    if (chord && !herdr.has(chord)) herdr.set(chord, b.action);
  }
  const actions = new Map();
  const add = (kind, chord, extra = {}) => {
    const action = actionFor(kind, chord);
    if (!actions.has(action)) actions.set(action, { kind, chord, herdr: herdr.get(chord) ?? null, ...extra });
  };
  for (const [chord, name] of BROWSER_KEYS) add("browser", chord, { name });
  for (const chord of PAGE_ALWAYS) add("page", chord);
  for (const [chord, action] of herdr) if (PAGE_KEYS.has(chord) && !BROWSER_KEYS.has(chord)) add("page", chord);
  const taken = new Set([...actions.values()].map((a) => a.chord));
  const held = [...HELD_ALWAYS, ...[...herdr].filter(([, a]) => HELD_PREFIXES.some((p) => a.startsWith(p))).map(([c]) => c)];
  for (const chord of held) if (!taken.has(chord) && !HERDR_KEEPS.has(chord)) { add("held", chord); taken.add(chord); }
  const bindings = [...actions].map(([action, a]) => ({ keystroke: a.chord, action, context: CONTEXT }));
  return { bindings, actions };
}

// A short stamp of keys(), to notice when the keymap changed (new chords get bound then).
export function keysStamp(list) {
  return (list ?? []).filter((b) => SECTIONS.includes(b?.section)).map((b) => `${b.section}|${b.keys}|${b.action}`).sort().join("\n");
}

// ------------------------------------------------------------ words for people

const GLYPH_MODS = [["ctrl", "⌃"], ["alt", "⌥"], ["shift", "⇧"], ["cmd", "⌘"], ["fn", "fn "]];
const GLYPH_KEYS = { left: "←", right: "→", up: "↑", down: "↓", enter: "↩", tab: "⇥", backspace: "⌫", delete: "⌦", escape: "⎋", space: "Space", pageup: "Page Up", pagedown: "Page Down", home: "Home", end: "End" };

// "alt-cmd-shift-left" -> "⌥⇧⌘←" (the Mac's order: ⌃ ⌥ ⇧ ⌘).
export function glyphs(chord) {
  const p = parseChord(chord);
  if (!p) return String(chord ?? "");
  const key = GLYPH_KEYS[p.key] ?? (/^f\d+$/.test(p.key) ? p.key.toUpperCase() : p.key.length === 1 ? p.key.toUpperCase() : p.key);
  return GLYPH_MODS.filter(([m]) => p.mods.has(m)).map(([, g]) => g).join("") + key;
}

// What Herdr's action would have done, in a few words.
export function describeAction(action) {
  const [name, arg] = String(action ?? "").split(":");
  switch (name) {
    case "tab.close": return "closes a Herdr tab";
    case "tab.new": return "opens a Herdr tab";
    case "tab.next": case "tab.prev": return "switches Herdr tabs";
    case "tab.select": return arg ? `shows Herdr tab ${arg}` : "switches Herdr tabs";
    case "tab.rename": return "renames a Herdr tab";
    case "tab.move": return "moves a Herdr tab";
    case "pane.split": return "splits a terminal pane";
    case "pane.close": return "closes a terminal pane";
    case "pane.zoom": return "zooms a terminal pane";
    case "pane.go": return "moves to another terminal pane";
    case "pane.swap": return "swaps terminal panes";
    case "pane.rename": return "renames a terminal pane";
    case "pane.resize": return "resizes a terminal pane";
    default:
      if (name.startsWith("terminal.")) return "acts on a terminal";
      if (name.startsWith("pane.")) return "acts on a terminal pane";
      if (name.startsWith("tab.")) return "acts on a Herdr tab";
      return name ? `is Herdr's ${name}` : "is one of Herdr's keys";
  }
}

// The one-line notice the first time a chord is held back.
export function heldNotice(chord, herdrAction) {
  const what = herdrAction ? describeAction(herdrAction) : "is one of Herdr's tab and pane keys";
  return `${glyphs(chord)} ${what}, so it's off while the browser has the keyboard`;
}

// ------------------------------------------------------------ keys to the page

// CDP's modifier bits: Alt 1, Ctrl 2, Meta 4, Shift 8.
export function modBits(m) {
  return (m?.alt ? 1 : 0) | (m?.control ? 2 : 0) | (m?.platform ? 4 : 0) | (m?.shift ? 8 : 0);
}

// A key press as the protocol's input event.
export function keyEvent(e) {
  const ch = typeof e?.key_char === "string" && e.key_char !== "" ? e.key_char : null;
  return { k: "key", key: String(e?.key ?? ""), char: ch, mods: modBits(e?.modifiers), held: Boolean(e?.is_held) };
}

// What a key press on the page means to the panel itself (null: it goes to the page as it is).
export function pageAction(e) {
  const chord = canonical(e?.keystroke ?? "") ?? "";
  if (chord === "cmd-c") return { kind: "copy" };
  if (chord === "cmd-x") return { kind: "cut" };
  if (chord === "cmd-v") return { kind: "paste" };
  if (BROWSER_KEYS.has(chord)) return { kind: "browser", name: BROWSER_KEYS.get(chord) };
  return null;
}

// US layout: the character a shifted key types.
const SHIFTED = { "1": "!", "2": "@", "3": "#", "4": "$", "5": "%", "6": "^", "7": "&", "8": "*", "9": "(", "0": ")", "-": "_", "=": "+", "[": "{", "]": "}", "\\": "|", ";": ":", "'": "\"", ",": "<", ".": ">", "/": "?", "`": "~" };

// A GPUI-like key event for a chord ("cmd-a", "shift-a", "enter", "é"): the test command key:<…>
// and the page's chords taken back from Herdr's keymap go through the same path as typing.
export function keyFromChord(text) {
  const p = parseChord(text) ?? (String(text ?? "").length ? { mods: new Set(), key: String(text) } : null);
  if (!p) return null;
  const m = p.mods;
  const modifiers = { shift: m.has("shift"), control: m.has("ctrl"), alt: m.has("alt"), platform: m.has("cmd"), function: m.has("fn") };
  let key_char;
  if (!modifiers.platform && !modifiers.control) {
    if (p.key === "space") key_char = " ";
    else if ([...p.key].length === 1) key_char = modifiers.shift ? (SHIFTED[p.key] ?? p.key.toUpperCase()) : p.key;
  }
  const keystroke = [...ORDER.filter((x) => m.has(x)), p.key].join("-");
  return { key: p.key, keystroke, ...(key_char !== undefined ? { key_char } : {}), modifiers, is_held: false };
}

// Text as key presses, one per character (the test command text:<…>).
export function keysForText(text) {
  return [...String(text ?? "")].map((ch) => {
    if (ch === "\n") return keyFromChord("enter");
    if (ch === "\t") return keyFromChord("tab");
    if (ch === " ") return keyFromChord("space");
    const lower = ch.toLowerCase();
    const shifted = Object.entries(SHIFTED).find(([, v]) => v === ch)?.[0];
    if (shifted) return { ...keyFromChord(`shift-${shifted}`), key_char: ch };
    if (ch !== lower && [...lower].length === 1) return { ...keyFromChord(`shift-${lower}`), key_char: ch };
    return { key: lower, keystroke: lower, key_char: ch, modifiers: { shift: false, control: false, alt: false, platform: false, function: false }, is_held: false };
  });
}

// ------------------------------------------------------------ the select list's keys

// The list's rows: a group's header before its first option, then the options.
export function selectRows(options) {
  const rows = [];
  let group = null;
  (options ?? []).forEach((o, index) => {
    const g = typeof o?.group === "string" && o.group ? o.group : null;
    if (g !== null && g !== group) rows.push({ kind: "group", label: g });
    group = g;
    rows.push({ kind: "option", index, label: String(o?.label ?? ""), disabled: Boolean(o?.disabled) });
  });
  return rows;
}

const usable = (options, i) => i >= 0 && i < options.length && !options[i]?.disabled;

// The option ↑ ↓ Home End lead to from `at`, skipping disabled ones (it stays when none is left).
export function stepOption(options, at, key) {
  const n = options?.length ?? 0;
  if (!n) return at;
  if (key === "home") { for (let i = 0; i < n; i++) if (usable(options, i)) return i; return at; }
  if (key === "end") { for (let i = n - 1; i >= 0; i--) if (usable(options, i)) return i; return at; }
  const dir = key === "up" ? -1 : key === "down" ? 1 : 0;
  if (!dir) return at;
  for (let i = at + dir; i >= 0 && i < n; i += dir) if (usable(options, i)) return i;
  return at;
}

// Typing jumps: the next usable option whose label starts with what was typed (one letter
// typed again cycles through the options starting with it), else `at`.
export function jumpOption(options, at, typed) {
  const n = options?.length ?? 0, t = String(typed ?? "").toLowerCase();
  if (!n || !t) return at;
  const same = [...t].every((c) => c === t[0]);
  const want = same ? t[0] : t;
  for (let k = same ? 1 : 0; k <= n; k++) {
    const i = (Math.max(0, at) + k) % n;
    if (usable(options, i) && String(options[i]?.label ?? "").trim().toLowerCase().startsWith(want)) return i;
  }
  return at;
}
