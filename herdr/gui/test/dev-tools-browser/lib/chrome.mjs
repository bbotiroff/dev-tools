// Real headless Chrome for the engine test: a temporary profile, --remote-debugging-port=0 (its
// port read from DevToolsActivePort), the panel's flags (new headless on a 2x virtual screen),
// and a mock keychain so a fresh profile never asks the Mac's keychain. Killed as a process
// group, profile removed. relaunch() restarts it on the same port and profile (as browserc does
// when it switches modes). `key` names the profile folder as browserc does (<profiles>/<key>):
// the helper only connects to the Chrome of the profile a panel names. `headless: false` with
// `window: true` launches it as a window would be (no --screen-info): not a panel's Chrome.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

export const CHROME = process.env.DEV_TOOLS_BROWSER_TEST_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
export const haveChrome = () => fs.existsSync(CHROME);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchChrome({ root = os.tmpdir(), extraArgs = [], key = null, window = false } = {}) {
  const base = fs.mkdtempSync(path.join(root, "dtb-chrome-"));
  const dir = key ? path.join(base, key) : base;
  fs.mkdirSync(dir, { recursive: true });
  const portFile = path.join(dir, "DevToolsActivePort");
  const start = (port) => spawn(CHROME, [
    `--user-data-dir=${dir}`, `--remote-debugging-port=${port}`, "--no-first-run", "--no-default-browser-check",
    "--headless=new", ...(window ? [] : ["--screen-info={0,0 7680x4800 devicePixelRatio=2}"]),
    "--use-mock-keychain", "--password-store=basic", "--disable-background-networking", "--disable-component-update",
    "--disable-sync", "--disable-features=MediaRouter,OptimizationHints", ...extraArgs, "about:blank",
  ], { stdio: "ignore", detached: true });
  const readPort = async () => {
    for (let i = 0; i < 150; i++) {
      await sleep(100);
      try { const p = Number(fs.readFileSync(portFile, "utf8").split("\n")[0]); if (p) return p; } catch { /* not yet */ }
    }
    return null;
  };
  const stop = async (proc) => {
    try { process.kill(-proc.pid, "SIGTERM"); } catch { /* gone */ }
    for (let i = 0; i < 60; i++) { try { process.kill(proc.pid, 0); } catch { break; } await sleep(50); }
    try { process.kill(-proc.pid, "SIGKILL"); } catch { /* gone */ }
    await sleep(100);
  };
  let proc = start(0);
  const port = await readPort();
  const chrome = {
    port, dir,
    get pid() { return proc.pid; },
    async relaunch() {
      await stop(proc);
      proc = start(port);
      for (let i = 0; i < 150; i++) { // a fixed port: asked, not read from DevToolsActivePort
        await sleep(100);
        try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) return; } catch { /* not yet */ }
      }
      throw new Error("Chrome didn't come back on its port");
    },
    async kill() { await stop(proc); fs.rmSync(base, { recursive: true, force: true }); },
  };
  if (!port) { await chrome.kill(); throw new Error("Chrome didn't open its DevTools port"); }
  return chrome;
}
