// Tests of the browser panel's view (main.js) with Herdr's modules faked: the globe's intent
// starts the browser through browserc and connects to a fake helper, frames are drawn and held,
// the pointer, wheel and keys become input events, dialogs, the select list and chips answer,
// hiding trims to a still, and the scratch test commands work. Herdr's own `herdr-app check`
// covers what each state draws; this covers what the handlers and tasks do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// ------------------------------------------------------------ fake Herdr

const DATA = Symbol("element");

// An element: every builder call is recorded; children, ids and handlers are kept to look up.
function el(kind, arg) {
  const data = { kind, arg, id: null, kids: [], on: {}, focus: null };
  const p = new Proxy({}, {
    get(_t, prop) {
      if (prop === DATA) return data;
      if (prop === "then" || typeof prop === "symbol") return undefined;
      return (...args) => {
        switch (prop) {
          case "id": data.id = args[0]; break;
          case "child": if (args[0] !== null && args[0] !== undefined && args[0] !== false) data.kids.push(args[0]); break;
          case "children": for (const c of args[0] ?? []) if (c !== null && c !== undefined && c !== false) data.kids.push(c); break;
          case "when": return args[0] ? args[1](p) : p;
          case "map": return args[0](p);
          case "track_focus": data.focus = args[0]; break;
          case "on_mouse_down": case "on_mouse_up": case "on_window_mouse_up": (data.on[`${prop}:${args[0]}`] ??= []).push(args[1]); break;
          case "on_action": (data.on[`action:${args[0]}`] ??= []).push(args[1]); break;
          default: if (String(prop).startsWith("on_")) (data.on[prop] ??= []).push(args[0]);
        }
        return p;
      };
    },
  });
  return p;
}

function find(node, id) {
  const d = node?.[DATA];
  if (!d) return null;
  if (d.id === id) return node;
  for (const k of d.kids) { const f = find(k, id); if (f) return f; }
  return null;
}
function all(node, pred, out = []) {
  const d = node?.[DATA];
  if (!d) return out;
  if (pred(d)) out.push(d);
  for (const k of d.kids) all(k, pred, out);
  return out;
}
const handler = (node, key) => { const h = node?.[DATA]?.on[key]?.[0]; assert.ok(h, `no ${key} on ${node?.[DATA]?.id}`); return h; };

// One keyboard: focusing one thing blurs the other (an input's blur and focus events fire).
const focusMgr = { current: null, set(x, cx) { if (this.current === x) return; const prev = this.current; this.current = x; prev?.fire?.("blur", cx); x?.fire?.("focus", cx); } };

class FakeInput {
  constructor(opts = {}) { this.text = opts.value ?? ""; this.handlers = {}; }
  value() { return this.text; }
  set_value(v) { this.text = String(v); }
  on(ev, fn) { (this.handlers[ev] ??= []).push(fn); return true; }
  fire(ev, cx = H.cx) { for (const fn of this.handlers[ev] ?? []) fn({}, cx); }
  focus() { focusMgr.set(this, H.cx); }
  blur() { if (focusMgr.current === this) focusMgr.set(null, H.cx); }
  set_selected_range(r) { this.range = r; }
}

const THEME = new Proxy({}, { get: () => "#112233" });

const H = {
  zoom: 1, files: {}, runs: [], execs: [], shared: {}, keys: [], props: { home: "panel" }, clipboard: undefined, pick: null,
  win: { visible: true, active: true }, commandWaiters: [], cx: null, focused: { space: "s1", tab: "t1", pane: "p1", terminal: "T1" },
  spaces: [{ id: "s1", name: "shop", active: true, folder: "/w/shop", tabs: [{ id: "t1", active: true }] }],
  panes: [{ pane: "p1", terminal: "T1", tab: "t1", cwd: "/w/shop", focused: true }],
  layout: null,
  status: { name: "shop", key: "shop-aaaaaaaaaaaa", port: 9333, running: false, mode: null, exists: false, scale: 2 },
  exec: null,
};
const layoutWith = (shown) => ({ id: "root", children: [{ id: "main", hidden: true }, { id: "panel", hidden: !shown, size: {}, children: [{ id: "panel-body", active: "browser" }] }] });
H.layout = layoutWith(true);

// browserc and start.cjs.
H.exec = async (cmd, args) => {
  H.execs.push([cmd, ...args]);
  if (cmd === "/usr/bin/python3") {
    const sub = args[2];
    if (sub === "ensure") H.status = { ...H.status, running: true, mode: "panel", exists: true };
    if (sub === "mode") H.status = { ...H.status, running: true, mode: args[3] };
    return { code: 0, stdout: `${JSON.stringify(H.status)}\n`, stderr: "" };
  }
  if (cmd === "/usr/bin/env") {
    if (args.some((a) => a.endsWith("/MacOS/Code"))) return { code: 127, stdout: "", stderr: "env: No such file or directory" };
    if (args.includes("node")) return { code: 0, stdout: `${JSON.stringify({ port: 5555, token: "tok", pid: 42, build: "b1" })}\n`, stderr: "" };
  }
  return { code: 127, stdout: "", stderr: "not found" };
};

