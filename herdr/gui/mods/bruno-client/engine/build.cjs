// dev-tools bruno-client: the engine's build stamp, a hash of its own files.
// start.cjs replaces a running engine whose stamp differs (an update
// installed while it ran), so new engine code always loads.
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const FILES = ["build.cjs", "engine.cjs", "host.cjs", "model.cjs", "start.cjs", "vscode-shim.cjs"];

function buildId(dir = __dirname) {
  const h = crypto.createHash("sha256");
  for (const f of FILES) { try { h.update(f).update(fs.readFileSync(path.join(dir, f))); } catch { h.update(`${f}:missing`); } }
  return h.digest("hex").slice(0, 16);
}

module.exports = { buildId };
