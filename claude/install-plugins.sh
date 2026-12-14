#!/bin/bash
# Installs the Claude Code plugins that settings.defaults.json turns on, after
# adding the marketplaces they come from. install.sh and update.sh both run it;
# what is already there is skipped. A plugin that fails is reported and the
# rest go on; the exit status is non-zero if any failed.
#
# No -y: a plugin that wants to run its own install command fails here and
# is left for you to install by hand, instead of being accepted unseen.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"
DEFAULTS="$HERE/settings.defaults.json"
export PATH="$HOME/.local/bin:$PATH"
# Claude clones marketplaces over SSH first and retries with HTTPS when that
# fails. On a new Mac (no keys, github.com not in known_hosts yet) ssh would ask
# on the terminal instead: BatchMode makes it fail at once, so HTTPS is used.
export GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes}"

# The native install, which install.sh puts in ~/.local/bin, is first on PATH.
CLAUDE="$(command -v claude 2>/dev/null)"
[[ -n "$CLAUDE" ]] || { echo "⚠ Claude Code is not installed: no plugins installed"; exit 1; }
command -v jq >/dev/null 2>&1 || { echo "⚠ jq is not installed: no plugins installed"; exit 1; }
echo "Using $CLAUDE ($("$CLAUDE" --version 2>/dev/null))"

failed=0

# name<TAB>repo for each marketplace. The official one is known to most installs
# but is not listed in the settings.
markets="claude-plugins-official	anthropics/claude-plugins-official"
markets+=$'\n'"$(jq -r '.extraKnownMarketplaces // {} | to_entries[] | select(.value.source.source == "github") | "\(.key)\t\(.value.source.repo)"' "$DEFAULTS")"

known_repos="$("$CLAUDE" plugin marketplace list --json 2>/dev/null | jq -r '.[].repo // empty' 2>/dev/null)"
missing_markets=""
while IFS=$'\t' read -r name repo; do
  [[ -n "$repo" ]] || continue
  if grep -qxF "$repo" <<<"$known_repos"; then
    echo "✓ Marketplace $repo is known"
  elif "$CLAUDE" plugin marketplace add "$repo" </dev/null; then
    echo "✓ Added marketplace $repo"
  else
    echo "⚠ Could not add marketplace $repo. If the error above is \"Invalid schema\","
    echo "  this Claude Code is too old for it: run claude update (or install.sh), then dtu."
    missing_markets+="$name"$'\n'
    failed=1
  fi
done <<<"$markets"

installed="$("$CLAUDE" plugin list --json 2>/dev/null | jq -r '.[].id // empty' 2>/dev/null)"
# A plugin your own settings.json sets to false stays uninstalled.
settings="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"
turned_off="$(jq -r '.enabledPlugins // {} | to_entries[] | select(.value == false) | .key' "$settings" 2>/dev/null)"
while IFS= read -r id; do
  [[ -n "$id" ]] || continue
  if grep -qxF "$id" <<<"$turned_off"; then
    echo "✓ Plugin $id is turned off in $settings: skipped"
  elif grep -qxF "$id" <<<"$installed"; then
    echo "✓ Plugin $id is installed"
  elif grep -qxF "${id##*@}" <<<"$missing_markets"; then
    echo "⚠ Plugin $id skipped: its marketplace could not be added"
  elif "$CLAUDE" plugin install "$id" </dev/null; then
    echo "✓ Installed plugin $id"
  else
    echo "⚠ Could not install plugin $id"
    failed=1
  fi
done < <(jq -r '.enabledPlugins // {} | to_entries[] | select(.value == true) | .key' "$DEFAULTS")

exit "$failed"