// The helper: auth first on each connection; `down` carries what it sends, `up` what it got.
const enc = new TextEncoder();
class FakeSocket {
  constructor(helper) { Object.assign(this, { helper, inbox: [], waiters: [], closed: false, buf: "", role: null }); }
  async write(data) {
    if (this.closed) throw new Error("closed");
    this.buf += data;
    for (let i; (i = this.buf.indexOf("\n")) >= 0;) { const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1); this.helper.line(this, JSON.parse(line)); }
  }
  read() {
    if (this.inbox.length) return Promise.resolve(this.inbox.shift());
    if (this.closed) return Promise.resolve(null);
    return new Promise((r) => this.waiters.push(r));
  }
  push(msg) { const b = enc.encode(`${JSON.stringify(msg)}\n`); const w = this.waiters.shift(); if (w) w(b); else this.inbox.push(b); }
  close() { this.closed = true; for (const w of this.waiters.splice(0)) w(null); }
}
const helper = {
  up: [], down: null, auths: [], connects: [],
  connect(host, port) { this.connects.push([host, port]); const s = new FakeSocket(this); return Promise.resolve(s); },
  line(sock, msg) {
    if (!sock.role) { this.auths.push(msg); sock.role = msg.role; if (msg.role === "down") this.down = sock; return; }
    this.up.push(msg);
    if (msg.t === "input" && !this.holdAcks) this.down?.push({ t: "ack", seq: msg.seq });
  },
  send(msg) { this.down.push(msg); },
  sent(t) { return this.up.filter((m) => m.t === t); },
  events(k) { return this.sent("input").flatMap((m) => m.events).filter((e) => e.k === k); },
};

const timers = new Set();
function makeCx() {
  const cx = {
    notified: 0, stopped: 0, bound: [], clipboard: [],
    notify() { cx.notified++; },
    spawn(body) { let r; try { r = body(cx); } catch (e) { H.errors.push(e); } Promise.resolve(r).catch((e) => H.errors.push(e)); return { cancel() {}, is_done: () => false }; },
    sleep(ms = 0) { return new Promise((r) => setTimeout(r, ms)); },
    timer: {
      every(ms, fn) { const t = setInterval(() => fn(cx), ms); timers.add(t); return { cancel() { clearInterval(t); } }; },
      after(ms, fn) { const t = setTimeout(() => fn(cx), ms); timers.add(t); return { cancel() { clearTimeout(t); } }; },
    },
    focus_handle() { const h = { focus() { focusMgr.set(h, cx); }, is_focused() { return focusMgr.current === h; } }; return h; },
    bind_keys(list) { cx.bound.push(...list); return list.length; },
    phase() { return "task"; },
    stop_propagation() { cx.stopped++; },
    write_to_clipboard(text) { cx.clipboard.push(text); },
    read_from_clipboard() { return H.clipboard; },
  };
  return cx;
}
H.errors = [];

globalThis.__browserMocks = {
  "gpui-kit": { View: class View {}, div: () => el("div"), svg: (p) => el("svg", p), image: (p) => el("image", p) },
  "gpui-base": {
    h_flex: () => el("h_flex"), v_flex: () => el("v_flex"),
    Input: { new: (state) => el("input", state) },
    InputState: { new: (opts) => new FakeInput(opts) },
    ScrollHandle: { new: () => ({ scrolled: [], scroll_to_item(i) { this.scrolled.push(i); } }) },
  },
  herdr: {
    spaces: () => H.spaces, panes: () => H.panes, exec: (c, a, o) => H.exec(c, a, o),
    readTextFile: async (p) => H.files[p] ?? null,
    writeTextFile: async (p, text, expected) => { if ((H.files[p] ?? null) !== expected) throw new Error("stale"); H.files[p] = text; return null; },
    theme: () => THEME, settings: () => ({ zoom: H.zoom }), window: () => H.win, layout: () => H.layout,
    run: (name, args) => { H.runs.push([name, args]); return null; }, checking: () => false,
    nextCommand: () => new Promise((r) => H.commandWaiters.push(r)),
    appHome: () => "/app", home: () => "/home/u", keys: () => H.keys, shared: (k) => H.shared[k], pickFiles: async () => H.pick, props: () => H.props,
    focused: () => H.focused,
  },
  net: { connect: (host, port) => helper.connect(host, port) },
  websocket: { WebSocket: { connect: async () => { throw new Error("no websocket in this test"); } } },
};
const MOCKED = Object.keys(globalThis.__browserMocks);
registerHooks({
  resolve(specifier, context, next) {
    if (MOCKED.includes(specifier) && String(context.parentURL ?? "").includes("/mods/dev-tools-browser/")) {
      const names = Object.keys(globalThis.__browserMocks[specifier]);
      const src = names.map((n) => `export const ${n} = globalThis.__browserMocks[${JSON.stringify(specifier)}].${n};`).join("\n");
      return { url: `data:text/javascript,${encodeURIComponent(src)}`, shortCircuit: true };
    }
    return next(specifier, context);
  },
});

const { default: Browser } = await import("../../mods/dev-tools-browser/main.js");

