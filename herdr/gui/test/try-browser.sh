#!/bin/bash
# Try the workspace browser inside Herdr (a preview) in a scratch Herdr window: a second Herdr
# app with its own home, its own herdr-core, its own spaces and its own Chrome profiles, all
# under /tmp/hrt. Your own Herdr window, terminals, layouts and keys are never touched
# (~/.config/herdr-app is only read: your zoom, look and window size are copied).
#
#   herdr/gui/test/try-browser.sh [FOLDER]        start it, with one space on FOLDER (default: here)
#   herdr/gui/test/try-browser.sh stop [--clean]  quit it all: the window, its core, its Chromes
#                                                  and the browser helper; --clean also deletes
#                                                  /tmp/hrt (the scratch browsers' logins too)
#
# It copies this checkout's herdr/gui/mods/* and layouts/dev-tools.json into /tmp/hrt/app (no
# install.sh, which would build and install into your own Herdr), turns the tab bar's globe
# into the in-Herdr browser ("browser": "panel" in the scratch copy's config) and opens the
# window on the dev-tools layout. Run it again while it runs to load your latest code.
#
# The scratch app never updates Herdr (it shares Herdr.app with yours), its browsers use ports
# 9500-9599 (yours 9300-9499), and its terminals get the scratch variables, so browserc.py and
# herdr-app typed there act on the scratch app, never on yours.
#
# For agents' runs only (never needed to try it): TRY_BROWSER_BACKGROUND=1 leaves the window
# where macOS puts it (else it comes to the front once it is ready), TRY_BROWSER_TEST_COMMANDS=1
# creates the browser's and the tab bar's test-command flag files in the scratch home (any
# program of yours can then drive them with herdr-app do). BROWSERC_SCALE, BROWSERC_APP and
# BROWSERC_WINDOW_ARGS are passed on to browserc.py when set, DEV_TOOLS_BROWSER_DOWNLOADS (where
# downloads go; default ~/Downloads) to the browser helper.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"
GUI="$(cd "$HERE/.." && pwd)"
REPO="$(cd "$GUI/../.." && pwd)"
ROOT=/tmp/hrt
APP="$ROOT/app"
LIVE="$HOME/.config/herdr-app"
PIDFILE="$ROOT/try-browser.pid"
LOG="$ROOT/app.log"
BROWSERC="$REPO/browserc.py"
PORTS=9500-9599   # the scratch browsers' DevTools ports: never one of your own browsers' (9300-9499)
SPACE="Browser preview"

say() { printf '%s\n' "$*"; }
die() { printf 'try-browser: %s\n' "$*" >&2; exit 1; }

first_of() {
  local p
  for p in "$@"; do
    if [[ -n "$p" && -x "$p" ]]; then printf '%s\n' "$p"; return 0; fi
  done
  return 1
}
HERDR="$(first_of "$(command -v herdr-app 2>/dev/null || true)" "$HOME/.local/bin/herdr-app" "$HOME/Applications/Herdr.app/Contents/MacOS/Herdr" "/Applications/Herdr.app/Contents/MacOS/Herdr")" \
  || die "Herdr.app isn't installed (looked for herdr-app, ~/Applications and /Applications)."
# The window runs the app's own binary (herdr-app is usually a link to it).
WINDOW_BIN="$(/usr/bin/python3 -I -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$HERDR")"
HC="$(first_of "$(command -v hc 2>/dev/null || true)" "$HOME/.local/bin/hc" "$HOME/.local/share/herdr-core/current/Contents/MacOS/herdr-core")" \
  || die "herdr-core (hc) isn't installed."

# Every herdr-app, hc and browserc run (and the window and its core, so its terminals too) goes
# through this: the scratch app's variables, and none of the ones that point at your own Herdr
# (this script may run in one of its terminals) or pick other browserc settings.
# HERDR_APP_NO_UPDATE: the scratch window runs your Herdr.app; it must never install an update
# into it (Herdr installs a staged update when it quits).
SCRATCH=(env -u HC_SOCKET -u HC_TERMINAL_ID -u HC_SCOPE -u HC_TERMINAL_SOCKET -u HERDR_ENV -u HERDR_SOCKET_PATH
  -u HERDR_PANE_ID -u HERDR_TAB_ID -u HERDR_WORKSPACE_ID -u HERDR_BIN_PATH -u OSC7577_TOKEN -u BROWSERC_PROFILES
  -u BROWSERC_SCALE -u BROWSERC_WINDOW_ARGS -u BROWSERC_EXTRA_ARGS -u BROWSERC_APP -u BROWSERC_PORTS
  -u DEV_TOOLS_BROWSER_DOWNLOADS -u DEV_TOOLS_BROWSER_PORTS
  HC_SESSION=rmtest XDG_STATE_HOME="$ROOT/state" XDG_RUNTIME_DIR="$ROOT" HERDR_APP_HOME="$APP"
  DO_NOT_TRACK=1 HERDR_TELEMETRY=0 HERDR_APP_NO_UPDATE=1 BROWSERC_PROFILES="$ROOT/browser"
  BROWSERC_PORTS="$PORTS" DEV_TOOLS_BROWSER_PORTS="$PORTS")
