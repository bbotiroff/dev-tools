#!/usr/bin/env python3
"""One real Chrome per Herdr workspace, for you and your agents (Herdr's Browser button).

Each workspace (the git checkout a folder is in, else the folder) gets a Google Chrome of
its own: its own profile, so logins stay and stay apart from other workspaces, and a fixed
remote-debugging port on 127.0.0.1 that agents attach to. Your everyday Chrome is never
touched. It runs as a Chrome window, or in Herdr ("panel": headless, shown in Herdr's
Browser panel); one profile and port either way.

  browserc.py open [URL] [--cwd DIR]         Start the workspace's Chrome, or bring it to the
                                             front; with a URL (or --url URL), open it in a new tab.
                                             In Herdr it only opens the tab: press the globe to see it.
  browserc.py port [--cwd DIR]               Start it if needed and print its port (agents).
  browserc.py quit [--cwd DIR]               Quit it; logins and tabs stay for next time.
  browserc.py clear [--cwd DIR]              Quit it and delete its profile (logins, history).
  browserc.py status [--cwd DIR]             JSON: the workspace, its name, its profile (key), port,
                                             whether its Chrome runs and how (mode: panel, window or
                                             null), the scale it gets in Herdr, and whether it has a
                                             profile (Herdr's Browser panel and menu).
  browserc.py ensure [--cwd DIR] [--mode panel|window]
                                             Start it in that mode (default window) unless it runs;
                                             a running one is never switched. Prints status JSON.
  browserc.py mode panel|window [--cwd DIR]  Move it into Herdr or to a Chrome window: it restarts on
                                             the same profile and port, logins stay, pages reload.
                                             Prints status JSON.
  browserc.py ls                             Every workspace browser: running or not, mode, port, folder.

--cwd defaults to the current folder. URLs: 3000 or :3000 opens http://localhost:3000; a
0.0.0.0 address opens on localhost. ensure and mode print {"error": ..., status} and exit 1
when they fail.

Profiles: ~/Library/Application Support/dev-tools/browser/<name>-<hash of the workspace>;
only folders right inside that one are ever deleted. BROWSERC_APP picks another Chrome (an
.app or its binary); BROWSERC_PROFILES another profiles folder; BROWSERC_EXTRA_ARGS adds
Chrome flags; BROWSERC_SCALE sets the device scale in Herdr (default: the largest of the
Mac's screens); BROWSERC_WINDOW_ARGS adds flags to window mode only (the tests run it with
--headless=new, so they never open a window); BROWSERC_PORTS the DevTools ports it gives out
(default 9300-9499; a scratch Herdr and the tests use others, so they never take yours).
"""
import argparse
import base64
import contextlib
import fcntl
import hashlib
import json
import math
import os
import plistlib
import re
import shlex
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from collections import Counter

APPS = (
    "/Applications/Google Chrome.app",
    os.path.expanduser("~/Applications/Google Chrome.app"),
    "/Applications/Chromium.app",
    os.path.expanduser("~/Applications/Chromium.app"),
)


def parse_ports(text):
    """BROWSERC_PORTS ("9500-9599", or one port) as (first, last + 1); unset: 9300-9499."""
    if not (text or "").strip():
        return (9300, 9500)  # away from 9222, the port every Chrome guide uses
    match = re.fullmatch(r"\s*(\d+)\s*(?:-\s*(\d+)\s*)?", text)
    first, last = (int(match.group(1)), int(match.group(2) or match.group(1))) if match else (0, 0)
    if not 1024 <= first <= last <= 65535:
        raise SystemExit(f"browserc: BROWSERC_PORTS must be a range like 9500-9599, not {text!r}")
    return (first, last + 1)