// ------------------------------------------------------------ helpers

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LEAVE_WAIT = 320; // past the 300 ms a terminal has to hold the keyboard before full width ends
async function until(fn, what, ms = 3000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(3);
  }
}
async function command(c) { await until(() => H.commandWaiters.length > 0, "the command loop"); H.commandWaiters.shift()(c); }
const mouse = (x, y, extra = {}) => ({ local_position: { x, y }, position: { x, y }, click_count: 1, modifiers: {}, ...extra });
const key = (keystroke, key_char, mods = {}) => ({ key: keystroke.split("-").pop(), keystroke, ...(key_char ? { key_char } : {}), modifiers: { shift: false, control: false, alt: false, platform: false, function: false, ...mods }, is_held: false });

H.files["/app/mods/dev-tools-browser/config.json"] = JSON.stringify({ browserc: "/x/browserc.py", settleMs: 40 });
H.files["/app/data/dev-tools-browser/test-commands"] = "";
H.keys = [{ section: "global", keys: "cmd-w", action: "tab.close" }, { section: "global", keys: "cmd-b", action: "sidebar.toggle" }, { section: "global", keys: "cmd-]", action: "agent.next" }];

const cx = makeCx();
H.cx = cx;
const view = new Browser();
let root = null;
const draw = () => { root = view.render(cx); return root; };

test.after(() => { view.close(); for (const t of timers) { clearInterval(t); clearTimeout(t); } });

// ------------------------------------------------------------ the flow, in order

test("main: binds the held-back and browser chords in its key context, once", async () => {
  view.init(H.props, cx);
  const bound = cx.bound.map((b) => `${b.keystroke}|${b.context}`);
  assert.ok(bound.includes("cmd-w|DevToolsBrowser"), "⌘W held back");
  assert.ok(bound.includes("cmd-l|DevToolsBrowser"), "⌘L for the address");
  assert.ok(bound.includes("cmd-b|DevToolsBrowser"), "⌘B for the page");
  assert.ok(!bound.some((b) => b.startsWith("cmd-]|")), "⌘] stays Herdr's");
  await until(() => view.ready, "the config");
  assert.equal(view.browsercPath, "/x/browserc.py");
  assert.equal(view.settleMs, 40);
  assert.equal(view.testing, true);
});

test("main: the globe's intent starts the browser in panel mode and connects, auth first", async () => {
  // Shown at load without an intent: only the status was asked (it isn't running).
  await until(() => view.stage === "stopped", "the status");
  assert.deepEqual(H.execs.map((e) => e[3]), ["status"]);
  const first = H.execs.length;
  H.shared["dev-tools-browser.start"] = { space: "s1", cwd: "/w/shop", at: Date.now(), source: "globe" };
  draw();
  // The page area reports its size (window px) after the first draw.
  handler(find(root, "browser-page-area"), "on_size_change")({ width: 1200, height: 700 }, cx);
  await until(() => helper.sent("hello").length === 1, "hello");
  const subs = H.execs.slice(first).filter((e) => e[0] === "/usr/bin/python3").map((e) => e[3]);
  assert.deepEqual(subs, ["status", "ensure"]);
  assert.deepEqual(H.execs.find((e) => e[3] === "ensure").slice(4), ["--mode", "panel", "--cwd", "/w/shop"]);
  const start = H.execs.find((e) => e[0] === "/usr/bin/env" && e.includes("node"));
  assert.ok(start.includes("DEV_TOOLS_BROWSER_STATE=/app/data/dev-tools-browser") && start.includes("DEV_TOOLS_BROWSER_APP_HOME=/app"));
  assert.ok(start[start.length - 1].endsWith("/app/mods/dev-tools-browser/helper/start.cjs"));
  assert.deepEqual(helper.auths.map((a) => [a.t, a.token, a.role]), [["auth", "tok", "down"], ["auth", "tok", "up"]]);
  assert.equal(helper.auths[0].view, helper.auths[1].view);
  const hello = helper.sent("hello")[0];
  assert.equal(hello.view, helper.auths[0].view);
  assert.deepEqual([hello.key, hello.port, hello.name, hello.visible, hello.active], ["shop-aaaaaaaaaaaa", 9333, "shop", true, true]);
  assert.deepEqual(hello.size, { w: 1200, h: 700 });
  assert.equal(view.stage, "panel");
});

test("main: a live state and frames are drawn 1:1, held, and settle", async () => {
  helper.send({ t: "state", status: "live", url: "https://example.com/", title: "Example", loading: false, canBack: false, canForward: false, tab: { id: "T", title: "Example" }, dialog: null, chips: [], cursor: "pointer", editable: false, error: null, stalled: false });
  helper.send({ t: "frame", file: "data/dev-tools-browser/frames/shop-aaaaaaaaaaaa/r-1.jpeg", pxW: 2400, pxH: 1400, cssW: 1200, cssH: 700, still: false, seq: 1 });
  await until(() => view.live() && view.layers.stacks.length === 1, "live with a frame");
  draw();
  const images = all(root, (d) => d.kind === "image");
  assert.deepEqual(images.map((d) => d.arg), ["data/dev-tools-browser/frames/shop-aaaaaaaaaaaa/r-1.jpeg"]);
  assert.equal(find(root, "browser-page")[DATA].focus, view.pageHandle);
  // The globe's press gave the page the keyboard (Herdr was the active app).
  assert.equal(view.pageHandle.is_focused(), true);
  await until(() => helper.sent("holding").some((m) => m.files.includes("data/dev-tools-browser/frames/shop-aaaaaaaaaaaa/r-1.jpeg")), "holding");
  helper.send({ t: "frame", file: "data/dev-tools-browser/frames/shop-aaaaaaaaaaaa/r-2.jpeg", pxW: 2400, pxH: 1400, cssW: 1200, cssH: 700, still: true, seq: 2 });
  await until(() => view.layers.stacks[0].base?.seq === 2, "the settle timer promotes frame 2");
  assert.deepEqual(helper.sent("holding").at(-1).files, ["data/dev-tools-browser/frames/shop-aaaaaaaaaaaa/r-2.jpeg"]);
  assert.equal(view.address.value(), "https://example.com/");
});

