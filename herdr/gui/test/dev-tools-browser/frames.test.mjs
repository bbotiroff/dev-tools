// dev-tools-browser helper: frame names, header sizes, pruning, rate states and the screencast
// pipeline (echo filter, ack pacing, stills), with a fake clock.
import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { runId, frameName, parseFrameName, imageSize, pruneList, RATES, rateState, castScaleFor, FramePipeline } = require("../../mods/dev-tools-browser/helper/frames.cjs");

function png(w, h) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type), data])) >>> 0);
    return Buffer.concat([len, Buffer.from(type), data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IEND", Buffer.alloc(0))]);
}

// A JPEG head: SOI, APP0 (JFIF), DQT, then a SOFn segment.
function jpeg(w, h, sof = 0xc0) {
  const seg = (marker, body) => { const b = Buffer.alloc(4); b[0] = 0xff; b[1] = marker; b.writeUInt16BE(body.length + 2, 2); return Buffer.concat([b, body]); };
  const app0 = seg(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1"));
  const dqt = seg(0xdb, Buffer.alloc(65));
  const sofBody = Buffer.alloc(15); sofBody[0] = 8; sofBody.writeUInt16BE(h, 1); sofBody.writeUInt16BE(w, 3); sofBody[5] = 3;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, dqt, seg(sof, sofBody), Buffer.from([0xff, 0xd9])]);
}

test("names: run in base36, sequence, extension; parsed back", () => {
  assert.equal(runId(36 ** 3), "1000");
  assert.equal(frameName("abc", 12, "jpg"), "abc-12.jpg");
  assert.deepEqual(parseFrameName("mxi4-12.png"), { run: "mxi4", seq: 12, ext: "png" });
  assert.equal(parseFrameName(".mxi4-12.png.tmp"), null);
  assert.equal(parseFrameName("x-1.gif"), null);
});

test("imageSize: PNG IHDR and JPEG SOF (baseline, progressive), else null", () => {
  assert.deepEqual(imageSize(png(2870, 1940)), { type: "png", w: 2870, h: 1940 });
  assert.deepEqual(imageSize(jpeg(2000, 1400)), { type: "jpeg", w: 2000, h: 1400 });
  assert.deepEqual(imageSize(jpeg(640, 480, 0xc2)), { type: "jpeg", w: 640, h: 480 });
  assert.equal(imageSize(Buffer.from("not an image at all, really")), null);
  assert.equal(imageSize(jpeg(10, 10).subarray(0, 30)), null, "cut before the SOF");
  assert.equal(imageSize(null), null);
});

test("pruneList: keeps the newest 24, held files and young files", () => {
  const files = Array.from({ length: 30 }, (_, i) => ({ name: `r-${i}.jpg`, at: i * 1000 }));
  const now = 40000;
  assert.deepEqual(pruneList(files, { now }), ["r-0.jpg", "r-1.jpg", "r-2.jpg", "r-3.jpg", "r-4.jpg", "r-5.jpg"]);
  assert.deepEqual(pruneList(files, { now, held: new Set(["r-1.jpg"]) }), ["r-0.jpg", "r-2.jpg", "r-3.jpg", "r-4.jpg", "r-5.jpg"]);
  assert.deepEqual(pruneList(files, { now: 5500 }), ["r-0.jpg"], "younger than 5 s stays");
  assert.deepEqual(pruneList(files, { now, keep: 0, minAgeMs: 0, held: new Set(["r-29.jpg"]) }).length, 29);
});

test("rateState and the rate table", () => {
  const base = { visible: true, active: true, now: 10000 };
  assert.equal(rateState({ ...base, visible: false }), "hidden");
  assert.equal(rateState({ ...base, lastScrollAt: 9800 }), "scrolling");
  assert.equal(rateState({ ...base, lastInputAt: 9500 }), "interacting");
  assert.equal(rateState(base), "watching");
  assert.equal(rateState({ ...base, active: false }), "background");
  assert.equal(RATES.scrolling.gap, 33);
  assert.equal(RATES.watching.gap, 100);
  assert.equal(RATES.watching.stillEvery, 1000);
  assert.equal(RATES.background.gap, 250);
  assert.equal(RATES.background.stillEvery, 2000);
  assert.equal(castScaleFor("scrolling", 1), 1);
  assert.equal(castScaleFor("watching", 1), 2);
});

// A pipeline on a fake clock.
function rig({ state = "watching", capture } = {}) {
  let now = 0;
  const timers = new Map();
  let nextId = 0;
  const out = { acks: [], casts: [], stills: [], captures: 0 };
  const p = new FramePipeline({
    rate: () => RATES[state],
    ack: (n) => out.acks.push(n),
    writeCast: (c) => out.casts.push(c.frameNumber),
    capture: capture ?? (async () => { out.captures++; return { still: true }; }),
    writeStill: (s) => out.stills.push(s),
    now: () => now,
    setTimer: (fn, ms) => { const id = ++nextId; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer: (id) => timers.delete(id),
  });
  const advance = async (ms) => {
    const end = now + ms;
    for (;;) {
      let next = null;
      for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t];
      if (!next) break;
      timers.delete(next[0]);
      now = next[1].at;
      next[1].fn();
      await new Promise((r) => setImmediate(r));
    }
    now = end;
    await new Promise((r) => setImmediate(r));
  };
  return { p, out, advance, setState: (s) => { state = s; }, nowMs: () => now };
}

