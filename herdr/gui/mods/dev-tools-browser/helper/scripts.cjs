// dev-tools-browser helper: the small scripts the helper runs in the page, always in its own
// isolated world ("herdr"), so the page's scripts never see them or the binding they report
// through. Data goes in only as Runtime.callFunctionOn arguments.
"use strict";

const WORLD = "herdr";
const BINDING = "__herdr";

// Installed in every frame's isolated world (Page.addScriptToEvaluateOnNewDocument): reports the
// mouse cursor the page shows under the pointer (only when it changes), whether a text field
// has the keyboard, and the top frame's title. Messages: {t:"cursor", v}, {t:"editable", v},
// {t:"title", v}.
const PAGE_SCRIPT = `(() => {
  if (globalThis.__herdrInstalled) return;
  globalThis.__herdrInstalled = true;
  const send = (o) => { try { ${BINDING}(JSON.stringify(o)); } catch (e) { /* binding not here yet */ } };
  const TEXTLESS = new Set(["button", "submit", "reset", "checkbox", "radio", "file", "image", "color", "range", "hidden"]);
  const typable = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (el.isContentEditable) return true;
    if (el.tagName === "TEXTAREA") return !el.disabled;
    if (el.tagName === "INPUT") return !TEXTLESS.has(String(el.type || "text").toLowerCase()) && !el.disabled;
    return false;
  };
  const overText = (x, y) => {
    const r = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
    const n = r && r.startContainer;
    if (!n || n.nodeType !== 3 || !n.data.trim()) return false;
    const p = n.parentElement;
    if (p && getComputedStyle(p).userSelect === "none") return false;
    const range = document.createRange();
    const at = r.startOffset;
    range.setStart(n, Math.max(0, at - 1));
    range.setEnd(n, Math.min(n.data.length, at + 1));
    for (const b of range.getClientRects()) if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) return true;
    return false;
  };
  const cursorAt = (el, x, y) => {
    if (!el || el.nodeType !== 1) return "default";
    let c = getComputedStyle(el).cursor || "auto";
    if (c.includes("url(")) { const parts = c.split(","); c = parts[parts.length - 1].trim(); }
    if (c !== "auto") return c;
    if (typable(el)) return "text";
    if (el.closest("a[href], area[href]")) return "pointer";
    return overText(x, y) ? "text" : "default";
  };
  let lastCursor = null;
  addEventListener("mousemove", (e) => {
    let c = "default";
    try { c = cursorAt(e.target, e.clientX, e.clientY); } catch (err) { /* a detached node */ }
    if (c !== lastCursor) { lastCursor = c; send({ t: "cursor", v: c }); }
  }, { capture: true, passive: true });
  const active = () => {
    let a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  };
  let lastEditable = null;
  const focusCheck = () => {
    const a = active();
    if (a && (a.tagName === "IFRAME" || a.tagName === "FRAME")) return; // that frame reports
    const v = typable(a);
    if (v !== lastEditable) { lastEditable = v; send({ t: "editable", v }); }
  };
  addEventListener("focusin", focusCheck, true);
  addEventListener("focusout", () => setTimeout(focusCheck, 0), true);
  if (document.readyState !== "loading") focusCheck(); else addEventListener("DOMContentLoaded", focusCheck, { once: true });
  // The top frame's title (Chrome sends no event when it changes): {t:"title", v}.
  let lastTitle = null;
  const top = window.top === window;
  const titleCheck = () => {
    const t = String(document.title || "");
    if (t !== lastTitle) { lastTitle = t; send({ t: "title", v: t }); }
  };
  const watchTitle = () => {
    titleCheck();
    const root = document.head || document.documentElement;
    if (root && typeof MutationObserver === "function") new MutationObserver(titleCheck).observe(root, { subtree: true, childList: true, characterData: true });
  };
  if (top) { if (document.readyState !== "loading") watchTitle(); else addEventListener("DOMContentLoaded", watchTitle, { once: true }); }
  // A new helper session hears nothing until something changes: this says it all again.
  globalThis.__herdrRefresh = () => { lastCursor = null; lastEditable = null; focusCheck(); if (top) { lastTitle = null; titleCheck(); } };
})();`;

// Called on the node under a left press: the dropdown <select> it falls in (not multiple,
// size <= 1, enabled), focused as a click would, with its options and its box in the top
// frame's CSS px; null for anything else (and for a select in a cross-origin frame).
const SELECT_INFO = `function () {
  const n = this && this.nodeType === 1 ? this : (this && this.parentElement);
  const s = n && n.closest ? n.closest("select") : null;
  if (!s || s.multiple || s.size > 1 || s.disabled) return null;
  const r = s.getBoundingClientRect();
  let x = r.left, y = r.top;
  try {
    for (let w = window; w.frameElement; w = w.parent) {
      const f = w.frameElement, b = f.getBoundingClientRect();
      x += b.left + f.clientLeft; y += b.top + f.clientTop;
    }
  } catch (e) { return null; }
  const options = Array.from(s.options).map((o) => {
    const g = o.parentElement && o.parentElement.tagName === "OPTGROUP" ? o.parentElement : null;
    return { label: String(o.label || o.text || "").trim(), disabled: Boolean(o.disabled || (g && g.disabled)), group: g ? String(g.label || "") : null };
  });
  try { s.focus({ preventScroll: true }); } catch (e) { /* not focusable */ }
  globalThis.__herdrSelect = s;
  return { options, selected: s.selectedIndex, rect: { x, y, w: r.width, h: r.height } };
}`;

// The panel's choice for the select found above: selectedIndex, then bubbling input and change
// (as Chrome's own list does; isTrusted is false). Choosing the current option changes nothing.
const SELECT_CHOOSE = `function (i) {
  const s = globalThis.__herdrSelect;
  globalThis.__herdrSelect = null;
  if (!s || !s.isConnected || typeof i !== "number" || i < 0 || i >= s.options.length || s.options[i].disabled) return false;
  if (s.selectedIndex === i) return true;
  s.selectedIndex = i;
  s.dispatchEvent(new Event("input", { bubbles: true }));
  s.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}`;

// The selected text, also inside a text field (and same-origin frames), capped.
const SELECTION_TEXT = `function () {
  const pick = (doc) => {
    let a = doc.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    if (a && (a.tagName === "IFRAME" || a.tagName === "FRAME")) {
      try { if (a.contentDocument) return pick(a.contentDocument); } catch (e) { /* cross-origin */ }
    }
    if (a && (a.tagName === "TEXTAREA" || a.tagName === "INPUT") && typeof a.selectionStart === "number" && a.selectionEnd > a.selectionStart) {
      if (a.type === "password") return "";
      return a.value.slice(a.selectionStart, a.selectionEnd);
    }
    const sel = doc.getSelection ? doc.getSelection() : null;
    return sel ? sel.toString() : "";
  };
  return pick(document).slice(0, 1048576);
}`;

// Run in a frame's isolated world after a (re)attach: installs the page script if this world
// doesn't have it yet (a frame made before the session), then reports afresh.
const REFRESH = `function () {
  if (!globalThis.__herdrInstalled) { ${PAGE_SCRIPT} }
  if (typeof globalThis.__herdrRefresh === "function") globalThis.__herdrRefresh();
}`;

module.exports = { WORLD, BINDING, PAGE_SCRIPT, SELECT_INFO, SELECT_CHOOSE, SELECTION_TEXT, REFRESH };
