#!/usr/bin/env bash
# Copies the panels' shared look (shared/ui.js, shared/util.js and shared/icons/) into each mod
# that uses it. Herdr mods can't import from another mod's folder, so each
# keeps its own copy; edit shared/ and run this. test/shared/ui.test.mjs fails
# while a copy differs.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
MODS=(dev-tools-tabs dev-tools-files env-editor review-me api-client db-client dev-tools-spaces dev-tools-agents bruno-client dev-tools-browser)
for mod in "${MODS[@]}"; do
  dst="$HERE/mods/$mod"
  [[ -d "$dst" ]] || { echo "no mod $mod" >&2; exit 1; }
  cp "$HERE/shared/ui.js" "$dst/ui.js"
  cp "$HERE/shared/util.js" "$dst/util.js"
  rm -rf "$dst/icons"
  mkdir -p "$dst/icons"
  cp "$HERE/shared/icons/"*.svg "$dst/icons/"
done
echo "✓ shared look copied into ${MODS[*]}"
