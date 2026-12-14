#!/bin/bash
# Installs the Herdr desktop app mods of dev-tools (herdr/gui/mods/*) into the
# app's mods folder, ~/.config/herdr-app/mods (or $HERDR_APP_HOME/mods).
#
# - Each mod folder is copied as it is. A copy that differs from the one
#   installed replaces it; the old one is kept in ~/.dev-tools-backup-<time>/.
# - review-me needs the review-me plugin's binary as its engine: it is built
#   (make build, offline) when Go is there, and the mod is told where it is
#   in mods/review-me/config.json.
# - Every mod has "place": "none": Herdr's own layouts get nothing. Open them
#   from the command palette (⌘⇧P): "Review changes", "API client",
#   "Database client".
# - The layout "dev-tools" (layouts/dev-tools.json, a copy of Herdr's main
#   layout) has them in the side panel instead of Changes: Files, Review, API,
#   DB in the tab bar (the dev-tools-tabs mod, a copy of Herdr's tabs). A
#   changed copy replaces the installed one, which is kept in the backup. The
#   first install switches the window to it if one is open; Ctrl-Shift-L, or
#   herdr-app do layout.switch '{"name":"main"}', goes back.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"
DEV_TOOLS="$(cd "$HERE/../.." && pwd)"
APP_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
MODS="$APP_HOME/mods"
PLUGIN="$DEV_TOOLS/herdr/plugins/review-me"
BACKUP="${DEV_TOOLS_BACKUP:-$HOME/.dev-tools-backup-$(date +%Y%m%d-%H%M%S)}/herdr-app-mods"

say() { printf '%s\n' "$*"; }

if [[ ! -d "$APP_HOME" ]]; then
  say "Herdr desktop app home not found at $APP_HOME: open Herdr.app once, then run this again."
  exit 0
fi
mkdir -p "$MODS"

# The engine of the review mod.
if command -v go >/dev/null 2>&1 && [[ -f "$PLUGIN/Makefile" ]]; then
  if make -C "$PLUGIN" build >/dev/null 2>&1; then
    say "✓ Built the review-me engine: $PLUGIN/bin/review-me"
  else
    say "⚠ Could not build $PLUGIN (make build). Run 'go mod download' there once, then this script again."
  fi
elif [[ ! -x "$PLUGIN/bin/review-me" ]]; then
  say "⚠ Go is not installed and $PLUGIN/bin/review-me is missing: the review mod will say so until it is built."
fi

# Where the review-me plugin keeps its settings and data; the mod shares them.
CONFIG_DIR="$HOME/.config/herdr/plugins/config/bbotiroff.herdr-review-me"
if command -v herdr >/dev/null 2>&1; then
  CONFIG_DIR="$(herdr plugin config-dir bbotiroff.herdr-review-me 2>/dev/null || echo "$CONFIG_DIR")"
fi

