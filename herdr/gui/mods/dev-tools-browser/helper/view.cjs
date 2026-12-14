// dev-tools-browser helper: one panel view (a copy of the Browser panel) and the page it shows.
//
// hello -> connect to that Chrome -> pick the shown tab (the one this key showed last, else the
// page whose document is visible, else the first page, else a new tab) -> attach a flat session
// and set it up (user agent, Page/Runtime, WebAuthn without UI, focus emulation, the isolated
// world for cursor/editable reports, file chooser interception, the viewport by
// Browser.setContentsSize, history) -> stream frames while the view is visible.
//
// Frames: screencast JPEG casts paced by ack gaps per rate state, Chrome's echo dropped by
// SHA-1, a sharp still (captureScreenshot) once the page is quiet; each written to a temp name,
// renamed, then announced app-relative. The log never holds URLs, titles or typed text.
"use strict";
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { InputQueue, keyActions, META } = require("./input.cjs");
const { FramePipeline, RATES, rateState, frameName, imageSize, pruneList, SCROLL_MS } = require("./frames.cjs");
const { WORLD, BINDING, PAGE_SCRIPT, SELECT_INFO, SELECT_CHOOSE, SELECTION_TEXT, REFRESH } = require("./scripts.cjs");

const KEY_RE = /^[a-z0-9][a-z0-9-]{0,119}$/;
const MIN_W = 500, MIN_H = 288, MAX_SIDE = 7680;
const SIZE_DEBOUNCE_MS = 100;
const FOLLOW_MS = 2000;
const GONE_VIEW_MS = 3000;
const MAX_COPIED = 3 * 1024 * 1024; // a copied selection's bytes in one line (the panel takes 4 MiB)
const noop = () => {};
const sha1 = (s) => crypto.createHash("sha1").update(s).digest("hex");
const short = (s, n) => { const t = String(s ?? ""); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const round2 = (n) => Math.round(n * 100) / 100;
const finite = (v) => typeof v === "number" && Number.isFinite(v);
function withTimeout(p, ms, fallback = null) {
  let timer;
  return Promise.race([
    Promise.resolve(p).catch(() => fallback),
    new Promise((r) => { timer = setTimeout(() => r(fallback), ms); }),
  ]).finally(() => clearTimeout(timer));
}

class View {
  constructor(host, id) {
    this.host = host;
    this.id = id;
    this.key = null;
    this.port = null;
    this.name = "";
    this.size = { w: 1000, h: 700 };
    this.visible = false;  // streamed to: what the panel asked, unless it went silent
    this.active = false;
    this.want = { visible: false, active: false }; // what the panel last asked
    this.lastUpAt = Date.now(); // the panel's last message
    this.beats = false;    // it sends `alive` (older panels don't: never taken for silent)
    this.silent = false;   // it sent `alive`, then nothing for host.silentMs: not streamed to
    this.browser = null;
    this.session = null;   // {id, targetId, cdp, contexts, windowId, mainFrameId, casting, castScale, applied, uaApplied, uaDone, ownSize}
    this.navGen = 0;       // the newest nav message wins over one still waiting for the user agent
    this.attachGen = 0;
    this.attaching = false;
    this.down = null;
    this.st = { status: "connecting", url: "", title: "", loading: false, canBack: false, canForward: false, cursor: "default", editable: false, error: null, stalled: false };
    this.dialog = null;
    this.chips = new Map(); // id -> {id, text, action, actionLabel, until}
    this.downloadPaths = new Map();
    this.selectOpen = false;
    this.selectCtx = null;
    this.chooser = null;
    this.backStack = [];
    this.backTitles = new Map();
    this.preferOnShow = null;
    this.lastInputAt = -Infinity;
    this.lastScrollAt = -Infinity;
    this.castScale = 2;
    this.dpr = 2;
    this.files = [];        // [{name, at, dir}] written by this view, oldest first
    this.held = new Set();  // names the panel draws
    this.lastFrame = null;
    this.inputAt = null;    // the first input not yet followed by a frame
    this.lastConnAt = Date.now();
    this.connCount = 0;
    this.writer = { busy: false, next: null };
    this.stateQueued = false;
    this.lastStateJson = "";
    this.sizeTimer = null;
    this.scrollTimer = null;
    this.stats = this.freshStats();

    this.pipeline = new FramePipeline({
      rate: () => RATES[this.rate()],
      ack: (n) => { const s = this.session; if (s && n !== undefined) s.cdp.send("Page.screencastFrameAck", { sessionId: n }, s.id).catch(noop); },
      writeCast: (c) => this.writeCast(c),
      capture: () => this.captureStill(),
      writeStill: (st) => this.writeFrame(st.buf, st.ext, true, st.e),
      settleMs: host.config.stillDelayMs,
    });
    this.queue = new InputQueue({
      send: (method, params) => this.pageSend(method, params),
      ack: (seq) => this.send({ t: "ack", seq }),
      nav: (action) => this.navigate({ action }),
      detectSelect: (x, y) => this.detectSelect(x, y),
      onSelect: (info) => this.openSelect(info),
      blocked: (ev) => this.inputBlocked(ev),
      editable: () => this.st.editable,
      onEvent: (ev) => this.inputEvent(ev),
    });
  }

  freshStats() { return { casts: 0, written: 0, stills: 0, bytes: 0, inputToFrame: [], stillMs: [], since: Date.now() }; }
  log(m) { this.host.log(m); }

  rate() {
    return rateState({ visible: this.visible, active: this.active, now: Date.now(), lastInputAt: this.lastInputAt, lastScrollAt: this.lastScrollAt });
  }

  vw() { return Math.min(MAX_SIDE, Math.max(MIN_W, Math.round(this.size.w))); }
  vh() { return Math.min(MAX_SIDE, Math.max(MIN_H, Math.round(this.size.h))); }

  // ---------------------------------------------------------- connections and messages

  send(msg) {
    const d = this.down;
    if (d && !d.closed) d.send(msg);
  }

  // A (new) down connection: it gets the whole state and the last frame at once.
  setDown(conn) {
    this.down = conn;
    this.flushState(true);
    if (this.lastFrame && this.lastFrame.key === this.key) this.send(this.lastFrame.msg);
    if (this.selectOpen && this.selectMsg) this.send(this.selectMsg);
    if (this.chooser) this.send({ t: "chooser", multiple: this.chooser.multiple });
  }

  connsChanged(count) {
    this.connCount = count;
    if (count === 0) this.lastConnAt = Date.now();
  }

  // Any message from the panel: it still runs (a mod reload leaves the old copy's sockets open
  // but silent).
  heard(msg, now = Date.now()) {
    this.lastUpAt = now;
    if (msg?.t === "alive") this.beats = true;
    if (this.silent) {
      this.silent = false;
      this.log("view: its panel speaks again");
      this.applyVisible();
    }
  }

  message(msg) {
    switch (msg.t) {
      case "alive": return undefined;
      case "hello": return this.hello(msg);
      case "visible": return this.setVisible(msg.visible, msg.active);
      case "size": return this.resize(msg);
      case "input": return this.queue.push(msg.seq, Array.isArray(msg.events) ? msg.events.slice(0, 2000) : []);
      case "nav": return this.navigate(msg);
      case "dialog": return this.answerDialog(msg);
      case "select": return this.choose(msg);
      case "files": return this.giveFiles(msg);
      case "insert": return this.insert(msg);
      case "copy": return this.copy(false);
      case "cut": return this.copy(true);
      case "tab": return this.tab(msg);
      case "holding": return this.holding(msg);
      case "reveal": return this.reveal(msg);
      case "dismiss": if (this.chips.delete(String(msg.id ?? ""))) this.stateChanged(); return undefined;
      default: this.host.counts.unknown++; return undefined; // newer panels may say more
    }
  }

  // ---------------------------------------------------------- state

  snapshot() {
    const s = this.session;
    return {
      t: "state", status: this.st.status, url: this.st.url, title: this.st.title, loading: this.st.loading,
      canBack: this.st.canBack, canForward: this.st.canForward,
      tab: { id: s ? s.targetId : "", title: this.st.title },
      dialog: this.dialog,
      chips: [...this.chips.values()].map(({ id, text, action, actionLabel }) => ({ id, text, action: action ?? null, actionLabel: actionLabel ?? "" })),
      cursor: this.st.cursor, editable: this.st.editable, error: this.st.error, stalled: this.st.stalled,
    };
  }

  set(patch) {
    let changed = false;
    for (const [k, v] of Object.entries(patch)) if (this.st[k] !== v) { this.st[k] = v; changed = true; }
    if (changed) this.stateChanged();
  }

  stateChanged() {
    if (this.stateQueued) return;
    this.stateQueued = true;
    setImmediate(() => { this.stateQueued = false; this.flushState(false); });
  }

  flushState(force) {
    const snap = this.snapshot();
    const json = JSON.stringify(snap);
    if (!force && json === this.lastStateJson) return;
    this.lastStateJson = json;
    this.send(snap);
  }

  addChip({ id, text, action = null, actionLabel = "", ttl = 0 }) {
    this.chips.set(id, { id, text: short(text, 200), action, actionLabel: short(actionLabel, 80), until: ttl ? Date.now() + ttl : 0 });
    this.stateChanged();
  }

  // ---------------------------------------------------------- hello, attach, tabs

  hello(msg) {
    const key = String(msg.key ?? "");
    const port = Number(msg.port);
    this.name = short(msg.name, 120);
    if (msg.size && finite(msg.size.w) && finite(msg.size.h)) this.size = { w: Math.max(1, msg.size.w), h: Math.max(1, msg.size.h) };
    const wasVisible = this.visible;
    this.want = { visible: Boolean(msg.visible), active: Boolean(msg.active) };
    this.visible = this.want.visible && !this.silent;
    this.active = this.want.active && !this.silent;
    if (!KEY_RE.test(key)) { this.set({ status: "error", error: "The browser's profile key isn't valid." }); return; }
    if (!this.host.portAllowed(port)) { this.set({ status: "error", error: `Port ${port} isn't one the browser helper may connect to.` }); return; }
    const b = this.browser;
    const same = this.key === key && this.port === port && b && b.state !== "gone" && (this.session || this.attaching || b.state === "lost");
    if (same) {
      // Re-sent after a reconnect: nothing is re-attached.
      this.scheduleSize();
      if (this.visible && !wasVisible) this.show();
      else if (!this.visible && wasVisible) this.hide();
      this.flushState(true);
      if (this.lastFrame && this.lastFrame.key === this.key) this.send(this.lastFrame.msg);
      return;
    }
    this.detachAll();
    this.key = key;
    this.port = port;
    this.browser = this.host.browserFor(port, key);
    this.browser.views.add(this);
    this.lastFrame = null;
    this.set({ status: "connecting", error: null, url: "", title: "", loading: false, canBack: false, canForward: false, editable: false, cursor: "default" });
    this.attach();
  }

  // Leaves the current browser: no session, no screencast, this key's files go.
  detachAll() {
    this.attachGen++;
    const s = this.session;
    if (s) this.dropSession(s, true);
    this.session = null;
    if (this.browser) { this.browser.views.delete(this); this.host.browserUnused(this.browser); }
    this.browser = null;
    this.pipeline.stop();
    this.deleteFiles(true);
    if (this.key) this.host.framesDone?.(this.key, this); // its folder too, unless another view uses it
    this.chips.clear();
    this.backStack = [];
    this.backTitles.clear();
    this.preferOnShow = null;
    this.dialog = null;
    this.selectOpen = false;
    this.chooser = null;
  }

  async attach() {
    const gen = ++this.attachGen;
    const b = this.browser;
    if (!b) return;
    this.attaching = true;
    try {
      const until = Date.now() + 10000;
      for (;;) {
        try { await b.connect(); break; } catch (e) {
          if (gen !== this.attachGen) return;
          if (Date.now() > until) throw Object.assign(e, { quit: true });
          await new Promise((r) => setTimeout(r, 500));
        }
      }
      // Moved out to a window (⧉, the tab bar's menu, browserc mode window): showing it here
      // would cast and resize that window. The panel asks browserc and shows its card.
      if (b.panel === false) { this.set({ status: "window", error: null, loading: false }); return; }
      // The user agent probe's tab is in front of its window for a moment: picking (which looks
      // at what's visible) and activating wait for it, 3 s at most.
      await withTimeout(b.uaReady, 3000);
      if (gen !== this.attachGen) return;
      const targetId = await this.pickTarget(b);
      if (gen !== this.attachGen) return;
      await this.attachTarget(targetId, gen, { activate: false });
    } catch (e) {
      if (gen !== this.attachGen) return;
      this.log(`view: couldn't attach: ${short(e.message, 160)}`);
      if (e.quit) this.set({ status: "quit", error: null });
      else this.set({ status: "error", error: "Couldn't show this browser's page." });
    } finally {
      if (gen === this.attachGen) this.attaching = false;
    }
  }

  // design.md §4 "Which tab is shown": the tab this key showed last, else the page whose
  // document is visible (the main window's over a popup's; a page that doesn't answer in 1 s
  // has a JS dialog open and stays a candidate), else the first page, else a new tab.
  async pickTarget(b) {
    const pages = b.pages();
    const remembered = this.host.shownFor(this.key);
    if (remembered && pages.some((t) => t.targetId === remembered)) return remembered;
    if (pages.length === 1) return pages[0].targetId;
    if (pages.length) {
      const probes = await Promise.all(pages.map((t) => this.probeVisibility(b, t.targetId)));
      let cands = pages.filter((_, i) => probes[i] === "visible");
      if (!cands.length) cands = pages.filter((_, i) => probes[i] === "timeout");
      if (cands.length > 1) {
        const wins = await Promise.all(pages.map((t) => b.cdp.send("Browser.getWindowForTarget", { targetId: t.targetId }).then((r) => r.windowId, () => null)));
        const count = new Map();
        for (const w of wins) if (w !== null) count.set(w, (count.get(w) ?? 0) + 1);
        const winOf = new Map(pages.map((t, i) => [t.targetId, wins[i]]));
        cands = [...cands].sort((x, y) => (count.get(winOf.get(y.targetId)) ?? 0) - (count.get(winOf.get(x.targetId)) ?? 0));
      }
      return (cands[0] ?? pages[0]).targetId;
    }
    const { targetId } = await b.cdp.send("Target.createTarget", { url: "chrome://newtab/" });
    return targetId;
  }

  async probeVisibility(b, targetId) {
    const cdp = b.cdp;
    let sid = null;
    try {
      ({ sessionId: sid } = await cdp.send("Target.attachToTarget", { targetId, flatten: true }, undefined, { timeout: 2000 }));
      const r = await cdp.send("Runtime.evaluate", { expression: "document.visibilityState", returnByValue: true }, sid, { timeout: 1000 });
      return r?.result?.value === "visible" ? "visible" : "hidden";
    } catch (e) {
      return e.timedOut ? "timeout" : "error";
    } finally {
      if (sid) cdp.send("Target.detachFromTarget", { sessionId: sid }).catch(noop);
    }
  }

  async attachTarget(targetId, gen, { activate = false, fromWindow = null } = {}) {
    const b = this.browser;
    const cdp = b?.cdp;
    if (!cdp) throw new Error("not connected");
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    if (gen !== this.attachGen || b.cdp !== cdp) { cdp.send("Target.detachFromTarget", { sessionId }).catch(noop); return; }
    const s = { id: sessionId, targetId, cdp, contexts: new Map(), windowId: null, mainFrameId: null, casting: false, castScale: 2, applied: null, uaApplied: null, uaDone: false, ownSize: false };
    b.sessions.set(sessionId, (m, p) => this.sessionEvent(s, m, p));
    this.session = s;
    this.queue.resetPointer();
    this.host.rememberShown(this.key, targetId);
    this.dialog = null;
    this.selectOpen = false;
    this.chooser = null;
    const t = b.targets.get(targetId);
    this.set({ status: "live", error: null, title: t?.title ?? "", url: t?.url ?? "", loading: false, editable: false, cursor: "default", stalled: false });
    const send = (m, p, o) => cdp.send(m, p, sessionId, o);
    // The user agent goes before any navigation this helper causes: navigate() waits for it
    // (Chrome's client hints, read once per Chrome version, take tens of ms, or seconds on a busy
    // machine; the probe gives up after 15 s).
    s.uaApplied = b.uaReady.then((ua) => (ua && s.cdp === b.cdp && !s.cdp.closed ? send("Emulation.setUserAgentOverride", { userAgent: ua.userAgent, userAgentMetadata: ua.metadata }) : null))
      .catch((e) => this.host.logOnce(`ua-${b.port}`, `user agent override failed: ${short(e.message, 160)}`))
      .finally(() => { s.uaDone = true; });
    const steps = [
      send("Page.enable"),
      send("Page.setLifecycleEventsEnabled", { enabled: true }),
      send("Runtime.enable"),
      send("WebAuthn.enable", { enableUI: false }).catch((e) => this.host.logOnce("webauthn", `WebAuthn.enable failed: ${short(e.message, 160)}`)),
      send("Runtime.addBinding", { name: BINDING, executionContextName: WORLD }),
      send("Page.addScriptToEvaluateOnNewDocument", { source: PAGE_SCRIPT, worldName: WORLD, runImmediately: true }),
      send("Page.setInterceptFileChooserDialog", { enabled: true }),
      send("Page.getFrameTree").then((r) => { s.mainFrameId = r?.frameTree?.frame?.id ?? null; }),
      send("Page.getNavigationHistory").then((h) => this.history(s, h)),
    ];
    const settled = Promise.allSettled(steps); // handled at once, also when this returns early
    const metrics = send("Page.getLayoutMetrics").then((lm) => {
      const a = lm?.cssContentSize?.width, d = lm?.contentSize?.width;
      const a2 = lm?.cssLayoutViewport?.clientWidth, d2 = lm?.layoutViewport?.clientWidth;
      const r = a > 0 && d > 0 ? d / a : (a2 > 0 && d2 > 0 ? d2 / a2 : NaN);
      if (Number.isFinite(r) && r >= 1 && r <= 4) this.dpr = Math.round(r * 4) / 4;
    });
    const win = cdp.send("Browser.getWindowForTarget", { targetId }).then((r) => { s.windowId = r.windowId; });
    // Chrome draws only the tab in front of its window: the shown tab goes in front first.
    const front = activate || this.visible ? cdp.send("Target.activateTarget", { targetId }).catch(noop) : null;
    await Promise.allSettled([win, metrics, front]);
    if (s !== this.session) return;
    if (fromWindow !== null && s.windowId !== null && s.windowId !== fromWindow) s.ownSize = true; // a popup keeps its own size
    await this.applySize(s, true);
    if (s !== this.session) return;
    if (this.visible) {
      this.focus(s);
      this.castScale = 2;
      this.startCast(s);
      this.pipeline.trigger();
    }
    const results = await settled;
    if (s !== this.session) return;
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed) this.log(`view: ${failed} page set-up call(s) failed`);
    this.refreshScripts(s);
  }

  // After a (re)attach, the isolated world reports cursor and focus afresh.
  refreshScripts(s) {
    const frameId = s.mainFrameId;
    if (!frameId) return;
    this.contextFor(s, frameId).then((ctx) => s.cdp.send("Runtime.callFunctionOn", { functionDeclaration: REFRESH, executionContextId: ctx }, s.id, { timeout: 1000 })).catch(noop);
  }

  dropSession(s, detach) {
    if (this.browser) {
      this.browser.sessions.delete(s.id);
      this.browser.focusOff(this, s, { send: detach && !s.cdp.closed });
    }
    if (detach && !s.cdp.closed) {
      if (s.casting) s.cdp.send("Page.stopScreencast", {}, s.id).catch(noop);
      s.cdp.send("Target.detachFromTarget", { sessionId: s.id }).catch(noop);
    }
    s.casting = false;
  }

  // Shows another tab (followed, a chip's Show, Back).
  switchTo(targetId, { activate = true, follow = false } = {}) {
    const b = this.browser;
    if (!b?.cdp) return;
    const gen = ++this.attachGen;
    const old = this.session;
    const fromWindow = follow && old ? old.windowId : null;
    if (old) this.dropSession(old, true);
    this.session = null;
    this.pipeline.stop();
    this.attaching = true;
    this.attachTarget(targetId, gen, { activate, fromWindow })
      .catch((e) => { if (gen === this.attachGen) { this.log(`view: couldn't switch tabs: ${short(e.message, 160)}`); this.attach(); } })
      .finally(() => { if (gen === this.attachGen) this.attaching = false; });
  }

  tab(msg) {
    const id = String(msg.id ?? "");
    const b = this.browser;
    if (!b || !b.targets.has(id) || !this.session || id === this.session.targetId) return;
    if (msg.action === "back") {
      const i = this.backStack.lastIndexOf(id);
      if (i >= 0) this.backStack.length = i;
      this.backChip();
      this.switchTo(id);
    } else if (msg.action === "show") {
      this.chips.delete(`tab-${id}`);
      this.pushBack(this.session.targetId);
      this.switchTo(id);
    }
    this.stateChanged();
  }

  // The tab shown before a followed or chosen one: "‹ Back to …" takes you there.
  pushBack(fromId) {
    this.backStack.push(fromId);
    this.backTitles.set(fromId, this.st.title);
    this.backChip();
  }

  backChip() {
    const top = this.backStack[this.backStack.length - 1];
    if (!top) { if (this.chips.delete("back")) this.stateChanged(); return; }
    const title = this.backTitles.get(top) || this.browser?.targets.get(top)?.title || "";
    this.addChip({ id: "back", text: "Showing a new tab", actionLabel: `‹ Back to ${short(title, 40) || "the previous page"}`, action: { t: "tab", action: "back", id: top } });
  }

  // The shown tab closed: the tab shown before it if it's still open, else the usual choice.
  backToPrevious() {
    let prev;
    while ((prev = this.backStack.pop()) && !this.browser?.targets.has(prev)) { /* closed too */ }
    this.backChip();
    if (prev) this.switchTo(prev);
    else this.attach();
  }

  // A new page in this browser (Target.targetCreated after the first list).
  targetCreated(t) {
    if (!t || t.type !== "page" || !this.session || this.attaching) return;
    const fromShown = Boolean(t.openerId) && t.openerId === this.session.targetId;
    if (fromShown && this.visible && Date.now() - this.lastInputAt < FOLLOW_MS) {
      // Your click opened it: follow it, with a way back.
      this.pushBack(this.session.targetId);
      this.switchTo(t.targetId, { follow: true });
      return;
    }
    if (!this.visible && !t.openerId) { this.preferOnShow = t.targetId; return; } // e.g. browserc open while hidden
    if (!t.openerId) {
      // Opened on purpose while it shows (browserc open, an agent): shown at once, with a way back
      // (no tab list here, so a chip that times out would strand it).
      this.pushBack(this.session.targetId);
      this.switchTo(t.targetId, { follow: true });
      return;
    }
    this.addChip({ id: `tab-${t.targetId}`, text: fromShown ? "The page opened a new tab" : "A new tab opened", actionLabel: "Show it", action: { t: "tab", action: "show", id: t.targetId }, ttl: 15000 });
  }

  // Its title or URL changed. The URL is read from the history too: a followed tab is attached
  // before it navigates, and its commit can come before the session's Page domain is on (no
  // frameNavigated, and a frameStoppedLoading before getFrameTree answers), which left the
  // address empty. Chrome answers getNavigationHistory itself, so it's cheap.
  targetChanged(t) {
    const s = this.session;
    if (!s || t.targetId !== s.targetId) return;
    this.set({ title: String(t.title ?? "") });
    this.refreshHistory(s);
  }

  targetDestroyed(id) {
    if (this.chips.delete(`tab-${id}`)) this.stateChanged();
    if (this.backStack.includes(id)) { this.backStack = this.backStack.filter((x) => x !== id); this.backTitles.delete(id); this.backChip(); }
    if (this.preferOnShow === id) this.preferOnShow = null;
    const s = this.session;
    if (s && s.targetId === id) {
      this.dropSession(s, false);
      this.session = null;
      this.pipeline.stop();
      this.backToPrevious();
    }
  }

  targetCrashed(id) {
    if (this.session && this.session.targetId === id) this.crashed();
  }

  crashed() {
    if (this.st.status === "crashed") return;
    this.log("view: the shown page crashed");
    this.pipeline.stop();
    if (this.session) this.session.casting = false;
    this.dialog = null;
    this.set({ status: "crashed", loading: false });
  }

  browserLost() {
    if (this.session) this.dropSession(this.session, false);
    this.session = null;
    this.pipeline.stop();
    this.dialog = null;
    this.set({ status: "connecting", loading: false });
  }

  browserBack() { this.attach(); }

  browserGone() {
    this.session = null;
    this.pipeline.stop();
    this.set({ status: "quit", loading: false, error: null });
  }

  // ---------------------------------------------------------- session events

  sessionEvent(s, method, p) {
    if (method === "detached") {
      if (s === this.session) {
        this.session = null;
        this.pipeline.stop();
        // Chrome says "detached" before "destroyed" when a tab closes. Still there a moment
        // later: detached by something else, attach again; gone: back to the tab before it.
        setTimeout(() => {
          if (this.session || this.attaching || !this.browser?.cdp) return;
          if (this.browser.targets.has(s.targetId)) this.switchTo(s.targetId, { activate: false });
          else this.backToPrevious();
        }, 50);
      }
      return;
    }
    if (s !== this.session) return;
    switch (method) {
      case "Page.screencastFrame": return this.onCast(s, p);
      case "Page.frameNavigated": {
        const f = p.frame;
        if (!f || f.parentId) return;
        s.mainFrameId = f.id;
        this.selectOpen = false;
        this.chooser = null;
        this.set({ url: String(f.url ?? "") + String(f.urlFragment ?? ""), editable: false, cursor: "default" });
        if (this.st.status === "crashed") { this.set({ status: "live" }); if (this.visible) { this.castScale = 2; this.startCast(s); } }
        if (this.visible) this.focus(s); // hasFocus() reads false again after a main-frame navigation
        this.refreshHistory(s);
        return;
      }
      case "Page.navigatedWithinDocument":
        if (p.frameId === s.mainFrameId) { this.set({ url: String(p.url ?? "") }); this.refreshHistory(s); }
        return;
      case "Page.frameStartedLoading":
        if (p.frameId === s.mainFrameId) this.set({ loading: true });
        return;
      case "Page.frameStoppedLoading":
        if (p.frameId === s.mainFrameId) { this.set({ loading: false }); this.refreshHistory(s); }
        else if (!s.mainFrameId) this.refreshHistory(s); // before getFrameTree answered (see targetChanged)
        return;
      case "Page.loadEventFired": this.pipeline.trigger(); return;
      case "Page.screencastVisibilityChanged": {
        // Another tab went in front of the shown one, or it came back. Only a change restarts
        // the cast (a start itself reports "visible").
        const wasHidden = s.hiddenByChrome === true;
        s.hiddenByChrome = !p.visible;
        if (p.visible && wasHidden && this.visible) { this.startCast(s); this.pipeline.trigger(); }
        return;
      }
      case "Page.javascriptDialogOpening":
        this.dialog = { type: ["alert", "confirm", "prompt", "beforeunload"].includes(p.type) ? p.type : "alert", message: short(p.message, 2000), defaultPrompt: short(p.defaultPrompt, 2000) };
        this.selectOpen = false;
        this.queue.releaseAll(); // the press or key that opened it won't be answered until it closes
        this.stateChanged();
        return;
      case "Page.javascriptDialogClosed":
        this.dialog = null;
        this.stateChanged();
        if (this.visible) { this.focus(s); this.pipeline.trigger(); }
        return;
      case "Page.fileChooserOpened":
        this.chooser = { backendNodeId: p.backendNodeId, s, multiple: p.mode === "selectMultiple" };
        this.send({ t: "chooser", multiple: this.chooser.multiple });
        return;
      case "Runtime.executionContextCreated": {
        const c = p.context;
        if (c && c.name === WORLD && c.auxData?.frameId) s.contexts.set(c.auxData.frameId, c.id);
        return;
      }
      case "Runtime.executionContextDestroyed":
        for (const [f, id] of s.contexts) if (id === p.executionContextId) s.contexts.delete(f);
        return;
      case "Runtime.executionContextsCleared": s.contexts.clear(); return;
      case "Runtime.bindingCalled": if (p.name === BINDING) this.binding(p.payload); return;
      case "Inspector.targetCrashed": this.crashed(); return;
      default:
    }
  }

  binding(payload) {
    let m;
    try { m = JSON.parse(String(payload)); } catch { return; }
    if (m?.t === "cursor" && typeof m.v === "string") this.set({ cursor: short(m.v, 40) });
    else if (m?.t === "editable") this.set({ editable: Boolean(m.v) });
    else if (m?.t === "title" && typeof m.v === "string" && m.v) this.set({ title: short(m.v, 500) });
  }

  history(s, h) {
    if (s !== this.session || !h || !Array.isArray(h.entries)) return;
    const i = h.currentIndex, e = h.entries[i];
    s.history = h;
    this.set({ url: e ? String(e.url ?? "") : this.st.url, title: e?.title ? short(e.title, 500) : this.st.title, canBack: i > 0, canForward: i < h.entries.length - 1 });
  }

  refreshHistory(s) {
    s.cdp.send("Page.getNavigationHistory", {}, s.id, { timeout: 2000 }).then((h) => this.history(s, h), noop);
  }

  // ---------------------------------------------------------- visibility, size, focus

  setVisible(visible, active) {
    this.want = { visible: Boolean(visible), active: Boolean(active) };
    this.applyVisible();
  }

  applyVisible() {
    const was = this.visible;
    this.visible = this.want.visible && !this.silent;
    this.active = this.want.active && !this.silent;
    if (this.visible && !was) this.show();
    else if (!this.visible && was) this.hide();
  }

  // Focus emulation is one switch per page, shared by every session on it: the browser keeps
  // count of the views that want it (another view's hide mustn't unfocus this one's page).
  focus(s) { this.browser?.focusOn(this, s); }

  show() {
    const s = this.session;
    if (!s) return;
    if (this.preferOnShow && this.browser?.targets.has(this.preferOnShow)) {
      const id = this.preferOnShow;
      this.preferOnShow = null;
      this.switchTo(id);
      return;
    }
    this.preferOnShow = null;
    s.cdp.send("Target.activateTarget", { targetId: s.targetId }).catch(noop);
    this.focus(s);
    this.castScale = 2;
    this.startCast(s);
    this.pipeline.trigger();
  }

  hide() {
    const s = this.session;
    this.pipeline.stop();
    if (s) {
      if (s.casting) s.cdp.send("Page.stopScreencast", {}, s.id).catch(noop);
      s.casting = false;
      this.browser?.focusOff(this, s);
    }
    // Only the files the panel draws stay (young ones for a moment, in case its holding lags).
    this.prune({ keep: 0, minAgeMs: 5000 });
    clearTimeout(this.hiddenPrune);
    this.hiddenPrune = setTimeout(() => { if (!this.visible) this.prune({ keep: 0, minAgeMs: 0 }); }, 5500);
  }

  startCast(s) {
    if (!s || s !== this.session || !this.visible || this.st.status === "crashed") return;
    this.pipeline.reset();
    this.pipeline.start();
    const params = { format: "jpeg", quality: 80, everyNthFrame: 1 };
    if (this.castScale < this.dpr) { params.maxWidth = Math.round(this.vw() * this.castScale); params.maxHeight = Math.round(this.vh() * this.castScale); }
    if (s.casting) s.cdp.send("Page.stopScreencast", {}, s.id).catch(noop);
    s.casting = true;
    s.castScale = this.castScale;
    s.castStartedAt = Date.now();
    s.castSeen = false;
    s.cdp.send("Page.startScreencast", params, s.id).catch((e) => this.log(`view: screencast didn't start: ${short(e.message, 160)}`));
  }

  resize(msg) {
    if (!finite(msg.w) || !finite(msg.h)) return;
    this.size = { w: Math.max(1, msg.w), h: Math.max(1, msg.h) };
    this.scheduleSize();
  }

  scheduleSize() {
    clearTimeout(this.sizeTimer);
    this.sizeTimer = setTimeout(async () => {
      const s = this.session;
      if (!s) return;
      const changed = await this.applySize(s, false);
      if (!changed || s !== this.session) return;
      if (this.castScale < this.dpr) this.startCast(s); // the cast's max size follows the viewport
      this.pipeline.trigger();
    }, SIZE_DEBOUNCE_MS);
  }

  async applySize(s, force) {
    if (!s.windowId || s.ownSize) return false;
    const w = this.vw(), h = this.vh();
    if (!force && s.applied && s.applied.w === w && s.applied.h === h) return false;
    s.applied = { w, h };
    await s.cdp.send("Browser.setContentsSize", { windowId: s.windowId, width: w, height: h }).catch((e) => this.log(`view: setContentsSize failed: ${short(e.message, 160)}`));
    return true;
  }

  // ---------------------------------------------------------- frames

  onCast(s, p) {
    const data = p.data;
    s.castSeen = true;
    s.castRetries = 0;
    this.stats.casts++;
    if (typeof data !== "string" || !data) { s.cdp.send("Page.screencastFrameAck", { sessionId: p.sessionId }, s.id).catch(noop); return; }
    this.pipeline.cast({ frameNumber: p.sessionId, hash: sha1(data), timestamp: p.metadata?.timestamp, data, meta: p.metadata ?? {}, scale: s.castScale });
  }

  // A cast's CSS size: from its own pixels, at the scale its metadata says when that is
  // consistent (it isn't for 1-3 casts while a resize settles), else the scale it was cast at.
  writeCast(c) {
    const buf = Buffer.from(c.data, "base64");
    const size = imageSize(buf);
    if (!size) return;
    const m = c.meta ?? {};
    const ew = m.deviceWidth > 0 ? size.w / m.deviceWidth : NaN, eh = m.deviceHeight > 0 ? size.h / m.deviceHeight : NaN;
    const plausible = (e) => [1, 2, this.dpr, Math.min(c.scale, this.dpr)].some((x) => Math.abs(e - x) < 0.02);
    const e = Number.isFinite(ew) && Math.abs(ew - eh) < 0.02 && plausible(ew) ? ew : Math.min(c.scale, this.dpr);
    this.writeFrame(buf, "jpg", false, e, size);
  }

  async captureStill() {
    const s = this.session;
    if (!s || this.dialog || !this.visible || this.st.status === "crashed") return null;
    const jpeg = this.host.config.stillFormat === "jpeg";
    const t0 = Date.now();
    const r = await s.cdp.send("Page.captureScreenshot", jpeg ? { format: "jpeg", quality: 92, optimizeForSpeed: true } : { format: "png", optimizeForSpeed: true }, s.id, { timeout: 4000 }).catch(() => null);
    if (!r?.data || s !== this.session || !this.visible) return null;
    this.stats.stillMs.push(Date.now() - t0);
    return { buf: Buffer.from(r.data, "base64"), ext: jpeg ? "jpg" : "png", e: this.dpr };
  }

  writeFrame(buf, ext, still, e, size = imageSize(buf)) {
    if (!size || !this.key) return;
    const job = { buf, ext, still, e, size, key: this.key, gen: this.attachGen, seq: this.host.nextSeq() };
    job.name = frameName(this.host.run, job.seq, ext);
    if (this.writer.busy) {
      if (this.writer.next) this.host.counts.writesSkipped++;
      this.writer.next = job; // only the newest waiting write is kept
      return;
    }
    this.runWrite(job);
  }

  runWrite(job) {
    this.writer.busy = true;
    (async () => {
      if (job.gen !== this.attachGen || this.disposed) return; // from before a detach: never written
      const dir = this.host.framesDir(job.key);
      const final = path.join(dir, job.name);
      const tmp = path.join(dir, `.${job.name}.tmp`);
      await fsp.writeFile(tmp, job.buf, { mode: 0o600 });
      await fsp.rename(tmp, final);
      if (job.key !== this.key || job.gen !== this.attachGen || this.disposed) { fsp.unlink(final).catch(noop); return; }
      this.announce(job, dir);
    })().catch((e) => this.host.logOnce(`write-${e.code}`, `frame write failed: ${e.code ?? short(e.message, 120)}`))
      .finally(() => {
        this.writer.busy = false;
        const next = this.writer.next;
        this.writer.next = null;
        if (next) this.runWrite(next);
      });
  }

  announce(job, dir) {
    const now = Date.now();
    const msg = {
      t: "frame", file: `${this.host.relFrames}/${job.key}/${job.name}`, pxW: job.size.w, pxH: job.size.h,
      cssW: round2(job.size.w / job.e), cssH: round2(job.size.h / job.e), still: job.still, seq: job.seq,
    };
    this.lastFrame = { key: job.key, msg };
    this.files.push({ name: job.name, at: now, dir });
    this.stats.written++;
    if (job.still) this.stats.stills++;
    this.stats.bytes += job.buf.length;
    if (this.inputAt !== null) { this.stats.inputToFrame.push(now - this.inputAt); this.inputAt = null; }
    this.send(msg);
    this.prune({});
  }

  prune(opts) {
    if (!this.files.length) return;
    const del = new Set(pruneList(this.files, { held: this.held, now: Date.now(), ...opts }));
    if (!del.size) return;
    const keep = [];
    for (const f of this.files) {
      if (del.has(f.name)) fsp.unlink(path.join(f.dir, f.name)).catch(noop);
      else keep.push(f);
    }
    this.files = keep;
  }

  // On detach and stop: this view's files go (held ones too when `all`).
  deleteFiles(all) {
    const keep = [];
    for (const f of this.files) {
      if (all || !this.held.has(f.name)) { try { fs.unlinkSync(path.join(f.dir, f.name)); } catch { /* gone */ } }
      else keep.push(f);
    }
    this.files = keep;
    if (all) { this.held = new Set(); this.lastFrame = null; }
  }

  holding(msg) {
    const prefix = `${this.host.relFrames}/`;
    const names = new Set();
    for (const f of Array.isArray(msg.files) ? msg.files.slice(0, 256) : []) {
      if (typeof f === "string" && f.startsWith(prefix)) names.add(path.posix.basename(f));
    }
    this.held = names;
  }

  // ---------------------------------------------------------- input

  pageSend(method, params) {
    const s = this.session;
    if (!s) return Promise.reject(new Error("no page"));
    return s.cdp.send(method, params, s.id);
  }

  inputBlocked(ev) {
    if (!this.session || this.st.status !== "live") return true;
    if (this.dialog) return true;
    if (this.selectOpen) {
      if (ev.k === "down") { this.selectOpen = false; this.selectCtx = null; this.selectMsg = null; return false; } // a press elsewhere closes the list
      return true;
    }
    return false;
  }

  inputEvent(ev) {
    const now = Date.now();
    this.lastInputAt = now;
    if ((ev.k === "down" || ev.k === "key" || ev.k === "wheel") && this.inputAt === null) this.inputAt = now;
    const scrolling = ev.k === "wheel" || (ev.k === "move" && (Number(ev.buttons) & 7) !== 0);
    if (!scrolling) return;
    this.lastScrollAt = now;
    const motion = this.host.config.motionScale;
    if (motion < 2 && this.castScale !== motion && this.visible && this.session) { this.castScale = motion; this.startCast(this.session); }
    if (!this.scrollTimer) this.scrollTimer = setTimeout(() => this.scrollCheck(), SCROLL_MS + 20);
  }

  scrollCheck() {
    this.scrollTimer = null;
    const left = this.lastScrollAt + SCROLL_MS - Date.now();
    if (left > 0) { this.scrollTimer = setTimeout(() => this.scrollCheck(), left + 20); return; }
    if (this.castScale !== 2 && this.session) { this.castScale = 2; this.startCast(this.session); this.pipeline.trigger(); }
  }

  async detectSelect(x, y) {
    const s = this.session;
    if (!s) return null;
    const work = (async () => {
      const send = (m, p) => s.cdp.send(m, p, s.id, { timeout: 400 });
      const loc = await send("DOM.getNodeForLocation", { x: Math.round(x), y: Math.round(y) });
      if (!loc?.backendNodeId) return null;
      const ctx = await this.contextFor(s, loc.frameId ?? s.mainFrameId);
      const { object } = await send("DOM.resolveNode", { backendNodeId: loc.backendNodeId, executionContextId: ctx });
      if (!object?.objectId) return null;
      const r = await send("Runtime.callFunctionOn", { functionDeclaration: SELECT_INFO, objectId: object.objectId, returnByValue: true });
      send("Runtime.releaseObject", { objectId: object.objectId }).catch(noop);
      if (r?.exceptionDetails) throw new Error(`the select check threw: ${short(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text, 160)}`);
      const v = r?.result?.value;
      return v && Array.isArray(v.options) ? { ...v, ctx } : null;
    })();
    work.catch((e) => this.host.logOnce(`select-${e.message}`, `view: select check failed: ${short(e.message, 200)}`));
    return withTimeout(work, 300, null);
  }

  async contextFor(s, frameId) {
    if (s.contexts.has(frameId)) return s.contexts.get(frameId);
    const r = await s.cdp.send("Page.createIsolatedWorld", { frameId, worldName: WORLD }, s.id, { timeout: 1000 });
    s.contexts.set(frameId, r.executionContextId);
    return r.executionContextId;
  }

  openSelect(info) {
    this.selectOpen = true;
    this.selectCtx = info.ctx;
    const rect = info.rect ?? {};
    this.selectMsg = {
      t: "selectOpen",
      options: info.options.slice(0, 5000).map((o) => ({ label: short(o.label, 300), disabled: Boolean(o.disabled), group: o.group === null || o.group === undefined ? null : short(o.group, 300) })),
      selected: Number.isInteger(info.selected) ? info.selected : -1,
      rect: { x: Number(rect.x) || 0, y: Number(rect.y) || 0, w: Number(rect.w) || 0, h: Number(rect.h) || 0 },
    };
    this.send(this.selectMsg);
  }

  choose(msg) {
    const ctx = this.selectCtx, s = this.session;
    this.selectOpen = false;
    this.selectCtx = null;
    this.selectMsg = null;
    if (!s || ctx === null || ctx === undefined || !Number.isInteger(msg.index)) return;
    s.cdp.send("Runtime.callFunctionOn", { functionDeclaration: SELECT_CHOOSE, executionContextId: ctx, arguments: [{ value: msg.index }], returnByValue: true }, s.id, { timeout: 2000 })
      .then(() => this.pipeline.trigger(), (e) => this.log(`view: choosing an option failed: ${short(e.message, 160)}`));
  }

  insert(msg) {
    if (typeof msg.text !== "string" || !msg.text) return;
    const text = msg.text.slice(0, 1024 * 1024);
    this.queue.op(() => { this.lastInputAt = Date.now(); this.pageSend("Input.insertText", { text }).catch(noop); });
  }

  // ⌘C / ⌘X: the page's own copy or cut runs (its copy event fires), and the selected text
  // comes back as `copied` for the panel to put on the clipboard. Cut reads it first and holds
  // the input after it until then; when there's no text to read (nothing selected, a busy page,
  // a selection in a cross-origin frame), nothing is cut, so nothing is lost.
  copy(cut) {
    this.queue.op(() => {
      const s = this.session;
      if (!s || this.dialog) return undefined;
      this.lastInputAt = Date.now();
      const keys = keyActions({ key: cut ? "x" : "c", char: cut ? "x" : "c", mods: META }, { editable: this.st.editable });
      const press = () => { for (const k of keys) this.pageSend(k.method, k.params).catch(noop); };
      const read = () => (s.mainFrameId ? this.contextFor(s, s.mainFrameId) : Promise.reject(new Error("no frame")))
        .then((ctx) => s.cdp.send("Runtime.callFunctionOn", { functionDeclaration: SELECTION_TEXT, executionContextId: ctx, returnByValue: true }, s.id, { timeout: 1500 }))
        .then((r) => {
          const text = r?.result?.value;
          if (typeof text !== "string" || !text) return false;
          // Too big for one line to the panel: it says so, and a cut cuts nothing.
          if (text.length > MAX_COPIED / 4 && Buffer.byteLength(JSON.stringify(text)) > MAX_COPIED) {
            this.send({ t: "copied", tooLarge: true, bytes: Buffer.byteLength(text) });
            return false;
          }
          this.send({ t: "copied", text });
          return true;
        }, () => false);
      if (!cut) { press(); read(); return undefined; }
      return withTimeout(read(), 2000, false).then((ok) => { if (ok && this.session === s && !this.dialog) press(); });
    });
  }

  answerDialog(msg) {
    const s = this.session;
    if (!s || !this.dialog) return;
    const params = { accept: Boolean(msg.accept) };
    if (typeof msg.text === "string") params.promptText = msg.text.slice(0, 100000);
    s.cdp.send("Page.handleJavaScriptDialog", params, s.id).catch(() => { this.dialog = null; this.stateChanged(); });
  }

  giveFiles(msg) {
    const c = this.chooser;
    this.chooser = null;
    if (!c || c.s !== this.session) return;
    const paths = Array.isArray(msg.paths) ? msg.paths.filter((p) => typeof p === "string" && path.isAbsolute(p)).slice(0, 200) : null;
    if (!paths || !paths.length) return; // cancelled: the input stays as it was
    c.s.cdp.send("DOM.setFileInputFiles", { files: paths, backendNodeId: c.backendNodeId }, c.s.id)
      .catch((e) => this.log(`view: giving the page files failed: ${short(e.message, 160)}`));
  }

  // Waits for the session's user agent override (shown as loading meanwhile); false when the
  // session changed or a newer nav message came in the meantime.
  async uaFirst(s, gen) {
    if (!s.uaDone) {
      this.set({ loading: true });
      await withTimeout(s.uaApplied, 20000);
    }
    return s === this.session && gen === this.navGen;
  }

  async navigate(msg) {
    const s = this.session;
    if (!s) return;
    const gen = ++this.navGen;
    const send = (m, p) => s.cdp.send(m, p, s.id, { timeout: 30000 });
    this.lastInputAt = Date.now();
    switch (msg.action) {
      case "go": {
        const url = String(msg.url ?? "").trim();
        if (!url || url.length > 16384 || /^\s*javascript:/i.test(url)) return;
        if (!(await this.uaFirst(s, gen))) return;
        send("Page.navigate", { url }).catch((e) => this.log(`view: navigation failed: ${short(e.message, 120)}`));
        return;
      }
      case "back":
      case "forward": {
        const h = await s.cdp.send("Page.getNavigationHistory", {}, s.id, { timeout: 2000 }).catch(() => null);
        if (!h || s !== this.session) return;
        const e = h.entries?.[h.currentIndex + (msg.action === "back" ? -1 : 1)];
        if (e) send("Page.navigateToHistoryEntry", { entryId: e.id }).catch(noop);
        return;
      }
      case "reload":
      case "hardReload":
        if (!(await this.uaFirst(s, gen))) return;
        if (this.st.status === "crashed" && this.st.url) { send("Page.navigate", { url: this.st.url }).catch(noop); return; }
        // A page stuck in a script (an endless loop) never runs a reload: end the script first.
        if (await this.pageStuck(s)) {
          this.log("view: the page is stuck in a script; ending it before the reload");
          await s.cdp.send("Runtime.terminateExecution", {}, s.id, { timeout: 2000 }).catch(noop);
          if (s !== this.session || gen !== this.navGen) return;
        }
        send("Page.reload", msg.action === "hardReload" ? { ignoreCache: true } : {}).catch(noop);
        return;
      case "stop": send("Page.stopLoading", {}).catch(noop); this.set({ loading: false }); return;
      default:
    }
  }

  // Whether the page's main thread is stuck: input unanswered, or a trivial evaluate gets no
  // answer within 500 ms (Chrome answers it between scripts, so a loop that never ends blocks it).
  async pageStuck(s) {
    if (this.st.stalled) return true;
    try {
      await s.cdp.send("Runtime.evaluate", { expression: "0", returnByValue: true }, s.id, { timeout: 500 });
      return false;
    } catch (e) {
      return Boolean(e.timedOut);
    }
  }

  // ---------------------------------------------------------- downloads

  downloadStarted(guid, name) {
    this.addChip({ id: `dl-${guid}`, text: `Downloading ${name}…`, ttl: 10 * 60 * 1000 });
  }

  downloadEnded(guid, file) {
    const id = `dl-${guid}`;
    if (!this.chips.has(id)) return;
    if (!file) { this.addChip({ id, text: "A download was cancelled", ttl: 8000 }); return; }
    this.downloadPaths.set(id, file);
    this.addChip({ id, text: `Downloaded ${path.basename(file)}`, actionLabel: "Show in Finder", action: { t: "reveal", id }, ttl: 20000 });
  }

  reveal(msg) {
    const file = this.downloadPaths.get(String(msg.id ?? ""));
    if (file && fs.existsSync(file)) execFile("/usr/bin/open", ["-R", file], noop);
  }

  // ---------------------------------------------------------- timers (from the host)

  // Every 250 ms: the input watchdog, chip expiry, and a view whose panel went away.
  tick(now) {
    const s = this.session;
    const stalled = Boolean(s) && !this.dialog && this.queue.stalled(1000);
    if (stalled !== this.st.stalled) {
      if (stalled) { this.log("view: page input unanswered for 1 s; focus emulation re-sent"); this.focus(s); }
      this.set({ stalled });
    }
    // A screencast always starts with a frame: none 3 s after a start (Chrome too busy to take
    // it, or it got lost) means start it again, a few times at most.
    if (s && this.visible && s.casting && !s.castSeen && !s.hiddenByChrome && !this.dialog && this.st.status === "live"
      && now - s.castStartedAt > 3000 && (s.castRetries ?? 0) < 3) {
      s.castRetries = (s.castRetries ?? 0) + 1;
      this.log(`view: no frame 3 s after the screencast started; starting it again (${s.castRetries})`);
      this.startCast(s);
      this.pipeline.trigger();
    }
    let expired = false;
    for (const [id, c] of this.chips) if (c.until && now > c.until) { this.chips.delete(id); this.downloadPaths.delete(id); expired = true; }
    if (expired) this.stateChanged();
    if (this.visible && this.connCount === 0 && now - this.lastConnAt > GONE_VIEW_MS) this.setVisible(false, false);
    // Its panel stopped speaking with its sockets open (a mod reload left it): not streamed to
    // until it speaks again (the host closes its sockets after a longer silence).
    if (this.beats && !this.silent && this.connCount > 0 && now - this.lastUpAt > this.host.silentMs) {
      this.silent = true;
      this.log(`view: no word from its panel for ${Math.round((now - this.lastUpAt) / 1000)} s; not streaming to it`);
      this.applyVisible();
    }
  }

  // Stats since the last call, for stats.json (counts and timings only).
  takeStats(now) {
    const st = this.stats;
    this.stats = this.freshStats();
    const secs = Math.max(0.001, (now - st.since) / 1000);
    const p = this.pipeline.counts;
    const prev = this.prevCounts ?? { received: 0, echo: 0, stale: 0 };
    this.prevCounts = { ...p };
    const sorted = [...st.inputToFrame].sort((a, b) => a - b);
    const p95 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : null;
    const mean = sorted.length ? Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length) : null;
    return {
      visible: this.visible, active: this.active, status: this.st.status, rate: this.rate(), castScale: this.castScale, dpr: this.dpr,
      viewport: this.session ? { w: this.vw(), h: this.vh() } : null,
      chrome: this.browser ? this.browser.state : "none",
      castsPerSec: round2((p.received - prev.received) / secs), echoDroppedPerSec: round2((p.echo - prev.echo) / secs),
      staleDroppedPerSec: round2((p.stale - prev.stale) / secs), writtenPerSec: round2(st.written / secs), stills: st.stills,
      stillCaptureMs: st.stillMs.length ? Math.round(st.stillMs.reduce((a, b) => a + b, 0) / st.stillMs.length) : null,
      inputToFrameMs: { mean, p95, n: sorted.length }, bytesWrittenPerSec: Math.round(st.bytes / secs),
    };
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.sizeTimer);
    clearTimeout(this.scrollTimer);
    clearTimeout(this.hiddenPrune);
    this.detachAll();
  }
}

module.exports = { View, KEY_RE, withTimeout };
