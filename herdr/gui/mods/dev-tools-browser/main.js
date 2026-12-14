// dev-tools-browser: the space's browser inside Herdr (preview). One real Google Chrome per
// checkout, as dev-tools' browserc.py runs it (headless in "panel" mode, its own profile, logins
// kept), drawn here from the frames the browser helper (helper/, a Node process) writes under
// data/dev-tools-browser/frames, with your mouse and keys sent back to the page. The tab bar's
// globe opens it full width, as Files and Review open. The channel to the helper: channel.js;
// the pieces node tests: geometry.js, layers.js, keys.js, address.js.
//
// It only starts Chrome when a person asks (the globe, the menu, Open browser, Try again, an
// address typed while it isn't running); a space switch or a restored panel only asks browserc
// for the status. Logs and files it writes carry counts, timings and states: never URLs, titles,
// typed text or clipboard contents.
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { spaces, panes, exec, readTextFile, writeTextFile, theme, settings, window, layout, run, checking, nextCommand, appHome, home, keys, shared, pickFiles, props, focused } from "herdr";
import * as net from "net";
import { WebSocket } from "websocket";
import { makeUI } from "./ui.js";
import { Channel } from "./channel.js";
import * as geo from "./geometry.js";
import * as stack from "./layers.js";
import * as K from "./keys.js";
import { normalizeAddress, displayUrl, isBlankPage } from "./address.js";

