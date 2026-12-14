// dev-tools-browser helper: the panel's mouse, wheel and keys as Chrome DevTools input
// events, and the queue that sends them in order without ever waiting on a reply before the
// next press, release or key (a release that opens an alert() gets no reply until the alert is
// answered, and one stalled mouseMoved would hold up everything behind it).
//
// Pure: no sockets, no timers of its own. The view passes in `send` (one CDP call -> Promise)
// and the hooks below; the tests pass fakes.
//
// Coordinates are CSS px of the page viewport. Modifier bits are CDP's: Alt 1, Ctrl 2, Meta 4
// (⌘), Shift 8.
"use strict";

const ALT = 1, CTRL = 2, META = 4, SHIFT = 8;
const BUTTON_BITS = { left: 1, right: 2, middle: 4, back: 8, forward: 16 };
const MASK_BUTTON = [[1, "left"], [2, "right"], [4, "middle"]];

// Named keys that never type: GPUI's key name -> DOM key, code, Windows virtual key code.
const NAMED = {
  backspace: ["Backspace", "Backspace", 8],
  delete: ["Delete", "Delete", 46],
  tab: ["Tab", "Tab", 9],
  escape: ["Escape", "Escape", 27],
  left: ["ArrowLeft", "ArrowLeft", 37],
  up: ["ArrowUp", "ArrowUp", 38],
  right: ["ArrowRight", "ArrowRight", 39],
  down: ["ArrowDown", "ArrowDown", 40],
  home: ["Home", "Home", 36],
  end: ["End", "End", 35],
  pageup: ["PageUp", "PageUp", 33],
  pagedown: ["PageDown", "PageDown", 34],
  insert: ["Insert", "Insert", 45],
};
for (let i = 1; i <= 24; i++) NAMED[`f${i}`] = [`F${i}`, `F${i}`, 111 + i];

// US layout: the character (or the key printed on it) -> code and virtual key code.
const US = { " ": ["Space", 32] };
for (let i = 0; i < 26; i++) {
  const lower = String.fromCharCode(97 + i), upper = lower.toUpperCase();
  US[lower] = US[upper] = [`Key${upper}`, 65 + i];
}
for (let i = 0; i < 10; i++) {
  US[String(i)] = [`Digit${i}`, 48 + i];
  US[")!@#$%^&*("[i]] = [`Digit${i}`, 48 + i];
}
for (const [plain, shifted, code, vk] of [["-", "_", "Minus", 189], ["=", "+", "Equal", 187], ["[", "{", "BracketLeft", 219],
  ["]", "}", "BracketRight", 221], ["\\", "|", "Backslash", 220], [";", ":", "Semicolon", 186], ["'", "\"", "Quote", 222],
  [",", "<", "Comma", 188], [".", ">", "Period", 190], ["/", "?", "Slash", 191], ["`", "~", "Backquote", 192]]) {
  US[plain] = US[shifted] = [code, vk];
}

// ⌃ letters as macOS's standard key bindings edit text (Chrome in a window gets these from
// Cocoa; headless needs them spelled out). Sent with the key, so a page that handles the key
// itself (preventDefault) still wins.
const EMACS = {
  a: "moveToBeginningOfParagraph", e: "moveToEndOfParagraph", b: "moveBackward", f: "moveForward",
  n: "moveDown", p: "moveUp", d: "deleteForward", h: "deleteBackward", k: "deleteToEndOfParagraph",
  t: "transpose", y: "yank",
};