for src in "$HERE/mods"/*/; do
  [[ -d "$src" ]] || continue
  name="$(basename "$src")"
  dst="$MODS/$name"
  # config.json is written below; gpui-kit.d.ts and jsconfig.json are added by the app itself.
  if [[ -d "$dst" ]] && diff -rq -x config.json -x gpui-kit.d.ts -x jsconfig.json "$src" "$dst" >/dev/null 2>&1; then
    say "✓ $name is up to date"
  else
    if [[ -d "$dst" ]]; then
      mkdir -p "$BACKUP"
      cp -R "$dst" "$BACKUP/$name"
      rm -rf "$dst"
      say "✓ Updated $name (the old copy is in $BACKUP/$name)"
    else
      say "✓ Installed $name"
    fi
    cp -R "$src" "$dst"
  fi
done

# The layouts: plain files, compared and replaced the same way.
NEW_LAYOUT=""
for src in "$HERE/layouts"/*.json; do
  [[ -f "$src" ]] || continue
  name="$(basename "$src")"
  dst="$APP_HOME/layouts/$name"
  mkdir -p "$APP_HOME/layouts"
  if [[ -f "$dst" ]] && cmp -s "$src" "$dst"; then
    say "✓ layout ${name%.json} is up to date"
    continue
  fi
  if [[ -f "$dst" ]]; then
    mkdir -p "$BACKUP"
    cp "$dst" "$BACKUP/layout-$name"
    say "✓ Updated layout ${name%.json} (the old copy is in $BACKUP/layout-$name)"
  else
    say "✓ Installed layout ${name%.json}"
    NEW_LAYOUT="${name%.json}"
  fi
  cp "$src" "$dst"
done

if [[ -d "$MODS/review-me" ]]; then
  printf '{\n  "engine": "%s",\n  "config_dir": "%s"\n}\n' "$PLUGIN/bin/review-me" "$CONFIG_DIR" > "$MODS/review-me/config.json.tmp"
  if ! cmp -s "$MODS/review-me/config.json.tmp" "$MODS/review-me/config.json" 2>/dev/null; then
    mv "$MODS/review-me/config.json.tmp" "$MODS/review-me/config.json"
  else
    rm -f "$MODS/review-me/config.json.tmp"
  fi
fi

# The API client's Open in Bruno runs brunoc.py of this checkout.
if [[ -d "$MODS/api-client" ]]; then
  printf '{\n  "brunoc": "%s"\n}\n' "$DEV_TOOLS/brunoc.py" > "$MODS/api-client/config.json.tmp"
  if ! cmp -s "$MODS/api-client/config.json.tmp" "$MODS/api-client/config.json" 2>/dev/null; then
    mv "$MODS/api-client/config.json.tmp" "$MODS/api-client/config.json"
  else
    rm -f "$MODS/api-client/config.json.tmp"
  fi
fi

# The tab bar's Browser button runs browserc.py of this checkout. The browser-inside-Herdr
# opt-in ("browser": "panel") stays as it was.
if [[ -d "$MODS/dev-tools-tabs" ]]; then
  /usr/bin/python3 -I - "$DEV_TOOLS/browserc.py" "$MODS/dev-tools-tabs/config.json" > "$MODS/dev-tools-tabs/config.json.tmp" <<'PY'
import json, sys
try:
    with open(sys.argv[2], encoding="utf-8") as handle:
        old = json.load(handle)
except (OSError, ValueError):
    old = {}
config = {"browserc": sys.argv[1]}
if isinstance(old, dict) and old.get("browser") == "panel":
    config["browser"] = "panel"
print(json.dumps(config, indent=2))
PY
  if ! cmp -s "$MODS/dev-tools-tabs/config.json.tmp" "$MODS/dev-tools-tabs/config.json" 2>/dev/null; then
    mv "$MODS/dev-tools-tabs/config.json.tmp" "$MODS/dev-tools-tabs/config.json"
  else
    rm -f "$MODS/dev-tools-tabs/config.json.tmp"
  fi
fi

# The browser panel (preview) runs browserc.py of this checkout too.
if [[ -d "$MODS/dev-tools-browser" ]]; then
  printf '{\n  "browserc": "%s"\n}\n' "$DEV_TOOLS/browserc.py" > "$MODS/dev-tools-browser/config.json.tmp"
  if ! cmp -s "$MODS/dev-tools-browser/config.json.tmp" "$MODS/dev-tools-browser/config.json" 2>/dev/null; then
    mv "$MODS/dev-tools-browser/config.json.tmp" "$MODS/dev-tools-browser/config.json"
  else
    rm -f "$MODS/dev-tools-browser/config.json.tmp"
  fi
fi

if command -v herdr-app >/dev/null 2>&1; then
  for src in "$HERE/mods"/*/; do
    name="$(basename "$src")"
    if out="$(herdr-app check "$MODS/$name" 2>&1)"; then say "✓ $out"; else say "⚠ $out"; fi
  done
fi
if [[ -n "$NEW_LAYOUT" ]] && command -v herdr-app >/dev/null 2>&1 && herdr-app status >/dev/null 2>&1; then
  if herdr-app do layout.switch "{\"name\":\"$NEW_LAYOUT\"}" >/dev/null 2>&1; then
    say "✓ Switched the Herdr window to the layout $NEW_LAYOUT (Ctrl-Shift-L switches layouts)"
  fi
fi
say "In the layout dev-tools, the tab bar's Review, API and DB buttons open them in the side panel."
say "Anywhere, the command palette (⌘⇧P) has: Review changes, API client, Database client."
