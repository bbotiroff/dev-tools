// dev-tools-browser: the settle stack of frames the panel draws (plain, so node tests it).
//
// Herdr loads an image the first time it is drawn and shows nothing meanwhile, so a new frame
// is drawn over older ones that are surely loaded: base (drawn unbroken for at least SETTLE ms),
// mid (loading towards that) and the two newest frames (recent: the newest drawn last). A new
// frame becomes mid when there is none, else the newest; the two newest are both kept, so while
// the newest still loads the one before it shows, not mid (up to SETTLE old). Once mid has been
// drawn for SETTLE it becomes base and the older of the newest becomes mid. Frames of another
// size start a stack of their own over the old one, which goes once the new one has a base.
// Every drawn file is held: the helper never deletes it.
//
// A layer: { file, cssW, cssH, still, seq, since } (since: when it was first drawn).
// The state is treated as immutable: every change returns a new one.

export const SETTLE_MS = 1000;
const RECENT = 2;

export function sameSize(a, b) {
  return Boolean(a && b) && Math.abs(a.cssW - b.cssW) <= 1 && Math.abs(a.cssH - b.cssH) <= 1;
}

export function emptyLayers() {
  return { stacks: [] };
}

const layersOf = (s) => [s.base, s.mid, ...s.recent].filter(Boolean);
const newest = (state) => state.stacks[state.stacks.length - 1] ?? null;

// The frame { file, cssW, cssH, still, seq } becomes the newest layer at time `now`.
export function pushFrame(state, frame, now) {
  const layer = { file: frame.file, cssW: frame.cssW, cssH: frame.cssH, still: Boolean(frame.still), seq: frame.seq, since: now };
  const cur = newest(state);
  if (!cur || !sameSize({ cssW: cur.w, cssH: cur.h }, layer)) {
    // Under the new size: the newest older stack that has a base (surely loaded), and the stack
    // drawn last if it has none yet (its mid may be on screen already).
    const based = [...state.stacks].reverse().find((s) => s.base);
    const keep = [based, cur && cur !== based ? cur : null].filter(Boolean);
    keep.sort((a, b) => state.stacks.indexOf(a) - state.stacks.indexOf(b));
    return { stacks: [...keep, { w: layer.cssW, h: layer.cssH, base: null, mid: layer, recent: [] }] };
  }
  if (layersOf(cur).some((l) => l.file === layer.file)) return state; // announced again (a reconnect)
  const next = cur.mid ? { ...cur, recent: [...cur.recent, layer].slice(-RECENT) } : { ...cur, mid: layer };
  return { stacks: [...state.stacks.slice(0, -1), next] };
}

// Promotes what has been drawn for `settle` ms; older stacks go once the newest has a base.
export function settleLayers(state, now, settle = SETTLE_MS) {
  const cur = newest(state);
  if (!cur) return state;
  let next = cur;
  while (next.mid && now - next.mid.since >= settle) next = { ...next, base: next.mid, mid: next.recent[0] ?? null, recent: next.recent.slice(1) };
  if (next === cur) return cur.base && state.stacks.length > 1 ? { stacks: [cur] } : state;
  return { stacks: next.base ? [next] : [...state.stacks.slice(0, -1), next] };
}

// When the next promotion is due (ms since the epoch), or null.
export function nextDue(state, settle = SETTLE_MS) {
  const cur = newest(state);
  return cur?.mid ? cur.mid.since + settle : null;
}

// The layers in the order they are drawn (bottom first), each with its own size.
export function drawnLayers(state) {
  return state.stacks.flatMap(layersOf);
}

// The files the helper must keep: every drawn layer's.
export function heldFiles(state) {
  return drawnLayers(state).map((l) => l.file);
}

// The newest drawn layer (the page's size now), or null.
export function topLayer(state) {
  const all = drawnLayers(state);
  return all[all.length - 1] ?? null;
}

// On hide: only the newest still is kept (else the newest base, else the newest layer), as the
// base of a single stack, so a later show draws it at once.
export function trimToStill(state) {
  const all = drawnLayers(state);
  if (!all.length) return state;
  const pick = [...all].reverse().find((l) => l.still) ?? [...state.stacks].reverse().find((s) => s.base)?.base ?? all[all.length - 1];
  return { stacks: [{ w: pick.cssW, h: pick.cssH, base: pick, mid: null, recent: [] }] };
}