PORTS = parse_ports(os.environ.get("BROWSERC_PORTS"))
INFO = "browserc.json"  # in each profile: the workspace, its name and port
START_SECONDS = 30
QUIT_SECONDS = 15
LOCK_SECONDS = 90  # the longest another browserc may hold a profile: a mode switch (quit, start, tabs)
STEADY_SECONDS = 1  # after a mode switch, Chrome's restored tabs count as done once their number holds this long,
RESTORE_SECONDS = 10  # or after this long at most
MODES = ("panel", "window")
PARK = "about:blank#herdr-park"  # Herdr's parking tab: never one of your pages
SCREEN = (3840, 2400)  # the smallest virtual screen Chrome gets in Herdr, in points (CSS px)


def profiles_root():
    return os.path.realpath(os.environ.get("BROWSERC_PROFILES") or os.path.expanduser("~/Library/Application Support/dev-tools/browser"))


# --- the workspace and its profile ------------------------------------------------


def workspace(cwd):
    """The git checkout cwd is in (a worktree is its own), else cwd itself."""
    cwd = os.path.realpath(cwd)
    top = subprocess.run(["git", "-C", cwd, "rev-parse", "--show-toplevel"], capture_output=True, text=True)
    return os.path.realpath(top.stdout.strip()) if top.returncode == 0 and top.stdout.strip() else cwd


def slug(name):
    return "-".join(re.findall(r"[a-z0-9]+", name.lower()))[:40].strip("-") or "workspace"


def digest(path):
    return hashlib.sha256(os.path.realpath(path).encode()).hexdigest()


def profile_dir(ws):
    return os.path.join(profiles_root(), f"{slug(os.path.basename(ws))}-{digest(ws)[:12]}")


def inside_root(path):
    return os.path.dirname(os.path.realpath(path)) == profiles_root()


def remove_profile(path):
    if not inside_root(path):
        raise ValueError(f"not a browserc profile: {path}")
    shutil.rmtree(os.path.realpath(path), ignore_errors=True)


def read_json(path):
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


def write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(data, handle, indent=2)
        handle.write("\n")


def read_info(d):
    """Profile d's info ({"workspace", "name", "port"}), or None if it has none yet."""
    info = read_json(os.path.join(d, INFO))
    return info if isinstance(info, dict) and isinstance(info.get("port"), int) else None


def all_profiles():
    """(profile folder, its info) for every profile, by name."""
    root = profiles_root()
    found = []
    for name in sorted(os.listdir(root)) if os.path.isdir(root) else []:
        info = read_info(os.path.join(root, name))
        if info:
            found.append((os.path.join(root, name), info))
    return found


def lock_path(d):
    """Profile d's lock file: outside the profile (clear deletes that while holding the lock),
    in the profiles folder's hidden .locks (<profiles>/.locks/<key>.lock)."""
    return os.path.join(os.path.dirname(d), ".locks", os.path.basename(d) + ".lock")


@contextlib.contextmanager
def profile_lock(ws):
    """One browserc at a time starts, stops or switches ws's Chrome."""
    path = lock_path(profile_dir(ws))
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
    try:
        end = time.time() + LOCK_SECONDS
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.time() > end:
                    raise RuntimeError(f"another browserc is still starting or stopping the {os.path.basename(ws) or ws} browser")
                time.sleep(0.05)
        yield
    finally:
        os.close(fd)  # and with it the lock


def port_free(port):
    """Nothing answers on 127.0.0.1:port, and it can be bound (a port only in TIME_WAIT,
    as Chrome's own is just after it quits, counts as free)."""
    with socket.socket() as probe:
        probe.settimeout(0.3)
        if probe.connect_ex(("127.0.0.1", port)) == 0:
            return False
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


def first_port(ws):
    """Where the search for ws's port starts: the same for a workspace every time."""
    return PORTS[0] + int(digest(ws)[:8], 16) % (PORTS[1] - PORTS[0])


def pick_port(ws, d):
    """A free port that no other profile has: from ws's own start, round the range."""
    taken = {info["port"] for other, info in all_profiles() if other != d}
    size = PORTS[1] - PORTS[0]
    start = first_port(ws) - PORTS[0]
    for step in range(size):
        port = PORTS[0] + (start + step) % size
        if port not in taken and port_free(port):
            return port
    raise RuntimeError(f"no free port in {PORTS[0]}-{PORTS[1] - 1}")


