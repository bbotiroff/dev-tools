// dev-tools: the panels' one look ("Direction A — Refined"): one frame, one
// 40 px header, one set of buttons, one segmented control, one toolbar, one
// list row and one tab, every colour taken from the theme so the panels follow
// the user's theme. Colour beyond the neutrals means state only: the accent
// (focus, the one primary action, unsaved), and working / blocked / done / idle.
//
// The source is herdr/gui/shared/ui.js (with shared/icons/). Herdr mods can't
// import from another mod's folder, so herdr/gui/sync-ui.sh copies both into
// each mod; a test keeps every copy identical to the source. Edit the source.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";

export const SIZE = { header: 40, toolbar: 36, row: 28, control: 28, segment: 24, radius: 6, frameRadius: 10 };

// A git mark's or an agent state's colour; anything else is plain text.
export function statusColor(t, state) {
  switch (state) {
    case "M": case "working": return t.working;
    case "A": case "?": return t.ansi2 ?? t.done; // added: git's green, read at a glance
    case "done": return t.done;
    case "D": case "U": case "blocked": return t.blocked;
    case "idle": return t.idle ?? t.dim;
    default: return t.dim;
  }
}

// The helpers for one mod: its icons are its own copies, under mods/<mod>/icons/.
export function makeUI(mod) {
  const icon = (name, size = 15) => svg(`mods/${mod}/icons/${name}.svg`).size(size).flex_none();

  // The panel's frame: a rounded, bordered pane in a side panel; plain where
  // the host already frames it (a pane, a tab).
  function frame(t, framed = true) {
    const el = v_flex().size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13).overflow_hidden();
    return framed ? el.rounded(SIZE.frameRadius).border_1().border_color(t.border) : el;
  }

  // The one header: title · context · meta (badges) · (busy) · view actions | secondary · primary.
  function header(t, { title, context = "", meta = [], busy = "", view = [], secondary = null, primary = null, lead = [] } = {}) {
    const el = h_flex().h(SIZE.header).flex_none().pl(14).pr(8).gap(8).items_center().border_b(1).border_color(t.border)
      .children(lead)
      .child(div().flex_none().font_semibold().child(title))
      .child(div().min_w(0).truncate().text_color(t.dim).child(context))
      .children(meta.filter(Boolean))
      .child(div().flex_1())
      .when(Boolean(busy), (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(busy)))
      .children(view.filter(Boolean));
    const actions = [secondary, primary].filter(Boolean);
    return actions.length ? el.child(divider(t)).children(actions) : el;
  }

  // kind: "primary" (the one thing the panel is for), "secondary", "ghost", "danger".
  function button(id, label, onClick, t, { kind = "secondary", enabled = true, tip = "" } = {}) {
    let el = h_flex().id(id).h(SIZE.control).px(12).gap(6).flex_none().items_center().justify_center().rounded(SIZE.radius).text_size(12).font_medium();
    if (kind === "primary") el = enabled ? el.bg(t.accent).text_color(t.accent_foreground).font_semibold() : el.bg(t.selected).text_color(t.dim).font_semibold();
    else if (kind === "danger") el = el.border_1().border_color(t.blocked).text_color(enabled ? t.blocked : t.dim);
    else if (kind === "ghost") el = el.text_color(enabled ? t.muted : t.dim);
    else el = el.border_1().border_color(t.border).text_color(enabled ? t.foreground : t.dim);
    if (enabled) el = el.cursor_pointer().hover((s) => (kind === "primary" ? s.opacity(0.9) : s.bg(t.hover))).on_click(onClick);
    if (tip) el = el.tooltip(tip);
    return el.children([label].flat());
  }

  // A 28 px icon button; `on` marks a toggle that is on; `tip` names it on hover.
  function iconButton(id, name, tip, onClick, t, { enabled = true, on = false } = {}) {
    let el = div().id(id).w(SIZE.control).h(SIZE.control).flex().flex_none().items_center().justify_center().rounded(SIZE.radius)
      .text_color(!enabled ? t.dim : on ? t.foreground : t.muted).when(on, (e) => e.bg(t.selected));
    if (enabled) el = el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick);
    return el.tooltip(tip).child(icon(name, 16));
  }

  function divider(t) {
    return div().w(1).h(16).mx(4).flex_none().bg(t.border);
  }

  // One segmented control for every choice of view (scopes, environments,
  // request parts, the tab bar's tools). items: [{ id, label, icon?, dot? }]
  // (dot: unsaved). tall: 28 px segments (a bar's main control); framed: a
  // bordered group on the chrome.
  function segmented(id, items, value, onPick, t, { tall = false, framed = false } = {}) {
    return h_flex().id(id).p(2).gap(2).flex_none().items_center().rounded(SIZE.radius + 1)
      .when(framed, (e) => e.bg(t.background).border_1().border_color(t.border))
      .when(!framed, (e) => e.bg(t.chrome ?? t.surface))
      .children(items.map((item) => {
        const on = item.id === value;
        return h_flex().id(`${id}-${item.id}`).h(tall ? SIZE.control : SIZE.segment).px(10).gap(6).flex_none().items_center().rounded(SIZE.radius - 1).text_size(12).cursor_pointer()
          .when(on, (e) => e.bg(t.selected).text_color(t.foreground).font_medium())
          .when(!on, (e) => e.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((e, cx) => onPick(item.id, e, cx))
          .when(Boolean(item.icon), (e) => e.child(icon(item.icon, 14)))
          .child(item.label)
          .when(Boolean(item.dot), (e) => e.child(div().size(6).rounded(3).bg(t.accent)));
      }));
  }

  // The row under a header: tools and filters, 36 px.
  function toolbar(t) {
    return h_flex().h(SIZE.toolbar).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border);
  }

  // A 28 px list row (tree, files, keys, tables): indent by depth, selected or hovered.
  function row(id, t, { selected = false, depth = 0 } = {}) {
    return h_flex().id(id).h(SIZE.row).flex_none().pl(8 + depth * 16).pr(8).gap(6).items_center().rounded(SIZE.radius)
      .when(selected, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover));
  }

  // A tab (terminals in the tab bar, files in Files): raised when active; `dirty`
  // shows the accent dot where × would be (clicking it still closes).
  function tab(id, label, t, { active = false, dirty = false, onClick, onClose, lead = null } = {}) {
    return h_flex().id(id).h(SIZE.control).pl(10).pr(onClose ? 4 : 10).gap(6).flex_none().items_center().rounded(SIZE.radius).text_size(12).cursor_pointer()
      .when(active, (e) => e.bg(t.raised).border_1().border_color(t.border).text_color(t.foreground).font_medium())
      .when(!active, (e) => e.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .when(Boolean(onClick), (e) => e.on_click(onClick))
      .when(Boolean(lead), (e) => e.child(lead))
      .child(div().max_w(220).truncate().child(label))
      .when(Boolean(onClose), (e) => e.child(div().id(`${id}-close`).w(18).h(18).flex().items_center().justify_center().rounded(4)
        .text_color(dirty ? t.accent : t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((ev, cx) => { cx.stop_propagation(); onClose(ev, cx); })
        .child(dirty ? div().size(7).rounded(4).bg(t.accent) : icon("x", 12))));
  }

  // The handle to drag the divider between a list and its content: a 6 px strip
  // laid over the list's right border (`at`: the list's width) by a `relative`
  // parent, as its last child, so no line breaks where it is. It lights up in
  // the accent while hovered or dragged (`active`). `onDown(e, cx)` gets the
  // press (e.click_count 2: a double-click); the press goes no further.
  function splitHandle(id, t, { at, active = false, onDown } = {}) {
    return div().id(id).absolute().top_0().bottom_0().left(Math.max(0, at - 3)).w(6).cursor_col_resize()
      .when(active, (e) => e.bg(t.accent + "88"))
      .hover((s) => s.bg(t.accent + "88"))
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); onDown?.(e, cx); });
  }

  // A small rounded label: "read-only", "off", counts.
  function badge(text, t) {
    return div().h(20).px(8).flex().flex_none().items_center().rounded(10).bg(t.raised).text_color(t.muted).text_size(11).child(text);
  }

  return { icon, frame, header, button, iconButton, divider, segmented, toolbar, row, tab, splitHandle, badge, statusColor: (state, t) => statusColor(t, state) };
}
