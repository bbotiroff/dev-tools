// dev-tools-browser helper against real headless Chrome (skipped without Chrome): the helper is
// started the way the mod starts it (start.cjs; runtime from DEV_TOOLS_BROWSER_TEST_RUNTIME, e.g.
// VS Code's Electron, else this node), Chrome with the panel's flags on --remote-debugging-port=0,
// a 127.0.0.1 test page server. One panel view is driven over the channel exactly as the mod
// does; a second CDP client reads the page to check what happened. Prints the measured numbers.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { launchChrome, haveChrome } from "./lib/chrome.mjs";
import { makeAppHome, runStart, stopPid, alive, RUNTIME } from "./lib/helper.mjs";
import { openView } from "./lib/client.mjs";

const require = createRequire(import.meta.url);
const { Cdp } = require("../../mods/dev-tools-browser/helper/cdp.cjs");

const KEY = "engine-test-0123456789ab";
const VIEW = "engine-view-1";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const numbers = {};

const MAIN = `<!doctype html><html><head><title>main</title><style>
  body { margin: 0; height: 3000px; font: 16px sans-serif; background: #fff; }
  .at { position: absolute; }
</style></head><body>
<button id="btn" class="at" style="left:100px;top:100px;width:200px;height:100px"
  onclick="document.title='clicked '+event.clientX+','+event.clientY; document.body.style.background='#cde';">click</button>
<textarea id="ta" class="at" style="left:100px;top:250px;width:400px;height:100px"></textarea>
<select id="sel" class="at" style="left:100px;top:400px;width:200px;height:30px"
  onchange="window.__changed=(window.__changed||0)+1; document.title='chose '+this.value;" oninput="window.__input=(window.__input||0)+1">
  <option value="a">Apple</option><optgroup label="More"><option value="b">Banana</option><option value="c">Cherry</option></optgroup>
  <option value="d" disabled>Date</option></select>
<a id="blank" class="at" style="left:100px;top:450px;display:block;width:200px;height:30px" href="/second" target="_blank">new tab</a>
<button id="alert" class="at" style="left:100px;top:500px;width:200px;height:30px" onclick="alert('hello from the page'); window.__alerted=true;">alert</button>
<a id="dl" class="at" style="left:100px;top:550px;display:block;width:200px;height:30px" href="/download">download</a>
<input id="file" type="file" class="at" style="left:400px;top:100px;width:200px;height:30px" onchange="document.title='file '+this.files[0].name+' '+this.files[0].size">
<button id="prompt" class="at" style="left:650px;top:100px;width:150px;height:30px" onclick="document.title='answered '+prompt('your name?', 'nobody')">prompt</button>
<button id="busy" class="at" style="left:650px;top:150px;width:150px;height:30px" onclick="const end=Date.now()+2500; while(Date.now()<end){} document.title='busy done'">busy</button>
<div style="position:absolute;top:2500px">bottom</div>
</body></html>`;

const PASSKEY = `<!doctype html><title>passkey</title><body style="margin:0">
<button id="pk" style="position:absolute;left:100px;top:100px;width:200px;height:50px" onclick="
  window.__pk='pending';
  navigator.credentials.create({ publicKey: { challenge: new Uint8Array(32), rp: { name: 't', id: 'localhost' },
    user: { id: new Uint8Array(16), name: 'u', displayName: 'u' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    timeout: 60000, authenticatorSelection: { userVerification: 'required' } } })
  .then(() => { window.__pk='done'; }, (e) => { window.__pk='failed '+e.name; });">passkey</button>
<textarea id="ta" style="position:absolute;left:100px;top:200px;width:400px;height:100px"></textarea></body>`;

