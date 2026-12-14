// dev-tools-browser helper: frame files and the pacing of Chrome's screencast.
//
// Pure (the clock and timers are passed in): file names, the true pixel size from a JPEG or
// PNG header, pruning, the rate table, and FramePipeline, which decides per screencast frame
// ("cast") whether to drop it (Chrome's echo, or older than a still), when to ack it (the ack
// gap is what limits Chrome's encoding), when to write it, and when to take a sharp still
// once the page has gone quiet.
"use strict";

// The helper's run, in base36 of its start time: names never repeat after a restart (Herdr
// caches images by path).
const runId = (ms = Date.now()) => Math.floor(ms).toString(36);
const frameName = (run, seq, ext) => `${run}-${seq}.${ext}`;
function parseFrameName(name) {
  const m = /^([0-9a-z]+)-(\d+)\.(jpg|png)$/.exec(String(name));
  return m ? { run: m[1], seq: Number(m[2]), ext: m[3] } : null;
}

// Width and height from the file's own header: PNG IHDR, or a JPEG SOF segment (baseline,
// extended, progressive, lossless; Huffman or arithmetic). Null when it isn't one.
function imageSize(buf) {
  if (!buf || buf.length < 24) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf.toString("latin1", 12, 16) === "IHDR") {
    return { type: "png", w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return null;
    let marker = buf[i + 1];
    while (marker === 0xff && i + 2 < buf.length) { i++; marker = buf[i + 1]; } // fill bytes
    i += 2;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // no length
    if (marker === 0xd9 || marker === 0xda) return null; // end of image / scan before any SOF
    if (i + 2 > buf.length) return null;
    const len = buf.readUInt16BE(i);
    const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (sof) {
      if (i + 7 > buf.length) return null;
      return { type: "jpeg", h: buf.readUInt16BE(i + 3), w: buf.readUInt16BE(i + 5) };
    }
    i += len;
  }
  return null;
}

// Which written files to delete: keeps the newest `keep`, every held file, and anything younger
// than minAgeMs. files: [{name, at}] oldest first.
function pruneList(files, { held = new Set(), now = Date.now(), keep = 24, minAgeMs = 5000 } = {}) {
  const out = [];
  const cut = files.length - keep;
  files.forEach((f, i) => { if (i < cut && !held.has(f.name) && now - f.at >= minAgeMs) out.push(f.name); });
  return out;
}

// The rate table (design.md §4): ack gap per state, and how often a still may be taken.
const RATES = {
  scrolling: { gap: 33, stillEvery: 0 },
  interacting: { gap: 33, stillEvery: 0 },
  watching: { gap: 100, stillEvery: 1000 },
  background: { gap: 250, stillEvery: 2000 },
  hidden: { gap: 250, stillEvery: 2000 },
};
const SCROLL_MS = 300, INTERACT_MS = 1000;

function rateState({ visible, active, now, lastInputAt = -Infinity, lastScrollAt = -Infinity }) {
  if (!visible) return "hidden";
  if (now - lastScrollAt < SCROLL_MS) return "scrolling";
  if (now - lastInputAt < INTERACT_MS) return "interacting";
  return active ? "watching" : "background";
}

const castScaleFor = (state, motionScale = 1) => (state === "scrolling" ? motionScale : 2);

// One page session's casts. Callbacks:
//   rate() -> {gap, stillEvery}      the current row of the table
//   ack(frameNumber)                 Page.screencastFrameAck (the frame's own params.sessionId)
//   writeCast(cast)                  write and announce a distinct cast
//   capture() -> Promise<still|null> Page.captureScreenshot (null: couldn't, e.g. a dialog)
//   writeStill(still)                write and announce the still
// A cast is {frameNumber, hash, timestamp (s, Chrome's metadata), ...anything the writer needs}.
class FramePipeline {
  constructor({ rate, ack, writeCast, capture, writeStill, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, settleMs = 200 }) {
    Object.assign(this, { rate, ackOut: ack, writeCast, capture, writeStill, now, setTimer, clearTimer, settleMs });
    this.counts = { received: 0, echo: 0, stale: 0, written: 0, stills: 0, stillsDropped: 0 };
    this.lastAckAt = -Infinity;
    this.lastStillAt = -Infinity;
    this.pendingAcks = [];
    this.ackTimer = null;
    this.settleTimer = null;
    this.lastHash = null;      // the previous cast's, written or not
    this.latest = null;        // a distinct cast waiting for its ack slot
    this.epoch = 0;            // distinct casts so far
    this.staleBefore = null;   // casts stamped before this (s) are older than the last still
    this.capturing = false;
    this.settleAgain = false;  // the page settled while a capture ran: settle again after it
    this.stillCurrent = false; // the newest file is a still of what is on the page now
    this.stopped = false;
  }

