import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, run, openOverlay, theme, window, layout, settings, checking, readTextFile, appHome, nextCommand } from "herdr";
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
    // Test commands (dev-tools-tabs.press:<panel id>, as a click on its button)
    // only in a scratch app's home, where data/dev-tools-tabs/test-commands exists.
    if (!checking()) cx.spawn(async (cx) => {
      const testing = (await readTextFile(`${appHome()}/data/dev-tools-tabs/test-commands`).catch(() => null)) !== null;
      for (;;) {
        const command = await nextCommand();
        if (testing && command.startsWith("press:")) { this.press(command.slice(6)); cx.notify(); }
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
    if (PANELS.find(p => p.id === id)?.full && find(layout(), "main")) {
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
    const now = panel?.size?.px ?? 0, want = this.widths[id] ?? Math.max(now, PANELS.find(p => p.id === id)?.width ?? 0);
    const px = Math.round(Math.min(want, this.barWidth ? this.barWidth - 360 : want));
    if (now && px > 0 && px !== now) run("layout.resize", { id: "panel", px });
  }

  // The review's full width (its z) hides the terminals ("main") and sizes the
  // panel by weight: whatever closes the panel or shows something else in it
  // brings them back, with the panel at that one's width.
  showTerminals(panel, body) {
    run("layout.show", { id: "main" });
    if (!panel || panel.size?.px) return;
    const id = body?.active, want = this.widths[id] ?? (PANELS.find(p => p.id === id)?.width || 368);
    run("layout.resize", { id: "panel", px: Math.round(Math.min(want, this.barWidth ? this.barWidth - 360 : want)) });
  }

  // Notes the width of what the panel shows (you may have dragged it).
  noteWidth(panel, body) {
    const id = body?.active, px = panel?.size?.px;
    if (!panel || panel.hidden || !id || !px || this.widths[id] === px) return;
    this.widths[id] = px;
    localStorage.setItem("widths", JSON.stringify(this.widths));
  }

  render() {
    const t = theme();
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
    const enabled = PANELS.map(p => p.id);
    this.syncPanel(space, panel, body, enabled);
    // Right after that widening, a Files panel already showing is fitted to its
    // new width first; noting its old width would undo the widening.
    if (this.widenFiles && body?.active === "files" && panel && !panel.hidden) {
      if (this.barWidth) { this.widenFiles = false; this.fit("files", panel); }
    } else this.noteWidth(panel, body);
    // Review and Files can take the terminals' room (their Full); anything else gives it back.
    if (find(root, "main")?.hidden && (!panel || panel.hidden || !["changes", "files"].includes(body?.active))) this.showTerminals(panel, body);
    // The tools: one group, the shown one selected; pressed again, it closes.
    const showing = panel && !panel.hidden ? body?.active : null;
    const tools = ui.segmented("panel", PANELS.map(p => ({ id: p.id, label: p.label, icon: p.icon })), showing, (id) => this.press(id), t, { tall: true, framed: true });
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
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/dev-tools-tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/dev-tools-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/dev-tools-tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