const MOD = "dev-tools-browser";
const ui = makeUI(MOD);
// The tab bar's "open this browser" (the globe, its menu): { space, cwd, at, source, move? }.
const INTENT = `${MOD}.start`;
// The tab bar ran browserc on this space's browser (window, quit, clear): { at, action }.
const CHANGED = `${MOD}.changed`;
const SPINNER = "mods/workspace-chrome/spinner.svg";
const CODE_APPS = ["/Applications/Visual Studio Code.app/Contents/MacOS/Code", `${home()}/Applications/Visual Studio Code.app/Contents/MacOS/Code`];
const BUTTON_BITS = { left: 1, right: 2, middle: 4 };
const MAX_CHIPS = 3;
const HUNG_MS = 5000;      // a click or key unanswered this long (after the helper's 1 s): the page's card
const ALIVE_MS = 1000;     // the panel tells the helper it still runs (a reloaded copy goes quiet)
const MAX_INSERT_JSON = 1000000; // a paste or Type text as one line: at most 3 MB, under the helper's 4 MiB
const LEAVE_WIDE_MS = 300; // the keyboard in a terminal this long while the browser covers them
const errText = (e) => String(e?.message ?? e);
const log = (text) => console.log(`[${MOD}] ${text}`);
const baseName = (p) => String(p ?? "").replace(/\/+$/, "").split("/").pop() || String(p ?? "");
const round2 = (n) => Math.round(n * 100) / 100;
const stop = (_e, cx) => cx.stop_propagation();
const dataDir = () => `${appHome()}/data/${MOD}`;
const safeId = (s) => String(s ?? "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60);
const dialogKey = (d) => (d ? `${d.type}\n${d.message}\n${d.defaultPrompt ?? ""}` : null);
const alive = (cx) => { try { cx.phase(); return true; } catch { return false; } };
const safeNotify = (cx) => { try { cx.notify(); } catch { /* this copy was reloaded or closed */ } };

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

// The tab bar's rule (its browserPlace(), copied): the browser goes with the checkout of the
// terminal you're in: the focused one in the shown tab, else that tab's (or the space's) first,
// else where the space's terminals start.
function browserPlace() {
  const space = spaces().find((s) => s.active);
  if (!space) return null;
  const tab = space.tabs.find((c) => c.active)?.id, ids = new Set(space.tabs.map((c) => c.id));
  const mine = panes().filter((p) => ids.has(p.tab) && p.cwd);
  const pane = mine.find((p) => p.tab === tab && p.focused) ?? mine.find((p) => p.tab === tab) ?? mine[0];
  return { space, cwd: pane?.cwd || space.folder || null };
}

// browserc's answer: its last stdout line as JSON (status, ensure and mode print one).
function lastJson(stdout) {
  const line = String(stdout ?? "").trim().split("\n").pop();
  try { const v = JSON.parse(line); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
}

function errorLine(r, s) {
  return s?.error || String(r?.stderr ?? "").trim().split("\n").pop()?.replace(/^browserc: /, "") || `browserc.py exited with ${r?.code}`;
}

function hostOf(url) {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(String(url ?? ""));
  return m ? m[1].replace(/^[^@]*@/, "") : "";
}

function withCursor(el, css) {
  const m = el[`cursor_${geo.cursorName(css)}`];
  return typeof m === "function" ? m.call(el) : el.cursor_default();
}

// ------------------------------------------------------------ the helper (one per app home)

const HELPER = globalThis[Symbol.for(`${MOD}.helper.v1`)] ??= { info: null, starting: null, error: "" };
// Every open channel, so a copy can close the ones a reloaded or closed copy left behind.
const LIVE = globalThis[Symbol.for(`${MOD}.channels.v1`)] ??= new Set();
// This load of the file: a channel opened by an older load is a reloaded copy's (its code no
// longer runs, so it never closes it). Copies of one load share it.
const LOADED_AT = Date.now();

// The newest ~/.nvm node that is 22 or newer, or null.
async function newestNvmNode() {
  const dir = `${home()}/.nvm/versions/node`;
  const r = await exec("/bin/ls", [dir], { timeout: 5000 }).catch(() => null);
  if (r?.code !== 0) return null;
  const versions = r.stdout.split("\n").map((s) => s.trim()).filter((s) => /^v\d+\.\d+\.\d+$/.test(s))
    .map((s) => ({ s, n: s.slice(1).split(".").map(Number) })).filter((v) => v.n[0] >= 22)
    .sort((a, b) => b.n[0] - a.n[0] || b.n[1] - a.n[1] || b.n[2] - a.n[2]);
  return versions.length ? `${dir}/${versions[0].s}/bin/node` : null;
}

// Starts the helper (or finds the running one) through helper/start.cjs, as bruno-client starts
// its engine: VS Code's own runtime first, then node on exec's PATH, then the newest nvm node.
// start.cjs prints one JSON line {port, token, pid, build}; it exits 3 when the Node it runs on
// is older than 22, and then the next runtime is tried.
function startHelper() {
  if (HELPER.starting) return HELPER.starting;
  HELPER.starting = (async () => {
    const start = `${appHome()}/mods/${MOD}/helper/start.cjs`;
    const env = [`DEV_TOOLS_BROWSER_STATE=${dataDir()}`, `DEV_TOOLS_BROWSER_APP_HOME=${appHome()}`];
    const runIt = (args) => exec("/usr/bin/env", args, { timeout: 40000 }).catch((e) => ({ code: 127, stdout: "", stderr: errText(e) }));
    const tries = [
      ...CODE_APPS.map((code) => () => runIt(["ELECTRON_RUN_AS_NODE=1", ...env, code, start])),
      () => runIt([...env, "node", start]),
      async () => { const node = await newestNvmNode(); return node ? runIt([...env, node, start]) : null; },
    ];
    let last = null;
    for (const attempt of tries) {
      const r = await attempt();
      if (!r) continue;
      if (r.code === 0) { last = r; break; }
      if (!last || r.code !== 127) last = r; // keep the most telling failure
      if (r.code === 127 || r.code === 126 || r.code === 3) continue;
      break; // it ran and failed: say why
    }
    if (!last || last.code === 127 || last.code === 126) throw new Error("Neither VS Code nor Node 22+ was found to run the browser helper.");
    if (last.code === 3) throw new Error(`The browser helper needs Node 22 or newer: ${String(last.stderr).trim().split("\n").pop() || "the Node found is older"}`);
    if (last.code !== 0) throw new Error(`The browser helper didn't start: ${String(last.stderr).trim().split("\n").pop() || `exit ${last.code}`}`);
    const info = JSON.parse(String(last.stdout).trim().split("\n").pop());
    if (!info?.port || !info?.token) throw new Error("The browser helper didn't say how to reach it.");
    HELPER.info = info;
    HELPER.error = "";
    log(`helper ready (pid ${info.pid})`);
    return info;
  })().catch((e) => { HELPER.info = null; HELPER.error = errText(e); log(`helper start failed: ${HELPER.error}`); return null; }).finally(() => { HELPER.starting = null; });
  return HELPER.starting;
}

// Once per load of this file (an install or an edit reloads it while HELPER lives on): the first
// connection asks start.cjs again, which keeps a helper of this build and replaces an older one.
let helperChecked = false;

async function helperInfo({ fresh }) {
  if (!helperChecked) { helperChecked = true; fresh = true; }
  if (fresh && !HELPER.starting) HELPER.info = null;
  const info = HELPER.info ?? (await startHelper());
  if (!info) throw new Error(HELPER.error || "The browser helper didn't start.");
  return info;
}

// ------------------------------------------------------------ keys (once per app)

// The chords taken back from Herdr's keymap in the panel's key context (keys.js): bound with
// cx.bind_keys once per app (the keymap is the app's), extended when keys() or keys.js gains a
// chord (a binding can't be removed, so a chord that is no longer Herdr's stays harmlessly held
// back). `actions`: what each bound action does now; `seen`: the held-back chords that already
// showed their notice; `refused`: actions the keymap wouldn't take (not tried again).
const KEYS = globalThis[Symbol.for(`${MOD}.keys.v1`)] ??= { bound: new Set(), actions: new Map(), seen: new Set(), refused: new Set() };

function installKeys(cx) {
  let list;
  try { list = keys(); } catch { return; }
  const plan = K.keyPlan(list);
  for (const [name, a] of plan.actions) KEYS.actions.set(name, a);
  const fresh = plan.bindings.filter((b) => !KEYS.bound.has(b.action) && !KEYS.refused.has(b.action));
  if (!fresh.length) return;
  try {
    cx.bind_keys(fresh);
    for (const b of fresh) KEYS.bound.add(b.action);
  } catch (e) {
    // The whole list is refused for one chord it doesn't take: bind them one by one.
    log(`binding ${fresh.length} chords at once failed (${errText(e)}); binding one at a time`);
    for (const b of fresh) {
      try { cx.bind_keys([b]); KEYS.bound.add(b.action); } catch { KEYS.refused.add(b.action); }
    }
  }
  log(`keys: ${KEYS.bound.size} bound, ${KEYS.refused.size} refused`);
}

// ------------------------------------------------------------ the panel

export default class Browser extends View {
  init(_props, cx) {
    this.acx = cx;
    this.panel = props()?.home === "panel";
    this.pageHandle = cx.focus_handle();
    this.cardHandle = cx.focus_handle();
    this.listHandle = cx.focus_handle();
    this.listScroll = ScrollHandle.new();
    // Text fields are made once, here (never while drawing).
    this.address = InputState.new({ placeholder: "Search, or type a URL or a port" });
    this.prompt = InputState.new({});
    this.typeText = InputState.new({ placeholder: "Text to type into the page" });
    this.address.on("focus", (_e, cx) => { this.editingAddress = true; safeNotify(cx); });
    this.address.on("blur", (_e, cx) => { this.editingAddress = false; this.syncAddress(); safeNotify(cx); });
    this.address.on("submit", (_e, cx) => this.submitAddress(cx));
    this.prompt.on("focus", () => { this.promptFocused = true; });
    this.prompt.on("blur", () => { this.promptFocused = false; });
    this.prompt.on("submit", (_e, cx) => this.answerDialog(true, cx));
    this.typeText.on("focus", () => { this.typingFocused = true; });
    this.typeText.on("blur", () => { this.typingFocused = false; });
    this.typeText.on("submit", (_e, cx) => this.submitTyping(cx));

    this.ready = false;           // the config is read
    this.browsercPath = null;
    this.transport = "tcp";
    this.settleMs = stack.SETTLE_MS;
    this.wheelSign = -1;          // CDP's deltas are GPUI's negated (the tab bar: positive y is up)
    this.testing = false;
    this.stage = "idle";          // idle problem checking starting moving movingOut stopped window failed panel
    this.busy = null;             // a long browserc run: starting moving movingOut showing
    this.opSeq = 0;
    this.place = null;            // { space, cwd }: chosen when shown, kept while shown
    this.problemInfo = null;
    this.failure = null;          // { error, what }
    this.browser = null;          // browserc status: { name, key, port, mode, running, exists }
    this.channel = null;
    this.channelKey = null;
    this.state = null;            // the helper's last state snapshot
    this.layers = stack.emptyLayers();
    this.settleAt = null;
    this.area = { width: 0, height: 0 }; // the page area, window px
    this.width = 0;               // the panel, element px
    this.zoom = 1;
    this.shown = false;
    this.visible = false;
    this.active = false;
    this.forceVisible = null;     // test flag command forceVisible:on|off
    this.spaceId = undefined;
    this.needRefresh = false;
    this.pendingIntent = null;
    this.usedIntentAt = null;
    this.seenChangedAt = shared(CHANGED)?.at ?? null;
    this.focusOnLive = false;
    this.pendingNav = null;
    this.typedUrl = null;
    this.addressShown = "";
    this.editingAddress = false;
    this.buttons = 0;             // mouse buttons held on the page (left 1, right 2, middle 4)
    this.pressClicks = {};
    this.lastPoint = { x: 0, y: 0 };
    this.notResponding = false;   // no word from the helper for 2 s (Herdr's connection to it)
    this.pageBusy = false;        // input unanswered for a moment: a pill, input still goes
    this.pageHung = false;        // a click or key unanswered for HUNG_MS: the page's card
    this.stalledSince = null;
    this.aliveAt = 0;
    this.reuseView = null;        // Reconnect: the same view id, so the helper keeps its session
    this.pointerIn = false;       // the pointer was over the page (a leave tells the page)
    this.kb = { inside: false, terminal: null, since: null }; // full width and the keyboard
    this.dialogFocusDue = false;  // a dialog came while the keyboard was elsewhere
    this.focusDueUntil = null;    // just shown: the page takes the keyboard once it covers the terminals
    this.startingNow = false;     // a start's lines say Starting… until the page shows
    this.chromeLost = false;      // live, then connecting: Chrome went (quit, crashed, a restart)
    this.asking = null;           // a person's ask (Open, Move into Herdr…) waiting on its status
    this.attaching = false;       // a (re)connected helper's first states: never a lost Chrome
    this.loadingSince = 0;
    this.answered = null;
    this.dialogSeen = null;
    this.select = null;
    this.typing = false;
    this.localChips = [];
    this.chipSeq = 0;
    this.dismissed = new Set();
    this.choosing = false;
    this.panelWidth = null;
    this.clickAt = null;
    this.stats = { frames: 0, since: Date.now(), clicks: [] };
    this.rate = 0;
    this.statsAt = 0;
    this.pollAt = 0;
    this.keysAt = 0;
    this.written = new Map();
    if (checking()) return;

    installKeys(cx);
    this.keysAt = Date.now() + 5000;
    cx.spawn(async (cx) => {
      const text = await readTextFile(`${appHome()}/mods/${MOD}/config.json`).catch(() => null);
      let config = {};
      try { config = JSON.parse(text ?? "{}") ?? {}; } catch { config = {}; }
      this.browsercPath = typeof config.browserc === "string" && config.browserc ? config.browserc : null;
      this.transport = config.transport === "ws" ? "ws" : "tcp";
      if (Number.isFinite(config.settleMs) && config.settleMs >= 0) this.settleMs = config.settleMs;
      if (config.wheelSign === 1) this.wheelSign = 1;
      this.testing = (await readTextFile(`${dataDir()}/test-commands`).catch(() => null)) !== null;
      this.ready = true;
      this.tick(cx);
      safeNotify(cx);
      // "focus": pane.go moved onto this copy (or a popup over it closed). Test commands only
      // while data/dev-tools-browser/test-commands exists (a scratch app's home).
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") this.focusPage();
        else if (this.testing) {
          try { await this.testCommand(command, cx); } catch (e) { log(`test command failed: ${errText(e)}`); }
        }
        safeNotify(cx);
      }
    });
    // Whether the page is on screen (the window may be covered without a redraw), the watchdog,
    // the stats, new key bindings, and the status while a card waits on browserc.
    this.timer = cx.timer.every(400, (cx) => this.tick(cx));
  }

  close() {
    this.closeChannel();
    try { this.timer?.cancel(); } catch { /* gone */ }
  }

  // A task for work started from a handler, a timer or a render: it waits a moment first, so
  // it never redraws from inside a render.
  act(cx, work) {
    cx.spawn(async (cx) => {
      await cx.sleep(1);
      try { await work(cx); } catch (e) { log(`failed: ${errText(e)}`); this.chip(errText(e)); }
      safeNotify(cx);
    });
  }

  // ---------------------------------------------------------- every 400 ms

  tick(cx) {
    if (!this.ready) return;
    const now = Date.now();
    let redraw = this.checkVisible(cx);
    if (this.visible && this.watch(now)) redraw = true;
    if (this.channel?.isOpen && now - this.aliveAt >= ALIVE_MS) { this.aliveAt = now; this.channel.send({ t: "alive" }); }
    if (this.keyboardLeft(now)) redraw = true;
    if (now >= this.keysAt) { this.keysAt = now + 5000; installKeys(cx); }
    // On screen only: a card left in a window in the background doesn't run browserc every 5 s.
    if (this.visible && !this.busy && now >= this.pollAt && (this.stage === "stopped" || this.stage === "window")) {
      this.pollAt = now + 5000;
      this.act(cx, (cx) => this.refresh(cx, { quiet: true }));
    }
    if (this.visible && now >= this.statsAt) { this.statsAt = now + 5000; this.writeStats(); }
    const chips = this.localChips.length;
    this.localChips = this.localChips.filter((c) => c.until > now);
    if (this.localChips.length !== chips) redraw = true;
    this.sweepStale();
    if (redraw) safeNotify(cx);
  }

  // Channels a reloaded or closed copy left open (its tasks stopped with it): an older load's,
  // or a closed copy's.
  sweepStale() {
    for (const ch of [...LIVE]) {
      if (ch === this.channel) continue;
      if ((ch.load ?? 0) < LOADED_AT) { log("closing a channel a reloaded copy left"); ch.close(); LIVE.delete(ch); }
      else if (ch.acx && !alive(ch.acx)) { log("closing a channel a closed copy left"); ch.close(); }
    }
  }

  // Full width while the keyboard went to a terminal behind it (⌘[ ⌘], a click on an agent):
  // the terminals come back, so what you type goes where you see. Only after the page or one of
  // the panel's fields held the keyboard, and only for a terminal other than the one focused()
  // named meanwhile, for LEAVE_WIDE_MS (a menu or a popup over it changes nothing).
  keyboardLeft(now) {
    const kb = this.kb;
    if (!this.panel || !this.shown || !this.isWide()) { kb.inside = false; kb.since = null; return false; }
    let f = null;
    try { f = focused(); } catch { f = null; }
    if (this.keyboardOwner() !== "elsewhere") { kb.inside = true; kb.terminal = f?.terminal ?? null; kb.since = null; return false; }
    if (!kb.inside || !f?.terminal || f.terminal === kb.terminal) { kb.since = null; return false; }
    if (kb.since === null) { kb.since = now; return false; }
    if (now - kb.since < LEAVE_WIDE_MS) return false;
    kb.inside = false;
    kb.since = null;
    log("a terminal took the keyboard: leaving full width");
    this.toggleWide();
    return true;
  }

  // Shown = the panel shows this block; visible = shown and the window is on screen. The helper
  // streams only while visible; a hidden view keeps its newest still.
  checkVisible(cx) {
    let shown = true;
    if (this.panel) {
      const root = layout(), panel = findNode(root, "panel"), body = findNode(root, "panel-body");
      shown = Boolean(panel && !panel.hidden && body?.active === "browser");
    }
    const w = window();
    const visible = shown && (this.forceVisible ?? (w?.visible === true));
    const active = w?.active === true;
    let changed = false;
    if (shown !== this.shown) {
      this.shown = shown;
      changed = true;
      if (shown) {
        this.needRefresh = "repick";
        this.focusDueUntil = Date.now() + 1500;
      }
    }
    // Shown full width without a person's open (a space that had it open; its terminals hide a
    // moment after it shows): the page takes the keyboard, as the globe gives it.
    if (this.focusDueUntil) {
      if (!shown || this.pendingIntent || Date.now() > this.focusDueUntil) this.focusDueUntil = null;
      else if (this.panel && window()?.active && this.isWide()) { this.focusDueUntil = null; this.act(cx, () => this.takeKeyboard()); }
    }
    if (shown) {
      const space = spaces().find((s) => s.active)?.id ?? null;
      if (this.spaceId !== undefined && space !== this.spaceId) {
        if (!this.needRefresh) this.needRefresh = "repick";
        this.kb.inside = false;
      }
      this.spaceId = space;
    }
    if (visible !== this.visible || active !== this.active) {
      const appeared = visible && !this.visible;
      this.visible = visible;
      this.active = active;
      changed = true;
      this.channel?.send({ t: "visible", visible, active });
      if (appeared) {
        this.channel?.resetClocks();
        this.clearBusy();
        // A dialog that came while the keyboard was elsewhere takes it now that it shows.
        if (this.dialogFocusDue && active) this.act(cx, () => this.takeKeyboard());
      }
      if (!visible) {
        const trimmed = stack.trimToStill(this.layers);
        if (trimmed !== this.layers) { this.layers = trimmed; this.sendHolding(); }
        this.releaseButtons();
      }
    }
    if (this.needRefresh && this.ready) {
      const repick = this.needRefresh === "repick";
      this.needRefresh = false;
      // An intent from the tab bar covers it (it came with the same press).
      if (!this.pendingIntent) this.act(cx, (cx) => this.refresh(cx, { repick }));
    }
    return changed;
  }

  // Herdr's connection to the helper: 2 s without a word from it (it beats every second). The
  // page: input unanswered for a moment (the helper's stalled: a click or key for 1 s; here,
  // any input for 1.5 s) is busy, a pill over a page that still takes input; a click or key
  // unanswered for HUNG_MS more is the page's card (Reload ends what it runs). Input the page
  // holds on purpose, behind a dialog or the select list, isn't counted. Moves never stall.
  watch(now) {
    const ch = this.channel;
    let lost = false, busy = false, stalled = false;
    if (ch?.isOpen && this.state?.status === "live") {
      if (this.state?.dialog || this.select) ch.touchUnacked();
      const oldest = ch.oldestUnacked();
      lost = now - ch.lastHeard > 2000;
      stalled = !lost && Boolean(this.state?.stalled);
      busy = !lost && (stalled || (oldest !== null && now - oldest > 1500));
    }
    if (!stalled) this.stalledSince = null;
    else if (this.stalledSince === null) this.stalledSince = now;
    const hung = stalled && now - this.stalledSince >= HUNG_MS;
    if (lost === this.notResponding && busy === this.pageBusy && hung === this.pageHung) return false;
    if (lost && !this.notResponding) log("no word from the browser helper");
    if (hung && !this.pageHung) log("the page isn't responding");
    this.notResponding = lost;
    this.pageBusy = busy;
    this.pageHung = hung;
    return true;
  }

  clearBusy() {
    this.notResponding = false;
    this.pageBusy = false;
    this.pageHung = false;
    this.stalledSince = null;
  }

  // The keyboard to the browser: a dialog's card (or its field) if one waits, else the page.
  takeKeyboard() {
    const d = this.dialogShown();
    this.dialogFocusDue = false;
    if (d?.type === "prompt") this.prompt.focus();
    else if (d) this.cardHandle.focus();
    else this.focusPage();
  }

  // ---------------------------------------------------------- which browser, and browserc

  problem(place) {
    if (!this.browsercPath) return { title: "The browser panel doesn't know where browserc.py is", detail: "Run herdr/gui/install.sh of dev-tools once." };
    if (!place) return { title: "No space is shown" };
    if (place.space?.machine) return { title: "The browser is for spaces on this computer", detail: `${place.space.name} is on ${place.space.machine}.` };
    if (!place.cwd) return { title: "Open a terminal in this space first", detail: "Its browser goes with the folder that terminal is in." };
    return null;
  }

  browserc(args, timeout) {
    if (!this.browsercPath) return Promise.resolve({ code: 1, stdout: "", stderr: "browserc.py's path isn't known" });
    return exec("/usr/bin/python3", ["-I", this.browsercPath, ...args], { timeout }).catch((e) => ({ code: 1, stdout: "", stderr: errText(e) }));
  }

  // Without a person's ask: only the status (a space switch never starts Chrome). quiet: a
  // poll, which keeps the card on screen while it asks. Unless asked (Reconnect) or repick (the
  // space changed), it never replaces a person's ask still waiting on browserc's status.
  async refresh(cx, { repick = false, quiet = false, asked = false } = {}) {
    if (this.busy || (this.asking && !repick && !asked)) return;
    const active = spaces().find((s) => s.active) ?? null;
    const keep = !repick && this.place?.space?.id === active?.id && this.place?.cwd;
    await this.boot(keep ? { ...this.place, space: active } : browserPlace(), null, cx, { quiet });
  }

  // The tab bar's open (the globe, its menu): used once, under 10 s old, for this space.
  async useIntent(intent, cx) {
    this.pendingIntent = null;
    const space = spaces().find((s) => s.id === intent.space) ?? spaces().find((s) => s.active) ?? null;
    const place = space ? { space, cwd: typeof intent.cwd === "string" && intent.cwd ? intent.cwd : space.folder || null } : null;
    // The page takes the keyboard for a person's open (the globe, the menu) while Herdr is the
    // active app: it covers the terminals, so the keyboard left there would type out of sight.
    if (window()?.active) { this.focusOnLive = true; this.focusPage(); }
    await this.boot(place, intent, cx);
  }

  // Status, then (only for a person's ask) start it in Herdr or move it in.
  async boot(place, intent, cx, { quiet = false } = {}) {
    const seq = ++this.opSeq;
    if (place?.cwd !== this.place?.cwd) { this.pendingNav = null; this.typedUrl = null; }
    this.place = place;
    const problem = this.problem(place);
    if (problem) { this.closeChannel(); this.stage = "problem"; this.problemInfo = problem; return; }
    const cwd = place.cwd;
    if (!quiet && this.stage !== "panel") { this.stage = "checking"; safeNotify(cx); }
    if (intent) this.asking = seq;
    const r = await this.browserc(["status", "--cwd", cwd], 15000);
    if (this.asking === seq) this.asking = null;
    if (seq !== this.opSeq) return;
    const s = lastJson(r.stdout);
    if (r.code !== 0 || !s) { this.fail(errorLine(r, s), s, "status"); return; }
    this.pollAt = Date.now() + 5000;
    if (intent && !(s.running && s.mode === "panel")) {
      if (!s.running) return this.longOp("starting", ["ensure", "--mode", "panel", "--cwd", cwd], 45000, s, seq, cx);
      if (s.mode === "window" && intent.move === "panel") return this.longOp("moving", ["mode", "panel", "--cwd", cwd], 90000, s, seq, cx);
    }
    this.applyStatus(s);
  }

  // ensure, or a mode switch (up to 90 s: quit up to 15 s, start up to 30 s, tabs reopened).
  async longOp(stage, args, timeout, s, seq, cx) {
    if (s) this.browser = this.browserOf(s);
    if (stage !== "starting") this.closeChannel();
    this.startingNow = stage === "starting" || stage === "moving";
    this.stage = stage;
    this.busy = stage;
    this.failure = null;
    safeNotify(cx);
    let r;
    try { r = await this.browserc(args, timeout); } finally { if (this.busy === stage) this.busy = null; }
    if (seq !== this.opSeq) return;
    const st = lastJson(r.stdout);
    if (r.code !== 0 || !st || st.error) { this.fail(errorLine(r, st), st, stage); return; }
    this.applyStatus(st);
  }

  browserOf(s) {
    return { name: s.name, key: s.key, port: s.port, mode: s.mode, running: Boolean(s.running), exists: Boolean(s.exists) };
  }

  applyStatus(s) {
    this.browser = this.browserOf(s);
    this.failure = null;
    if (s.running && s.mode === "panel" && s.key && Number.isInteger(s.port)) {
      this.stage = "panel";
      const want = `${s.key}:${s.port}`;
      if (!this.channel || this.channel.closed || this.channelKey !== want) this.openChannel(want);
      // The helper gave up on this Chrome (it quit while it showed: "quit"), and it runs again on
      // the same port (Open browser): a hello again makes the helper attach to it.
      else if (this.state?.status === "quit") this.channel.send(this.hello(this.channel));
      return;
    }
    this.closeChannel();
    if (!s.running) this.stage = "stopped";
    else if (s.mode === "window") this.stage = "window";
    else { this.stage = "failed"; this.failure = { error: "browserc.py says it runs, but not how this panel can show it.", what: "status" }; }
  }

  fail(error, s, what) {
    if (s?.name) this.browser = { ...(this.browser ?? {}), ...this.browserOf(s) };
    this.closeChannel();
    this.stage = "failed";
    this.failure = { error: String(error ?? "").slice(0, 400), what };
    log(`browserc ${what} failed`);
  }

  // A person's ask: Open browser (also after it quit), Try again.
  openBrowser(cx) {
    this.act(cx, (cx) => this.boot(this.place ?? browserPlace(), { source: "panel" }, cx));
  }

  retry(cx) {
    const what = this.failure?.what;
    if (what === "movingOut") { this.moveOut(cx); return; }
    const intent = what === "starting" ? { source: "panel" } : what === "moving" ? { source: "panel", move: "panel" } : null;
    this.act(cx, (cx) => (intent ? this.boot(this.place ?? browserPlace(), intent, cx) : this.refresh(cx)));
  }

  moveIn(cx) {
    this.act(cx, (cx) => this.boot(this.place ?? browserPlace(), { source: "panel", move: "panel" }, cx));
  }

  // Move to a Chrome window: the same profile and port as a window (the pages reload; logins stay).
  moveOut(cx) {
    const cwd = this.place?.cwd;
    if (!cwd || this.busy) return;
    this.act(cx, (cx) => this.longOp("movingOut", ["mode", "window", "--cwd", cwd], 90000, null, ++this.opSeq, cx));
  }

  // Brings the Chrome window forward (with a URL: opens it there).
  showChromeWindow(cx, url = null) {
    const cwd = this.place?.cwd;
    if (!cwd || this.busy) return;
    this.busy = "showing";
    this.act(cx, async () => {
      const r = await this.browserc(["open", "--cwd", cwd, ...(url ? [url] : [])], 45000);
      if (this.busy === "showing") this.busy = null;
      if (url && this.pendingNav?.url === url) this.pendingNav = null;
      if (r.code !== 0) this.chip(`The Chrome window didn't come forward: ${errorLine(r, null)}`);
    });
  }

  // ---------------------------------------------------------- the channel

  openChannel(want) {
    const reuse = this.reuseView;
    this.reuseView = null;
    this.closeChannel();
    const view = reuse ?? `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const ch = new Channel({
      view,
      transport: this.transport,
      connectTcp: (host, port) => net.connect(host, port),
      connectWs: (url) => WebSocket.connect(url),
      getInfo: helperInfo,
      spawn: (body) => this.acx.spawn(body),
      sleep: (ms, cx) => cx.sleep(Math.max(1, ms)), // a real yield, never inside the caller
      hello: () => this.hello(ch),
      onMessage: (msg, cx) => (ch === this.channel ? this.onMessage(msg, cx) : false),
      onChange: () => this.onChannelChange(ch),
      alive,
      log,
    });
    ch.acx = this.acx;
    ch.load = LOADED_AT;
    ch.onClose = () => LIVE.delete(ch);
    LIVE.add(ch);
    this.channel = ch;
    this.channelKey = want;
    this.resetPage();
    ch.open();
  }

  closeChannel() {
    const ch = this.channel;
    if (!ch) return;
    this.channel = null;
    this.channelKey = null;
    ch.close();
    this.resetPage();
  }

  resetPage() {
    this.state = null;
    this.layers = stack.emptyLayers();
    this.select = null;
    this.typing = false;
    this.buttons = 0;
    this.clearBusy();
    this.answered = null;
    this.dialogSeen = null;
  }

  hello(ch) {
    return { t: "hello", view: ch.view, key: this.browser?.key ?? "", port: this.browser?.port ?? 0, name: this.browser?.name ?? "", size: geo.viewport(this.area), visible: this.visible, active: this.active };
  }

  onChannelChange(ch) {
    if (ch !== this.channel) return false;
    if (ch.status === "open") {
      this.clearBusy();
      this.attaching = true;
      this.chromeLost = false;
      // After hello: the frames still drawn (a reconnect keeps them).
      this.sendHolding();
    }
    return true;
  }

  onMessage(msg, cx) {
    switch (msg.t) {
      case "state": return this.onState(msg, cx);
      case "frame": return this.onFrame(msg);
      case "copied":
        if (msg.tooLarge) { this.chip(`Too much to copy from here at once (${Math.round(Number(msg.bytes) / 1048576)} MB): copy less, or use Move to a Chrome window`); return true; }
        if (typeof msg.text === "string") {
          try { cx.write_to_clipboard(msg.text); } catch (e) { log(`clipboard write failed: ${errText(e)}`); }
        }
        return false;
      case "selectOpen": this.openSelect(msg); return true;
      case "chooser": this.chooseFiles(Boolean(msg.multiple)); return false;
      default: return false;
    }
  }

  onState(msg) {
    const prev = this.state;
    this.state = msg;
    // The helper found this Chrome running as a window (moved out from the tab bar's menu or a
    // terminal): browserc's status brings the Chrome window card.
    if (msg.status === "window" && prev?.status !== "window" && !this.busy) this.act(this.acx, (cx) => this.refresh(cx, { quiet: true }));
    if (!msg.dialog) { this.answered = null; this.dialogSeen = null; this.dialogFocusDue = false; }
    if (msg.status !== "connecting") { this.startingNow = false; this.attaching = false; }
    this.chromeLost = msg.status === "connecting" && !this.attaching && (prev?.status === "live" || this.chromeLost);
    const dk = dialogKey(msg.dialog);
    if (dk && dk !== this.dialogSeen) {
      // A new dialog: the keyboard goes to its card (or its field), if the browser shows and had
      // the keyboard; else when it next shows (a terminal you type in keeps it).
      this.dialogSeen = dk;
      this.answered = null;
      this.select = null;
      this.typing = false;
      if (msg.dialog.type === "prompt") this.prompt.set_value(String(msg.dialog.defaultPrompt ?? ""));
      if (this.visible && this.keyboardOwner() !== "elsewhere") this.takeKeyboard();
      else this.dialogFocusDue = true;
    }
    if (msg.loading && !prev?.loading) {
      this.loadingSince = Date.now();
      this.acx.timer.after(160, (cx) => safeNotify(cx)); // the spinner shows after 150 ms
    }
    if (!this.editingAddress) this.syncAddress();
    if (msg.status === "live") {
      if (this.focusOnLive) {
        this.focusOnLive = false;
        // A new profile's new-tab page: the address field takes the keyboard.
        if (isBlankPage(msg.url)) this.address.focus(); else this.focusPage();
      }
      if (this.pendingNav) { const n = this.pendingNav; this.pendingNav = null; this.nav(n.action, n.url); }
    }
    const ids = new Set((msg.chips ?? []).map((c) => c?.id));
    for (const id of [...this.dismissed]) if (!ids.has(id)) this.dismissed.delete(id);
    return true;
  }

  onFrame(msg) {
    if (typeof msg.file !== "string" || !(msg.cssW > 0) || !(msg.cssH > 0)) return false;
    const now = Date.now();
    const next = stack.pushFrame(this.layers, msg, now);
    if (next === this.layers) return false;
    this.layers = next;
    this.stats.frames++;
    if (this.clickAt !== null) { this.stats.clicks.push(now - this.clickAt); this.clickAt = null; }
    this.sendHolding();
    this.scheduleSettle();
    return true;
  }

  sendHolding() {
    this.channel?.send({ t: "holding", files: stack.heldFiles(this.layers) });
  }

  scheduleSettle() {
    const due = stack.nextDue(this.layers, this.settleMs);
    if (due === null || (this.settleAt !== null && this.settleAt <= due)) return;
    this.settleAt = due;
    this.acx.timer.after(Math.max(0, due - Date.now()) + 5, (cx) => {
      this.settleAt = null;
      const next = stack.settleLayers(this.layers, Date.now(), this.settleMs);
      if (next !== this.layers) { this.layers = next; this.sendHolding(); safeNotify(cx); }
      this.scheduleSettle();
    });
  }

  live() {
    return this.stage === "panel" && Boolean(this.channel?.isOpen) && this.state?.status === "live";
  }

  // Page input goes through only to a live page with nothing over it.
  inputOpen() {
    return this.live() && !this.notResponding && !this.pageHung && !this.dialogShown() && !this.select && !this.typing;
  }

  canNav() {
    return this.stage === "panel" && Boolean(this.channel?.isOpen) && (this.state?.status === "live" || this.state?.status === "crashed");
  }

  nav(action, url) {
    if (!this.canNav()) {
      if (this.stage === "panel" && (action === "go" || action === "reload")) this.pendingNav = { action, url };
      return;
    }
    this.channel.send(action === "go" ? { t: "nav", action, url } : { t: "nav", action });
  }

  go(url, cx) {
    if (this.canNav()) { this.nav("go", url); return; }
    this.pendingNav = { action: "go", url };
    if (this.stage === "stopped" || this.state?.status === "quit") this.openBrowser(cx);
    else if (this.stage === "window") this.showChromeWindow(cx, url);
    else if (this.stage === "failed") this.retry(cx);
  }

  // The keyboard back to the page (Enter or Esc in a field, a card closing, a click on it).
  focusPage() {
    try { this.pageHandle.focus(); } catch { /* not drawn yet */ }
  }

  reconnect(cx) {
    HELPER.info = null; // start.cjs again: it finds the helper, or starts a new one
    // The same view: a helper that kept it re-attaches nothing (its session, its last frame).
    this.reuseView = this.channel?.view ?? null;
    this.closeChannel();
    this.act(cx, (cx) => this.refresh(cx, { asked: true }));
  }

  // ---------------------------------------------------------- the address field

  syncAddress() {
    const url = this.state?.url ?? null;
    if (this.typedUrl && (Date.now() - this.typedUrl.at > 10000 || url !== this.typedUrl.prev)) this.typedUrl = null;
    const want = this.typedUrl ? this.typedUrl.url : displayUrl(url);
    if (want === this.addressShown && this.address.value() === want) return;
    this.addressShown = want;
    this.address.set_value(want);
  }

  submitAddress(cx) {
    const url = normalizeAddress(this.address.value());
    if (!url) { this.syncAddress(); this.focusPage(); safeNotify(cx); return; }
    this.typedUrl = { url, prev: this.state?.url ?? null, at: Date.now() };
    this.addressShown = url;
    this.address.set_value(url);
    this.focusPage();
    this.go(url, cx);
    safeNotify(cx);
  }

  focusAddress() {
    this.address.focus();
    try { this.address.set_selected_range({ start: 0, end: this.address.value().length }); } catch { /* the caret stays */ }
  }

  // ---------------------------------------------------------- mouse

  pageBox() {
    const size = geo.pageSize(stack.topLayer(this.layers), this.area);
    return { f: geo.scaleFor(this.area), w: size.w, h: size.h, off: { x: 0, y: 0 } };
  }

  press(button, e, cx) {
    cx.stop_propagation(); // nor does Herdr's window drag start
    if (button === "back" || button === "forward") { if (this.canNav()) this.nav(button); return; }
    this.focusPage();
    if (!this.inputOpen() || !(button in BUTTON_BITS)) return;
    const p = geo.toPage(e.local_position, this.pageBox());
    if (!p) return;
    this.buttons |= BUTTON_BITS[button];
    this.pressClicks[button] = e.click_count || 1;
    this.lastPoint = p;
    if (button === "left" && this.clickAt === null) this.clickAt = Date.now();
    this.channel.sendEvent({ k: "down", x: p.x, y: p.y, button, clicks: this.pressClicks[button], mods: K.modBits(e.modifiers) });
  }

  // Releases anywhere in the window (a drag that left the page included).
  release(button, e) {
    const bit = BUTTON_BITS[button];
    if (!(this.buttons & bit)) return;
    this.buttons &= ~bit;
    const p = geo.toPage(e.local_position, this.pageBox(), { clamp: true }) ?? this.lastPoint;
    this.channel?.sendEvent({ k: "up", x: p.x, y: p.y, button, clicks: this.pressClicks[button] ?? 1, mods: K.modBits(e.modifiers) });
  }

  releaseButtons() {
    for (const [button, bit] of Object.entries(BUTTON_BITS)) {
      if (!(this.buttons & bit)) continue;
      this.channel?.sendEvent({ k: "up", x: this.lastPoint.x, y: this.lastPoint.y, button, clicks: this.pressClicks[button] ?? 1, mods: 0 });
    }
    this.buttons = 0;
  }

  hover(e) {
    if (this.buttons || !this.inputOpen()) return;
    const p = geo.toPage(e.local_position, this.pageBox());
    if (!p) { this.leave(); return; }
    this.lastPoint = p;
    this.pointerIn = true;
    this.channel.sendEvent({ k: "move", x: p.x, y: p.y, buttons: 0, mods: K.modBits(e.modifiers) });
  }

  // The pointer left the page (for the address bar, a card, the sidebar): one move outside it,
  // so hover menus and :hover end as in Chrome.
  leave() {
    if (!this.pointerIn) return;
    this.pointerIn = false;
    if (this.inputOpen()) this.channel.sendEvent({ k: "move", x: -1, y: -1, buttons: 0, mods: 0 });
  }

  // While a button is held: every move in the window, kept on the page's edge. Else: a move
  // off the page is its leave.
  drag(e) {
    if (!this.buttons) {
      if (this.pointerIn && !geo.toPage(e.local_position, this.pageBox())) this.leave();
      return;
    }
    if (!e.pressed_button) { this.releaseButtons(); return; } // released outside the window
    const p = geo.toPage(e.local_position, this.pageBox(), { clamp: true });
    if (!p) return;
    this.lastPoint = p;
    this.channel?.sendEvent({ k: "move", x: p.x, y: p.y, buttons: this.buttons, mods: K.modBits(e.modifiers) });
  }

  wheel(e, cx) {
    if (!this.inputOpen()) return;
    const box = this.pageBox();
    const p = geo.toPage(e.local_position, box);
    if (!p) return;
    cx.stop_propagation();
    const s = this.wheelSign / box.f;
    this.channel.sendEvent({ k: "wheel", x: p.x, y: p.y, dx: round2(s * (e.delta?.x ?? 0)), dy: round2(s * (e.delta?.y ?? 0)), mods: K.modBits(e.modifiers) });
  }

  // ---------------------------------------------------------- keys

  pageKeyDown(e, cx) {
    cx.stop_propagation();
    this.pageKey(e, cx);
  }

  // A key for the page: ⌘C ⌘X ⌘V through the clipboard, ⌘L ⌘R ⌘⇧R the browser's, the rest as
  // pressed (key_char, is_held).
  pageKey(e, cx) {
    if (!e || !this.inputOpen()) return;
    const a = K.pageAction(e);
    if (a?.kind === "copy") this.channel.send({ t: "copy" });
    else if (a?.kind === "cut") this.channel.send({ t: "cut" });
    else if (a?.kind === "paste") this.paste(cx);
    else if (a?.kind === "browser") this.browserKey(a.name);
    else this.channel.sendEvent(K.keyEvent(e));
  }

  paste(cx) {
    let text;
    try { text = cx.read_from_clipboard(); } catch { text = undefined; }
    if (typeof text === "string" && text.length) this.insertText(text);
    else this.chip("Paste with ✎ Type text…");
  }

  // Text into the page's focused field as one insert, if it fits in one line to the helper.
  insertText(text) {
    if (JSON.stringify(text).length > MAX_INSERT_JSON) { this.chip("Too much to paste here at once: paste less, or use Move to a Chrome window"); return false; }
    return this.channel?.send({ t: "insert", text }) ?? false;
  }

  browserKey(name) {
    if (name === "address") this.focusAddress();
    else if (name === "reload" || name === "hardReload") this.nav(name);
  }

  // A chord bound in the panel's key context (keys.js): held back, the browser's or the page's.
  keyAction(a, cx) {
    cx.stop_propagation();
    if (a.kind === "held") this.held(a);
    else if (a.kind === "browser") this.browserKey(a.name);
    else if (a.kind === "page" && this.pageHandle.is_focused()) this.pageKey(K.keyFromChord(a.chord), cx);
    safeNotify(cx);
  }

  held(a) {
    if (KEYS.seen.has(a.chord)) return;
    KEYS.seen.add(a.chord);
    this.chip(K.heldNotice(a.chord, a.herdr));
  }

  rootKey(e, cx) {
    if (e.key !== "escape") return;
    if (this.editingAddress) { cx.stop_propagation(); this.typedUrl = null; this.syncAddress(); this.focusPage(); safeNotify(cx); }
    else if (this.typing) { cx.stop_propagation(); this.closeTyping(cx); }
  }

  keyboardOwner() {
    if (this.pageHandle.is_focused()) return "page";
    if (this.editingAddress) return "address";
    if (this.listHandle.is_focused()) return "select";
    if (this.cardHandle.is_focused()) return "dialog";
    if (this.promptFocused) return "prompt";
    if (this.typingFocused) return "typeText";
    return "elsewhere";
  }

  // ---------------------------------------------------------- dialogs, the select list, Type text…

  dialogShown() {
    const d = this.stage === "panel" && this.channel?.isOpen ? this.state?.dialog : null;
    if (!d) return null;
    if (this.answered && this.answered.key === dialogKey(d) && Date.now() - this.answered.at < 1500) return null;
    return d;
  }

  answerDialog(accept, cx) {
    const d = this.dialogShown();
    if (!d) return;
    const text = d.type === "prompt" && accept ? this.prompt.value() : null;
    this.channel?.send({ t: "dialog", accept, text });
    this.answered = { key: dialogKey(d), at: Date.now() };
    this.dialogFocusDue = false;
    if (this.keyboardOwner() !== "elsewhere") this.focusPage(); // else it stays where you type
    safeNotify(cx);
  }

  openSelect(msg) {
    const options = Array.isArray(msg.options) ? msg.options.slice(0, 2000) : [];
    const selected = Number.isInteger(msg.selected) ? msg.selected : -1;
    const at = selected >= 0 && !options[selected]?.disabled ? selected : K.stepOption(options, -1, "down");
    this.select = { options, selected, at, rect: msg.rect ?? { x: 0, y: 0, w: 0, h: 0 }, typed: "", typedAt: 0 };
    this.typing = false;
    this.listHandle.focus();
    this.scrollSelect();
  }

  scrollSelect() {
    const sel = this.select;
    if (!sel) return;
    const row = K.selectRows(sel.options).findIndex((r) => r.kind === "option" && r.index === sel.at);
    if (row >= 0) this.listScroll.scroll_to_item(row);
  }

  chooseSelect(index, cx) {
    this.channel?.send({ t: "select", index });
    this.select = null;
    this.focusPage();
    safeNotify(cx);
  }

  selectKey(e, cx) {
    const sel = this.select;
    if (!sel) return;
    cx.stop_propagation();
    const k = e.key;
    if (k === "escape") { this.chooseSelect(null, cx); return; }
    if (k === "enter" || k === "space") { if (sel.at >= 0 && !sel.options[sel.at]?.disabled) this.chooseSelect(sel.at, cx); return; }
    if (k === "up" || k === "down" || k === "home" || k === "end") sel.at = K.stepOption(sel.options, sel.at, k);
    else if (e.key_char && !e.modifiers?.platform && !e.modifiers?.control) {
      const now = Date.now();
      sel.typed = now - sel.typedAt > 700 ? e.key_char : sel.typed + e.key_char;
      sel.typedAt = now;
      sel.at = K.jumpOption(sel.options, sel.at, sel.typed);
    } else return;
    this.scrollSelect();
    safeNotify(cx);
  }

  openTyping(cx) {
    if (!this.live()) return;
    this.typing = true;
    this.select = null;
    this.typeText.set_value("");
    this.typeText.focus();
    safeNotify(cx);
  }

  closeTyping(cx) {
    this.typing = false;
    this.focusPage();
    safeNotify(cx);
  }

  submitTyping(cx) {
    const text = this.typeText.value();
    if (text && this.live() && !this.insertText(text)) return;
    this.typeText.set_value("");
    this.typing = false;
    this.focusPage();
    safeNotify(cx);
  }

  chooseFiles(multiple) {
    // After the test command picker:off (a scratch app's test), its files: command answers:
    // Herdr's picker would open a window on screen.
    if (this.pickerOff) { this.chooserWaiting = { multiple }; return; }
    if (this.choosing) return;
    this.choosing = true;
    this.acx.spawn(async (cx) => {
      let paths = null;
      try { paths = await pickFiles({ multiple }); } catch (e) { log(`file picker failed: ${errText(e)}`); }
      this.choosing = false;
      this.channel?.send({ t: "files", paths: Array.isArray(paths) && paths.length ? paths : null });
      this.focusPage();
      safeNotify(cx);
    });
  }

  // ---------------------------------------------------------- chips

  chip(text) {
    this.localChips = [...this.localChips, { id: `l${++this.chipSeq}`, text: String(text), action: null, actionLabel: "", local: true, until: Date.now() + 6000 }].slice(-MAX_CHIPS);
  }

  chips() {
    const page = (this.stage === "panel" ? this.state?.chips ?? [] : []).filter((c) => c?.id && !this.dismissed.has(c.id));
    return [...page, ...this.localChips].slice(-MAX_CHIPS);
  }

  chipAction(c, cx) {
    if (c.action && typeof c.action.t === "string") this.channel?.send(c.action);
    this.dismissChip(c, cx);
  }

  // A page's chip goes at once here, and from the helper's state too (its "dismiss"), so a
  // reconnect doesn't bring it back.
  dismissChip(c, cx) {
    if (c.local) this.localChips = this.localChips.filter((x) => x.id !== c.id);
    else { this.dismissed.add(c.id); this.channel?.send({ t: "dismiss", id: c.id }); }
    safeNotify(cx);
  }

  // ---------------------------------------------------------- full width (as review-me does it)

  isWide() { return findNode(layout(), "main")?.hidden === true; }

  toggleWide() {
    const root = layout(), main = findNode(root, "main"), panel = findNode(root, "panel");
    if (!main || !panel) { this.chip("This layout has no terminals to cover."); return; }
    if (main.hidden) {
      run("layout.show", { id: "main" });
      // Back beside the terminals at 900 px (or the width it had), leaving them at least 360 px.
      const px = Math.round(Math.min(this.panelWidth ?? 900, Math.max(280, this.width - 360)));
      run("layout.resize", { id: "panel", px });
    } else {
      this.panelWidth = panel.size?.px ?? null;
      run("layout.hide", { id: "main" });
      run("layout.resize", { id: "panel", weight: 1 });
    }
  }

  // ---------------------------------------------------------- files: stats, test state

  async writeJson(name, obj) {
    const path = `${dataDir()}/${name}`, text = `${JSON.stringify(obj, null, 1)}\n`;
    let expected = this.written.has(name) ? this.written.get(name) : await readTextFile(path).catch(() => null);
    for (let attempt = 0; attempt < 2; attempt++) {
      try { await writeTextFile(path, text, expected); this.written.set(name, text); return; } catch { expected = await readTextFile(path).catch(() => null); }
    }
  }

  // Every 5 s while shown, for the person trying the preview (no URLs or text).
  writeStats() {
    const now = Date.now(), s = this.stats, secs = Math.max(0.001, (now - s.since) / 1000);
    const clicks = [...s.clicks].sort((a, b) => a - b);
    const q = (p) => (clicks.length ? clicks[Math.min(clicks.length - 1, Math.floor(p * clicks.length))] : null);
    this.rate = Math.round((s.frames / secs) * 10) / 10;
    const out = {
      at: now, view: this.channel?.view ?? null, key: this.browser?.key ?? null, transport: this.transport,
      status: this.state?.status ?? null, channel: this.channel?.status ?? null,
      framesPerSec: this.rate, clickToFrameMs: { n: clicks.length, p50: q(0.5), p95: q(0.95), max: clicks.length ? clicks[clicks.length - 1] : null },
      zoom: this.zoom, area: { w: Math.round(this.area.width), h: Math.round(this.area.height) }, viewport: geo.viewport(this.area),
      layers: stack.drawnLayers(this.layers).length, notResponding: this.notResponding,
    };
    this.stats = { frames: 0, since: now, clicks: [] };
    this.writeJson("stats-mod.json", out).catch(() => {});
  }

  async testState() {
    const top = stack.topLayer(this.layers);
    const out = {
      at: Date.now(), view: this.channel?.view ?? null, key: this.browser?.key ?? null, stage: this.stage, busy: this.busy,
      status: this.state?.status ?? null, channel: this.channel?.status ?? null, transport: this.transport,
      frameSeq: top?.seq ?? null, layers: stack.drawnLayers(this.layers).map((l) => ({ seq: l.seq, cssW: l.cssW, cssH: l.cssH, still: l.still })),
      stacks: this.layers.stacks.length, rate: this.rate, viewport: geo.viewport(this.area), area: { w: Math.round(this.area.width), h: Math.round(this.area.height) },
      zoom: this.zoom, scale: geo.scaleFor(this.area), visible: this.visible, active: this.active, shown: this.shown, forceVisible: this.forceVisible,
      keyboard: this.keyboardOwner(), notResponding: this.notResponding, pageBusy: this.pageBusy, pageHung: this.pageHung, stalled: Boolean(this.state?.stalled), loading: Boolean(this.state?.loading),
      focusedTerminal: (() => { try { return focused()?.terminal ?? null; } catch { return null; } })(), kbInside: this.kb.inside, pointerIn: this.pointerIn, load: LOADED_AT, live: LIVE.size,
      canBack: Boolean(this.state?.canBack), canForward: Boolean(this.state?.canForward), editable: Boolean(this.state?.editable), cursor: this.state?.cursor ?? null,
      // Whether the address field shows the page's URL (never the URL itself: tests log this).
      urlBlank: isBlankPage(this.state?.url), addressShowsUrl: this.address.value() === displayUrl(this.state?.url ?? null), editingAddress: this.editingAddress,
      card: (({ title, quiet, buttons }) => ({ title: title ?? null, quiet: quiet ?? null, buttons: (buttons ?? []).map((b) => b.id) }))(this.stateCard() ?? {}),
      dialog: this.state?.dialog?.type ?? null, chooser: this.chooserWaiting ?? null, select: this.select ? this.select.options.length : null, typing: this.typing,
      chips: this.chips().length, chipIds: this.chips().map((c) => c.id), wide: this.panel ? this.isWide() : null, keysBound: KEYS.bound.size, keysRefused: KEYS.refused.size,
      helper: HELPER.info ? { pid: HELPER.info.pid, build: HELPER.info.build ?? null } : null, helperError: Boolean(HELPER.error),
    };
    console.log(`[${MOD}] state ${JSON.stringify(out)}`);
    await this.writeJson("test-state.json", out);
  }

  // Only while $HERDR_APP_HOME/data/dev-tools-browser/test-commands exists (a scratch app's):
  // dev-tools-browser.<name>[:<argument>…], each argument URL-encoded. Points are page CSS px.
  async testCommand(command, cx) {
    const cut = command.indexOf(":"), name = cut < 0 ? command : command.slice(0, cut);
    const raw = cut < 0 ? "" : command.slice(cut + 1);
    const rest = decodeURIComponent(raw), args = raw ? raw.split(":").map((a) => decodeURIComponent(a)) : [];
    const num = (i, d = 0) => (args[i] !== undefined && args[i] !== "" && Number.isFinite(Number(args[i])) ? Number(args[i]) : d);
    const mouse = (button, x, y, clicks) => {
      if (button === "left" && this.clickAt === null) this.clickAt = Date.now();
      this.channel?.sendEvent({ k: "down", x, y, button, clicks, mods: 0 });
      this.channel?.sendEvent({ k: "up", x, y, button, clicks, mods: 0 });
    };
    switch (name) {
      case "url": this.address.set_value(rest); this.submitAddress(cx); break;
      case "click": { const n = Math.max(1, Math.min(3, num(2, 1))); for (let i = 1; i <= n; i++) mouse("left", num(0), num(1), i); break; }
      case "rclick": mouse("right", num(0), num(1), 1); break;
      case "move": this.channel?.sendEvent({ k: "move", x: num(0), y: num(1), buttons: 0, mods: 0 }); this.pointerIn = true; break;
      case "leave": this.leave(); break;
      case "drag": {
        const [x1, y1, x2, y2] = [num(0), num(1), num(2), num(3)];
        this.channel?.sendEvent({ k: "down", x: x1, y: y1, button: "left", clicks: 1, mods: 0 });
        for (let i = 1; i <= 8; i++) {
          this.channel?.sendEvent({ k: "move", x: round2(x1 + ((x2 - x1) * i) / 8), y: round2(y1 + ((y2 - y1) * i) / 8), buttons: 1, mods: 0 });
          await cx.sleep(16);
        }
        this.channel?.sendEvent({ k: "up", x: x2, y: y2, button: "left", clicks: 1, mods: 0 });
        break;
      }
      case "wheel": { const box = this.pageBox(); this.channel?.sendEvent({ k: "wheel", x: round2(box.w / 2), y: round2(box.h / 2), dx: num(0), dy: num(1), mods: 0 }); break; }
      case "key": {
        const chord = K.canonical(rest);
        const bound = [...KEYS.actions.values()].filter((a) => a.chord === chord).pop();
        if (bound?.kind === "held") this.held(bound);
        else if (bound?.kind === "browser") this.browserKey(bound.name);
        else this.pageKey(K.keyFromChord(rest), cx);
        break;
      }
      case "text": for (const e of K.keysForText(rest)) this.pageKey(e, cx); break;
      case "insert": this.channel?.send({ t: "insert", text: rest }); break;
      case "back": case "forward": case "reload": this.nav(name); break;
      case "wide": this.toggleWide(); break;
      case "dialog": {
        const text = args.length > 1 ? args.slice(1).join(":") : null;
        if (text !== null && this.state?.dialog?.type === "prompt") this.prompt.set_value(text);
        this.answerDialog(args[0] === "accept", cx);
        break;
      }
      case "select": this.chooseSelect(rest === "" || rest === "null" ? null : num(0), cx); break;
      case "files": {
        const paths = rest === "" || rest === "null" ? null : rest.trim().startsWith("[") ? JSON.parse(rest) : rest.split("\n").filter(Boolean);
        this.channel?.send({ t: "files", paths });
        this.chooserWaiting = null;
        break;
      }
      case "picker": this.pickerOff = args[0] === "off"; break;
      case "card": { const b = this.stateCard()?.buttons?.find((x) => x.id === rest); if (b) await b.run(cx); else log(`no card button ${rest}`); break; }
      case "chip": { const c = this.chips().find((x) => x.id === rest); if (c?.action) this.chipAction(c, cx); else if (c) this.dismissChip(c, cx); break; }
      case "forceVisible": this.forceVisible = args[0] === "on" ? true : args[0] === "off" ? false : null; this.checkVisible(cx); break;
      case "state": await this.testState(); break;
      default: log(`unknown test command ${name}`);
    }
  }

  // ---------------------------------------------------------- drawing

  render(cx) {
    const t = theme();
    const zoom = Number(settings().zoom) || 1;
    this.zoom = zoom;
    if (this.ready) {
      this.takeIntent(cx);
      this.takeChanged(cx);
      this.checkVisible(cx);
    }
    let root = ui.frame(t, this.panel).id("browser-root").relative()
      .key_context(K.CONTEXT)
      .on_size_change((size) => { this.width = size.width / (Number(settings().zoom) || 1); })
      .on_key_down((e, cx) => this.rootKey(e, cx))
      .child(this.header(t))
      .child(this.toolbar(t))
      .child(this.pageArea(t, zoom));
    for (const [name, a] of KEYS.actions) root = root.on_action(name, (_e, cx) => this.keyAction(a, cx));
    return root;
  }

  takeIntent(cx) {
    const intent = shared(INTENT);
    if (!intent || typeof intent !== "object" || intent.at === this.usedIntentAt || !(Date.now() - Number(intent.at) < 10000)) return;
    const active = spaces().find((s) => s.active);
    if (!active || intent.space !== active.id) return;
    this.usedIntentAt = intent.at;
    this.pendingIntent = intent;
    this.act(cx, (cx) => this.useIntent(intent, cx));
  }

  takeChanged(cx) {
    const changed = shared(CHANGED);
    if (!changed || typeof changed !== "object" || changed.at === this.seenChangedAt) return;
    this.seenChangedAt = changed.at;
    if (this.shown && !this.pendingIntent) this.act(cx, (cx) => this.refresh(cx));
  }

  name() {
    return this.browser?.name || (this.place?.cwd ? baseName(this.place.cwd) : "");
  }

  header(t) {
    const wide = this.panel && this.isWide();
    const busy = { starting: "Starting…", moving: "Moving into Herdr…", movingOut: "Moving to a Chrome window…", showing: "Showing the Chrome window…" }[this.busy] ?? "";
    return ui.header(t, {
      title: "Browser",
      context: this.name(),
      busy,
      view: [
        ui.iconButton("browser-window", "external", "Move to a Chrome window (pages reload)", (_e, cx) => this.moveOut(cx), t, { enabled: this.stage === "panel" && !this.busy }),
        this.panel && ui.iconButton("browser-wide", wide ? "exit-full" : "full", wide ? "Exit full width" : "Full width", (_e, cx) => { this.toggleWide(); safeNotify(cx); }, t),
      ],
    });
  }

  toolbar(t) {
    const st = this.state, live = this.live();
    const loading = live && Boolean(st?.loading);
    const spin = loading && Date.now() - this.loadingSince >= 150;
    return ui.toolbar(t)
      .child(ui.iconButton("browser-back", "chevron-left", "Back", () => this.nav("back"), t, { enabled: live && Boolean(st?.canBack) }))
      .child(ui.iconButton("browser-forward", "chevron-right", "Forward", () => this.nav("forward"), t, { enabled: live && Boolean(st?.canForward) }))
      .child(loading
        ? ui.iconButton("browser-stop", "x", "Stop loading", () => this.nav("stop"), t)
        : ui.iconButton("browser-reload", "refresh", "Reload (⌘R)", () => this.nav("reload"), t, { enabled: this.canNav() }))
      .child(div().id("browser-address").flex_1().min_w(0).h(28).px(8).gap(6).flex().items_center().rounded(6).border_1()
        .border_color(this.editingAddress ? t.accent : t.border).bg(t.chrome ?? t.surface)
        .child(div().flex_1().min_w(0).child(Input.new(this.address).w_full().text_size(12)))
        .when(spin, (e) => e.child(svg(SPINNER).size(12).flex_none().text_color(t.dim).spin(900))))
      .child(ui.button("browser-type", [ui.icon("pencil", 14), "Type text…"], (_e, cx) => this.openTyping(cx), t,
        { kind: "ghost", enabled: live, tip: "Type into the page through Herdr's own text field: accents, IME, dictation" }));
  }

  // What covers the page area instead of (or over) the page, or null for the page alone.
  // quiet: a line on the theme's background (over the last frame, if there is one).
  stateCard() {
    const name = this.name(), the = name ? `the ${name} browser` : "the browser", The = name ? `The ${name} browser` : "The browser";
    const open = { id: "open", label: "Open browser", kind: "primary", run: (cx) => this.openBrowser(cx) };
    // While the channel is down: reload as soon as it's back, and try it now.
    const reload = { id: "reload", label: "Reload", run: () => { this.nav("reload"); if (this.channel?.status === "down") this.channel.retryNow(); } };
    const reconnect = { id: "reconnect", label: "Reconnect", kind: "primary", run: (cx) => this.reconnect(cx) };
    const moveOut = { id: "move-out", label: "Move to a Chrome window", run: (cx) => this.moveOut(cx) };
    // One line from the press to the page: Starting… for a start, else Opening…; a Chrome that
    // went while it showed (quit from a terminal, crashed, restarting) is looked for up to 10 s.
    const opening = this.startingNow ? `Starting ${the}…` : `Opening ${the}…`;
    const lost = this.chromeLost ? `Looking for ${the}…` : opening;
    switch (this.stage) {
      case "idle": case "checking": return { quiet: opening };
      case "problem": return { title: this.problemInfo?.title ?? "", detail: this.problemInfo?.detail ?? "" };
      case "starting": return { quiet: `Starting ${the}…` };
      case "moving": return { quiet: `Moving ${the} into Herdr. Pages reload.` };
      case "movingOut": return { quiet: `Moving ${the} to a Chrome window. Pages reload.` };
      case "stopped": return { title: `${The} isn't running`, detail: "It opens with its own profile: what you sign in to stays signed in.", buttons: [open] };
      case "window": return {
        title: "This browser is a Chrome window", detail: "Move it into Herdr (its pages reload), or bring its window to the front.",
        buttons: [{ id: "move-in", label: "Move into Herdr (pages reload)", kind: "primary", run: (cx) => this.moveIn(cx) }, { id: "show-window", label: "Show the Chrome window", run: (cx) => this.showChromeWindow(cx) }],
      };
      case "failed": {
        const what = this.failure?.what;
        const title = what === "movingOut" ? `Couldn't move ${the} to a Chrome window` : what === "moving" ? `Couldn't move ${the} into Herdr` : what === "status" ? `Couldn't check ${the}` : `Couldn't start ${the}`;
        return { title, detail: this.failure?.error ?? "", buttons: [{ id: "retry", label: "Try again", kind: "primary", run: (cx) => this.retry(cx) }] };
      }
      default: break;
    }
    const ch = this.channel, st = this.state, frames = stack.drawnLayers(this.layers).length > 0;
    if (!ch || ch.status === "idle" || ch.status === "connecting") return { quiet: opening, over: frames };
    if (ch.status === "retrying") return { quiet: "Reconnecting…", over: frames };
    if (ch.status === "down") return { title: `Herdr lost its connection to ${the}`, detail: ch.error || "", buttons: [reconnect, reload, moveOut], dim: frames };
    if (!st || st.status === "connecting" || st.status === "window") return { quiet: lost, over: frames };
    if (st.status === "quit") return { title: `${The} quit`, buttons: [open], dim: frames };
    if (st.status === "crashed") return { title: "This page crashed", buttons: [{ ...reload, kind: "primary" }], dim: frames };
    if (st.status === "error") return { title: `Couldn't show ${the}`, detail: st.error ?? "", buttons: [reconnect], dim: frames };
    if (this.notResponding) return { title: `Herdr lost its connection to ${the}`, detail: "Nothing came back from it for a few seconds.", buttons: [reconnect, moveOut], dim: true };
    if (this.pageHung) return { title: "This page isn't responding", detail: "A click or key has waited on it for several seconds. Reload ends what it runs, then reloads it.", buttons: [{ ...reload, kind: "primary" }, moveOut], dim: true };
    // Busy for a moment (a build, a big render): a line over it; what you do still goes in order.
    if (this.pageBusy) return { quiet: "The page is busy…", over: true, pill: true };
    return null;
  }

  pageArea(t, zoom) {
    const f = geo.scaleFor(this.area);
    const shownCard = this.stateCard();
    const card = shownCard?.pill ? null : shownCard; // a pill lets the page be used
    const live = this.live();
    const dialog = this.dialogShown();
    const sel = live ? this.select : null;
    const chips = this.chips();
    let page = div().id("browser-page").absolute().inset_0().overflow_hidden()
      .track_focus(this.pageHandle)
      .on_mouse_down("left", (e, cx) => this.press("left", e, cx))
      .on_mouse_down("right", (e, cx) => this.press("right", e, cx))
      .on_mouse_down("middle", (e, cx) => this.press("middle", e, cx))
      .on_mouse_down("back", (e, cx) => this.press("back", e, cx))
      .on_mouse_down("forward", (e, cx) => this.press("forward", e, cx))
      .on_window_mouse_up("left", (e) => this.release("left", e))
      .on_window_mouse_up("right", (e) => this.release("right", e))
      .on_window_mouse_up("middle", (e) => this.release("middle", e))
      .on_mouse_move((e) => this.hover(e))
      .on_window_mouse_move((e) => this.drag(e))
      .on_scroll_wheel((e, cx) => this.wheel(e, cx))
      .on_key_down((e, cx) => this.pageKeyDown(e, cx))
      .children(stack.drawnLayers(this.layers).map((l) => {
        const b = geo.drawBox(l, f, zoom);
        return image(l.file).absolute().top(b.top).left(b.left).w(b.w).h(b.h);
      }));
    page = live && !card && !dialog ? withCursor(page, this.state?.cursor) : page.cursor_default();
    return div().id("browser-page-area").relative().flex_1().min_h(0).w_full().overflow_hidden().bg(t.background)
      .on_size_change((size, cx) => this.onArea(size, cx))
      .child(page)
      .when(live && !card && this.pageHandle.is_focused(), (e) => e.child(div().absolute().inset_0().border_1().border_color(t.accent)))
      .when(Boolean(shownCard), (e) => e.child(this.cardView(shownCard, t)))
      .when(!card && Boolean(dialog), (e) => e.child(this.dialogView(dialog, t)))
      .when(!card && !dialog && Boolean(sel), (e) => e.child(this.selectView(sel, t, f, zoom)))
      .when(!card && !dialog && this.typing && live, (e) => e.child(this.typingView(t)))
      .when(chips.length > 0, (e) => e.child(this.chipsView(chips, t)));
  }

  onArea(size, cx) {
    if (Math.abs(size.width - this.area.width) < 1 && Math.abs(size.height - this.area.height) < 1) return;
    this.area = { width: size.width, height: size.height };
    const v = geo.viewport(this.area);
    this.channel?.send({ t: "size", w: v.w, h: v.h });
    safeNotify(cx);
  }

  // Over the page: a press there goes no further.
  cover(child, { dim = false, top = false } = {}) {
    return div().absolute().inset_0().flex().justify_center()
      .when(top, (e) => e.items_start().pt(24))
      .when(!top, (e) => e.items_center())
      .when(dim, (e) => e.bg("#00000066"))
      .on_mouse_down("left", stop).on_mouse_down("right", stop).on_mouse_down("middle", stop)
      .on_scroll_wheel(stop)
      .child(child);
  }

  box(t, width) {
    return v_flex().w(width).min_w(0).p(16).gap(10).rounded(10).bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_lg();
  }

  cardWidth(max = 460) {
    return Math.max(240, Math.min(max, this.area.width / this.zoom - 32));
  }

  cardView(card, t) {
    if (card.quiet) {
      const line = h_flex().gap(8).items_center().text_color(t.muted).text_size(13)
        .child(svg(SPINNER).size(14).flex_none().text_color(t.dim).spin(900))
        .child(card.quiet);
      if (card.over) {
        return div().absolute().top(12).left_0().right_0().flex().justify_center()
          .child(h_flex().h(30).px(12).rounded(15).bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_md().child(line));
      }
      return this.cover(line);
    }
    const box = this.box(t, this.cardWidth())
      .child(div().font_semibold().child(card.title))
      .when(Boolean(card.detail), (e) => e.child(div().text_size(12).text_color(t.muted).whitespace_normal().child(card.detail)))
      .when((card.buttons ?? []).length > 0, (e) => e.child(h_flex().gap(8).pt(4)
        .children(card.buttons.map((b) => ui.button(`browser-card-${b.id}`, b.label, (_e, cx) => { b.run(cx); safeNotify(cx); }, t, { kind: b.kind ?? "secondary" })))));
    return this.cover(box, { dim: Boolean(card.dim) });
  }

  dialogView(d, t) {
    const host = hostOf(this.state?.url);
    const leave = d.type === "beforeunload";
    const title = leave ? "Leave this page?" : host ? `${host} says` : "This page says";
    const message = String(d.message ?? "").slice(0, 2000);
    const ok = leave ? "Leave" : "OK", cancel = leave ? "Stay" : "Cancel";
    const box = this.box(t, this.cardWidth(520)).id("browser-dialog")
      .track_focus(this.cardHandle)
      .on_key_down((e, cx) => {
        if (e.key === "enter") { cx.stop_propagation(); this.answerDialog(true, cx); }
        else if (e.key === "escape") { cx.stop_propagation(); this.answerDialog(d.type === "alert", cx); }
      })
      .child(div().font_semibold().child(title))
      .when(Boolean(message) && !leave, (e) => e.child(div().id("browser-dialog-message").max_h(240).overflow_y_scroll().text_size(13).whitespace_normal().child(message)))
      .when(leave, (e) => e.child(div().text_size(12).text_color(t.muted).child("Changes you made may not be saved.")))
      .when(d.type === "prompt", (e) => e.child(div().h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.accent).bg(t.background)
        .child(Input.new(this.prompt).w_full().text_size(12))))
      .child(h_flex().gap(8).pt(4).justify_end()
        .when(d.type !== "alert", (e) => e.child(ui.button("browser-dialog-cancel", cancel, (_e, cx) => this.answerDialog(false, cx), t)))
        .child(ui.button("browser-dialog-ok", ok, (_e, cx) => this.answerDialog(true, cx), t, { kind: "primary" })))
      .child(div().text_size(11).text_color(t.dim).child(d.type === "alert" ? "Enter or Esc closes it" : `Enter: ${ok} · Esc: ${cancel}`));
    return this.cover(box, { dim: true });
  }

  selectView(sel, t, f, zoom) {
    const rows = K.selectRows(sel.options);
    const z = zoom;
    const box = geo.listBox(sel.rect, { f, off: { x: 0, y: 0 }, area: this.area }, rows.length, { rowH: 28 * z, pad: 6 * z, maxH: 320 * z, minW: 160 * z });
    const list = v_flex().id("browser-select").absolute().left(box.left / z).top(box.top / z).w(box.width / z).h(box.height / z)
      .p(6).rounded(8).bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_lg().text_size(13)
      .overflow_y_scroll().track_scroll(this.listScroll)
      .track_focus(this.listHandle)
      .on_key_down((e, cx) => this.selectKey(e, cx))
      .on_mouse_down("left", stop)
      .children(rows.map((r, i) => (r.kind === "group"
        ? div().id(`browser-select-g${i}`).h(28).flex_none().px(8).flex().items_center().text_size(11).font_semibold().text_color(t.dim).child(r.label)
        : h_flex().id(`browser-select-o${r.index}`).h(28).flex_none().px(8).gap(6).items_center().rounded(5)
          .text_color(r.disabled ? t.dim : t.foreground)
          .when(r.index === sel.at, (e) => e.bg(t.selected))
          .when(!r.disabled, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.chooseSelect(r.index, cx)))
          .child(div().w(14).flex_none().text_color(t.accent).child(r.index === sel.selected ? "✓" : ""))
          .child(div().flex_1().min_w(0).truncate().child(r.label || " ")))));
    // A press beside the list closes it, choosing nothing.
    return div().absolute().inset_0()
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.chooseSelect(null, cx); })
      .on_mouse_down("right", stop)
      .on_scroll_wheel(stop)
      .child(list);
  }

  typingView(t) {
    const field = Boolean(this.state?.editable);
    const box = this.box(t, this.cardWidth(520))
      .child(div().font_semibold().child("Type text"))
      .child(div().text_size(12).text_color(t.muted).whitespace_normal().child("Herdr's own text field, for accents, dead keys, IME and dictation. Enter types it into the page's focused field."))
      .when(!field, (e) => e.child(div().text_size(12).text_color(t.warning ?? t.accent).whitespace_normal().child("No field in the page has the keyboard: Cancel, click the field, then Type text… again.")))
      .child(div().h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.accent).bg(t.background)
        .child(Input.new(this.typeText).w_full().text_size(12)))
      .child(h_flex().gap(8).pt(4).justify_end()
        .child(ui.button("browser-type-cancel", "Cancel", (_e, cx) => this.closeTyping(cx), t))
        .child(ui.button("browser-type-insert", "Type it", (_e, cx) => this.submitTyping(cx), t, { kind: "primary" })))
      .child(div().text_size(11).text_color(t.dim).child("Enter types it · Esc closes"));
    return this.cover(box, { top: true });
  }

  chipsView(chips, t) {
    return v_flex().absolute().bottom(16).left_0().right_0().items_center().gap(6)
      .children(chips.map((c) => {
        const id = safeId(c.id);
        return h_flex().id(`browser-chip-${id}`).max_w(Math.max(240, this.area.width / this.zoom - 48)).h(32).pl(12).pr(4).gap(6).items_center().rounded(16)
          .bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_md().text_size(12)
          .on_mouse_down("left", stop).on_mouse_down("right", stop).on_mouse_down("middle", stop)
          .on_scroll_wheel(stop)
          .child(div().min_w(0).truncate().child(String(c.text ?? "")))
          .when(Boolean(c.action), (e) => e.child(ui.button(`browser-chip-do-${id}`, c.actionLabel || "Show", (_e, cx) => this.chipAction(c, cx), t, { kind: "ghost" })))
          .child(ui.iconButton(`browser-chip-x-${id}`, "x", "Dismiss", (_e, cx) => this.dismissChip(c, cx), t));
      }));
  }
}