def seed(d, name):
    """A new profile named after the workspace (Chrome's profile button shows it)."""
    write_json(os.path.join(d, "Local State"), {"profile": {"info_cache": {"Default": {"name": name, "is_using_default_name": False}}}})
    write_json(os.path.join(d, "Default", "Preferences"), {"profile": {"name": name}, "session": {"restore_on_startup": 1}})


def ensure_profile(ws):
    """ws's profile info, made on first use: {"workspace", "name", "port"}."""
    d = profile_dir(ws)
    info = read_info(d)
    if info:
        return info
    name = os.path.basename(ws) or ws
    if not os.path.isdir(os.path.join(d, "Default")):
        seed(d, name)
    info = {"workspace": ws, "name": name, "port": pick_port(ws, d)}
    write_json(os.path.join(d, INFO), info)
    return info


# --- the running Chrome -----------------------------------------------------------


def command_of(pid):
    """pid's command line; empty once it has exited ("<defunct>" for a zombie)."""
    return subprocess.run(["ps", "-ww", "-p", str(pid), "-o", "command="], capture_output=True, text=True).stdout


def chrome_process(d):
    """(pid, command line) of the Chrome that has profile d open, or None. Chrome's
    SingletonLock is a link to "host-pid", never to a file."""
    try:
        target = os.readlink(os.path.join(d, "SingletonLock"))
    except OSError:
        return None
    match = re.search(r"-(\d+)$", target)
    if not match:
        return None
    pid = int(match.group(1))
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return None
    except PermissionError:
        pass
    command = command_of(pid)
    return (pid, command) if f"--user-data-dir={d}" in command else None


def running_pid(d):
    """The pid of the Chrome that has profile d open, or None."""
    found = chrome_process(d)
    return found[0] if found else None


def alive(pid, d):
    """Whether pid is still profile d's Chrome (an exited one, a zombie or a reused pid isn't)."""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        pass
    return f"--user-data-dir={d}" in command_of(pid)


def headless(command):
    return re.search(r"(^|\s)--headless(=|\s|$)", command) is not None


def mode_from(command):
    """"panel" for a Chrome started to be shown in Herdr (headless, on browserc's virtual
    screen), else "window". The tests' headless "window" (BROWSERC_WINDOW_ARGS) has no
    virtual screen, so it stays a window."""
    return "panel" if headless(command) and re.search(r"(^|\s)--screen-info=", command) else "window"


def mode_of(pid):
    """How the Chrome with this pid runs, read from its command line: "panel" or "window"."""
    return mode_from(command_of(pid))


def scale_of(command):
    """The device scale a Chrome in Herdr was started with (its --screen-info), or None."""
    match = re.search(r"--screen-info=\{[^}]*devicePixelRatio=(\d+(?:\.\d+)?)", command)
    return number(float(match.group(1))) if match else None


def devtools(port, path, method="GET", timeout=2):
    """A Chrome DevTools HTTP endpoint's JSON reply, or None."""
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as reply:
            return json.loads(reply.read() or b"null")
    except (OSError, ValueError):
        return None


def version(port):
    reply = devtools(port, "/json/version")
    return reply if isinstance(reply, dict) and "Browser" in reply else None


def pages(port):
    """The open tabs, in no useful order: a tab opened in the background can be listed first.
    DevTools windows and Herdr's parking tab are left out."""
    reply = devtools(port, "/json/list")
    if not isinstance(reply, list):
        return []
    return [t for t in reply if isinstance(t, dict) and t.get("type") == "page"
            and not str(t.get("url", "")).startswith("devtools://") and t.get("url") != PARK]


def new_tab(port, url):
    """Open url in a new tab (Chrome puts it in front); its target, or None."""
    tab = devtools(port, "/json/new?" + urllib.parse.quote(url, safe=""), method="PUT")
    return tab if isinstance(tab, dict) and tab.get("id") else None


