import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, run, openOverlay, closeOverlay, props, theme, window, layout, settings, checking, readTextFile, appHome, nextCommand, exec, notify, focused, setShared } from "herdr";
import { makeUI } from "./ui.js";

const ui = makeUI("dev-tools-tabs");

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// dev-tools: the side panel's buttons. "changes" is the review-me mod here (the
// layout dev-tools.json puts it in that slot) and "files" our dev-tools-files;
// api and db are the API and database clients, env the env files (env-editor).
// Each keeps its own panel width: the one you last dragged it to, else `width`
// (or the panel's width, if wider). `full`: opens full width (see open).
const PANELS = [
  { id: "files", label: "Files", icon: "file", width: 900, full: true },
  { id: "changes", label: "Review", icon: "compare", width: 600, full: true },
  { id: "api", label: "API", icon: "code", width: 720 },
  { id: "db", label: "DB", icon: "database", width: 800 },
  { id: "env", label: "Env", icon: "braces", width: 720 },
];

// The browser inside Herdr (the dev-tools-browser mod; a preview), only with "browser": "panel"
// in this mod's config.json: the globe opens it full width, as Files and Review open. `own`: it
// has its own button (the globe), not one in the group.
const BROWSER_PANEL = { id: "browser", label: "Browser", icon: "globe", width: 900, full: true, own: true };
// What the globe and its menu tell the browser mod: open it for this space (`move`: also move a
// Chrome window in), and that browserc changed it (moved, quit, cleared).
const BROWSER_START = "dev-tools-browser.start";
const BROWSER_CHANGED = "dev-tools-browser.changed";

// The Browser button runs dev-tools' browserc.py: one Google Chrome per checkout,
// with its own profile (logins stay) and a port agents attach to. The
// notification when an action fails, and the button's tooltip while one runs:
const BROWSER_FAILED = { open: "The browser didn't open", quit: "The browser didn't quit", clear: "The browser data wasn't cleared", window: "The browser didn't move to a Chrome window", show: "The Chrome window didn't come forward" };
const BROWSER_BUSY = { open: "Opening the browser…", quit: "Quitting the browser…", clear: "Clearing the browser data…", window: "Moving the browser to a Chrome window…", show: "Showing the Chrome window…" };

// Herdr's own confirm dialog (mods/confirm), as for Close space; its Confirm runs
// the tab bar's browser:clear.
function confirmClear(name) {
  openOverlay({ mod: "confirm", kind: "dialog", width: 420, height: 170, props: {
    title: `Clear the ${name} browser's data?`,
    detail: "It quits, and its logins, history and open tabs are deleted for good.",
    command: { name: "dev-tools-tabs.browser:clear" },
  } });
}

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