test("main: the pointer, the wheel and keys become input events in page CSS px", async () => {
  draw();
  const page = find(root, "browser-page");
  const before = cx.stopped;
  handler(page, "on_mouse_down:left")(mouse(100, 50), cx);
  assert.ok(cx.stopped > before, "the press goes no further");
  handler(page, "on_window_mouse_move")({ ...mouse(150, 60), pressed_button: "left" }, cx);
  handler(page, "on_window_mouse_up:left")(mouse(5000, 60), cx);
  handler(page, "on_scroll_wheel")({ delta: { x: 0, y: 30 }, local_position: { x: 10, y: 10 }, modifiers: {} }, cx);
  handler(page, "on_key_down")(key("a", "a"), cx);
  handler(page, "on_key_down")(key("cmd-c", null, { platform: true }), cx);
  H.clipboard = "pasted";
  handler(page, "on_key_down")(key("cmd-v", null, { platform: true }), cx);
  await until(() => helper.sent("insert").length === 1 && helper.events("key").length === 1, "the keys");
  assert.deepEqual(helper.events("down")[0], { k: "down", x: 100, y: 50, button: "left", clicks: 1, mods: 0 });
  assert.deepEqual(helper.events("move").at(-1), { k: "move", x: 150, y: 60, buttons: 1, mods: 0 });
  assert.deepEqual(helper.events("up")[0], { k: "up", x: 1199, y: 60, button: "left", clicks: 1, mods: 0 }, "released past the edge: kept on it");
  assert.deepEqual(helper.events("wheel")[0], { k: "wheel", x: 10, y: 10, dx: 0, dy: -30, mods: 0 });
  assert.deepEqual(helper.events("key")[0], { k: "key", key: "a", char: "a", mods: 0, held: false });
  assert.equal(helper.sent("copy").length, 1);
  assert.equal(helper.sent("insert")[0].text, "pasted");
  await until(() => view.channel.oldestUnacked() === null, "acks");
  // The helper's copied text goes on the clipboard.
  helper.send({ t: "copied", text: "selected" });
  await until(() => cx.clipboard.includes("selected"), "the clipboard");
});

test("main: held-back chords say once what they would have done; ⌘L takes the address", async () => {
  draw();
  const held = Object.keys(find(root, "browser-root")[DATA].on).find((k) => k.startsWith("action:dev_tools_browser_held_cmd_w"));
  assert.ok(held, "an action for ⌘W");
  handler(find(root, "browser-root"), held)({ action: held.slice(7) }, cx);
  handler(find(root, "browser-root"), held)({ action: held.slice(7) }, cx);
  const notices = view.chips().filter((c) => c.text.startsWith("⌘W"));
  assert.equal(notices.length, 1);
  assert.match(notices[0].text, /closes a Herdr tab/);
  const address = Object.keys(find(root, "browser-root")[DATA].on).find((k) => k.startsWith("action:dev_tools_browser_browser_cmd_l"));
  handler(find(root, "browser-root"), address)({}, cx);
  assert.equal(view.editingAddress, true);
  // Typed + Enter: goes, and the keyboard is the page's again.
  view.address.set_value("3000");
  view.address.fire("submit", cx);
  await until(() => helper.sent("nav").length === 1, "nav");
  assert.deepEqual(helper.sent("nav")[0], { t: "nav", action: "go", url: "http://localhost:3000" });
  assert.equal(view.pageHandle.is_focused(), true);
  assert.equal(view.editingAddress, false);
  assert.equal(view.address.value(), "http://localhost:3000", "the typed address stays until the page says otherwise");
});