describe("dev-tools-browser helper on real Chrome", { skip: haveChrome() ? false : "Google Chrome isn't installed" }, () => {
  let chrome, server, serverPort, home, helper, view, cdp, downloads;
  const requests = []; // {path, ua}
  let tabSession = null, tabId = null;
  let viewId = VIEW;

  const down = () => view.down.messages;
  const mark = () => down().length;
  const waitDown = (pred, ms = 8000, from = 0) => view.down.waitFor(pred, ms, from);
  const waitState = (pred, ms = 8000, from = 0) => waitDown((m) => m.t === "state" && pred(m), ms, from);
  const lastState = () => [...down()].reverse().find((m) => m.t === "state");
  const framesFrom = (i) => down().slice(i).filter((m) => m.t === "frame");
  let seq = 0;
  const input = (events) => { const s = ++seq; view.up.send({ t: "input", seq: s, events }); return s; };
  const click = (x, y, mods = 0) => input([{ k: "down", x, y, button: "left", clicks: 1, mods }, { k: "up", x, y, button: "left", clicks: 1, mods }]);
  const key = (k, char = null, mods = 0) => input([{ k: "key", key: k, char, mods, held: false }]);
  const type = (text) => { for (const ch of text) key(ch.toLowerCase(), ch, ch !== ch.toLowerCase() ? 8 : 0); };

  // The test's own look at the page (a second CDP client).
  async function page(expr, { awaitPromise = false } = {}) {
    const id = lastState()?.tab?.id;
    if (id !== tabId) {
      tabId = id;
      ({ sessionId: tabSession } = await cdp.send("Target.attachToTarget", { targetId: id, flatten: true }));
    }
    const r = await cdp.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise }, tabSession);
    if (r.exceptionDetails) throw new Error(`page threw: ${r.exceptionDetails.text}`);
    return r.result.value;
  }
  async function until(fn, ms = 5000) {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error("condition not met in time");
      await sleep(25);
    }
  }
  const seconds = (t) => t.trim().split(":").reduce((acc, part) => acc * 60 + Number(part), 0); // [[hh:]mm:]ss.cc
  const cpuSeconds = (pid) => seconds(execFileSync("/bin/ps", ["-o", "time=", "-p", String(pid)], { encoding: "utf8" }));
  // CPU time per process of the test's Chrome (its own process group): pid -> s.
  const chromeCpu = () => new Map(execFileSync("/bin/ps", ["-A", "-o", "pgid=,pid=,time="], { encoding: "utf8" }).split("\n")
    .map((l) => l.trim().split(/\s+/)).filter(([g]) => Number(g) === chrome.pid).map(([, pid, t]) => [pid, seconds(t)]));
  // Over the processes alive at the end (one that quit meanwhile takes its time with it).
  const chromeCpuPercent = (a, b, s) => { let d = 0; for (const [pid, t] of b) d += t - (a.get(pid) ?? 0); return Math.round((d / s) * 1000) / 10; };

  before(async () => {
    server = http.createServer((req, res) => {
      requests.push({ path: req.url, ua: String(req.headers["user-agent"] ?? ""), cacheControl: String(req.headers["cache-control"] ?? "") });
      if (req.url === "/slow") { setTimeout(() => { res.setHeader("content-type", "text/html"); res.end("<!doctype html><title>slow</title>"); }, 4000); return; }
      if (req.url === "/download") {
        res.writeHead(200, { "content-type": "text/plain", "content-disposition": 'attachment; filename="report.txt"' });
        res.end("downloaded body\n");
        return;
      }
      res.setHeader("content-type", "text/html; charset=utf-8");
      if (req.url === "/second") res.end("<!doctype html><title>second</title><body>second page</body>");
      else if (req.url === "/spinner") res.end(`<!doctype html><title>spinner</title><style>@keyframes r{to{transform:rotate(360deg)}}
        div{width:40px;height:40px;margin:100px;border:6px solid #ccc;border-top-color:#36c;border-radius:50%;animation:r .8s linear infinite}</style><div></div>`);
      else if (req.url === "/passkey") res.end(PASSKEY);
      else res.end(MAIN);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    serverPort = server.address().port;
    chrome = await launchChrome({ key: KEY }); // its profile folder is named as browserc names it
    home = makeAppHome();
    downloads = fs.mkdtempSync(path.join(os.tmpdir(), "dtb-downloads-"));
    fs.writeFileSync(path.join(downloads, "report.txt"), "already here\n");
    const t0 = Date.now();
    const st = await runStart({
      DEV_TOOLS_BROWSER_STATE: home.stateDir, DEV_TOOLS_BROWSER_APP_HOME: home.appHome,
      DEV_TOOLS_BROWSER_PORTS: String(chrome.port), DEV_TOOLS_BROWSER_DOWNLOADS: downloads, DEV_TOOLS_BROWSER_IDLE_MS: "60000",
      DEV_TOOLS_BROWSER_SILENT_MS: "1500", DEV_TOOLS_BROWSER_DROP_MS: "4000",
    });
    numbers.startMs = Date.now() - t0;
    assert.equal(st.code, 0, `start.cjs failed: ${st.stderr}`);
    helper = st.out;
    cdp = await Cdp.connect(chrome.port);
  });

  after(async () => {
    try { view?.close(); } catch { /* closed */ }
    try { cdp?.close(); } catch { /* closed */ }
    await stopPid(helper?.pid);
    await chrome?.kill();
    server?.close();
    if (home && process.env.DEV_TOOLS_BROWSER_TEST_KEEP) console.log(`kept the app home: ${home.appHome}`);
    else if (home) fs.rmSync(home.appHome, { recursive: true, force: true });
    if (downloads) fs.rmSync(downloads, { recursive: true, force: true });
    console.log(`\nmeasured (${RUNTIME.includes("Visual Studio Code") ? "VS Code Electron" : `node ${process.version}`}): ${JSON.stringify(numbers, null, 2)}`);
  });

  it("start.cjs prints how to reach a running helper, and reuses it", async () => {
    assert.ok(Number.isInteger(helper.port) && helper.token.length === 64 && alive(helper.pid) && /^[0-9a-f]{16}$/.test(helper.build));
    const info = JSON.parse(fs.readFileSync(path.join(home.stateDir, "helper.json"), "utf8"));
    assert.equal(info.pid, helper.pid);
    assert.equal(fs.statSync(path.join(home.stateDir, "helper.json")).mode & 0o777, 0o600);
    assert.equal(fs.statSync(home.stateDir).mode & 0o777, 0o700);
    const again = await runStart({ DEV_TOOLS_BROWSER_STATE: home.stateDir, DEV_TOOLS_BROWSER_APP_HOME: home.appHome });
    assert.equal(again.code, 0);
    assert.equal(again.out.pid, helper.pid, "the running helper is reused");
    numbers.helperRuntime = /started: .*?, (electron [^,]*|node [^,]*), idle/.exec(fs.readFileSync(path.join(home.stateDir, "helper.log"), "utf8"))?.[1];
    // Frames stay out of Spotlight and Time Machine.
    const frames = path.join(home.stateDir, "frames");
    assert.ok(fs.existsSync(path.join(frames, ".metadata_never_index")));
    if (process.platform === "darwin") {
      await until(async () => /\[Excluded\]/.test(execFileSync("/usr/bin/tmutil", ["isexcluded", frames], { encoding: "utf8" })), 5000);
    }
  });

  it("hello attaches: state live, then frames with new names in the key's folder", async () => {
    view = await openView(helper.port, helper.token, VIEW, "tcp");
    const t0 = Date.now();
    view.up.send({ t: "hello", view: VIEW, key: KEY, port: chrome.port, name: "engine", size: { w: 1000, h: 700 }, visible: true, active: true });
    await waitState((s) => s.status === "live");
    numbers.helloToLiveMs = Date.now() - t0;
    const f = await waitDown((m) => m.t === "frame");
    numbers.helloToFirstFrameMs = Date.now() - t0;
    assert.match(f.file, new RegExp(`^data/dev-tools-browser/frames/${KEY}/[0-9a-z]+-\\d+\\.(jpg|png)$`));
    assert.ok(fs.existsSync(path.join(home.appHome, f.file)));
    assert.equal(fs.statSync(path.join(home.stateDir, "frames", KEY)).mode & 0o777, 0o700);
    assert.equal(f.cssW, 1000);
    assert.equal(f.cssH, 700);
    assert.equal(f.pxW, 2000, "2x");
  });

  it("navigates; a sharp 2x still once the page is quiet", async () => {
    const m = mark();
    view.up.send({ t: "nav", action: "go", url: `http://127.0.0.1:${serverPort}/` });
    // The first navigation waits for the user agent: Chrome's client hints take tens of ms, seconds
    // on a busy machine (the helper gives up on them after 15 s).
    await waitState((s) => s.title === "main" && !s.loading && s.url.endsWith(`:${serverPort}/`), 25000, m);
    numbers.uaHintsMs = Number(/client hints read in (\d+) ms/.exec(fs.readFileSync(path.join(home.stateDir, "helper.log"), "utf8"))?.[1]);
    const t0 = Date.now();
    const still = await waitDown((x) => x.t === "frame" && x.still, 8000, m);
    const file = path.join(home.appHome, still.file);
    const buf = fs.readFileSync(file);
    assert.equal(buf.subarray(1, 4).toString(), "PNG");
    assert.equal(buf.readUInt32BE(16), still.pxW);
    assert.equal(still.pxW, 2 * still.cssW);
    assert.equal(still.pxH, 2 * still.cssH);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    numbers.still = { pxW: still.pxW, pxH: still.pxH, bytes: buf.length, msAfterLoadSeen: Date.now() - t0 };
    const names = framesFrom(0).map((x) => x.file);
    assert.equal(new Set(names).size, names.length, "every frame has a new name");
    const st = lastState();
    assert.equal(st.canBack, true);
  });

  it("a reloaded panel (a new view id, over WebSocket) keeps the page focused when the old view lets go", async () => {
    // Early on purpose: no click has given the page real focus yet, so its focus is the
    // emulation's alone. The test's own session is attached while the old view still shows the
    // page (a session attached later makes Chrome apply every session's emulation again).
    assert.equal(await page("document.hasFocus()"), true);
    view.close();
    viewId = "engine-view-2";
    view = await openView(helper.port, helper.token, viewId, "ws");
    view.up.send({ t: "hello", view: viewId, key: KEY, port: chrome.port, name: "engine", size: { w: 1000, h: 700 }, visible: true, active: true });
    await waitState((s) => s.status === "live", 5000);
    await waitDown((x) => x.t === "frame", 5000);
    await sleep(3600); // the old view counts as hidden 3 s after its connections closed
    assert.equal(await page("document.hasFocus()"), true, "focus emulation stays on for the new view");
  });

  it("a static page writes no files for 2 s after its still", async () => {
    await sleep(300); // the still's own echo
    const m = mark();
    const files = fs.readdirSync(path.join(home.stateDir, "frames", KEY)).length;
    await sleep(2000);
    assert.deepEqual(framesFrom(m), []);
    assert.equal(fs.readdirSync(path.join(home.stateDir, "frames", KEY)).length, files);
  });

  it("the user agent: no Headless, full version list, Google Chrome brands, also on the wire", async () => {
    const ua = await page("navigator.userAgent");
    assert.doesNotMatch(ua, /Headless/);
    const he = await page(`navigator.userAgentData.getHighEntropyValues(["fullVersionList"]).then((v) => ({ full: v.fullVersionList, brands: navigator.userAgentData.brands }))`, { awaitPromise: true });
    assert.ok(he.full.length > 0, "fullVersionList isn't empty");
    assert.ok(he.brands.some((b) => b.brand === "Google Chrome"), "brands say Google Chrome");
    assert.ok(!he.brands.some((b) => /Headless/.test(b.brand)));
    const req = requests.filter((r) => r.path === "/").pop();
    const why = () => `requests ${requests.map((r) => `${r.path}${/Headless/.test(r.ua) ? "(headless)" : ""}`).join(" ")}; log: ${
      fs.readFileSync(path.join(home.stateDir, "helper.log"), "utf8").split("\n").filter((l) => /user agent|browser on/.test(l)).join(" | ")}`;
    assert.doesNotMatch(req.ua, /Headless/, `the request header too (${why()})`);
    numbers.uaFullVersionListLength = he.full.length;
  });

  it("a click lands on the right CSS point; ack, then the next frame", async () => {
    const m = mark();
    const t0 = Date.now();
    const s = click(200, 150);
    const ack = await waitDown((x) => x.t === "ack" && x.seq >= s, 5000, m);
    numbers.clickToAckMs = Date.now() - t0;
    assert.equal(ack.seq, s);
    await waitDown((x) => x.t === "frame", 5000, m);
    numbers.clickToNextFrameMs = Date.now() - t0;
    const st = await waitState((x) => x.title.startsWith("clicked"), 5000, m);
    assert.equal(st.title, "clicked 200,150");
  });

  it("typing Hello, Enter, x in a textarea gives Hello\\nx; ⌘A then Backspace empties it", async () => {
    const m = mark();
    click(300, 300);
    await waitState((s) => s.editable === true, 5000, m);
    type("Hello");
    key("enter");
    type("x");
    await until(async () => (await page("document.getElementById('ta').value")) === "Hello\nx");
    key("a", "a", 4);
    key("backspace");
    await until(async () => (await page("document.getElementById('ta').value")) === "");
    await page("document.activeElement.blur()");
    await waitState((s) => s.editable === false, 5000);
  });

  it("the cursor follows the page (text over the textarea, pointer over a link)", async () => {
    const m = mark();
    input([{ k: "move", x: 300, y: 300, buttons: 0, mods: 0 }]);
    await waitState((s) => s.cursor === "text", 5000, m);
    input([{ k: "move", x: 150, y: 465, buttons: 0, mods: 0 }]);
    await waitState((s) => s.cursor === "pointer", 5000, m);
  });

  it("wheel scrolls; casts drop to motionScale (1x) while scrolling, back to 2x after", async () => {
    const m = mark();
    try {
      for (let i = 0; i < 4; i++) { input([{ k: "wheel", x: 600, y: 300, dx: 0, dy: 150, mods: 0 }]); await sleep(60); }
      await until(async () => (await page("scrollY")) > 100);
      // (a cast already on its way when scrolling began can still be 2x)
      await waitDown((x) => x.t === "frame" && !x.still && x.pxW === x.cssW, 3000, m);
    } finally {
      input([{ k: "wheel", x: 600, y: 300, dx: 0, dy: -5000, mods: 0 }]);
      await until(async () => (await page("scrollY")) === 0).catch(() => page("scrollTo(0, 0)")); // later checks click by position
    }
    await sleep(500); // scrolling ends 300 ms after the last wheel
    const m2 = mark();
    await page("document.getElementById('btn').textContent = 'changed'");
    const after2 = await waitDown((x) => x.t === "frame" && !x.still, 5000, m2);
    assert.equal(after2.pxW, 2 * after2.cssW, "2x again");
  });

  it("a <select> press opens the panel's list; choosing fires input and change", async () => {
    const m = mark();
    click(150, 415);
    const open = await waitDown((x) => x.t === "selectOpen", 5000, m);
    assert.deepEqual(open.options, [
      { label: "Apple", disabled: false, group: null }, { label: "Banana", disabled: false, group: "More" },
      { label: "Cherry", disabled: false, group: "More" }, { label: "Date", disabled: true, group: null },
    ]);
    assert.equal(open.selected, 0);
    assert.deepEqual(open.rect, { x: 100, y: 400, w: 200, h: 30 });
    await sleep(100);
    assert.equal(await page("window.__changed || 0"), 0, "the press itself changed nothing");
    view.up.send({ t: "select", index: 2 });
    await waitState((s) => s.title === "chose c", 5000, m);
    assert.equal(await page("window.__input"), 1);
    assert.equal(await page("window.__changed"), 1);
    // The list closed: the next press reaches the page.
    const m2 = mark();
    click(200, 150);
    await waitState((s) => s.title === "clicked 200,150", 5000, m2);
  });

  it("alert(): the click is acked while the dialog is open; state.dialog; accepted", async () => {
    const m = mark();
    const s = click(200, 515);
    const st = await waitState((x) => x.dialog !== null, 5000, m);
    assert.deepEqual(st.dialog, { type: "alert", message: "hello from the page", defaultPrompt: "" });
    const ack = await waitDown((x) => x.t === "ack" && x.seq === s, 2000, m);
    assert.ok(down().indexOf(ack) >= 0, "acked before the dialog was answered");
    const s2 = key("a", "a");
    await waitDown((x) => x.t === "ack" && x.seq === s2, 2000, m); // dropped while the dialog is open, still acked
    view.up.send({ t: "dialog", accept: true, text: null });
    await waitState((x) => x.dialog === null, 5000, m);
    assert.equal(await page("window.__alerted"), true);
  });

  it("a resize changes the frame size", async () => {
    const m = mark();
    view.up.send({ t: "size", w: 800, h: 600 });
    const f = await waitDown((x) => x.t === "frame" && x.cssW === 800, 5000, m);
    assert.equal(f.cssH, 600);
    assert.equal(f.pxW, 1600);
    const tiny = mark();
    view.up.send({ t: "size", w: 300, h: 200 });
    const g = await waitDown((x) => x.t === "frame" && x.cssW === 500, 5000, tiny);
    assert.equal(g.cssH, 288, "floored at 500x288 CSS px");
    const back = mark();
    view.up.send({ t: "size", w: 1000, h: 700 });
    await waitDown((x) => x.t === "frame" && x.cssW === 1000 && x.cssH === 700, 5000, back);
  });

  it("visible:false writes no files for 1 s; showing again streams and takes a still", async () => {
    view.up.send({ t: "visible", visible: false, active: false });
    await sleep(150);
    const m = mark();
    const before1 = fs.readdirSync(path.join(home.stateDir, "frames", KEY)).filter((n) => !n.startsWith(".")).length;
    await page("document.body.style.background = '#fdd'"); // a change Chrome would otherwise cast
    await sleep(1000);
    assert.deepEqual(framesFrom(m), []);
    assert.ok(fs.readdirSync(path.join(home.stateDir, "frames", KEY)).filter((n) => !n.startsWith(".")).length <= before1);
    const beats = down().slice(m).filter((x) => x.t === "beat").length;
    assert.ok(beats <= 1, "beats slow down while hidden");
    const m2 = mark();
    view.up.send({ t: "visible", visible: true, active: true });
    await waitDown((x) => x.t === "frame" && x.still, 5000, m2);
    await waitDown((x) => x.t === "beat", 2000, m2);
  });

  it("a download lands under a free name, with a Show in Finder chip", async () => {
    const m = mark();
    click(150, 565);
    const st = await waitState((s) => s.chips.some((c) => c.text.startsWith("Downloaded")), 10000, m);
    const chip = st.chips.find((c) => c.text.startsWith("Downloaded"));
    assert.equal(chip.text, "Downloaded report (1).txt");
    assert.equal(chip.actionLabel, "Show in Finder");
    assert.equal(chip.action.t, "reveal");
    assert.equal(fs.readFileSync(path.join(downloads, "report (1).txt"), "utf8"), "downloaded body\n");
    assert.equal(fs.readFileSync(path.join(downloads, "report.txt"), "utf8"), "already here\n");
    view.up.send({ t: "dismiss", id: chip.id });
    await waitState((s) => !s.chips.some((c) => c.id === chip.id), 3000, m);
  });

  it("target=_blank from a click is followed, with a way back", async () => {
    const m = mark();
    const before1 = lastState().tab.id;
    const t0 = Date.now();
    click(150, 465);
    const st = await waitState((s) => s.tab.id !== before1 && s.title === "second", 8000, m);
    numbers.newTabFollowMs = Date.now() - t0;
    // Its address too: the tab is followed before it navigates, and its commit can come before
    // the session's Page domain is on (so no frameNavigated): the address field stayed empty.
    await waitState((s) => s.tab.id !== before1 && /\/second$/.test(s.url) && !s.loading, 5000, m);
    const back = st.chips.find((c) => c.id === "back");
    assert.ok(back, "a back chip");
    assert.deepEqual(back.action, { t: "tab", action: "back", id: before1 });
    await waitDown((x) => x.t === "frame", 5000, m);
    const ua = await page("navigator.userAgent");
    assert.doesNotMatch(ua, /Headless/, "the followed tab has the user agent too");
    numbers.followedTabFirstRequestHeadless = /Headless/.test(requests.filter((r) => r.path === "/second").pop()?.ua ?? "");
    const m2 = mark();
    view.up.send(back.action);
    await waitState((s) => s.tab.id === before1 && !s.chips.some((c) => c.id === "back"), 5000, m2);
    await waitDown((x) => x.t === "frame", 5000, m2);
  });

  it("a modal passkey request doesn't freeze typing", async () => {
    const m = mark();
    view.up.send({ t: "nav", action: "go", url: `http://localhost:${serverPort}/passkey` });
    await waitState((s) => s.title === "passkey" && !s.loading, 8000, m);
    await sleep(300);
    click(200, 125);
    await until(async () => (await page("window.__pk")) !== undefined);
    const pk = await page("window.__pk");
    numbers.passkeyRequestState = pk;
    const m2 = mark();
    click(300, 250);
    await waitState((s) => s.editable === true, 5000, m2);
    type("abc");
    await until(async () => (await page("document.getElementById('ta').value")) === "abc", 3000);
    assert.equal(lastState().stalled, false);
  });

  it("nav back and forward step through history", async () => {
    const m = mark();
    view.up.send({ t: "nav", action: "back" });
    // (the main page may come back from the back/forward cache with the title a script gave it)
    await waitState((s) => s.url === `http://127.0.0.1:${serverPort}/` && !s.loading && s.canForward, 8000, m);
    const m2 = mark();
    view.up.send({ t: "nav", action: "forward" });
    await waitState((s) => s.url === `http://localhost:${serverPort}/passkey` && s.title === "passkey" && !s.loading && !s.canForward, 8000, m2);
  });

  it("a reconnect (back over TCP) gets the state and last frame at once; the same hello re-attaches nothing", async () => {
    const tab = lastState().tab.id;
    view.close();
    await sleep(300);
    view = await openView(helper.port, helper.token, viewId, "tcp");
    const st = await waitState((s) => s.status === "live", 3000);
    assert.equal(st.tab.id, tab);
    const again = await waitDown((x) => x.t === "frame", 3000);
    assert.ok(fs.existsSync(path.join(home.appHome, again.file)));
    const m = mark();
    view.up.send({ t: "hello", view: viewId, key: KEY, port: chrome.port, name: "engine", size: { w: 1000, h: 700 }, visible: true, active: true });
    await sleep(300);
    assert.ok(!down().slice(m).some((x) => x.t === "state" && x.status === "connecting"), "not re-attached");
    assert.equal(lastState().tab.id, tab);
    const m2 = mark();
    const s2 = click(300, 250);
    await waitDown((x) => x.t === "ack" && x.seq === s2, 3000, m2);
  });

  it("insert types text as one paste; the file chooser gives the page a file", async () => {
    const m = mark();
    view.up.send({ t: "nav", action: "go", url: `http://127.0.0.1:${serverPort}/` });
    await waitState((s) => s.title === "main" && !s.loading, 8000, m);
    await sleep(200);
    const m2 = mark();
    click(300, 300);
    await waitState((s) => s.editable === true, 5000, m2);
    view.up.send({ t: "insert", text: "inserted ✓ text" });
    await until(async () => (await page("document.getElementById('ta').value")) === "inserted ✓ text");
    const upload = path.join(downloads, "upload me.txt");
    fs.writeFileSync(upload, "12345");
    const m3 = mark();
    click(450, 115);
    const ch = await waitDown((x) => x.t === "chooser", 5000, m3);
    assert.equal(ch.multiple, false);
    view.up.send({ t: "files", paths: [upload] });
    await waitState((s) => s.title === "file upload me.txt 5", 5000, m3);
  });

  // Headless Chrome keeps its own clipboard: a probe saw the macOS pasteboard's change count stay
  // the same through these copies and cuts.
  it("copy and cut send the selected text; cut reads before it cuts; an empty cut cuts nothing", async () => {
    const m = mark();
    click(300, 300);
    await waitState((s) => s.editable === true, 5000, m);
    await page(`(() => { const t = document.getElementById("ta"); t.value = "alpha beta gamma"; t.setSelectionRange(6, 10); return true; })()`);
    let m2 = mark();
    view.up.send({ t: "copy" });
    assert.equal((await waitDown((x) => x.t === "copied", 3000, m2)).text, "beta");
    assert.equal(await page(`document.getElementById("ta").value`), "alpha beta gamma");
    await page(`document.getElementById("ta").setSelectionRange(11, 16)`);
    m2 = mark();
    view.up.send({ t: "cut" });
    const z = key("z", "z"); // typed right after the cut: it waits for the cut
    assert.equal((await waitDown((x) => x.t === "copied", 3000, m2)).text, "gamma");
    await waitDown((x) => x.t === "ack" && x.seq === z, 3000, m2);
    await until(async () => (await page(`document.getElementById("ta").value`)) === "alpha beta z");
    await page(`document.getElementById("ta").setSelectionRange(3, 3)`);
    m2 = mark();
    view.up.send({ t: "cut" });
    await sleep(400);
    assert.ok(!down().slice(m2).some((x) => x.t === "copied"), "nothing selected: nothing copied");
    assert.equal(await page(`document.getElementById("ta").value`), "alpha beta z");
  });

  it("prompt() takes the panel's text; a dismissed select or file chooser changes nothing", async () => {
    const m = mark();
    view.up.send({ t: "nav", action: "go", url: `http://127.0.0.1:${serverPort}/` });
    await waitState((s) => s.title === "main" && !s.loading, 8000, m);
    await sleep(200);
    const m2 = mark();
    click(725, 115);
    const st = await waitState((s) => s.dialog?.type === "prompt", 5000, m2);
    assert.equal(st.dialog.message, "your name?");
    assert.equal(st.dialog.defaultPrompt, "nobody");
    view.up.send({ t: "dialog", accept: true, text: "panel answer" });
    await waitState((s) => s.title === "answered panel answer" && s.dialog === null, 5000, m2);
    const m3 = mark();
    click(200, 415);
    await waitDown((x) => x.t === "selectOpen", 5000, m3);
    view.up.send({ t: "select", index: null });
    const m4 = mark();
    click(200, 150);
    await waitState((s) => s.title === "clicked 200,150", 5000, m4); // the list closed: input reaches the page again
    assert.equal(await page("document.getElementById('sel').value"), "a");
    assert.equal(await page("window.__changed || 0"), 0);
    const m5 = mark();
    click(450, 115);
    await waitDown((x) => x.t === "chooser", 5000, m5);
    view.up.send({ t: "files", paths: null });
    await sleep(300);
    assert.equal(await page("document.getElementById('file').files.length"), 0);
    assert.equal(lastState().title, "clicked 200,150");
  });

  it("a page too busy to answer input: state.stalled, then clear once it answers", async () => {
    const m = mark();
    const c = click(725, 165);
    await waitState((s) => s.stalled === true, 4000, m);
    await waitDown((x) => x.t === "ack" && x.seq === c, 6000, m);
    await waitState((s) => s.stalled === false && s.title === "busy done", 3000, m);
  });

  it("an endless loop: reload ends the script first, then reloads (a plain reload never runs)", async () => {
    const m = mark();
    await page("setTimeout(() => { for (;;) {} }, 50), 1");
    await sleep(400);
    view.up.send({ t: "nav", action: "reload" });
    await waitState((s) => s.loading, 6000, m);
    await waitState((s) => !s.loading && s.title === "main", 8000, m);
    assert.equal(await page("1 + 1"), 2, "the page answers again");
  });

  it("nav stop ends a slow load; hardReload asks the server afresh", async () => {
    const m = mark();
    view.up.send({ t: "nav", action: "go", url: `http://127.0.0.1:${serverPort}/slow` });
    await waitState((s) => s.loading, 5000, m);
    view.up.send({ t: "nav", action: "stop" });
    const stopped = await waitState((s) => !s.loading, 2000, m);
    assert.notEqual(stopped.title, "slow");
    const before = requests.length;
    const m2 = mark();
    view.up.send({ t: "nav", action: "hardReload" });
    await waitState((s) => s.loading, 5000, m2);
    await waitState((s) => !s.loading, 8000, m2);
    const again = requests.slice(before).find((r) => r.path === "/");
    assert.ok(again, "the page was asked for again");
    assert.match(again.cacheControl, /no-cache/, "a hard reload bypasses the cache");
  });

  it("a tab opened from outside while it shows (browserc open, an agent) is shown at once, with a way back; closing it comes back", async () => {
    const m = mark();
    const before1 = lastState().tab.id;
    const { targetId } = await cdp.send("Target.createTarget", { url: `http://127.0.0.1:${serverPort}/second`, background: true });
    const st = await waitState((s) => s.tab.id === targetId && s.chips.some((c) => c.id === "back"), 5000, m);
    assert.deepEqual(st.chips.find((c) => c.id === "back").action, { t: "tab", action: "back", id: before1 });
    assert.ok(!st.chips.some((c) => c.id === `tab-${targetId}`), "not a chip that times out (the tab would be stranded)");
    await waitState((s) => s.tab.id === targetId && s.title === "second", 5000, m);
    await waitDown((x) => x.t === "frame", 5000, m);
    const m3 = mark();
    await cdp.send("Target.closeTarget", { targetId });
    await waitState((s) => s.tab.id === before1 && s.status === "live" && !s.chips.some((c) => c.id === "back"), 5000, m3);
    await waitDown((x) => x.t === "frame", 5000, m3);
  });

  it("a crashed page says so; reload brings it back", async () => {
    const m = mark();
    await page("1"); // the test's session on the shown tab
    cdp.send("Page.crash", {}, tabSession).catch(() => {});
    await waitState((s) => s.status === "crashed", 5000, m);
    tabId = null;
    const m2 = mark();
    view.up.send({ t: "nav", action: "reload" });
    await waitState((s) => s.status === "live" && s.title === "main" && !s.loading, 8000, m2);
    await waitDown((x) => x.t === "frame", 5000, m2);
  });

  it("idle cost: helper CPU while shown on a quiet page, and hidden; hidden keeps only the held file", async () => {
    await page("document.activeElement && document.activeElement.blur()");
    await sleep(800);
    const pct = (a, b) => Math.round(((b - a) / 3) * 1000) / 10;
    let c0 = cpuSeconds(helper.pid), g0 = chromeCpu();
    await sleep(3000);
    numbers.helperCpuPercentShownIdle = pct(c0, cpuSeconds(helper.pid));
    numbers.chromeCpuPercentShownIdle = chromeCpuPercent(g0, chromeCpu(), 3);
    const drawn = [...down()].reverse().find((x) => x.t === "frame");
    view.up.send({ t: "holding", files: [drawn.file] });
    view.up.send({ t: "visible", visible: false, active: false });
    await sleep(300);
    c0 = cpuSeconds(helper.pid); g0 = chromeCpu();
    await sleep(3000);
    numbers.helperCpuPercentHidden = pct(c0, cpuSeconds(helper.pid));
    numbers.chromeCpuPercentHidden = chromeCpuPercent(g0, chromeCpu(), 3);
    await sleep(2600);
    const left = fs.readdirSync(path.join(home.stateDir, "frames", KEY)).filter((n) => !n.startsWith("."));
    assert.deepEqual(left, [path.basename(drawn.file)], "after 5.5 s hidden only the drawn file is left");
    const m = mark();
    view.up.send({ t: "visible", visible: true, active: true });
    await waitDown((x) => x.t === "frame", 5000, m);
  });

  it("a spinner page: Chrome's CPU shown and hidden (the preview has no parking tab)", async () => {
    const m = mark();
    view.up.send({ t: "nav", action: "go", url: `http://127.0.0.1:${serverPort}/spinner` });
    await waitState((s) => s.title === "spinner" && !s.loading, 8000, m);
    await sleep(800);
    let g0 = chromeCpu(), c0 = cpuSeconds(helper.pid), f0 = framesFrom(m).length;
    await sleep(3000);
    numbers.spinner = { chromeCpuPercentShown: chromeCpuPercent(g0, chromeCpu(), 3), helperCpuPercentShown: Math.round(((cpuSeconds(helper.pid) - c0) / 3) * 1000) / 10, framesPerSecShown: Math.round(((framesFrom(m).length - f0) / 3) * 10) / 10 };
    view.up.send({ t: "visible", visible: false, active: false });
    await sleep(500);
    g0 = chromeCpu(); c0 = cpuSeconds(helper.pid);
    await sleep(3000);
    Object.assign(numbers.spinner, { chromeCpuPercentHidden: chromeCpuPercent(g0, chromeCpu(), 3), helperCpuPercentHidden: Math.round(((cpuSeconds(helper.pid) - c0) / 3) * 1000) / 10 });
    const m2 = mark();
    view.up.send({ t: "visible", visible: true, active: true });
    view.up.send({ t: "nav", action: "go", url: `http://127.0.0.1:${serverPort}/` });
    await waitState((s) => s.title === "main" && !s.loading, 8000, m2);
  });

  it("stats.json: counts and timings only", async () => {
    await sleep(5200);
    const stats = JSON.parse(fs.readFileSync(path.join(home.stateDir, "stats.json"), "utf8"));
    const v = stats.views[viewId];
    assert.ok(v);
    for (const k of ["castsPerSec", "echoDroppedPerSec", "writtenPerSec", "stills", "inputToFrameMs", "bytesWrittenPerSec", "chrome"]) assert.ok(k in v, k);
    const text = JSON.stringify(stats);
    assert.doesNotMatch(text, /127\.0\.0\.1|localhost|passkey|second|main|spinner|alpha|beta|gamma/, "no URLs, titles or text");
    const log = fs.readFileSync(path.join(home.stateDir, "helper.log"), "utf8");
    assert.doesNotMatch(log, /127\.0\.0\.1:\d+\/|localhost:\d+|Hello|\babc\b|inserted|upload me|report|alpha|beta|gamma/, "no URLs, typed text, copied text or file names in the log");
    numbers.statsSample = { stillCaptureMs: v.stillCaptureMs, inputToFrameMs: v.inputToFrameMs, castsPerSec: v.castsPerSec, echoDroppedPerSec: v.echoDroppedPerSec };
  });

  it("a Chrome of another profile on the port is never driven: that panel says not running", async () => {
    const other = "other-profile-0123456789ab", id = "engine-view-other";
    const pages = async () => (await cdp.send("Target.getTargets")).targetInfos.filter((t) => t.type === "page").length;
    const before1 = await pages();
    const v2 = await openView(helper.port, helper.token, id, "tcp");
    try {
      v2.up.send({ t: "hello", view: id, key: other, port: chrome.port, name: "other", size: { w: 800, h: 600 }, visible: true, active: false });
      await v2.down.waitFor((x) => x.t === "state" && x.status === "quit", 14000);
      assert.ok(!v2.down.messages.some((x) => x.t === "frame" || (x.t === "state" && x.status === "live")), "nothing of that Chrome reached the panel");
      assert.equal(await pages(), before1, "no tab opened in it");
      assert.match(fs.readFileSync(path.join(home.stateDir, "helper.log"), "utf8"), /another Chrome \(not this profile's\) listens there/);
    } finally {
      v2.close();
    }
  });

  it("a panel that stops speaking with its sockets open (a reloaded mod's copy) isn't streamed to, then let go; a stopped helper doesn't count", async () => {
    const id = "engine-view-silent";
    const logText = () => fs.readFileSync(path.join(home.stateDir, "helper.log"), "utf8");
    const silences = () => (logText().match(/no word from its panel/g) ?? []).length;
    const v3 = await openView(helper.port, helper.token, id, "tcp");
    let beat = setInterval(() => v3.up.send({ t: "alive" }), 300);
    try {
      v3.up.send({ t: "alive" });
      v3.up.send({ t: "hello", view: id, key: KEY, port: chrome.port, name: "engine", size: { w: 1000, h: 700 }, visible: true, active: false });
      await v3.down.waitFor((x) => x.t === "state" && x.status === "live", 8000);
      // The helper stopped (the Mac slept) for longer than the silence: its panels still speak.
      const before1 = silences();
      process.kill(helper.pid, "SIGSTOP");
      await sleep(2500);
      process.kill(helper.pid, "SIGCONT");
      await sleep(1200);
      assert.equal(silences(), before1, "a stopped helper doesn't take its panels for silent");
      // The panel stops speaking, its sockets open.
      clearInterval(beat);
      beat = null;
      await until(() => silences() > before1, 6000);
      await sleep(300);
      const n = v3.down.messages.filter((x) => x.t === "frame").length;
      const m = mark();
      await page("document.body.style.background = '#f4f4f4', 1");
      await waitDown((x) => x.t === "frame", 5000, m); // the live panel gets the change
      await sleep(800);
      assert.equal(v3.down.messages.filter((x) => x.t === "frame").length, n, "the silent panel gets no frames");
      assert.equal(await v3.down.waitClosed(8000), true, "its sockets are closed after a longer silence");
      await page("document.body.style.background = '', 1");
    } finally {
      if (beat) clearInterval(beat);
      v3.close();
    }
  });

  it("Chrome restarting on the same port (a mode switch): connecting, then live again", async () => {
    const m = mark();
    cdp.close();
    cdp = null;
    tabId = null;
    const t0 = Date.now();
    await chrome.relaunch();
    await waitState((s) => s.status === "connecting", 5000, m);
    await waitState((s) => s.status === "live", 12000, m);
    numbers.reattachAfterRestartMs = Date.now() - t0;
    await waitDown((x) => x.t === "frame", 5000, m);
    cdp = await Cdp.connect(chrome.port);
  });

  it("Chrome quitting: connecting at once, then quit after 10 s of polling", async () => {
    const m = mark();
    cdp.close();
    cdp = null;
    await chrome.kill();
    await waitState((s) => s.status === "connecting", 3000, m);
    const t0 = Date.now();
    await waitState((s) => s.status === "quit", 14000, m);
    numbers.quitAfterMs = Date.now() - t0;
    assert.ok(alive(helper.pid), "the helper itself keeps running");
  });
});
