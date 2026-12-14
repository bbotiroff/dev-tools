// dev-tools-browser helper: where its data lives. DEV_TOOLS_BROWSER_STATE has no default on
// purpose: a helper started without it (a test, a typo) must never write into the live app's
// data folder. The app home is DEV_TOOLS_BROWSER_APP_HOME, or derived from a data folder at
// <app home>/data/dev-tools-browser.
"use strict";
const fs = require("fs");
const path = require("path");

function resolvePaths(env = process.env) {
  const state = env.DEV_TOOLS_BROWSER_STATE;
  if (!state || !path.isAbsolute(state)) throw new Error("DEV_TOOLS_BROWSER_STATE (the helper's data folder, an absolute path) isn't set");
  const stateDir = path.resolve(state);
  let appHome = env.DEV_TOOLS_BROWSER_APP_HOME ? path.resolve(env.DEV_TOOLS_BROWSER_APP_HOME) : null;
  if (!appHome && path.basename(stateDir) === "dev-tools-browser" && path.basename(path.dirname(stateDir)) === "data") appHome = path.dirname(path.dirname(stateDir));
  if (!appHome || !path.isAbsolute(appHome)) throw new Error("DEV_TOOLS_BROWSER_APP_HOME (the app home frame paths are relative to) isn't set");
  let rel = path.relative(appHome, stateDir);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    // /tmp and /private/tmp: compare the real paths.
    try { rel = path.relative(fs.realpathSync(appHome), fs.realpathSync(stateDir)); } catch { /* not there yet */ }
    if (rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("the helper's data folder must be inside the app home");
    return { stateDir: fs.realpathSync(stateDir), appHome: fs.realpathSync(appHome) };
  }
  return { stateDir, appHome };
}

module.exports = { resolvePaths };