  cast(c) {
    this.counts.received++;
    this.pendingAcks.push(c.frameNumber);
    if (this.stopped) { this.ackAll(); return; }
    if (c.hash === this.lastHash) {
      this.counts.echo++; // Chrome's echo after a still, or nothing changed: no write, timer untouched
    } else {
      this.lastHash = c.hash;
      if (this.staleBefore !== null && typeof c.timestamp === "number" && c.timestamp < this.staleBefore) {
        this.counts.stale++;
      } else {
        this.latest = c;
        this.epoch++;
        this.stillCurrent = false;
        this.armSettle();
      }
    }
    this.pump();
  }

  // Something worth a still even without a new cast: attach, show, a settled resize, a load.
  trigger() {
    if (this.stopped) return;
    this.stillCurrent = false;
    this.armSettle();
  }

  // A screencast (re)start: acks owed to the old one go now, and its last cast is forgotten so
  // the new one's first cast is always written.
  reset() {
    this.ackAll();
    this.lastHash = null;
    this.latest = null;
    this.staleBefore = null;
  }

  stop() {
    this.stopped = true;
    this.ackAll();
    this.latest = null;
    if (this.settleTimer) { this.clearTimer(this.settleTimer); this.settleTimer = null; }
  }

  start() { this.stopped = false; }

  ackAll() {
    if (this.ackTimer) { this.clearTimer(this.ackTimer); this.ackTimer = null; }
    const acks = this.pendingAcks;
    this.pendingAcks = [];
    for (const n of acks) this.ackOut(n);
  }

  // One ack per slot: the slot opens `gap` ms after the last ack.
  pump() {
    if (this.ackTimer || !this.pendingAcks.length) return;
    const wait = this.lastAckAt + this.rate().gap - this.now();
    if (wait <= 0) this.slot();
    else this.ackTimer = this.setTimer(() => { this.ackTimer = null; this.slot(); }, wait);
  }

  slot() {
    this.lastAckAt = this.now();
    if (this.latest) {
      const c = this.latest;
      this.latest = null;
      this.counts.written++;
      this.writeCast(c);
    }
    const n = this.pendingAcks.shift();
    if (n !== undefined) this.ackOut(n);
    if (this.pendingAcks.length) this.pump();
  }

  armSettle() {
    if (this.settleTimer) this.clearTimer(this.settleTimer);
    this.settleTimer = this.setTimer(() => { this.settleTimer = null; this.settled(); }, this.settleMs);
  }

  settled() {
    if (this.capturing) { this.settleAgain = true; return; }
    if (this.stopped || this.stillCurrent) return;
    const { stillEvery } = this.rate();
    const since = this.now() - this.lastStillAt;
    if (stillEvery && since < stillEvery) {
      this.settleTimer = this.setTimer(() => { this.settleTimer = null; this.settled(); }, stillEvery - since);
      return;
    }
    this.takeStill();
  }

  takeStill() {
    this.capturing = true;
    const epoch = this.epoch, before = this.staleBefore;
    const startedAt = this.now() / 1000;
    this.staleBefore = startedAt;
    Promise.resolve().then(() => this.capture()).catch(() => null).then((still) => {
      this.capturing = false;
      const again = this.settleAgain;
      this.settleAgain = false;
      if (this.stopped) { this.staleBefore = before; return; }
      if (!still) {
        this.staleBefore = before;
        this.counts.stillsDropped++;
        // A settle that fired meanwhile (the panel shown again) still wants its still.
        if (again && !this.settleTimer) this.armSettle();
        return;
      }
      if (this.epoch !== epoch) {
        // The page moved on meanwhile: this still may be older than what was written since.
        this.counts.stillsDropped++;
        if (again && !this.settleTimer) this.armSettle();
        return;
      }
      this.latest = null; // a cast still waiting for its slot is older than this still
      this.lastStillAt = this.now();
      this.stillCurrent = true;
      this.counts.stills++;
      this.writeStill(still);
    });
  }
}

module.exports = { runId, frameName, parseFrameName, imageSize, pruneList, RATES, rateState, castScaleFor, FramePipeline, SCROLL_MS, INTERACT_MS };