[[ -n "${BROWSERC_SCALE:-}" ]] && SCRATCH+=("BROWSERC_SCALE=$BROWSERC_SCALE")
[[ -n "${BROWSERC_WINDOW_ARGS:-}" ]] && SCRATCH+=("BROWSERC_WINDOW_ARGS=$BROWSERC_WINDOW_ARGS")
[[ -n "${BROWSERC_APP:-}" ]] && SCRATCH+=("BROWSERC_APP=$BROWSERC_APP")
[[ -n "${DEV_TOOLS_BROWSER_DOWNLOADS:-}" ]] && SCRATCH+=("DEV_TOOLS_BROWSER_DOWNLOADS=$DEV_TOOLS_BROWSER_DOWNLOADS")
scratch() { "${SCRATCH[@]}" "$@"; }

app_answers() { scratch "$HERDR" status >/dev/null 2>&1; }

# A window this script started, if it still runs: the pid, and its output still goes to $LOG
# (or its environment names the scratch home), so a reused pid is never taken for it.
is_ours() {
  local pid="$1"
  [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null || return 1
  /usr/sbin/lsof -a -p "$pid" -d 1 -Fn 2>/dev/null | grep -Eqx "n(/private)?$LOG" && return 0
  ps -Eww -o command= -p "$pid" 2>/dev/null | grep -q "HERDR_APP_HOME=$APP"
}
our_pid() {
  local pid
  pid="$(cat "$PIDFILE" 2>/dev/null || true)"
  is_ours "$pid" || return 1
  printf '%s\n' "$pid"
}

json_field() { /usr/bin/python3 -I -c 'import json,sys
try: print(json.load(open(sys.argv[1])).get(sys.argv[2], ""))
except Exception: pass' "$1" "$2"; }

# /tmp is everyone's: only a real folder of yours is ever used (or emptied).
root_is_ours() { [[ -d "$ROOT" && ! -L "$ROOT" && -O "$ROOT" ]]; }

# ---------------------------------------------------------------- stop

stop_all() {
  local clean="$1" info ws pid
  if [[ ! -e "$ROOT" && ! -L "$ROOT" ]]; then say "Nothing to stop: $ROOT isn't there."; return 0; fi
  root_is_ours || die "$ROOT isn't a folder of yours (a link, or another user's): remove it yourself."
  # The window first: while its browser panel runs, it starts the helper again when that goes.
  if app_answers; then scratch "$HERDR" do app.quit >/dev/null 2>&1 || true; fi
  if pid="$(our_pid)"; then
    for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
    kill -TERM "$pid" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
  fi
  # The scratch browsers (their profiles are in $ROOT/browser), each the way browserc quits it.
  for info in "$ROOT"/browser/*/browserc.json; do
    [[ -f "$info" ]] || continue
    ws="$(json_field "$info" workspace)"
    if [[ -n "$ws" && -d "$ws" ]]; then scratch /usr/bin/python3 -I "$BROWSERC" quit --cwd "$ws" >/dev/null 2>&1 || true; fi
  done
  # Any Chrome still on a scratch profile (its workspace folder may be gone).
  pkill -TERM -f -- "--user-data-dir=(/private)?$ROOT/browser/" 2>/dev/null || true
  # The browser helper and the API panel's Bruno engine (one per app home: only this home's).
  pkill -TERM -f -- "(/private)?$APP/mods/dev-tools-browser/helper/host.cjs" 2>/dev/null || true
  pkill -TERM -f -- "(/private)?$APP/mods/bruno-client/engine/host.cjs" 2>/dev/null || true
  # The core and the core's terminal holders.
  scratch "$HC" server stop >/dev/null 2>&1 || true
  pkill -TERM -f -- "hold --socket (/private)?$ROOT/" 2>/dev/null || true
  rm -f "$PIDFILE"
  # Pictures of the pages it showed go at once; the rest waits for the next start (logs).
  rm -rf "$APP/data/dev-tools-browser/frames"
  if [[ "$clean" == "--clean" ]]; then
    # Nothing of it may still write there (a Chrome writes its profile as it quits).
    for _ in $(seq 1 20); do
      pgrep -f -- "--user-data-dir=(/private)?$ROOT/browser/|(/private)?$APP/mods/|hold --socket (/private)?$ROOT/" >/dev/null 2>&1 || break
      sleep 0.5
    done
    rm -rf "$ROOT"
    say "Stopped the scratch Herdr and deleted $ROOT (its browsers' logins too)."
  else
    say "Stopped the scratch Herdr. Its browsers' logins stay in $ROOT/browser for next time (stop --clean deletes them)."
  fi
}

if [[ "${1:-}" == "stop" ]]; then
  stop_all "${2:-}"
  exit 0
fi

# ---------------------------------------------------------------- start

FOLDER="${1:-$PWD}"
[[ -d "$FOLDER" ]] || die "$FOLDER isn't a folder."
FOLDER="$(cd "$FOLDER" && pwd -P)"
case "$FOLDER/" in /private$ROOT/*|$ROOT/*) die "$FOLDER is inside $ROOT, which this script empties: pick another folder." ;; esac
[[ -f "$BROWSERC" ]] || die "$BROWSERC is missing."

if [[ -e "$ROOT" || -L "$ROOT" ]]; then root_is_ours || die "$ROOT isn't a folder of yours (a link, or another user's): remove it yourself."; fi

RUNNING=""
if app_answers; then
  our_pid >/dev/null || die "A scratch Herdr is already running on $APP, started by something else (a test?). Stop it first: $0 stop"
  RUNNING=1
fi

mkdir -p "$ROOT"
root_is_ours || die "$ROOT isn't a folder of yours (a link, or another user's): remove it yourself."
chmod 700 "$ROOT"
if [[ -z "$RUNNING" ]]; then
  # A fresh scratch app each time; the browsers' profiles (logins) stay.
  scratch "$HC" server stop >/dev/null 2>&1 || true
  pkill -TERM -f -- "hold --socket (/private)?$ROOT/" 2>/dev/null || true
  for entry in "$ROOT"/* "$ROOT"/.[!.]*; do
    [[ -e "$entry" ]] || continue
    [[ "$(basename "$entry")" == "browser" ]] && continue
    rm -rf "$entry"
  done
fi
mkdir -p "$APP/mods" "$APP/layouts" "$APP/data" "$ROOT/browser" "$ROOT/review-me-config"

# The mods and the layout, as install.sh would copy them (config files are written below).
for src in "$GUI"/mods/*/; do
  name="$(basename "$src")"
  rm -rf "$APP/mods/$name.new"
  cp -R "$src" "$APP/mods/$name.new"
  rm -f "$APP/mods/$name.new/config.json"
  rm -rf "$APP/mods/$name"
  mv "$APP/mods/$name.new" "$APP/mods/$name"
done
cp "$GUI/layouts/dev-tools.json" "$APP/layouts/dev-tools.json"

write() { printf '%s\n' "$2" > "$1.tmp" && mv "$1.tmp" "$1"; }
write "$APP/mods/dev-tools-tabs/config.json" "{\"browserc\": \"$BROWSERC\", \"browser\": \"panel\"}"
write "$APP/mods/dev-tools-browser/config.json" "{\"browserc\": \"$BROWSERC\"}"
write "$APP/mods/review-me/config.json" "{\"engine\": \"$REPO/herdr/plugins/review-me/bin/review-me\", \"config_dir\": \"$ROOT/review-me-config\"}"
write "$APP/mods/api-client/config.json" "{\"brunoc\": \"$REPO/brunoc.py\"}"

if [[ -z "$RUNNING" ]]; then
  # No welcome screen; your zoom and look, with updates off; a window a little smaller than
  # yours and set off from it, so both stay in sight.
  write "$APP/shared.json" '{"frame.welcomed": "finished"}'
  # Your Herdr's last-run version, so the scratch window doesn't greet you with "Updated to …".
  if [[ -f "$LIVE/update-notes.json" ]]; then cp "$LIVE/update-notes.json" "$APP/update-notes.json"; fi
  /usr/bin/python3 -I - "$LIVE/settings.json" "$APP/settings.json" "$LIVE/window.json" "$APP/window.json" <<'PY'
import json, sys
def load(path):
    try:
        with open(path) as f:
            value = json.load(f)
        return value if isinstance(value, dict) else None
    except Exception:
        return None
settings = load(sys.argv[1]) or {}
settings["updates"] = "off"
with open(sys.argv[2], "w") as f:
    json.dump(settings, f, indent=2)
window = load(sys.argv[3])
try:
    x, y, w, h = (float(v) for v in window["bounds"])
    window.update(state="windowed", bounds=[x + 120, y + 80, max(1100.0, round(w * 0.8)), max(800.0, round(h * 0.8))])
    with open(sys.argv[4], "w") as f:
        json.dump(window, f, indent=2)
except Exception:
    pass
PY
fi

if [[ "${TRY_BROWSER_TEST_COMMANDS:-}" == 1 ]]; then
  mkdir -p "$APP/data/dev-tools-browser" "$APP/data/dev-tools-tabs"
  : > "$APP/data/dev-tools-browser/test-commands"
  : > "$APP/data/dev-tools-tabs/test-commands"
fi

if [[ -n "$RUNNING" ]]; then
  say "The scratch Herdr was already running: it now has this checkout's mods (Herdr reloads them by itself)."
  say "Nothing else changed: its window and spaces are as you left them. When you're done: $0 stop"
  exit 0
fi

say "Starting a scratch Herdr (its own core and home in $ROOT)…"
# Started here, with the scratch variables, so its terminals get them too (a core that the
# window starts by itself doesn't pass them on).
scratch "$HC" server start >/dev/null 2>&1 || true
launch() {
  nohup "${SCRATCH[@]}" "$WINDOW_BIN" > "$LOG" 2>&1 &   # nohup and env exec it: $! is the window
  printf '%s\n' "$!" > "$PIDFILE"
}
ready=""
for attempt in 1 2; do
  if pid="$(our_pid)"; then kill -TERM "$pid" 2>/dev/null || true; sleep 1; fi   # the first try's window
  launch
  for _ in $(seq 1 60); do
    sleep 0.5
    if app_answers; then ready=1; break; fi
    kill -0 "$(cat "$PIDFILE")" 2>/dev/null || break   # a window can quit at once on a core that just started
  done
  [[ -n "$ready" ]] && break
done
if [[ -z "$ready" ]]; then
  stop_all "" >/dev/null 2>&1 || true
  die "the scratch window didn't start (see $LOG). Nothing of it is left running."
fi
sleep 1
scratch "$HERDR" do layout.switch --name dev-tools >/dev/null 2>&1 || say "⚠ Couldn't switch the scratch window to the dev-tools layout (see $LOG)."
scratch "$HERDR" do space.new --folder "$FOLDER" --name "$SPACE" >/dev/null 2>&1 || say "⚠ Couldn't open a space on $FOLDER."

cat <<EOF

A second Herdr window is open: the scratch one, apart from yours (two Herdr icons in the Dock).
It is a little smaller than yours and set off from it; its one space, "$SPACE", is on
$FOLDER. Try the browser THERE: your own window's globe still opens a Chrome window.

  1. Press the globe at the right end of its tab bar. The browser opens full width, like Review;
     the first time it starts this checkout's Chrome (a few seconds). The globe again closes it.
  2. Type a port (3000), localhost:3000/x or a URL in the address field and press Enter.
  3. Click, scroll, drag-select, type into a form (Enter submits), ‹ › ⟳ and the address field.
  4. In the scratch window only: click into the page, then press ⌘W, ⌘T and ⌘D. Nothing should
     happen to its tabs or panes (a note says what each would have done). ⌘L goes to the address
     field, ⌘R reloads, ⌘A ⌘C ⌘V ⌘Z work on the page.
  5. Exit full (top right) puts it beside the terminals; the button left of it moves it to a
     Chrome window (pages reload, logins stay) and Move into Herdr brings it back. The globe's
     right-click menu has Move to a Chrome window, Quit browser and Clear browser data….

Its Chrome profiles (logins) are in $ROOT/browser, apart from your own; browserc.py and
herdr-app typed in its terminals act on it, not on your own.
Numbers while it shows: $APP/data/dev-tools-browser/stats.json and stats-mod.json.
Logs: $LOG and $APP/data/dev-tools-browser/helper.log.

When you're done: $0 stop
EOF

if [[ "${TRY_BROWSER_BACKGROUND:-}" != 1 ]]; then
  if [[ -t 0 && -t 1 ]]; then
    printf '\nPress Enter to bring the scratch window to the front (or switch to it yourself). '
    read -r _ || true
  fi
  # In front of your own Herdr (this script runs in the app you're using, so macOS lets it).
  osascript -l JavaScript -e "ObjC.import('AppKit'); const a = \$.NSRunningApplication.runningApplicationWithProcessIdentifier($(cat "$PIDFILE")); a.isNil() ? false : a.activateWithOptions(3)" >/dev/null 2>&1 || true
fi
