// dev-tools-browser helper: its build stamp, a hash of its own files. start.cjs replaces a
// running helper whose stamp differs (an update installed while it ran), so new code loads.
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function buildId(dir = __dirname) {
  const h = crypto.createHash("sha256");
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith(".cjs")).sort(); } catch { /* none */ }
  for (const f of names) { try { h.update(f).update("\0").update(fs.readFileSync(path.join(dir, f))); } catch { h.update(`${f}:missing`); } }
  return h.digest("hex").slice(0, 16);
}

module.exports = { buildId };