export default class Tabs extends View {
  init(_props, cx) {
    // This mod is also the Browser button's menu, opened as a popup (openBrowserMenu).
    if (props()?.menu === "browser") {
      this.menu = props();
      this.at = 0;
      this.handle = cx.focus_handle();
      this.handle.focus();
      return;
    }
    // Where dev-tools' browserc.py is, for the Browser button (written by herdr/gui/install.sh),
    // and whether the globe opens the browser inside Herdr ("browser": "panel"; else a Chrome
    // window, as before). Until the config is read, a browser panel on screen is left alone.
    this.browsercPath = null;
    this.browserPanel = false;
    this.configLoaded = false;
    this.browserBusy = null;
    // dev-tools-tabs.browser:<open|quit|clear> comes from the Browser menu and its
    // confirm dialog. Test commands (press:<panel id or "browser">, as a click on
    // its button; menu:browser, as a right-click; menu:browser:clear, as choosing
    // Clear browser data… there) only in a scratch app's home, where
    // data/dev-tools-tabs/test-commands exists.
    if (!checking()) cx.spawn(async (cx) => {
      const config = await readTextFile(`${appHome()}/mods/dev-tools-tabs/config.json`).catch(() => null);
      try { this.browsercPath = JSON.parse(config ?? "null")?.browserc ?? null; } catch { this.browsercPath = null; }
      try { this.browserPanel = JSON.parse(config ?? "null")?.browser === "panel"; } catch { this.browserPanel = false; }
      this.configLoaded = true;
      cx.notify();
      const testing = (await readTextFile(`${appHome()}/data/dev-tools-tabs/test-commands`).catch(() => null)) !== null;
      for (;;) {
        const command = await nextCommand();
        if (["browser:open", "browser:quit", "browser:clear"].includes(command)) this.startBrowser(command.slice(8), cx);
        else if (this.browserPanel && command === "browser:here") this.showBrowser(cx, { source: "menu", move: true });
        else if (this.browserPanel && command === "browser:window") this.windowBrowser(cx);
        else if (testing && command === "press:browser") this.pressGlobe(cx);
        else if (testing && command === "menu:browser") this.openBrowserMenu(cx);
        else if (testing && command === "menu:browser:clear") this.openBrowserMenu(cx, { clear: true });
        else if (testing && command.startsWith("press:")) this.press(command.slice(6));
        cx.notify();
      }
    });
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}"); } catch { this.panels = {}; }
    if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels)) this.panels = {};
    try { this.widths = JSON.parse(localStorage.getItem("widths") ?? "{}"); } catch { this.widths = {}; }
    if (!this.widths || typeof this.widths !== "object" || Array.isArray(this.widths)) this.widths = {};
    // Files is a tree beside an editor now (dev-tools-files), which takes turns
    // below 720 px: a Files width saved before that is widened to 900 once.
    if (!localStorage.getItem("filesWidened")) {
      if (!(this.widths.files >= 900)) { this.widths.files = 900; this.widenFiles = true; localStorage.setItem("widths", JSON.stringify(this.widths)); }
      localStorage.setItem("filesWidened", "1");
    }
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) this.open(want, panel);
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  // Shows a tool in the panel. Files and Review open full width every time
  // (the user's choice): the terminals hidden and the panel taking their room,
  // as their own Full does; their Exit full, closing the panel, or another
  // tool's button brings the terminals back. The others open at their width.
  open(id, panel) {
    run("layout.select", { stack: "panel-body", child: id });
    run("layout.show", { id: "panel" });
    if (this.panelList().find(p => p.id === id)?.full && find(layout(), "main")) {
      run("layout.hide", { id: "main" });
      run("layout.resize", { id: "panel", weight: 1 });
    } else this.fit(id, panel);
  }

  // A tool's button: pressed again it closes the panel, else it shows the tool.
  press(id) {
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    if (panel && !panel.hidden && body?.active === id) run("layout.hide", { id: "panel" });
    else this.open(id, panel);
  }

  // Gives the panel the width of what it now shows, leaving the terminals at
  // least 360 px of the tab bar's width.
  fit(id, panel) {
    const now = panel?.size?.px ?? 0, want = this.widths[id] ?? Math.max(now, this.panelList().find(p => p.id === id)?.width ?? 0);
    const px = Math.round(Math.min(want, this.barWidth ? this.barWidth - 360 : want));
    if (now && px > 0 && px !== now) run("layout.resize", { id: "panel", px });
  }

  // The review's full width (its z) hides the terminals ("main") and sizes the
  // panel by weight: whatever closes the panel or shows something else in it
  // brings them back, with the panel at that one's width.
  showTerminals(panel, body) {
    run("layout.show", { id: "main" });
    if (!panel || panel.size?.px) return;
    const id = body?.active, want = this.widths[id] ?? (this.panelList().find(p => p.id === id)?.width || 368);
    run("layout.resize", { id: "panel", px: Math.round(Math.min(want, this.barWidth ? this.barWidth - 360 : want)) });
  }

  // Notes the width of what the panel shows (you may have dragged it).
  noteWidth(panel, body) {
    const id = body?.active, px = panel?.size?.px;
    if (!panel || panel.hidden || !id || !px || this.widths[id] === px) return;
    this.widths[id] = px;
    localStorage.setItem("widths", JSON.stringify(this.widths));
  }

  // The tools the panel can show: PANELS, and the browser with "browser": "panel".
  panelList() {
    return this.browserPanel ? [...PANELS, BROWSER_PANEL] : PANELS;
  }

  // The tools that open full width (the terminals stay hidden while one shows). Until the
  // config is read, a browser on screen counts as one, so a start doesn't undo its full width.
  fullPanels() {
    const ids = this.panelList().filter(p => p.full).map(p => p.id);
    return this.configLoaded || ids.includes("browser") ? ids : [...ids, "browser"];
  }

  // ------------------------------------------------------------ the browser

  // The browser goes with the checkout of the terminal you're in: the focused one
  // in the shown tab, else that tab's (or the space's) first, else where the
  // space's terminals start.
  browserPlace() {
    const space = spaces().find((s) => s.active);
    if (!space) return null;
    const tab = space.tabs.find((c) => c.active)?.id, ids = new Set(space.tabs.map((c) => c.id));
    const mine = panes().filter((p) => ids.has(p.tab) && p.cwd);
    const pane = mine.find((p) => p.tab === tab && p.focused) ?? mine.find((p) => p.tab === tab) ?? mine[0];
    return { space, cwd: pane?.cwd || space.folder || null };
  }

  // Why the browser can't be run for this place, as a notification; null if it can.
  browserProblem(place) {
    if (!this.browsercPath) return { title: "The tab bar doesn't know where browserc.py is", body: "Run herdr/gui/install.sh of dev-tools once.", level: "warning" };
    if (!place) return { title: "No space is shown", level: "info" };
    if (place.space.machine) return { title: "The browser is for spaces on this computer", body: `${place.space.name} is on ${place.space.machine}.`, level: "info" };
    if (!place.cwd) return { title: "Open a terminal in this space first", body: "Its browser goes with the folder that terminal is in.", level: "info" };
    return null;
  }

  browserc(args, timeout = 45000) {
    return exec("/usr/bin/python3", ["-I", this.browsercPath, ...args], { timeout }).catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
  }

  // The globe. With "browser": "panel": the browser panel full width, or, while it shows,
  // closed again with the keyboard back to the terminal that had it (closing works even where
  // a browser couldn't open). Else (as before): the space's browser as a Chrome window.
  pressGlobe(cx) {
    if (!this.browserPanel) { this.startBrowser("open", cx); return; }
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    if (panel && !panel.hidden && body?.active === "browser") {
      run("layout.hide", { id: "panel" });
      const terminal = this.browserFrom;
      this.browserFrom = null;
      if (terminal && panes().some(p => p.terminal === terminal)) run("pane.focus", { terminal });
      cx.notify();
      return;
    }
    this.showBrowser(cx, { source: "globe" });
  }

  // Opens the browser panel for this space; the browser mod starts the browser (or, with
  // `move`, moves its Chrome window in) because a person asked: the intent says so.
  showBrowser(cx, { source, move = false }) {
    const place = this.browserPlace(), problem = this.browserProblem(place);
    if (problem) { notify(problem); return; }
    setShared(BROWSER_START, { space: place.space.id, cwd: place.cwd, at: Date.now(), source, ...(move ? { move: "panel" } : {}) });
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    if (!(panel && !panel.hidden && body?.active === "browser")) this.browserFrom = focused()?.terminal ?? null;
    this.open("browser", panel);
    cx.notify();
  }

  // The menu's Move to a Chrome window (browserc mode window: the pages reload, logins stay),
  // or, when it already is one, Show the Chrome window.
  windowBrowser(cx) {
    if (this.browserBusy) return;
    const place = this.browserPlace(), problem = this.browserProblem(place);
    if (problem) { notify(problem); return; }
    this.browserBusy = "window";
    cx.notify();
    cx.spawn(async (cx) => {
      const st = await this.browserc(["status", "--cwd", place.cwd]);
      let s = null;
      try { s = JSON.parse(st.stdout.trim().split("\n").pop()); } catch { s = null; }
      const show = Boolean(s?.running) && s.mode === "window";
      if (show) { this.browserBusy = "show"; cx.notify(); }
      const r = show ? await this.browserc(["open", "--cwd", place.cwd]) : await this.browserc(["mode", "window", "--cwd", place.cwd], 90000);
      const action = this.browserBusy;
      this.browserBusy = null;
      this.browserChanged("window");
      cx.notify();
      if (r.code !== 0) notify({ title: BROWSER_FAILED[action], body: r.stderr.trim().split("\n").pop() || `browserc.py exited with ${r.code}`, level: "error" });
    });
  }

  // Tells the browser panel to ask browserc again (it moved, quit or was cleared).
  browserChanged(action) {
    if (this.browserPanel) setShared(BROWSER_CHANGED, { at: Date.now(), action });
  }

  // open: starts the browser or brings it forward; quit; clear: quits it and
  // deletes its profile. The button shows it's busy until browserc returns.
  // With "browser": "panel", open shows the browser panel instead.
  startBrowser(action, cx) {
    if (this.browserPanel && action === "open") { this.showBrowser(cx, { source: "menu" }); return; }
    if (this.browserBusy) return;
    const place = this.browserPlace(), problem = this.browserProblem(place);
    if (problem) { notify(problem); return; }
    this.browserBusy = action;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await this.browserc([action, "--cwd", place.cwd]);
      this.browserBusy = null;
      this.browserChanged(action);
      cx.notify();
      if (r.code !== 0) notify({ title: BROWSER_FAILED[action], body: r.stderr.trim().split("\n").pop() || `browserc.py exited with ${r.code}`, level: "error" });
      else if (action === "clear") notify({ title: r.stdout.trim(), level: "success" });
    });
  }

  // Right-click: a menu of what applies now (Quit only while it runs, Clear only
  // once it has data).
  openBrowserMenu(cx, { clear = false } = {}) {
    const place = this.browserPlace(), problem = this.browserProblem(place);
    if (problem) { notify(problem); return; }
    cx.spawn(async () => {
      const r = await this.browserc(["status", "--cwd", place.cwd]);
      let s = null;
      try { s = JSON.parse(r.stdout); } catch { s = null; }
      if (r.code !== 0 || !s) { notify({ title: "The browser menu didn't open", body: r.stderr.trim().split("\n").pop() || "browserc.py status failed", level: "error" }); return; }
      if (clear) confirmClear(s.name);
      else if (this.browserPanel) openOverlay({ mod: "dev-tools-tabs", kind: "popup", width: 290, props: { menu: "browser", name: s.name, running: s.running, exists: s.exists, panel: true, mode: s.mode ?? null } });
      else openOverlay({ mod: "dev-tools-tabs", kind: "popup", width: 210, props: { menu: "browser", name: s.name, running: s.running, exists: s.exists } });
    });
  }

  menuItems() {
    const m = this.menu;
    // With the browser inside Herdr: Show in Herdr, or Move into Herdr for a Chrome window (it
    // restarts: its pages reload), or Open browser; Move to a Chrome window or Show the Chrome
    // window; Quit; Clear.
    if (m.panel) return [
      m.running ? { id: "here", label: m.mode === "window" ? "Move into Herdr (pages reload)" : "Show in Herdr", icon: "globe" } : { id: "open", label: "Open browser", icon: "globe" },
      ...(m.running && m.mode === "panel" ? [{ id: "window", label: "Move to a Chrome window (pages reload)", icon: "external" }] : []),
      ...(m.running && m.mode === "window" ? [{ id: "window", label: "Show the Chrome window", icon: "external" }] : []),
      ...(m.running ? [{ id: "quit", label: "Quit browser", icon: "x" }] : []),
      ...(m.exists ? [{ id: "clear", label: "Clear browser data…", icon: "trash" }] : []),
    ];
    return [
      { id: "open", label: m.running ? "Show browser" : "Open browser", icon: "globe" },
      ...(m.running ? [{ id: "quit", label: "Quit browser", icon: "x" }] : []),
      ...(m.exists ? [{ id: "clear", label: "Clear browser data…", icon: "trash" }] : []),
    ];
  }

  // The menu runs nothing itself: the tab bar does, so it finishes after the menu closes.
  chooseMenu(i) {
    const item = this.menuItems()[i];
    closeOverlay(props().overlay);
    if (item.id === "clear") confirmClear(this.menu.name);
    else run(`dev-tools-tabs.browser:${item.id}`);
  }

  // Herdr's own context menu (mods/menu), with the same rows and keys.
  renderMenu(t) {
    const list = this.menuItems();
    return v_flex().id("browser-menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.chooseMenu(this.at);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .children(list.map((it, i) => v_flex()
        .when(it.id === "clear", (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(h_flex().id(`browser-menu-${it.id}`).h(31).px(8).gap(9).rounded(7).items_center().text_color(t.foreground)
          .when(i === this.at, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click(() => this.chooseMenu(i))
          .child(ui.icon(it.icon, 14).text_color(t.muted))
          .child(div().flex_1().child(it.label)))));
  }

  render() {
    const t = theme();
    if (this.menu) return this.renderMenu(t);
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const lead = panes().find(p => p.tab === c.id && p.program?.agent) ?? panes().find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      return h_flex().id(`tab-${c.id}`).h(28).px(10).gap(6).rounded(6).items_center().flex_none().text_size(12)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .when(c.active, el => el.font_medium())
        .hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).w(18).h(18).flex().items_center().justify_center().rounded(4).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Close tab").on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(ui.icon("x", 12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = this.panelList().map(p => p.id);
    // A browser panel (stored for this space, or on screen) waits for the config: until then
    // "browser" isn't known to be one of the tools, and the restore would close it.
    const browserNow = this.panels[space?.id] === "browser" || (panel && !panel.hidden && body?.active === "browser");
    if (this.configLoaded || !browserNow) this.syncPanel(space, panel, body, enabled);
    // Right after that widening, a Files panel already showing is fitted to its
    // new width first; noting its old width would undo the widening.
    if (this.widenFiles && body?.active === "files" && panel && !panel.hidden) {
      if (this.barWidth) { this.widenFiles = false; this.fit("files", panel); }
    } else this.noteWidth(panel, body);
    // The full-width tools (Review, Files, the browser) can take the terminals' room; anything
    // else gives it back.
    if (find(root, "main")?.hidden && (!panel || panel.hidden || !this.fullPanels().includes(body?.active))) this.showTerminals(panel, body);
    // The tools: one group, the shown one selected; pressed again, it closes.
    const showing = panel && !panel.hidden ? body?.active : null;
    const tools = ui.segmented("panel", this.panelList().filter(p => !p.own).map(p => ({ id: p.id, label: p.label, icon: p.icon })), showing, (id) => this.press(id), t, { tall: true, framed: true });
    const browserShows = this.browserPanel && showing === "browser";
    const globeTip = this.browserBusy ? BROWSER_BUSY[this.browserBusy]
      : !this.browserPanel ? "Open this space's browser (right-click: quit, clear data)"
      : browserShows ? "Close the browser" : "Open this space's browser in Herdr (right-click: Chrome window, quit, clear data)";
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_size_change((size) => { this.barWidth = size.width / (Number(settings().zoom) || 1); })
      .on_scroll_wheel(e => this.wheel(e))
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(shown.map(item)))
      .child(ui.iconButton("tab-new", "plus", "New tab", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }), t).on_mouse_down("left", stop))
      .child(div().w(8).flex_none())
      .child(tools)
      .child(div().w(4).flex_none())
      .child(ui.iconButton("browser", "globe", globeTip, (_e, cx) => this.pressGlobe(cx), t, { on: Boolean(this.browserBusy) || browserShows })
        .on_mouse_down("left", stop)
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openBrowserMenu(cx); }))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/dev-tools-tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/dev-tools-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/dev-tools-tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