test("main: a dialog card answers; the select list chooses with keys; chips dismiss", async () => {
  helper.send({ t: "state", status: "live", url: "https://example.com/", title: "Example", loading: false, canBack: false, canForward: false, tab: { id: "T", title: "Example" }, dialog: { type: "prompt", message: "Name?", defaultPrompt: "x" }, chips: [{ id: "tab-T2", text: "The page opened a new tab", action: { t: "tab", action: "show", id: "T2" }, actionLabel: "Show it" }], cursor: "default", editable: false, error: null, stalled: false });
  await until(() => view.dialogShown(), "the dialog");
  assert.equal(view.prompt.value(), "x");
  assert.equal(focusMgr.current, view.prompt, "the prompt's field has the keyboard");
  draw();
  assert.equal(view.inputOpen(), false, "the page takes no input under a dialog");
  view.prompt.set_value("Ada");
  handler(find(root, "browser-dialog-ok"), "on_click")({}, cx);
  await until(() => helper.sent("dialog").length === 1, "the answer");
  assert.deepEqual(helper.sent("dialog")[0], { t: "dialog", accept: true, text: "Ada" });
  assert.equal(view.pageHandle.is_focused(), true);
  // The chip's action goes back as it came, and the chip goes (here and in the helper).
  draw();
  handler(find(root, "browser-chip-do-tab-T2"), "on_click")({}, cx);
  await until(() => helper.sent("dismiss").length === 1, "dismiss");
  assert.deepEqual(helper.sent("tab")[0], { t: "tab", action: "show", id: "T2" });
  assert.equal(view.chips().some((c) => c.id === "tab-T2"), false);
  helper.send({ t: "state", status: "live", url: "https://example.com/", title: "Example", loading: true, canBack: true, canForward: false, tab: { id: "T", title: "Example" }, dialog: null, chips: [], cursor: "default", editable: false, error: null, stalled: false });
  helper.send({ t: "selectOpen", options: [{ label: "Apple", disabled: false, group: null }, { label: "Banana", disabled: true, group: null }, { label: "Cherry", disabled: false, group: null }], selected: 0, rect: { x: 10, y: 20, w: 200, h: 24 } });
  await until(() => view.select, "the list");
  assert.equal(view.listHandle.is_focused(), true);
  draw();
  const list = find(root, "browser-select");
  handler(list, "on_key_down")(key("down"), cx);
  assert.equal(view.select.at, 2, "the disabled option is skipped");
  handler(list, "on_key_down")(key("enter"), cx);
  await until(() => helper.sent("select").length === 1, "the choice");
  assert.deepEqual(helper.sent("select")[0], { t: "select", index: 2 });
  assert.equal(view.select, null);
  // Loading: ✕ replaces ⟳.
  draw();
  assert.ok(find(root, "browser-stop") && !find(root, "browser-reload"));
});

test("main: Type text… inserts through Herdr's field; Esc closes it", async () => {
  draw();
  handler(find(root, "browser-type"), "on_click")({}, cx);
  assert.equal(view.typing, true);
  assert.equal(focusMgr.current, view.typeText);
  view.typeText.set_value("héllo");
  view.typeText.fire("submit", cx);
  await until(() => helper.sent("insert").some((m) => m.text === "héllo"), "insert");
  assert.equal(view.typing, false);
  handler(find(root, "browser-type"), "on_click")({}, cx);
  draw();
  handler(find(root, "browser-root"), "on_key_down")(key("escape"), cx);
  assert.equal(view.typing, false);
  assert.equal(view.pageHandle.is_focused(), true);
});

test("main: the file chooser asks Herdr's picker and answers", async () => {
  H.pick = ["/home/u/a.txt"];
  helper.send({ t: "chooser", multiple: false });
  await until(() => helper.sent("files").length === 1, "files");
  assert.deepEqual(helper.sent("files")[0], { t: "files", paths: ["/home/u/a.txt"] });
});

test("main: hidden, it tells the helper and keeps only the newest still", async () => {
  helper.send({ t: "frame", file: "data/dev-tools-browser/frames/shop-aaaaaaaaaaaa/r-3.jpeg", pxW: 2400, pxH: 1400, cssW: 1200, cssH: 700, still: false, seq: 3 });
  await until(() => view.layers.stacks[0].mid?.seq === 3, "frame 3");
  H.layout = layoutWith(false);
  view.tick(cx);
  await until(() => helper.sent("visible").some((m) => m.visible === false), "visible false");
  assert.deepEqual(helper.sent("holding").at(-1).files, ["data/dev-tools-browser/frames/shop-aaaaaaaaaaaa/r-2.jpeg"]);
  // Shown again: visible, and the status is asked again (only the status: no start).
  const execs = H.execs.length;
  H.layout = layoutWith(true);
  view.tick(cx);
  await until(() => helper.sent("visible").at(-1).visible === true, "visible again");
  await until(() => H.execs.length > execs, "a status");
  assert.deepEqual(H.execs.slice(execs).map((e) => e[3]), ["status"]);
});

test("main: test commands drive the page and write test-state.json without page text", async () => {
  const downs = helper.events("down").length;
  await command("click:10:20:2");
  await until(() => helper.events("down").length === downs + 2, "a double click");
  assert.deepEqual(helper.events("down").slice(-2).map((e) => e.clicks), [1, 2]);
  await command("key:cmd-w");
  await command("forceVisible:off");
  await until(() => view.forceVisible === false && helper.sent("visible").at(-1).visible === false, "forced hidden");
  await command("forceVisible:auto");
  await until(() => view.forceVisible === null, "auto");
  await command("state");
  await until(() => H.files["/app/data/dev-tools-browser/test-state.json"], "test-state.json");
  const st = JSON.parse(H.files["/app/data/dev-tools-browser/test-state.json"]);
  assert.equal(st.status, "live");
  assert.equal(st.stage, "panel");
  assert.equal(st.keyboard, "page");
  assert.deepEqual(st.viewport, { w: 1200, h: 700 });
  assert.equal(JSON.stringify(st).includes("example.com"), false, "no URLs");
  await command("url:example.org%2Fx");
  await until(() => helper.sent("nav").some((m) => m.url === "https://example.org/x"), "url");
});