def cdp(url, method, params=None, timeout=5, answer=True):
    """One DevTools command over the WebSocket at url (ws://127.0.0.1:<port>/devtools/...): its
    result (a dict), or None if it couldn't be sent, failed or got no answer in time. answer
    False: True once it is sent and Chrome has answered or hung up (a command sent just before
    the socket closes may never run). No Origin header: Chrome refuses one it wasn't told to allow."""
    parts = urllib.parse.urlsplit(url or "")
    if parts.scheme != "ws" or parts.hostname not in ("127.0.0.1", "localhost") or not parts.port:
        return None
    key = base64.b64encode(os.urandom(16)).decode()
    request = (f"GET {parts.path or '/'} HTTP/1.1\r\nHost: 127.0.0.1:{parts.port}\r\nUpgrade: websocket\r\n"
               f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n")
    payload = json.dumps({"id": 1, "method": method, "params": params or {}}).encode()
    if len(payload) < 126:
        head = bytes([0x81, 0x80 | len(payload)])
    elif len(payload) < 65536:
        head = bytes([0x81, 0x80 | 126]) + len(payload).to_bytes(2, "big")
    else:
        head = bytes([0x81, 0x80 | 127]) + len(payload).to_bytes(8, "big")
    mask = os.urandom(4)
    frame = head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    try:
        with socket.create_connection(("127.0.0.1", parts.port), timeout=timeout) as sock:
            sock.sendall(request.encode())
            reply = b""
            while b"\r\n\r\n" not in reply:
                chunk = sock.recv(4096)
                if not chunk or len(reply) > 16384:
                    return None
                reply += chunk
            if not reply.startswith(b"HTTP/1.1 101"):
                return None
            rest = reply.split(b"\r\n\r\n", 1)[1]
            sock.sendall(frame)
            if not answer:
                with contextlib.suppress(OSError):
                    sock.recv(1)
                return True

            def take(n):
                nonlocal rest
                while len(rest) < n:
                    chunk = sock.recv(65536)
                    if not chunk:
                        raise OSError("closed")
                    rest += chunk
                out, rest = rest[:n], rest[n:]
                return out

            message = b""
            while True:
                first, second = take(2)
                size = second & 0x7F
                if size == 126:
                    size = int.from_bytes(take(2), "big")
                elif size == 127:
                    size = int.from_bytes(take(8), "big")
                data = take(size)
                opcode = first & 0x0F
                if opcode == 8:
                    return None
                if opcode in (0, 1):
                    message += data
                    if first & 0x80:
                        reply = json.loads(message.decode())
                        message = b""
                        if isinstance(reply, dict) and reply.get("id") == 1:
                            result = reply.get("result")
                            return result if isinstance(result, dict) else None
    except (OSError, ValueError):
        return None


def browser_close(port):
    """Ask the Chrome on port to quit (Browser.close): as Cmd+Q, but no page's "Leave site?"
    holds it up. Whether it was asked."""
    reply = version(port)
    return bool(reply and cdp(reply.get("webSocketDebuggerUrl"), "Browser.close", timeout=3, answer=False))


def listeners(port):
    """The pids listening on that TCP port ([] if lsof can't tell)."""
    try:
        out = subprocess.run(["lsof", "-nP", "-t", f"-iTCP:{port}", "-sTCP:LISTEN"], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.TimeoutExpired):
        return []
    return [int(pid) for pid in out.split() if pid.isdigit()]


def chrome_app():
    chosen = os.environ.get("BROWSERC_APP")
    if chosen:
        return chosen if os.path.exists(chosen) else None
    return next((a for a in APPS if os.path.isdir(a)), None)


def app_binary(app):
    """The program inside an .app (Contents/MacOS/<its CFBundleExecutable>); a binary is itself."""
    if not app.endswith(".app"):
        return app
    try:
        with open(os.path.join(app, "Contents", "Info.plist"), "rb") as handle:
            plist = plistlib.load(handle)
        name = plist.get("CFBundleExecutable") if isinstance(plist, dict) else None
    except (OSError, ValueError):
        name = None
    binary = os.path.join(app, "Contents", "MacOS", name or os.path.basename(app)[:-len(".app")])
    if not os.path.isfile(binary):
        raise RuntimeError(f"no program inside {app}")
    return binary


# --- the scale and screen of a Chrome in Herdr ---------------------------------------

SCREENS = ("ObjC.import('AppKit'); JSON.stringify(ObjC.unwrap($.NSScreen.screens).map("
           "s => [s.backingScaleFactor, s.frame.size.width, s.frame.size.height]))")


def number(n):
    """2.0 as 2 (for JSON and Chrome's flags), 1.5 as it is."""
    return int(n) if float(n).is_integer() else float(n)


def screens():
    """(backing scale, width, height in points) of each of the Mac's screens; [] if unknown."""
    try:
        out = subprocess.run(["osascript", "-l", "JavaScript", "-e", SCREENS], capture_output=True, text=True, timeout=5)
        found = [tuple(float(n) for n in screen) for screen in json.loads(out.stdout)]
    except (OSError, subprocess.TimeoutExpired, ValueError, TypeError):
        return []
    return [s for s in found if len(s) == 3 and min(s) > 0]


def env_scale():
    """BROWSERC_SCALE as a number, or None when unset or not a number from above 0 to 4."""
    try:
        chosen = float(os.environ.get("BROWSERC_SCALE", ""))
    except ValueError:
        return None
    return number(chosen) if 0 < chosen <= 4 else None


def scale(found=None):
    """The device scale Chrome gets in Herdr: BROWSERC_SCALE, else the largest backing scale
    of the Mac's screens (found, or asked for here), else 2."""
    chosen = env_scale()
    if chosen:
        return chosen
    found = screens() if found is None else found
    return number(max((s[0] for s in found), default=2))


def screen_info(s, found=()):
    """--screen-info's value: a virtual screen of SCREEN points, or as big as the Mac's biggest
    screen if that is bigger (else a full-width page there is cut to 3840 px), at scale s. For
    s=2 on smaller screens: {0,0 7680x4800 devicePixelRatio=2}."""
    width = max([SCREEN[0]] + [math.ceil(f[1]) for f in found])
    height = max([SCREEN[1]] + [math.ceil(f[2]) for f in found])
    return "{0,0 %dx%d devicePixelRatio=%s}" % (round(width * s), round(height * s), number(s))


# --- starting and stopping ---------------------------------------------------------


def launch_args(d, port, mode, s=2, found=()):
    """Chrome's flags for profile d on port. In Herdr ("panel"): headless, on a virtual screen
    at scale s. Neither mode gets --user-agent (Herdr's helper sets it per page),
    --use-mock-keychain or --remote-allow-origins."""
    args = [f"--user-data-dir={d}", f"--remote-debugging-port={port}", "--no-first-run",
            "--no-default-browser-check", "--restore-last-session"]
    if mode == "panel":
        args += ["--headless=new", f"--screen-info={screen_info(s, found)}"]
    else:
        args += shlex.split(os.environ.get("BROWSERC_WINDOW_ARGS", ""))
    return args + shlex.split(os.environ.get("BROWSERC_EXTRA_ARGS", ""))


def launch_command(app, mode, args):
    """A window from an .app goes through `open`, so it starts as an app of its own rather
    than as Herdr's child; in Herdr the binary runs itself, headless (no Dock icon)."""
    if mode == "window" and app.endswith(".app"):
        return ["open", "-n", "-a", app, "--args", *args]
    return [app_binary(app), *args]


def settle_port(ws, d, info):
    """info's port, kept unless another program took it. While this profile's own Chrome
    still holds it (quitting, or just started by someone else), wait for that instead."""
    port = info["port"]
    if PORTS[0] <= port < PORTS[1] and port_free(port):
        return port
    # Taken, or outside the range browserc gives out now (BROWSERC_PORTS changed): a new one,
    # unless this profile's own Chrome still holds it.
    if any(f"--user-data-dir={d}" in command_of(pid) for pid in listeners(port)):
        end = time.time() + QUIT_SECONDS
        while time.time() < end and not port_free(port) and not running_pid(d):
            time.sleep(0.1)
        if port_free(port) or running_pid(d):
            return port
        raise RuntimeError(f"the {info['name']} browser still holds port {port}")
    info["port"] = pick_port(ws, d)
    write_json(os.path.join(d, INFO), info)
    return info["port"]


def start(ws, url=None, mode="window"):
    """Start ws's Chrome in mode ("window", or "panel": headless, for Herdr) and wait until its
    port answers and its pid is known. Returns the profile info."""
    app = chrome_app()
    if not app:
        raise RuntimeError("Google Chrome is not in /Applications or ~/Applications (or set BROWSERC_APP)")
    d = profile_dir(ws)
    info = ensure_profile(ws)
    port = settle_port(ws, d, info)
    if running_pid(d):  # its own Chrome held the port: another start just launched it
        return info
    found = screens() if mode == "panel" else []
    args = launch_args(d, port, mode, scale(found) if mode == "panel" else 2, found) + ([url] if url else [])
    launch = subprocess.Popen(launch_command(app, mode, args), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL, start_new_session=True, close_fds=True, cwd="/")
    lost = False
    end = time.time() + START_SECONDS
    while time.time() < end:
        if version(port) and running_pid(d):
            return info
        code = launch.poll()
        # 21: another Chrome opened the profile first (ProcessSingleton), so wait for that one.
        lost = lost or code == 21
        if code not in (None, 0, 21):
            raise RuntimeError(f"Chrome quit while starting the {info['name']} browser (exit code {code})")
        time.sleep(0.2)
    if lost:
        raise RuntimeError(f"another Chrome has the {info['name']} browser's profile open but doesn't answer on port {port}")
    raise RuntimeError(f"Chrome did not start for {ws} (port {port})")


def activate(pid):
    """Make that Chrome the active app, keyboard included. Chrome's own /json/activate only
    raises its window: macOS lets an app take the focus only when the active app asks, and
    the one running this is (Herdr, on a press of its Browser button)."""
    script = ("ObjC.import('AppKit'); const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(%d);"
              " app.isNil() ? false : app.activateWithOptions(3)" % pid)  # all its windows, ignoring other apps
    try:
        out = subprocess.run(["osascript", "-l", "JavaScript", "-e", script], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return out.stdout.strip() == "true"


def bring_forward(port, pid, url=None):
    """Open url in a new tab in front, or else just bring the window forward (a tab is made
    only if none is open). Only a window is activated: a headless Chrome has none."""
    if url:
        tab = new_tab(port, url)
        if tab:
            devtools(port, f"/json/activate/{tab['id']}")
    elif not pages(port):
        devtools(port, "/json/new", method="PUT")
    command = command_of(pid)
    if mode_from(command) == "window" and not headless(command):
        activate(pid)


def stop(d, ask=True):
    """Quit the Chrome on profile d so that it saves cookies and tabs, and wait until it has
    exited, so its profile and port are free; kill it only if it hangs. A Chrome window is
    asked the way Cmd+Q does (ask: its "Leave site?" prompt shows, for you to answer); a
    headless one, and any Chrome when ask is False (a mode switch: pages reload anyway), quits
    through DevTools' Browser.close, which no page can hold up. Returns whether one ran."""
    pid = running_pid(d)
    if not pid:
        return False
    info = read_info(d)

    def close():
        # Only the Chrome that is this profile's, on its own port.
        if info and pid in listeners(info["port"]) and browser_close(info["port"]):
            return True
        return False

    def term():
        with contextlib.suppress(ProcessLookupError):
            os.kill(pid, signal.SIGTERM)
        return True

    def kill():
        with contextlib.suppress(ProcessLookupError):
            os.kill(pid, signal.SIGKILL)
        return True

    window = ask and not headless(command_of(pid))
    steps = ((term, QUIT_SECONDS), (close, 5), (kill, 5)) if window else ((close, QUIT_SECONDS), (term, 5), (kill, 5))
    for step, seconds in steps:
        if not alive(pid, d):
            break
        if not step():
            continue
        end = time.time() + seconds
        while time.time() < end and alive(pid, d):
            time.sleep(0.1)
    return True


def reopen(port, urls):
    """After a restart: once Chrome's restored tabs have stopped coming (their number steady for
    STEADY_SECONDS, at most RESTORE_SECONDS), open each recorded page it didn't bring back."""
    end, count, since = time.time() + RESTORE_SECONDS, -1, time.time()
    while time.time() < end:
        now = len(pages(port))
        if now != count:
            count, since = now, time.time()
        elif time.time() - since >= STEADY_SECONDS:
            break
        time.sleep(0.2)
    have = Counter(t.get("url") for t in pages(port))
    for url in urls:
        if have[url]:
            have[url] -= 1
        else:
            new_tab(port, url)


# --- addresses ---------------------------------------------------------------------

LOCAL = re.compile(r"^(localhost|127(\.\d+){3}|\[::1\]|0\.0\.0\.0)(:\d+)?([/?#].*)?$", re.I)


def normalize_url(text):
    """What people type or terminals print, as a URL Chrome can open."""
    text = text.strip()
    if re.fullmatch(r":?\d{2,5}", text):
        return f"http://localhost:{text.lstrip(':')}"
    if re.match(r"^:\d{2,5}([/?#].*)?$", text):
        return "http://localhost" + text
    if not re.match(r"^[a-z][a-z0-9+.-]*:", text, re.I) or LOCAL.match(text):
        text = ("http://" if LOCAL.match(text) else "https://") + text
    return re.sub(r"^(https?://)0\.0\.0\.0(?=[:/?#]|$)", r"\1localhost", text, flags=re.I)


# --- commands ----------------------------------------------------------------------


def where(mode):
    return "in Herdr" if mode == "panel" else "as a Chrome window"


def cmd_open(ws, url):
    d = profile_dir(ws)
    url = normalize_url(url) if url else None
    with profile_lock(ws):
        found = chrome_process(d)
        if found and mode_from(found[1]) == "panel":  # no window to raise: the tab waits in Herdr
            info = ensure_profile(ws)
            if not url:
                print(f"The {info['name']} browser is open in Herdr: the globe shows it.")
                return 0
            if not new_tab(info["port"], url):
                raise RuntimeError(f"the {info['name']} browser didn't open a new tab")
            print(f"Opened {url} in the {info['name']} browser in Herdr: it shows there now, or when the globe opens it.")
            return 0
        if found:
            info = ensure_profile(ws)
            bring_forward(info["port"], found[0], url)
            print(f"Brought the {info['name']} browser forward" + (f" with {url}." if url else "."))
            return 0
        info = start(ws, url)
        print(f"Opened the {info['name']} browser (port {info['port']}).")
        return 0


def cmd_port(ws):
    d = profile_dir(ws)
    with profile_lock(ws):
        info = ensure_profile(ws) if running_pid(d) else start(ws)
    print(info["port"])
    return 0


def cmd_ensure(ws, mode):
    """Start ws's Chrome in mode unless it runs (a running one is never switched)."""
    with profile_lock(ws):
        if not running_pid(profile_dir(ws)):
            start(ws, mode=mode)
        state = status(ws)
    print(json.dumps(state))
    return 0


def cmd_mode(ws, want):
    """Move ws's Chrome into Herdr ("panel") or to a window: it restarts on the same profile
    and port (logins stay, pages reload); pages it doesn't restore itself are reopened."""
    d = profile_dir(ws)
    with profile_lock(ws):
        pid = running_pid(d)
        if pid and mode_of(pid) != want:
            port = ensure_profile(ws)["port"]
            urls = [t["url"] for t in pages(port) if t.get("url")]
            stop(d, ask=False)
            reopen(start(ws, mode=want)["port"], urls)
        elif not pid:
            start(ws, mode=want)
        pid = running_pid(d)
        if not pid or mode_of(pid) != want:  # another start (not browserc's) won
            raise RuntimeError(f"the {os.path.basename(ws) or ws} browser is " + (f"running {where(mode_of(pid))}" if pid else "not running"))
        if want == "window":
            bring_forward(ensure_profile(ws)["port"], pid)
        state = status(ws)
    print(json.dumps(state))
    return 0


def cmd_quit(ws):
    with profile_lock(ws):
        stopped = stop(profile_dir(ws))
    print(f"Quit the {os.path.basename(ws)} browser." if stopped else f"The {os.path.basename(ws)} browser is not running.")
    return 0


def cmd_clear(ws):
    d = profile_dir(ws)
    with profile_lock(ws):
        stop(d, ask=False)
        if os.path.exists(d):
            remove_profile(d)
    print(f"Cleared the {os.path.basename(ws)} browser's data: its logins, history and open tabs are gone.")
    return 0


def status(ws):
    """What Herdr's Browser panel and menu need. key: the profile folder's name; port: null
    before the first start; mode: "panel" (in Herdr), "window", or null when not running;
    scale: the device scale it runs with in Herdr, or null when it isn't running there (finding
    the screens' scale runs osascript, about 0.1 s, so only a start asks)."""
    d = profile_dir(ws)
    info = read_info(d)
    found = chrome_process(d)
    mode = mode_from(found[1]) if found else None
    return {"workspace": ws, "name": os.path.basename(ws) or ws, "key": os.path.basename(d),
            "port": info["port"] if info else None, "running": bool(found), "mode": mode,
            "scale": scale_of(found[1]) if mode == "panel" else None, "exists": os.path.isdir(d)}


def cmd_ls():
    for d, info in all_profiles():
        found = chrome_process(d)
        state, mode = ("running", mode_from(found[1])) if found else ("stopped", "-")
        print(f"{info.get('name', '?')}\t{state}\t{mode}\t{info['port']}\t{info.get('workspace', '?')}")
    return 0


def main(argv):
    parser = argparse.ArgumentParser(prog="browserc", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("open", "port", "quit", "clear", "status", "ensure", "mode"):
        p = sub.add_parser(name)
        if name == "mode":
            p.add_argument("to", choices=MODES, metavar="panel|window")
        p.add_argument("--cwd", default=os.getcwd())
        if name == "open":
            p.add_argument("target", nargs="?", metavar="URL")
            p.add_argument("--url")
        if name == "ensure":
            p.add_argument("--mode", choices=MODES, default="window")
    sub.add_parser("ls")
    args = parser.parse_args(argv)
    ws = None
    try:
        if args.command == "ls":
            return cmd_ls()
        ws = workspace(args.cwd)
        if args.command == "open":
            return cmd_open(ws, args.url or args.target)
        if args.command == "status":
            print(json.dumps(status(ws)))
            return 0
        if args.command == "ensure":
            return cmd_ensure(ws, args.mode)
        if args.command == "mode":
            return cmd_mode(ws, args.to)
        return {"port": cmd_port, "quit": cmd_quit, "clear": cmd_clear}[args.command](ws)
    except (RuntimeError, ValueError, OSError) as error:
        if args.command in ("ensure", "mode"):  # the panel reads one JSON line either way
            print(json.dumps({"error": str(error), **(safe_status(ws) if ws else {})}))
        print(f"browserc: {error}", file=sys.stderr)
        return 1


def safe_status(ws):
    try:
        return status(ws)
    except (RuntimeError, ValueError, OSError):
        return {}


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