const isPrintable = (ch) => typeof ch === "string" && ch.length > 0 && !/[\u0000-\u001f\u007f]/.test(ch);
const num = (v, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const modsOf = (v) => num(v) & 15;

// The ⌘ chords that need Chrome's editing commands (with ⌘ and no text nothing happens
// otherwise). `editable`: a text field or editable element has the keyboard.
function metaCommands(name, mods, editable) {
  const shift = (mods & SHIFT) !== 0;
  if ((mods & (ALT | CTRL)) !== 0) return null; // ⌘⌥ / ⌘⌃ chords go bare
  const sel = (cmd) => (shift ? `${cmd}AndModifySelection` : cmd);
  switch (name) {
    case "a": return shift ? null : ["selectAll"];
    case "z": return shift ? ["redo"] : ["undo"];
    case "c": return shift ? null : ["copy"];
    case "x": return shift ? null : ["cut"];
    case "v": return shift ? null : ["paste"];
    case "left": return editable ? [sel("moveToBeginningOfLine")] : null;
    case "right": return editable ? [sel("moveToEndOfLine")] : null;
    case "up": return editable ? [sel("moveToBeginningOfDocument")] : (shift ? null : ["scrollToBeginningOfDocument"]);
    case "down": return editable ? [sel("moveToEndOfDocument")] : (shift ? null : ["scrollToEndOfDocument"]);
    case "backspace": return shift ? null : ["deleteToBeginningOfLine"];
    case "delete": return shift ? null : ["deleteToEndOfLine"];
    default: return null;
  }
}

// One key press from the panel ({key, char, mods, held}) -> what to do: a list of
// {method, params} CDP calls (a down/up pair, so a focus change never leaves a key stuck), or
// {nav: "back"|"forward"} (⌘← ⌘→ outside a text field, as Chrome on a Mac does).
function keyActions(ev, { editable = false } = {}) {
  const mods = modsOf(ev?.mods);
  const name = String(ev?.key ?? "").toLowerCase();
  const char = isPrintable(ev?.char) ? ev.char : null;
  const autoRepeat = Boolean(ev?.held);
  const meta = (mods & META) !== 0, ctrl = (mods & CTRL) !== 0, alt = (mods & ALT) !== 0;
  const pair = (type, key, code, vk, modifiers, extra = {}) => [
    { method: "Input.dispatchKeyEvent", params: { type, key, code, windowsVirtualKeyCode: vk, modifiers, autoRepeat, ...extra } },
    { method: "Input.dispatchKeyEvent", params: { type: "keyUp", key, code, windowsVirtualKeyCode: vk, modifiers } },
  ];
  const named = NAMED[name];
  const us = US[name] ?? (char ? US[char] : undefined);

  if (meta) {
    if (!editable && !(mods & (ALT | CTRL | SHIFT)) && (name === "left" || name === "right")) return [{ nav: name === "left" ? "back" : "forward" }];
    const commands = metaCommands(name, mods, editable);
    const extra = commands ? { commands } : {};
    if (named) return pair("rawKeyDown", named[0], named[1], named[2], mods, extra);
    if (name === "enter") return pair("rawKeyDown", "Enter", "Enter", 13, mods, extra);
    if (name === "space") return pair("rawKeyDown", " ", "Space", 32, mods, extra);
    if (!name) return [];
    const key = name.length === 1 ? ((mods & SHIFT) ? name.toUpperCase() : name) : (char ?? name);
    return pair("rawKeyDown", key, us ? us[0] : "", us ? us[1] : 0, mods, extra);
  }
  if (name === "enter") {
    if (ctrl) return pair("rawKeyDown", "Enter", "Enter", 13, mods);
    return pair("keyDown", "Enter", "Enter", 13, mods, { text: "\r", unmodifiedText: "\r" });
  }
  if (named) return pair("rawKeyDown", named[0], named[1], named[2], mods);
  if (ctrl) {
    if (!name) return [];
    const commands = !(mods & (ALT | SHIFT)) && EMACS[name] ? { commands: [EMACS[name]] } : {};
    const key = name.length === 1 ? name : (char ?? name);
    return pair("rawKeyDown", key, us ? us[0] : "", us ? us[1] : 0, mods, commands);
  }
  const text = char ?? (name === "space" ? " " : null);
  if (text !== null) {
    // ⌥ characters (™, é) go without the Alt bit, or Chrome takes them for shortcuts.
    const typed = alt ? mods & ~ALT : mods;
    const code = us ?? US[text];
    return pair("keyDown", text, code ? code[0] : "", code ? code[1] : 0, typed, { text, unmodifiedText: text });
  }
  // A dead key (⌥E) or a key with nothing to type: sent bare.
  if (name.length === 1) return pair("rawKeyDown", name, us ? us[0] : "", us ? us[1] : 0, mods);
  return [];
}

const buttonOfMask = (mask) => { for (const [bit, b] of MASK_BUTTON) if (mask & bit) return b; return "none"; };

// ------------------------------------------------------------ the queue

// Sends the panel's input in order. Rules:
// - press, release, key, insert: sent at once, never behind a reply;
// - at most one unanswered move and one unanswered wheel: newer moves replace the held one,
//   newer wheel deltas add to it;
// - before a press or release, a move to its point if the last move went elsewhere;
// - a plain left press first asks `detectSelect` (bounded by the view): a dropdown <select>
//   isn't pressed (the panel draws the list) and its release is swallowed;
// - back / forward buttons are history steps;
// - while `blocked(ev)` (a JS dialog or the select list is open) page input is dropped;
// - `ack(seq)` once every event of that input message, and every earlier one, is done:
//   answered, merged into a newer one, dropped, or released by releaseAll() (a dialog).
class InputQueue {
  constructor({ send, ack, nav = () => {}, detectSelect = null, onSelect = () => {}, blocked = () => false,
    editable = () => false, onEvent = () => {}, now = Date.now }) {
    Object.assign(this, { send, ackOut: ack, nav, detectSelect, onSelect, blocked, editable, onEvent, now });
    this.records = [];        // {seq, open} in arrival order
    this.items = [];          // waiting behind a select check: {rec, ev} | {op}
    this.gate = false;        // a select check is running
    this.gen = 0;             // bumped by releaseAll(): replies from before it change nothing
    this.inflight = new Map(); // call id -> {at: sent at (ms), counts: a click's or key's, not a move's}
    this.callId = 0;
    this.lastAcked = null;
    this.resetPointer();
  }

  // A new page session: Chrome knows of no pressed buttons or pointer position there.
  resetPointer() {
    this.mask = 0;            // buttons Chrome has been told are down
    this.pressClicks = {};    // button -> its press's click count
    this.swallow = {};        // button -> true: its release isn't sent
    this.lastMove = null;     // {x, y} of the last move sent
    this.move = { busy: false, held: null };   // held: {rec, ev}
    this.wheel = { busy: false, held: null };
  }

  // One `input` message.
  push(seq, events) {
    const rec = { seq: Number.isInteger(seq) ? seq : null, open: 0 };
    this.records.push(rec);
    for (const ev of Array.isArray(events) ? events : []) {
      if (!ev || typeof ev !== "object") continue;
      rec.open++;
      this.items.push({ rec, ev });
    }
    this.drain();
    this.flushAcks();
  }

  // Something that has to keep its place among the input (insert, copy, cut). An op that
  // returns a promise holds the input after it until the promise settles (cut reads the
  // selection before it cuts); the op bounds its own wait.
  op(fn) { this.items.push({ op: fn }); this.drain(); }

  // A dialog opened (or the select list took over): everything outstanding counts as done, and
  // the replies that come after it closes change nothing.
  releaseAll() {
    this.gen++;
    for (const rec of this.records) rec.open = 0;
    this.items = this.items.filter((it) => it.op);
    this.move = { busy: false, held: null };
    this.wheel = { busy: false, held: null };
    this.inflight.clear();
    this.flushAcks();
  }

  // Has a sent click or key gone unanswered for longer than ms? (A move or a wheel step a busy
  // page hasn't answered yet isn't a stall: nobody waits on it.)
  stalled(ms = 1000) {
    const t = this.now();
    for (const c of this.inflight.values()) if (c.counts && t - c.at > ms) return true;
    return false;
  }

  pending() { return this.inflight.size; }

  done(rec) {
    if (rec && rec.open > 0) rec.open--;
    this.flushAcks();
  }

  flushAcks() {
    let last = null;
    while (this.records.length && this.records[0].open === 0) {
      const rec = this.records.shift();
      if (rec.seq !== null) last = rec.seq;
    }
    if (last !== null && last !== this.lastAcked) { this.lastAcked = last; this.ackOut(last); }
  }

  // Sends one CDP call; `after` runs when it is answered or fails (not after a releaseAll()).
  call(method, params, after, { counts = true } = {}) {
    const id = ++this.callId, gen = this.gen;
    this.inflight.set(id, { at: this.now(), counts });
    let p;
    try { p = Promise.resolve(this.send(method, params)); } catch (e) { p = Promise.reject(e); }
    const finish = () => {
      this.inflight.delete(id);
      if (gen === this.gen) after?.();
    };
    p.then(finish, finish);
  }

  // Several calls for one event; the event is done when the last is answered.
  calls(list, rec) {
    if (!list.length) { this.done(rec); return; }
    let left = list.length;
    for (const { method, params } of list) this.call(method, params, () => { if (--left === 0) this.done(rec); });
  }

  drain() {
    while (!this.gate && this.items.length) {
      const it = this.items.shift();
      if (it.op) {
        let r;
        try { r = it.op(); } catch { /* the op reports its own trouble */ }
        if (r && typeof r.then === "function") {
          this.gate = true;
          Promise.resolve(r).catch(() => null).then(() => { this.gate = false; this.drain(); this.flushAcks(); });
        }
        continue;
      }
      this.handle(it.rec, it.ev);
    }
  }

  handle(rec, ev) {
    // The release of a press that never reached the page (a select's, a back button's).
    if (ev.k === "up" && this.swallow[ev.button]) { delete this.swallow[ev.button]; this.done(rec); return; }
    if (this.blocked(ev)) {
      // Dropped while a dialog or the select list is open. A release still clears its button
      // here, so the next press doesn't carry it.
      if (ev.k === "up" && BUTTON_BITS[ev.button] <= 4) this.mask &= ~BUTTON_BITS[ev.button];
      this.done(rec);
      return;
    }
    this.onEvent(ev);
    const x = num(ev.x), y = num(ev.y), mods = modsOf(ev.mods);
    switch (ev.k) {
      case "move": return this.sendMove(rec, ev);
      case "wheel": return this.sendWheel(rec, ev);
      case "key": {
        const actions = keyActions(ev, { editable: this.editable() });
        for (const a of actions) if (a.nav) this.nav(a.nav);
        return this.calls(actions.filter((a) => a.method), rec);
      }
      case "down": {
        const button = ev.button;
        if (button === "back" || button === "forward") { this.swallow[button] = true; this.nav(button); this.done(rec); return; }
        if (!BUTTON_BITS[button]) { this.done(rec); return; }
        this.dropHeldMove();
        this.moveTo(x, y, mods);
        const clicks = Math.max(1, Math.round(num(ev.clicks, 1)));
        const press = () => {
          this.mask |= BUTTON_BITS[button];
          this.pressClicks[button] = clicks;
          this.calls([{ method: "Input.dispatchMouseEvent", params: { type: "mousePressed", x, y, button, buttons: this.mask, clickCount: clicks, modifiers: mods } }], rec);
        };
        if (button === "left" && this.detectSelect && !(mods & (META | CTRL))) {
          this.gate = true;
          const gen = this.gen;
          Promise.resolve().then(() => this.detectSelect(x, y)).catch(() => null).then((info) => {
            this.gate = false;
            if (gen !== this.gen) { /* a dialog came first: the press is dropped */ }
            else if (info) { this.swallow.left = true; this.done(rec); this.onSelect(info); }
            else press();
            this.drain();
            this.flushAcks();
          });
          return;
        }
        return press();
      }
      case "up": {
        const button = ev.button;
        if (this.swallow[button]) { delete this.swallow[button]; this.done(rec); return; }
        if (!BUTTON_BITS[button] || button === "back" || button === "forward") { this.done(rec); return; }
        this.dropHeldMove();
        this.moveTo(x, y, mods);
        this.mask &= ~BUTTON_BITS[button];
        const clicks = Math.max(1, Math.round(num(ev.clicks, this.pressClicks[button] ?? 1)));
        return this.calls([{ method: "Input.dispatchMouseEvent", params: { type: "mouseReleased", x, y, button, buttons: this.mask, clickCount: clicks, modifiers: mods } }], rec);
      }
      default:
        this.done(rec); // unknown kinds are ignored
    }
  }

  moveParams(x, y, buttons, mods) {
    return { type: "mouseMoved", x, y, button: buttonOfMask(buttons), buttons, modifiers: mods };
  }

  // A move to (x, y) right before a press or release, if the last move went elsewhere. Not
  // counted against the one-move rule: it has to go now, in order.
  moveTo(x, y, mods) {
    if (this.lastMove && this.lastMove.x === x && this.lastMove.y === y) return;
    this.lastMove = { x, y };
    this.call("Input.dispatchMouseEvent", this.moveParams(x, y, this.mask & 7, mods));
  }

  dropHeldMove() {
    if (this.move.held) { const old = this.move.held; this.move.held = null; this.done(old.rec); }
  }

  sendMove(rec, ev) {
    if (this.move.busy) {
      if (this.move.held) this.done(this.move.held.rec); // replaced by this one
      this.move.held = { rec, ev };
      return;
    }
    const x = num(ev.x), y = num(ev.y), mods = modsOf(ev.mods);
    const buttons = (typeof ev.buttons === "number" ? ev.buttons : this.mask) & this.mask & 7;
    const slot = this.move;
    slot.busy = true;
    this.lastMove = { x, y };
    this.call("Input.dispatchMouseEvent", this.moveParams(x, y, buttons, mods), () => {
      slot.busy = false;
      this.done(rec);
      const next = slot.held;
      if (next && slot === this.move) { slot.held = null; this.sendMove(next.rec, next.ev); }
    }, { counts: false });
  }

  sendWheel(rec, ev) {
    if (this.wheel.busy) {
      const held = this.wheel.held;
      if (held) {
        this.done(held.rec); // folded into the newer one
        this.wheel.held = { rec, ev: { ...ev, dx: num(held.ev.dx) + num(ev.dx), dy: num(held.ev.dy) + num(ev.dy) } };
      } else this.wheel.held = { rec, ev };
      return;
    }
    const slot = this.wheel;
    slot.busy = true;
    const params = { type: "mouseWheel", x: num(ev.x), y: num(ev.y), deltaX: num(ev.dx), deltaY: num(ev.dy), modifiers: modsOf(ev.mods) };
    this.call("Input.dispatchMouseEvent", params, () => {
      slot.busy = false;
      this.done(rec);
      const next = slot.held;
      if (next && slot === this.wheel) { slot.held = null; this.sendWheel(next.rec, next.ev); }
    }, { counts: false });
  }
}

module.exports = { keyActions, InputQueue, ALT, CTRL, META, SHIFT, BUTTON_BITS, NAMED, US };