const LIVE_STATE = { t: "state", status: "live", url: "https://example.com/", title: "Example", loading: false, canBack: false, canForward: false, tab: { id: "T", title: "Example" }, dialog: null, chips: [], cursor: "default", editable: false, error: null, stalled: false };

test("main: no word from the helper for 2 s: Herdr's connection card; Reconnect keeps the view", async () => {
  view.channel.lastHeard = Date.now() - 2500;
  assert.equal(view.watch(Date.now()), true);
  draw();
  assert.equal(view.stateCard().title, "Herdr lost its connection to the shop browser");
  assert.ok(find(root, "browser-card-reconnect") && find(root, "browser-card-move-out"));
  assert.equal(view.inputOpen(), false);
  const hellos = helper.sent("hello").length, before = helper.sent("hello").at(-1).view;
  handler(find(root, "browser-card-reconnect"), "on_click")({}, cx);
  await until(() => helper.sent("hello").length === hellos + 1, "a new hello");
  assert.equal(helper.sent("hello").at(-1).view, before, "the same view: a helper that kept it keeps its session and last frame");
  assert.equal(H.errors.length, 0, H.errors.map(String).join("\n"));
});

test("main: a busy page gets a pill and still takes input; a click unanswered 5 s more: the page's card, Reload first", async () => {
  helper.send(LIVE_STATE);
  await until(() => view.live() && view.channel.oldestUnacked() === null, "live");
  draw();
  helper.holdAcks = true;
  handler(find(root, "browser-page"), "on_mouse_move")(mouse(100, 50), cx);
  await until(() => view.channel.oldestUnacked() !== null, "a move unanswered");
  for (const k of view.channel.unacked.keys()) view.channel.unacked.set(k, Date.now() - 1600);
  view.watch(Date.now());
  assert.equal(view.stateCard()?.quiet, "The page is busy…", "a moment's wait: a line, not a card");
  assert.equal(view.stateCard()?.pill, true);
  assert.equal(view.inputOpen(), true, "input still goes, in order");
  draw();
  assert.equal(find(root, "browser-card-reconnect"), null);
  // The helper: a click unanswered for 1 s.
  helper.send({ ...LIVE_STATE, stalled: true });
  await until(() => view.state?.stalled === true, "stalled");
  view.watch(Date.now());
  assert.equal(view.stateCard()?.pill, true, "still only busy");
  view.stalledSince = Date.now() - 5001;
  view.watch(Date.now());
  const card = view.stateCard();
  assert.equal(card.title, "This page isn't responding");
  assert.deepEqual(card.buttons.map((b) => [b.id, b.kind ?? "secondary"]), [["reload", "primary"], ["move-out", "secondary"]], "no Reconnect for the page");
  assert.equal(view.inputOpen(), false);
  draw();
  handler(find(root, "browser-card-reload"), "on_click")({}, cx);
  await until(() => helper.sent("nav").at(-1)?.action === "reload", "reload");
  helper.holdAcks = false;
  helper.send(LIVE_STATE);
  await until(() => view.state?.stalled === false, "answering");
  view.channel.unacked.clear();
  view.watch(Date.now());
  assert.equal(view.stateCard(), null);
  assert.equal(H.errors.length, 0, H.errors.map(String).join("\n"));
});

test("main: it tells the helper it still runs, at most once a second; a channel an older load left is closed", async () => {
  const n = helper.sent("alive").length;
  view.aliveAt = 0;
  view.tick(cx);
  view.tick(cx);
  await until(() => helper.sent("alive").length === n + 1, "alive");
  await sleep(20);
  assert.equal(helper.sent("alive").length, n + 1, "once");
  const live = globalThis[Symbol.for("dev-tools-browser.channels.v1")];
  const old = { load: 1, closed: false, close() { this.closed = true; } };
  live.add(old);
  view.sweepStale();
  assert.equal(old.closed, true, "a reloaded copy's channel is closed");
  assert.equal(live.has(old), false);
  assert.equal(live.has(view.channel), true, "this copy's stays");
});

test("main: a dialog while the keyboard is in a terminal leaves it there; the panel shown again gives it to the card", async () => {
  helper.send(LIVE_STATE);
  await until(() => view.live(), "live");
  focusMgr.set(null, cx); // a terminal beside it has the keyboard
  helper.send({ ...LIVE_STATE, dialog: { type: "alert", message: "Saved" } });
  await until(() => view.dialogShown(), "the dialog");
  await sleep(10);
  assert.equal(focusMgr.current, null, "the terminal keeps the keyboard");
  H.layout = layoutWith(false);
  view.tick(cx);
  H.layout = layoutWith(true);
  view.tick(cx);
  await until(() => view.cardHandle.is_focused(), "the card takes it once the panel shows");
  draw();
  handler(find(root, "browser-dialog-ok"), "on_click")({}, cx);
  assert.equal(view.pageHandle.is_focused(), true, "answered from the browser: the page has it");
  helper.send(LIVE_STATE);
  await until(() => !view.state?.dialog, "no dialog");
});

