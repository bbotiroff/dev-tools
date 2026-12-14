// Starts the dev-tools-browser helper the way the mod does (start.cjs, one JSON line out) in a
// temporary app home, with the runtime in DEV_TOOLS_BROWSER_TEST_RUNTIME (e.g. VS Code's
// Electron, run as node) or this node.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const HELPER_DIR = path.resolve(here, "../../../mods/dev-tools-browser/helper");
export const RUNTIME = process.env.DEV_TOOLS_BROWSER_TEST_RUNTIME || process.execPath;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function makeAppHome(root = os.tmpdir()) {
  const appHome = fs.realpathSync(fs.mkdtempSync(path.join(root, "dtb-app-")));
  const stateDir = path.join(appHome, "data", "dev-tools-browser");
  fs.mkdirSync(path.join(appHome, "mods", "dev-tools-browser"), { recursive: true });
  return { appHome, stateDir };
}

// Runs start.cjs (from `dir`, default the repo's helper); resolves {code, out (parsed JSON or
// null), stdout, stderr}.
export function runStart(env, { dir = HELPER_DIR } = {}) {
  return new Promise((resolve) => {
    execFile(RUNTIME, [path.join(dir, "start.cjs")], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", ...env }, timeout: 40000,
    }, (err, stdout, stderr) => {
      let out = null;
      try { out = JSON.parse(String(stdout).trim().split("\n").pop()); } catch { /* not JSON */ }
      resolve({ code: err ? (err.code ?? 1) : 0, out, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

export async function stopPid(pid) {
  if (!pid) return;
  try { process.kill(pid, "SIGTERM"); } catch { return; }
  for (let i = 0; i < 60 && alive(pid); i++) await sleep(50);
  if (alive(pid)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
}