test("pipeline: one ack per gap; the newest distinct cast is written at its slot", async () => {
  const { p, out, advance } = rig({ state: "watching" });
  p.cast({ frameNumber: 1, hash: "a", timestamp: 0 });
  assert.deepEqual(out.casts, [1], "the first slot is open at once");
  assert.deepEqual(out.acks, [1]);
  p.cast({ frameNumber: 2, hash: "b", timestamp: 0.01 });
  p.cast({ frameNumber: 3, hash: "c", timestamp: 0.02 });
  assert.deepEqual(out.acks, [1], "the next ack waits for the 100 ms gap");
  await advance(100);
  assert.deepEqual(out.casts, [1, 3], "cast 2 was superseded by 3 before its slot");
  assert.deepEqual(out.acks, [1, 2]);
  await advance(100);
  assert.deepEqual(out.acks, [1, 2, 3]);
});

test("pipeline: Chrome's echo (same bytes as the previous cast) is never written", async () => {
  const { p, out, advance } = rig({ state: "interacting" });
  p.cast({ frameNumber: 1, hash: "a", timestamp: 0 });
  await advance(40);
  p.cast({ frameNumber: 2, hash: "a", timestamp: 0.04 });
  await advance(40);
  assert.deepEqual(out.casts, [1]);
  assert.deepEqual(out.acks, [1, 2], "echoes are still acked");
  assert.equal(p.counts.echo, 1);
});

test("pipeline: a still once the page is quiet, then nothing more", async () => {
  const { p, out, advance } = rig({ state: "interacting" });
  p.cast({ frameNumber: 1, hash: "a", timestamp: 0 });
  await advance(199);
  assert.equal(out.stills.length, 0);
  await advance(2);
  assert.equal(out.stills.length, 1, "200 ms after the last distinct cast");
  p.cast({ frameNumber: 2, hash: "a", timestamp: 0.3 }); // the echo the capture causes
  await advance(2000);
  assert.equal(out.stills.length, 1);
  assert.deepEqual(out.casts, [1]);
});

test("pipeline: casts stamped before a still's capture are dropped as stale", async () => {
  let resolveCapture;
  const { p, out, advance } = rig({ state: "interacting", capture: () => new Promise((r) => { resolveCapture = r; }) });
  p.cast({ frameNumber: 1, hash: "a", timestamp: 0 });
  await advance(200); // capture starts at t = 0.2 s
  resolveCapture({ still: 1 });
  await advance(1);
  assert.equal(out.stills.length, 1);
  p.cast({ frameNumber: 2, hash: "b", timestamp: 0.15 }); // encoded before the capture began
  await advance(100);
  assert.deepEqual(out.casts, [1]);
  assert.equal(p.counts.stale, 1);
});

test("pipeline: a still the page moved past is dropped, and settles again", async () => {
  let resolveCapture;
  let calls = 0;
  const { p, out, advance } = rig({ state: "interacting", capture: () => { calls++; return new Promise((r) => { resolveCapture = r; }); } });
  p.cast({ frameNumber: 1, hash: "a", timestamp: 0 });
  await advance(200);
  assert.equal(calls, 1);
  p.cast({ frameNumber: 2, hash: "b", timestamp: 0.25 }); // new content while capturing
  await advance(250); // its settle fires during the capture
  resolveCapture({ still: "old" });
  await advance(1);
  assert.equal(out.stills.length, 0, "the old still is dropped");
  assert.equal(p.counts.stillsDropped, 1);
  await advance(250);
  assert.equal(calls, 2, "a new still is taken");
  resolveCapture({ still: "new" });
  await advance(1);
  assert.deepEqual(out.stills, [{ still: "new" }]);
});

test("pipeline: a settle during a capture that comes back empty (hidden meanwhile) still gets its still", async () => {
  let resolveCapture;
  let calls = 0;
  const { p, out, advance } = rig({ state: "watching", capture: () => { calls++; return new Promise((r) => { resolveCapture = r; }); } });
  p.trigger();
  await advance(250); // the settle: capture 1 runs (slow)
  assert.equal(calls, 1);
  p.stop(); p.reset(); p.start(); p.trigger(); // hidden and shown again while it runs
  await advance(250); // the show's settle fires during capture 1
  resolveCapture(null); // capture 1 saw the view hidden: nothing
  await advance(1);
  assert.equal(p.counts.stillsDropped, 1);
  await advance(1500); // a quiet page: no cast arms the settle again
  assert.equal(calls, 2, "the settle that fired meanwhile takes its still");
  resolveCapture({ still: "after show" });
  await advance(1);
  assert.deepEqual(out.stills, [{ still: "after show" }]);
});

test("pipeline: watching takes at most one still a second", async () => {
  const { p, out, advance } = rig({ state: "watching" });
  p.cast({ frameNumber: 1, hash: "a", timestamp: 0 });
  await advance(250);
  assert.equal(out.stills.length, 1);
  p.cast({ frameNumber: 2, hash: "b", timestamp: 0.3 });
  await advance(250);
  assert.equal(out.stills.length, 1, "too soon after the last still");
  await advance(600);
  assert.equal(out.stills.length, 1, "the first still was at 200 ms: the next waits until 1200 ms");
  await advance(150);
  assert.equal(out.stills.length, 2);
});

test("pipeline: stop acks what is owed and writes nothing more", async () => {
  const { p, out, advance } = rig({ state: "background" });
  p.cast({ frameNumber: 1, hash: "a", timestamp: 0 });
  p.cast({ frameNumber: 2, hash: "b", timestamp: 0.01 });
  p.stop();
  assert.deepEqual(out.acks, [1, 2]);
  p.cast({ frameNumber: 3, hash: "c", timestamp: 0.02 });
  await advance(3000);
  assert.deepEqual(out.casts, [1]);
  assert.equal(out.stills.length, 0);
  assert.deepEqual(out.acks, [1, 2, 3]);
});