test("main: full width, a terminal taking the keyboard from the page brings the terminals back; a popup doesn't; the menu's open focuses the page", async () => {
  view.focusPage();
  H.focused = { ...H.focused, terminal: "T1" };
  view.kb.since = null;
  view.tick(cx);
  assert.equal(view.kb.inside, true);
  const runs = H.runs.length;
  focusMgr.set(null, cx); // a menu or popup over it: focused() still names T1
  view.tick(cx);
  await sleep(LEAVE_WAIT);
  view.tick(cx);
  assert.equal(H.runs.slice(runs).some((r) => r[0] === "layout.show"), false, "a popup changes nothing");
  H.focused = { ...H.focused, terminal: "T2" }; // ⌘[ to another agent, or a click on one
  view.tick(cx);
  await sleep(LEAVE_WAIT);
  view.tick(cx);
  assert.deepEqual(H.runs.slice(runs).filter((r) => r[0].startsWith("layout.")).map((r) => [r[0], r[1].id]), [["layout.show", "main"], ["layout.resize", "panel"]]);
  H.focused = { ...H.focused, terminal: "T1" };
  // The globe menu's Open browser: the page takes the keyboard too.
  focusMgr.set(null, cx);
  H.shared["dev-tools-browser.start"] = { space: "s1", cwd: "/w/shop", at: Date.now(), source: "menu" };
  draw();
  await until(() => view.pageHandle.is_focused(), "the page has the keyboard");
  // A space that had it open full width (no intent): the page takes it once it shows.
  focusMgr.set(null, cx);
  H.layout = layoutWith(false);
  view.tick(cx);
  H.layout = layoutWith(true);
  view.tick(cx);
  await until(() => view.pageHandle.is_focused(), "the page has the keyboard after a restore");
  await until(() => view.live(), "live");
});

test("main: chips take every press and the wheel; leaving the page tells it; too much to paste or copy says so", async () => {
  helper.holdAcks = false;
  helper.send({ ...LIVE_STATE, chips: [{ id: "tab-T3", text: "A new tab opened", action: { t: "tab", action: "show", id: "T3" }, actionLabel: "Show it" }] });
  await until(() => view.chips().some((c) => c.id === "tab-T3"), "the chip");
  draw();
  const chip = find(root, "browser-chip-tab-T3")[DATA].on;
  assert.ok(chip["on_mouse_down:left"] && chip["on_mouse_down:right"] && chip["on_mouse_down:middle"] && chip.on_scroll_wheel, "no press reaches the page under it");
  const page = find(root, "browser-page");
  handler(page, "on_mouse_move")(mouse(100, 50), cx);
  handler(page, "on_window_mouse_move")({ ...mouse(100, -20), pressed_button: null }, cx);
  handler(page, "on_window_mouse_move")({ ...mouse(100, -30), pressed_button: null }, cx);
  await until(() => helper.events("move").some((e) => e.x === -1 && e.y === -1), "the leave");
  assert.equal(helper.events("move").filter((e) => e.x === -1).length, 1, "once");
  const inserts = helper.sent("insert").length;
  H.clipboard = "x".repeat(1000001);
  handler(page, "on_key_down")(key("cmd-v", null, { platform: true }), cx);
  await sleep(10);
  assert.equal(helper.sent("insert").length, inserts, "nothing sent that the helper would refuse");
  assert.ok(view.chips().some((c) => /Too much to paste/.test(c.text)));
  helper.send({ t: "copied", tooLarge: true, bytes: 5 * 1048576 });
  await until(() => view.chips().some((c) => /Too much to copy/.test(c.text)), "the copy chip");
  H.clipboard = "ok";
});

test("main: Type text… says when no field in the page has the keyboard", async () => {
  helper.send({ ...LIVE_STATE, editable: false });
  await until(() => view.state?.editable === false && view.live(), "live");
  view.openTyping(cx);
  draw();
  const hint = (r) => all(r, (d) => d.kids.some((k) => typeof k === "string" && k.startsWith("No field in the page has the keyboard"))).length;
  assert.equal(hint(root), 1);
  helper.send({ ...LIVE_STATE, editable: true });
  await until(() => view.state?.editable === true, "editable");
  draw();
  assert.equal(hint(root), 0);
  view.closeTyping(cx);
});

test("main: a Chrome that goes while it shows (quit from a terminal) is looked for, not opened; a reconnected helper's first connecting is an open", async () => {
  const live = { t: "state", status: "live", url: "https://example.com/", title: "Example", loading: false, canBack: false, canForward: false, tab: { id: "T", title: "Example" }, dialog: null, chips: [], cursor: "default", editable: false, error: null, stalled: false };
  helper.send(live);
  await until(() => view.state?.status === "live", "live");
  assert.equal(view.stateCard(), null);
  helper.send({ ...live, status: "connecting" });
  await until(() => view.state?.status === "connecting", "connecting");
  assert.equal(view.stateCard().quiet, "Looking for the shop browser…");
  helper.send({ ...live, status: "quit" });
  await until(() => view.state?.status === "quit", "quit");
  assert.equal(view.stateCard().title, "The shop browser quit");
  // The helper's connection opens again (a restarted helper): it attaches, so connecting is an open.
  helper.send(live);
  await until(() => view.state?.status === "live", "live again");
  view.onChannelChange(view.channel);
  helper.send({ ...live, status: "connecting" });
  await until(() => view.state?.status === "connecting", "connecting after the reconnect");
  assert.equal(view.stateCard().quiet, "Opening the shop browser…");
  helper.send(live);
  await until(() => view.state?.status === "live", "live once more");
  assert.equal(H.errors.length, 0, H.errors.map(String).join("\n"));
});

test("main: after a quit card, Open browser starts it and says hello again on the same port, so the helper attaches", async () => {
  const live = { t: "state", status: "live", url: "https://example.com/", title: "Example", loading: false, canBack: false, canForward: false, tab: { id: "T", title: "Example" }, dialog: null, chips: [], cursor: "default", editable: false, error: null, stalled: false };
  H.status = { ...H.status, running: false, mode: null };
  helper.send({ ...live, status: "quit" });
  await until(() => view.state?.status === "quit", "the quit card");
  draw();
  const execs = H.execs.length, hellos = helper.sent("hello").length, channel = view.channel;
  handler(find(root, "browser-card-open"), "on_click")({}, cx);
  await until(() => helper.sent("hello").length === hellos + 1, "a hello again");
  assert.deepEqual(H.execs.slice(execs).map((e) => e[3]), ["status", "ensure"]);
  assert.equal(view.channel, channel, "the same connection");
  assert.equal(helper.sent("hello").at(-1).port, H.status.port);
  helper.send(live);
  await until(() => view.state?.status === "live", "live again");
  assert.equal(H.errors.length, 0, H.errors.map(String).join("\n"));
});

test("main: told browserc moved it to a window, it shows the card; Move into Herdr moves it back", async () => {
  H.status = { ...H.status, running: true, mode: "window" };
  H.shared["dev-tools-browser.changed"] = { at: Date.now(), action: "window" };
  draw();
  await until(() => view.stage === "window", "the window card");
  assert.equal(view.channel, null, "no channel to a window");
  draw();
  assert.ok(find(root, "browser-card-show-window"));
  const execs = H.execs.length, hellos = helper.sent("hello").length;
  handler(find(root, "browser-card-move-in"), "on_click")({}, cx);
  await until(() => helper.sent("hello").length === hellos + 1, "connected again");
  assert.deepEqual(H.execs.slice(execs).map((e) => e.slice(3)), [["status", "--cwd", "/w/shop"], ["mode", "panel", "--cwd", "/w/shop"]]);
  assert.equal(view.stage, "panel");
  assert.equal(H.errors.length, 0, H.errors.map(String).join("\n"));
});

test("main: the helper finds the Chrome is a window (browserc mode window from a terminal): the card, no tab bar signal", async () => {
  H.status = { ...H.status, running: true, mode: "window" };
  const execs = H.execs.length;
  helper.send({ t: "state", status: "window", url: "", title: "", loading: false, canBack: false, canForward: false, tab: null, dialog: null, chips: [], cursor: "default", editable: false, error: null, stalled: false });
  await until(() => view.stage === "window", "the window card");
  assert.deepEqual(H.execs.slice(execs).map((e) => e[3]), ["status"]);
  assert.equal(view.channel, null, "no channel to a window");
  draw();
  assert.ok(find(root, "browser-card-move-in"));
  assert.equal(H.errors.length, 0, H.errors.map(String).join("\n"));
});

test("main: a Not running or window card asks browserc again only while on screen", async () => {
  assert.equal(view.stage, "window");
  H.win = { visible: false, active: false };
  view.tick(cx);
  assert.equal(view.visible, false);
  const execs = H.execs.length;
  view.pollAt = 0;
  view.tick(cx);
  await sleep(20);
  assert.equal(H.execs.length, execs, "no browserc while Herdr is in the background");
  H.win = { visible: true, active: true };
  view.tick(cx);
  view.pollAt = 0;
  view.tick(cx);
  await until(() => H.execs.length > execs, "a status once it shows");
  assert.equal(H.execs.at(-1)[3], "status");
});

test("main: Move into Herdr isn't lost to a check that starts while it asks (the tab bar's signal)", async () => {
  await until(() => view.stage === "window" && !view.busy, "the window card");
  const real = H.exec;
  let release = null;
  H.exec = async (cmd, args, opts) => {
    if (cmd === "/usr/bin/python3" && args[2] === "status" && !release) await new Promise((r) => { release = r; });
    return real(cmd, args, opts);
  };
  draw();
  const execs = H.execs.length;
  handler(find(root, "browser-card-move-in"), "on_click")({}, cx);
  await until(() => release, "its status asked");
  H.shared["dev-tools-browser.changed"] = { at: Date.now(), action: "window" };
  draw();
  await sleep(20);
  H.exec = real;
  release();
  await until(() => view.stage === "panel", "moved in");
  assert.ok(H.execs.slice(execs).some((e) => e[3] === "mode" && e[4] === "panel"), "browserc mode panel ran");
  assert.equal(H.errors.length, 0, H.errors.map(String).join("\n"));
});
