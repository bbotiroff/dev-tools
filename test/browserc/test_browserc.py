"""Tests of browserc.py: one real Chrome per Herdr workspace.

Run: python3 -I -m unittest discover -s test/browserc
Profiles live in a temporary folder. The FakeChrome tests run a stand-in for Chrome (a small
Python script with Chrome's one-per-profile lock and the DevTools HTTP endpoints browserc uses).
The RealChrome tests start Google Chrome headless, never as a window (skipped when it isn't
installed), against a 127.0.0.1 test server; nothing leaves the machine. Every process a test
starts is killed at its end, and no test activates an app.
"""
import contextlib
import http.server
import io
import json
import os
import plistlib
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
from collections import Counter
from unittest import mock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))
import browserc  # noqa: E402

KEYS = ("BROWSERC_PROFILES", "BROWSERC_APP", "BROWSERC_EXTRA_ARGS", "BROWSERC_SCALE", "BROWSERC_WINDOW_ARGS", "BROWSERC_PORTS",
        "FAKE_CHROME_LOG", "FAKE_CHROME_REQUESTS", "FAKE_CHROME_DELAY", "FAKE_CHROME_EXIT", "FAKE_CHROME_LOSE",
        "FAKE_CHROME_RESTORE", "FAKE_CHROME_LAUNCHER")
PANEL_ARGS = ["--headless=new", "--screen-info={0,0 7680x4800 devicePixelRatio=2}"]


class Env(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = os.path.realpath(self.tmp.name)
        self.profiles = os.path.join(self.root, "profiles")
        self.saved = {k: os.environ.get(k) for k in KEYS}
        for k in KEYS:
            os.environ.pop(k, None)
        os.environ["BROWSERC_PROFILES"] = self.profiles
        os.environ["BROWSERC_SCALE"] = "2"  # so no test depends on this Mac's screens (the Scale tests unset it)
        # Never browserc's own ports (your browsers'), here and in the browserc runs a test starts.
        self.patch(browserc, "PORTS", (9600, 9700))
        os.environ["BROWSERC_PORTS"] = "9600-9699"

    def tearDown(self):
        for k, v in self.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.kill_leftovers()
        self.tmp.cleanup()

    def kill_leftovers(self):
        """Whatever a test started names the temporary folder (a profile, a script): kill it."""
        for _ in range(50):
            pids = []
            for line in subprocess.run(["ps", "-axo", "pid=,command="], capture_output=True, text=True).stdout.splitlines():
                pid, _, command = line.strip().partition(" ")
                if self.root in command and pid.isdigit() and int(pid) != os.getpid():
                    pids.append(int(pid))
            if not pids:
                return
            for pid in pids:
                with contextlib.suppress(ProcessLookupError):
                    os.kill(pid, signal.SIGKILL)
            time.sleep(0.1)

    def folder(self, *parts):
        path = os.path.join(self.root, *parts)
        os.makedirs(path, exist_ok=True)
        return path

    def repo(self, name="shop"):
        path = self.folder("work", name)
        subprocess.run(["git", "init", "-q", path], check=True)
        subprocess.run(["git", "-C", path, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"], check=True)
        return path

    def patch(self, target, name, value):
        patcher = mock.patch.object(target, name, value)
        patcher.start()
        self.addCleanup(patcher.stop)

    def cli(self, *args):
        """browserc run in this process: (exit code, stdout, stderr)."""
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = browserc.main(list(args))
        return code, out.getvalue(), err.getvalue()

    def cli_json(self, *args, code=0):
        """A command that prints one JSON line: that line, parsed, once the exit code is as expected."""
        got, out, err = self.cli(*args)
        self.assertEqual(got, code, f"{args}: {err}")
        lines = out.splitlines()
        self.assertEqual(len(lines), 1, out)
        return json.loads(lines[0])


class Workspace(Env):
    def test_a_subfolder_of_a_repo_belongs_to_the_repo(self):
        repo = self.repo()
        sub = self.folder("work", "shop", "packages", "web")
        self.assertEqual(browserc.workspace(sub), repo)

    def test_a_worktree_is_its_own_workspace(self):
        repo = self.repo()
        wt = os.path.join(self.root, "work", "shop-feature")
        subprocess.run(["git", "-C", repo, "worktree", "add", "-q", "-b", "feature", wt], check=True)
        self.assertEqual(browserc.workspace(os.path.join(wt)), os.path.realpath(wt))
        self.assertNotEqual(browserc.workspace(wt), browserc.workspace(repo))

    def test_a_folder_outside_git_is_its_own_workspace(self):
        plain = self.folder("notes")
        self.assertEqual(browserc.workspace(plain), plain)


class Profile(Env):
    def test_one_profile_per_workspace_right_inside_the_root(self):
        a, b = self.folder("a", "shop"), self.folder("b", "shop")
        da, db = browserc.profile_dir(a), browserc.profile_dir(b)
        self.assertEqual(os.path.dirname(da), self.profiles)
        self.assertTrue(os.path.basename(da).startswith("shop-"))
        self.assertNotEqual(da, db)
        self.assertEqual(da, browserc.profile_dir(a))

    def test_each_workspace_keeps_its_own_port(self):
        a, b = self.folder("a"), self.folder("b")
        pa = browserc.ensure_profile(a)["port"]
        self.assertEqual(browserc.ensure_profile(a)["port"], pa)
        self.assertNotEqual(browserc.ensure_profile(b)["port"], pa)
        self.assertTrue(browserc.PORTS[0] <= pa < browserc.PORTS[1])

    def test_browserc_ports_sets_the_range_and_a_bad_one_is_refused(self):
        self.assertEqual(browserc.parse_ports(""), (9300, 9500))
        self.assertEqual(browserc.parse_ports("9500-9599"), (9500, 9600))
        self.assertEqual(browserc.parse_ports(" 9601 "), (9601, 9602))
        for bad in ("x", "9599-9500", "80-90", "9500-70000", "9500,9501"):
            with self.assertRaises(SystemExit, msg=bad):
                browserc.parse_ports(bad)
        here = os.path.dirname(os.path.abspath(browserc.__file__))
        out = subprocess.run([sys.executable, "-I", "-c", "import sys; sys.path.insert(0, sys.argv[1]); import browserc; print(browserc.PORTS)", here],
                             env={**os.environ, "BROWSERC_PORTS": "9500-9599"}, capture_output=True, text=True)
        self.assertEqual(out.stdout.strip(), "(9500, 9600)", out.stderr)

    def test_a_port_in_use_is_skipped(self):
        a = self.folder("a")
        first = browserc.first_port(a)
        with socket.socket() as busy:
            busy.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)  # the port may be in TIME_WAIT from an earlier test's Chrome
            busy.bind(("127.0.0.1", first))
            busy.listen()
            self.assertNotEqual(browserc.ensure_profile(a)["port"], first)

    def test_a_new_profile_is_named_after_the_workspace_and_restores_its_session(self):
        a = self.folder("work", "cargoconnect")
        info = browserc.ensure_profile(a)
        d = browserc.profile_dir(a)
        with open(os.path.join(d, "Default", "Preferences")) as f:
            prefs = json.load(f)
        self.assertEqual(prefs["profile"]["name"], "cargoconnect")
        self.assertEqual(prefs["session"]["restore_on_startup"], 1)
        with open(os.path.join(d, "Local State")) as f:
            self.assertEqual(json.load(f)["profile"]["info_cache"]["Default"]["name"], "cargoconnect")
        self.assertEqual(info["name"], "cargoconnect")
        self.assertEqual(info["workspace"], a)

    def test_an_existing_profile_is_not_seeded_again(self):
        a = self.folder("a")
        browserc.ensure_profile(a)
        prefs = os.path.join(browserc.profile_dir(a), "Default", "Preferences")
        with open(prefs, "w") as f:
            f.write('{"changed": "by chrome"}')
        browserc.ensure_profile(a)
        with open(prefs) as f:
            self.assertEqual(json.load(f), {"changed": "by chrome"})

    def test_only_a_profile_right_inside_the_root_is_ever_deleted(self):
        outside = self.folder("elsewhere")
        with self.assertRaises(ValueError):
            browserc.remove_profile(outside)
        self.assertTrue(os.path.isdir(outside))
        d = browserc.profile_dir(self.folder("a"))
        os.makedirs(d)
        browserc.remove_profile(d)
        self.assertFalse(os.path.exists(d))


class Status(Env):
    def test_a_workspace_never_opened_has_no_browser_and_gets_no_profile(self):
        a = self.folder("work", "alpha")
        self.assertEqual(browserc.status(a), {"workspace": a, "name": "alpha", "key": os.path.basename(browserc.profile_dir(a)),
                                              "port": None, "running": False, "mode": None, "scale": None, "exists": False})
        self.assertFalse(os.path.exists(browserc.profile_dir(a)))

    def test_status_never_asks_for_the_screens(self):
        a = self.folder("work", "alpha")
        del os.environ["BROWSERC_SCALE"]
        asked = []
        real = browserc.screens
        browserc.screens = lambda: asked.append(1) or [(2.0, 1512.0, 982.0)]
        try:
            self.assertIsNone(browserc.status(a)["scale"])
        finally:
            browserc.screens = real
        self.assertEqual(asked, [], "status runs osascript only for a start")

    def test_a_workspace_with_a_profile_has_data_to_clear(self):
        a = self.folder("work", "alpha")
        browserc.ensure_profile(a)
        self.assertTrue(browserc.status(a)["exists"])

    def test_status_is_one_json_line_with_every_key(self):
        a = self.folder("work", "alpha")
        run = lambda: subprocess.run([sys.executable, "-I", browserc.__file__, "status", "--cwd", a], capture_output=True, text=True, env=os.environ.copy())
        out = run()
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(len(out.stdout.splitlines()), 1)
        self.assertIsNone(json.loads(out.stdout)["port"], "no port before the first start")
        port = browserc.ensure_profile(a)["port"]
        s = json.loads(run().stdout)
        self.assertEqual(list(s), ["workspace", "name", "key", "port", "running", "mode", "scale", "exists"])
        self.assertEqual((s["workspace"], s["name"], s["key"]), (a, "alpha", os.path.basename(browserc.profile_dir(a))))
        self.assertEqual((s["port"], s["running"], s["mode"], s["scale"], s["exists"]), (port, False, None, None, True))
        self.assertIsInstance(s["port"], int)


class Url(unittest.TestCase):
    def test_addresses_people_type(self):
        cases = {
            "3000": "http://localhost:3000",
            ":5173": "http://localhost:5173",
            "localhost:5173/x?y=1": "http://localhost:5173/x?y=1",
            # 127.0.0.1 stays: cookies and OAuth callbacks are tied to the host the app uses.
            "127.0.0.1:8080/a": "http://127.0.0.1:8080/a",
            "http://127.0.0.1:8080/a": "http://127.0.0.1:8080/a",
            "http://[::1]:3000/": "http://[::1]:3000/",
            # 0.0.0.0 is where a server listens, not an address a browser can open.
            "http://0.0.0.0:3000": "http://localhost:3000",
            "0.0.0.0:8000/x": "http://localhost:8000/x",
            "https://example.com/p": "https://example.com/p",
            "example.com": "https://example.com",
            "  http://localhost:3000  ": "http://localhost:3000",
            "about:blank": "about:blank",
            "file:///tmp/a.html": "file:///tmp/a.html",
        }
        for given, want in cases.items():
            self.assertEqual(browserc.normalize_url(given), want, given)


class Running(Env):
    def test_a_lock_without_a_live_process_is_not_running(self):
        d = self.folder("profiles", "x-123")
        os.symlink("host-999999", os.path.join(d, "SingletonLock"))
        self.assertIsNone(browserc.running_pid(d))

    def test_a_live_process_of_another_profile_is_not_running(self):
        d = self.folder("profiles", "x-123")
        with subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)", "--user-data-dir=/other"]) as p:
            try:
                os.symlink(f"host-{p.pid}", os.path.join(d, "SingletonLock"))
                self.assertIsNone(browserc.running_pid(d))
            finally:
                p.kill()

    def test_a_live_process_of_this_profile_is_running(self):
        d = self.folder("profiles", "x-123")
        with subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)", f"--user-data-dir={d}"]) as p:
            try:
                os.symlink(f"host-{p.pid}", os.path.join(d, "SingletonLock"))
                self.assertEqual(browserc.running_pid(d), p.pid)
            finally:
                p.kill()


class Modes(Env):
    def sleeper(self, *args):
        p = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)", *args])
        self.addCleanup(p.wait)
        self.addCleanup(p.kill)
        return p.pid

    def test_a_chrome_started_for_herdr_is_in_the_panel_and_any_other_is_a_window(self):
        self.assertEqual(browserc.mode_of(self.sleeper("--user-data-dir=/p", "--remote-debugging-port=9300", *PANEL_ARGS)), "panel")
        self.assertEqual(browserc.mode_of(self.sleeper("--user-data-dir=/p", "--remote-debugging-port=9300")), "window")
        # The tests' headless "window" (BROWSERC_WINDOW_ARGS=--headless=new) has no virtual screen.
        self.assertEqual(browserc.mode_of(self.sleeper("--user-data-dir=/p", "--headless=new")), "window")
        self.assertEqual(browserc.mode_from("x --user-data-dir=/a b/c --headless --screen-info={0,0 3840x2400 devicePixelRatio=1}\n"), "panel")
        self.assertEqual(browserc.mode_from(""), "window")

    def test_in_herdr_chrome_is_headless_on_a_virtual_screen_and_a_window_gets_no_mode_flags(self):
        os.environ["BROWSERC_EXTRA_ARGS"] = "--lang=de --mute-audio"
        os.environ["BROWSERC_WINDOW_ARGS"] = "--headless=new"
        common = ["--user-data-dir=/p/x", "--remote-debugging-port=9301", "--no-first-run", "--no-default-browser-check", "--restore-last-session"]
        panel = browserc.launch_args("/p/x", 9301, "panel", 2)
        self.assertEqual(panel, common + PANEL_ARGS + ["--lang=de", "--mute-audio"])
        window = browserc.launch_args("/p/x", 9301, "window", 2)
        self.assertEqual(window, common + ["--headless=new", "--lang=de", "--mute-audio"])
        del os.environ["BROWSERC_WINDOW_ARGS"]
        self.assertEqual(browserc.launch_args("/p/x", 9301, "window"), common + ["--lang=de", "--mute-audio"])
        for args in (panel, window):
            for flag in ("--user-agent", "--use-mock-keychain", "--remote-allow-origins"):
                self.assertFalse([a for a in args if a.startswith(flag)], flag)

    def test_the_virtual_screen_is_never_smaller_than_the_macs_biggest_screen(self):
        self.assertEqual(browserc.screen_info(2), "{0,0 7680x4800 devicePixelRatio=2}")
        self.assertEqual(browserc.screen_info(2, [(2.0, 1512.0, 982.0)]), "{0,0 7680x4800 devicePixelRatio=2}")
        self.assertEqual(browserc.screen_info(1, [(1.0, 5120.0, 2160.0)]), "{0,0 5120x2400 devicePixelRatio=1}")
        self.assertEqual(browserc.screen_info(1.5), "{0,0 5760x3600 devicePixelRatio=1.5}")

    def test_a_window_starts_through_open_and_herdrs_chrome_runs_its_binary(self):
        app = self.folder("Apps", "Fake Browser.app")
        os.makedirs(os.path.join(app, "Contents", "MacOS"))
        with open(os.path.join(app, "Contents", "Info.plist"), "wb") as f:
            plistlib.dump({"CFBundleExecutable": "Fake Browser Bin"}, f)
        binary = os.path.join(app, "Contents", "MacOS", "Fake Browser Bin")
        open(binary, "w").close()
        self.assertEqual(browserc.launch_command(app, "panel", ["--x"]), [binary, "--x"])
        self.assertEqual(browserc.launch_command(app, "window", ["--x"]), ["open", "-n", "-a", app, "--args", "--x"])
        self.assertEqual(browserc.launch_command("/bin/chrome", "window", ["--x"]), ["/bin/chrome", "--x"])
        os.remove(binary)
        with self.assertRaises(RuntimeError):
            browserc.launch_command(app, "panel", [])


class Scale(Env):
    def setUp(self):
        super().setUp()
        del os.environ["BROWSERC_SCALE"]

    def test_the_scale_is_browserc_scale_else_the_largest_of_the_screens_else_2(self):
        self.assertEqual(browserc.scale([(1.0, 5120.0, 2160.0), (2.0, 1512.0, 982.0)]), 2)
        self.assertEqual(browserc.scale([(1.0, 5120.0, 2160.0)]), 1)
        self.assertEqual(browserc.scale([]), 2)
        self.patch(browserc, "screens", lambda: [(1.0, 5120.0, 2160.0)])
        self.assertEqual(browserc.scale(), 1)
        os.environ["BROWSERC_SCALE"] = "3"
        self.assertEqual(browserc.scale(), 3)
        os.environ["BROWSERC_SCALE"] = "1.5"
        self.assertEqual(browserc.scale(), 1.5)
        for unusable in ("two", "0", "-1", "9", "nan"):
            os.environ["BROWSERC_SCALE"] = unusable
            self.assertEqual(browserc.scale(), 1, unusable)
        self.assertEqual(json.dumps(browserc.scale()), "1", "a whole number stays one in JSON")

    def test_the_screens_are_read_from_macos(self):
        found = browserc.screens()
        self.assertIsInstance(found, list)  # [] without a screen to ask
        for screen in found:
            self.assertEqual(len(screen), 3)
            self.assertTrue(all(n > 0 for n in screen), screen)


# A stand-in for Google Chrome, run as the "binary" (BROWSERC_APP). Like Chrome it holds a
# SingletonLock ("host-<pid>") and exits 21 when another holds the profile, answers
# /json/version, /json/list, PUT /json/new?<url> and /json/activate/<id>, saves its tabs on
# SIGTERM and restores them with --restore-last-session (FAKE_CHROME_RESTORE=0: it doesn't).
# FAKE_CHROME_DELAY: seconds before it starts; FAKE_CHROME_EXIT: quit at once with that code;
# FAKE_CHROME_LOSE: another Chrome opens the profile first (this one starts it, then exits 21);
# FAKE_CHROME_LAUNCHER: it is a launcher like `open -n -a` (starts Chrome, returns 0 at once).
# It logs each launch's args (FAKE_CHROME_LOG) and each request's method and path, never the
# query (FAKE_CHROME_REQUESTS).
FAKE_CHROME = r'''
import http.server, json, os, re, signal, subprocess, sys, time, urllib.parse

args = sys.argv[1:]
flags = dict(a[2:].split("=", 1) for a in args if a.startswith("--") and "=" in a)
d, port = flags["user-data-dir"], int(flags["remote-debugging-port"])
with open(os.environ["FAKE_CHROME_LOG"], "a") as log:
    log.write(json.dumps({"pid": os.getpid(), "args": args}) + "\n")
if os.environ.get("FAKE_CHROME_LAUNCHER"):
    subprocess.Popen([sys.executable, "-I", sys.argv[0], *args], env=dict(os.environ, FAKE_CHROME_LAUNCHER=""), start_new_session=True,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    sys.exit(0)
time.sleep(float(os.environ.get("FAKE_CHROME_DELAY") or 0))
if os.environ.get("FAKE_CHROME_EXIT"):
    sys.exit(int(os.environ["FAKE_CHROME_EXIT"]))
lock = os.path.join(d, "SingletonLock")


def holder():
    try:
        pid = int(re.search(r"-(\d+)$", os.readlink(lock)).group(1))
        os.kill(pid, 0)
        return pid
    except (OSError, AttributeError, ValueError):
        return None


if os.environ.get("FAKE_CHROME_LOSE"):
    subprocess.Popen([sys.executable, "-I", sys.argv[0], *args], env=dict(os.environ, FAKE_CHROME_LOSE=""), start_new_session=True,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    end = time.time() + 10
    while time.time() < end and not holder():
        time.sleep(0.05)
    sys.exit(21)
if holder():
    sys.exit(21)
try:
    os.symlink("host-%d" % os.getpid(), lock)
except FileExistsError:
    sys.exit(21)
session = os.path.join(d, "fake-session.json")
tabs = []
if "--restore-last-session" in args and os.environ.get("FAKE_CHROME_RESTORE") != "0":
    try:
        with open(session) as f:
            tabs = json.load(f)
    except (OSError, ValueError):
        tabs = []
tabs = tabs or [{"id": "blank", "type": "page", "url": "about:blank"}]


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.answer("GET")

    def do_PUT(self):
        self.answer("PUT")

    def answer(self, method):
        path, _, query = self.path.partition("?")
        if os.environ.get("FAKE_CHROME_REQUESTS"):
            with open(os.environ["FAKE_CHROME_REQUESTS"], "a") as f:
                f.write("%s %s\n" % (method, path))
        if path == "/json/version":
            body = {"Browser": "FakeChrome/1.0"}
        elif path in ("/json", "/json/list"):
            body = tabs
        elif path == "/json/new" and method == "PUT":
            body = {"id": "t%d" % time.time_ns(), "type": "page", "url": urllib.parse.unquote(query) or "about:blank"}
            tabs.append(body)
        elif path.startswith("/json/activate/"):
            body = "Target activated"
        else:
            self.send_error(404)
            return
        data = (body if isinstance(body, str) else json.dumps(body)).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


def quit(*_):
    with open(session, "w") as f:
        json.dump(tabs, f)
    try:
        os.unlink(lock)
    except OSError:
        pass
    os._exit(0)


try:
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler)
except OSError:
    os.unlink(lock)
    sys.exit(1)
signal.signal(signal.SIGTERM, quit)
server.serve_forever()
'''


class FakeChrome(Env):
    def setUp(self):
        super().setUp()
        # A space in the path, as in the real one (~/Library/Application Support/...): commands are read from ps.
        os.environ["BROWSERC_PROFILES"] = self.profiles = os.path.join(self.root, "Application Support", "browser")
        chrome = os.path.join(self.folder("bin"), "fake-chrome")
        with open(chrome, "w") as f:
            f.write(f"#!{sys.executable} -I\n{FAKE_CHROME}")
        os.chmod(chrome, 0o755)
        os.environ["BROWSERC_APP"] = chrome
        os.environ["FAKE_CHROME_LOG"] = self.launch_log = os.path.join(self.root, "launches.jsonl")
        os.environ["FAKE_CHROME_REQUESTS"] = self.request_log = os.path.join(self.root, "requests.log")
        # Outside browserc's own range: each fake leaves its port in TIME_WAIT for a while.
        self.patch(browserc, "PORTS", (9600, 9700))
        self.patch(browserc, "screens", lambda: [])  # the virtual screen of the spec: 3840x2400 points
        self.activated = []
        self.patch(browserc, "activate", lambda pid: self.activated.append(pid) or True)

    def launches(self):
        with contextlib.suppress(OSError), open(self.launch_log) as f:
            return [json.loads(line) for line in f]
        return []

    def requests(self):
        with contextlib.suppress(OSError), open(self.request_log) as f:
            return f.read().splitlines()
        return []

    def urls(self, port):
        return Counter(t["url"] for t in browserc.pages(port))

    def test_ensure_starts_it_in_the_mode_asked_and_never_switches_a_running_one(self):
        a = self.folder("work", "alpha")
        s = self.cli_json("ensure", "--cwd", a)
        self.assertEqual((s["running"], s["mode"]), (True, "window"), "window by default")
        pid = browserc.running_pid(browserc.profile_dir(a))
        s = self.cli_json("ensure", "--mode", "panel", "--cwd", a)
        self.assertEqual((s["running"], s["mode"]), (True, "window"), "a running one isn't switched")
        self.assertEqual(browserc.running_pid(browserc.profile_dir(a)), pid)
        self.assertEqual(len(self.launches()), 1)
        self.assertEqual(self.activated, [], "ensure brings nothing forward")

        b = self.folder("work", "beta")
        s = self.cli_json("ensure", "--mode", "panel", "--cwd", b)
        self.assertEqual((s["running"], s["mode"], s["scale"], s["port"]), (True, "panel", 2, browserc.ensure_profile(b)["port"]))
        args = self.launches()[-1]["args"]
        self.assertEqual(args[5:7], PANEL_ARGS)
        self.assertIn(f"--remote-debugging-port={s['port']}", args)

    def test_two_ensures_at_once_start_one_chrome(self):
        a = self.folder("work", "alpha")
        os.environ["FAKE_CHROME_DELAY"] = "1"  # a slow start: without the lock, both would launch one
        port = browserc.ensure_profile(a)["port"]  # made here, so the port is in this class's range
        command = [sys.executable, "-I", browserc.__file__, "ensure", "--mode", "panel", "--cwd", a]
        runs = [subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=os.environ.copy()) for _ in range(2)]
        outs = [run.communicate(timeout=60) for run in runs]
        for run, (out, err) in zip(runs, outs):
            self.assertEqual(run.returncode, 0, err)
        states = [json.loads(out) for out, _ in outs]
        self.assertEqual(len(self.launches()), 1, "one Chrome")
        self.assertEqual({s["port"] for s in states}, {port}, "one port")
        self.assertTrue(all(s["running"] and s["mode"] == "panel" for s in states), states)

    def test_a_launcher_that_returns_at_once_is_waited_for(self):
        a = self.folder("work", "alpha")
        os.environ["FAKE_CHROME_LAUNCHER"] = "1"  # as `open -n -a` does for a window
        os.environ["FAKE_CHROME_DELAY"] = "1"  # and Chrome answers well after it returned
        s = self.cli_json("ensure", "--cwd", a)
        self.assertEqual((s["running"], s["mode"]), (True, "window"))
        launcher, chrome = self.launches()
        self.assertEqual(browserc.running_pid(browserc.profile_dir(a)), chrome["pid"])
        self.assertIn(" ", browserc.profile_dir(a), "a profile path with a space")
        self.assertEqual(browserc.mode_of(chrome["pid"]), "window")

    def test_a_start_that_loses_to_another_chrome_uses_that_one(self):
        a = self.folder("work", "alpha")
        os.environ["FAKE_CHROME_LOSE"] = "1"
        s = self.cli_json("ensure", "--mode", "panel", "--cwd", a)
        self.assertEqual((s["running"], s["mode"]), (True, "panel"))
        loser, winner = self.launches()
        self.assertEqual(browserc.running_pid(browserc.profile_dir(a)), winner["pid"])

    def test_a_chrome_that_quits_while_starting_fails_at_once_with_the_status_as_json(self):
        a = self.folder("work", "alpha")
        os.environ["FAKE_CHROME_EXIT"] = "1"
        began = time.time()
        code, out, err = self.cli("ensure", "--mode", "panel", "--cwd", a)
        self.assertLess(time.time() - began, 10, "no waiting for a Chrome that is gone")
        self.assertEqual(code, 1)
        s = json.loads(out)
        self.assertEqual(s["error"], "Chrome quit while starting the alpha browser (exit code 1)")
        self.assertEqual(list(s), ["error", "workspace", "name", "key", "port", "running", "mode", "scale", "exists"])
        self.assertEqual((s["running"], s["mode"]), (False, None))
        self.assertEqual(err, f"browserc: {s['error']}\n")
        s = self.cli_json("mode", "window", "--cwd", a, code=1)
        self.assertIn("exit code 1", s["error"])
        os.environ["BROWSERC_APP"] = os.path.join(self.root, "no-chrome")
        s = self.cli_json("ensure", "--cwd", a, code=1)
        self.assertTrue(s["error"].startswith("Google Chrome is not in"), s)

    def test_the_port_its_own_quitting_chrome_still_holds_is_kept(self):
        a = self.folder("work", "alpha")
        port, d = browserc.ensure_profile(a)["port"], browserc.profile_dir(a)
        # This profile's Chrome, quitting: its SingletonLock is gone, its port not yet.
        hold = ("import socket, sys, time; s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1);"
                " s.bind(('127.0.0.1', int(sys.argv[1]))); s.listen(); print('ready', flush=True); time.sleep(1.5)")
        holder = subprocess.Popen([sys.executable, "-c", hold, str(port), f"--user-data-dir={d}"], stdout=subprocess.PIPE, text=True)
        self.addCleanup(holder.wait)
        self.assertEqual(holder.stdout.readline().strip(), "ready")
        holder.stdout.close()
        s = self.cli_json("ensure", "--mode", "panel", "--cwd", a)
        self.assertEqual(s["port"], port)
        self.assertEqual(browserc.ensure_profile(a)["port"], port)
        self.assertIn(f"--remote-debugging-port={port}", self.launches()[0]["args"])

    def test_a_port_another_program_took_is_replaced(self):
        a = self.folder("work", "alpha")
        port = browserc.ensure_profile(a)["port"]
        with socket.socket() as other:
            other.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            other.bind(("127.0.0.1", port))
            other.listen()
            s = self.cli_json("ensure", "--mode", "panel", "--cwd", a)
        self.assertNotEqual(s["port"], port)
        self.assertEqual(browserc.ensure_profile(a)["port"], s["port"])
        self.assertTrue(s["running"])

    def test_a_recorded_port_outside_the_range_is_replaced_without_being_probed(self):
        a = self.folder("work", "alpha")
        d = browserc.profile_dir(a)
        self.patch(browserc, "PORTS", (9650, 9700))
        browserc.write_json(os.path.join(d, browserc.INFO), {"workspace": a, "name": "alpha", "port": 9610})  # from another range
        probed = []
        port_free = browserc.port_free
        self.patch(browserc, "port_free", lambda port: probed.append(port) or port_free(port))
        port = self.cli_json("ensure", "--mode", "panel", "--cwd", a)["port"]
        self.assertTrue(9650 <= port < 9700, port)
        self.assertEqual(browserc.read_info(d)["port"], port)
        self.assertNotIn(9610, probed, "a port outside the range is never probed")

    def test_open_in_herdr_only_adds_a_tab(self):
        a = self.folder("work", "alpha")
        port = self.cli_json("ensure", "--mode", "panel", "--cwd", a)["port"]
        code, out, err = self.cli("open", "localhost:3000/x", "--cwd", a)
        self.assertEqual((code, out), (0, "Opened http://localhost:3000/x in the alpha browser in Herdr: it shows there now, or when the globe opens it.\n"), err)
        self.assertEqual(self.urls(port), Counter(["about:blank", "http://localhost:3000/x"]))
        code, out, err = self.cli("open", "--cwd", a)
        self.assertEqual((code, out), (0, "The alpha browser is open in Herdr: the globe shows it.\n"), err)
        self.assertEqual(len(browserc.pages(port)), 2, "no URL: no new tab")
        self.assertFalse([r for r in self.requests() if r.startswith("GET /json/activate")], "no tab is activated")
        self.assertEqual(self.activated, [], "no app is activated")
        self.assertEqual(len(self.launches()), 1)

    def test_open_on_a_window_without_a_url_activates_no_tab(self):
        a = self.folder("work", "alpha")
        port = self.cli_json("ensure", "--cwd", a)["port"]
        code, out, err = self.cli("open", "--cwd", a)
        self.assertEqual((code, out), (0, "Brought the alpha browser forward.\n"), err)
        self.assertEqual(self.urls(port), Counter(["about:blank"]), "a tab is made only when none is open")
        self.assertFalse([r for r in self.requests() if "/json/activate" in r or "/json/new" in r], self.requests())
        self.assertEqual(self.activated, [browserc.running_pid(browserc.profile_dir(a))], "the window is brought forward")
        code, out, err = self.cli("open", "--cwd", a, "--url", "localhost:3000")
        self.assertEqual(out, "Brought the alpha browser forward with http://localhost:3000.\n")
        self.assertEqual(self.requests()[-2:], ["PUT /json/new", f"GET /json/activate/{browserc.pages(port)[-1]['id']}"])

    def test_a_switch_reopens_the_pages_chrome_did_not_restore(self):
        a = self.folder("work", "alpha")
        port = self.cli_json("ensure", "--mode", "panel", "--cwd", a)["port"]
        for url in ("http://localhost:3000/a", "http://localhost:3000/b", "http://localhost:3000/b", browserc.PARK):
            browserc.new_tab(port, url)
        self.assertNotIn(browserc.PARK, self.urls(port), "the parking tab is never one of the pages")
        os.environ["FAKE_CHROME_RESTORE"] = "0"  # the new Chrome comes back with a blank tab only
        s = self.cli_json("mode", "window", "--cwd", a)
        self.assertEqual((s["mode"], s["port"]), ("window", port))
        self.assertEqual(self.urls(port), Counter(["about:blank", "http://localhost:3000/a", "http://localhost:3000/b", "http://localhost:3000/b"]))
        self.assertEqual(self.activated, [browserc.running_pid(browserc.profile_dir(a))], "a window comes forward")
        launches = self.launches()
        self.assertEqual(len(launches), 2)
        self.assertFalse([x for x in launches[1]["args"] if x.startswith(("--headless", "--screen-info"))], launches[1]["args"])

    def test_a_switch_whose_tabs_came_back_opens_no_more(self):
        a = self.folder("work", "alpha")
        port = self.cli_json("ensure", "--cwd", a)["port"]
        browserc.new_tab(port, "http://localhost:3000/a")
        before = self.urls(port)
        s = self.cli_json("mode", "panel", "--cwd", a)
        self.assertEqual((s["mode"], s["port"], s["running"]), ("panel", port, True))
        self.assertEqual(self.urls(port), before)
        self.assertEqual(self.requests().count("PUT /json/new"), 1, "only the test's own tab")
        self.assertEqual(self.activated, [], "nothing comes forward in Herdr")
        s = self.cli_json("mode", "panel", "--cwd", a)
        self.assertEqual((s["mode"], len(self.launches())), ("panel", 2), "already in Herdr: no restart")

    def test_status_of_a_browser_in_herdr_reports_the_scale_it_started_with(self):
        a = self.folder("work", "alpha")
        os.environ["BROWSERC_SCALE"] = "3"
        self.assertEqual(self.cli_json("ensure", "--mode", "panel", "--cwd", a)["scale"], 3)
        os.environ["BROWSERC_SCALE"] = "2"
        self.assertEqual(browserc.status(a)["scale"], 3)

    def test_ls_quit_and_clear_work_in_both_modes(self):
        a, b = self.folder("work", "alpha"), self.folder("work", "beta")
        pa = self.cli_json("ensure", "--mode", "panel", "--cwd", a)["port"]
        pb = self.cli_json("ensure", "--cwd", b)["port"]
        c = self.folder("work", "gamma")
        pc = browserc.ensure_profile(c)["port"]
        code, out, err = self.cli("ls")
        self.assertEqual(out.splitlines(), [f"alpha\trunning\tpanel\t{pa}\t{a}", f"beta\trunning\twindow\t{pb}\t{b}", f"gamma\tstopped\t-\t{pc}\t{c}"])
        self.assertEqual(self.cli("quit", "--cwd", a)[1], "Quit the alpha browser.\n")
        self.assertFalse(browserc.status(a)["running"])
        self.assertEqual(self.cli("clear", "--cwd", b)[1], "Cleared the beta browser's data: its logins, history and open tabs are gone.\n")
        self.assertFalse(os.path.exists(browserc.profile_dir(b)))
        self.assertTrue(os.path.exists(browserc.lock_path(browserc.profile_dir(b))), "the lock outlives the profile")
        self.assertEqual(browserc.lock_path(browserc.profile_dir(b)), os.path.join(self.profiles, ".locks", os.path.basename(browserc.profile_dir(b)) + ".lock"))
        self.assertEqual([n for n in os.listdir(self.profiles) if n.endswith(".lock")], [], "no lock files among the profiles")
        self.assertEqual([line.split("\t")[0] for line in self.cli("ls")[1].splitlines()], ["alpha", "gamma"])


def chrome_binary():
    path = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    return path if os.path.isfile(path) else None


# A page that reports what it sees of its screen, by asking the test server for /report?...
PROBE = (b"<title>probe</title><script>new Image().src = '/report?' + new URLSearchParams("
         b"{dpr: devicePixelRatio, w: screen.width, h: screen.height});</script>")


# A page that asks "Leave site?" before it goes, once someone has typed into it.
GUARD = (b"<title>guard</title><input style='position:fixed;left:0;top:0;width:300px;height:60px'>"
         b"<script>addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; });</script>")


class Server:
    """A 127.0.0.1 test site: /set gives a cookie, every request's Cookie header is recorded."""

    def __init__(self):
        seen = self.seen = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                seen.append((self.path, self.headers.get("Cookie") or ""))
                body = PROBE if self.path.startswith("/probe") else GUARD if self.path.startswith("/guard") else b"<title>t</title>ok"
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                if self.path.startswith("/set"):
                    self.send_header("Set-Cookie", "who=a; Max-Age=3600; Path=/")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def cookie_for(self, path, timeout=15):
        end = time.time() + timeout
        while time.time() < end:
            for p, cookie in self.seen:
                if p == path:
                    return cookie
            time.sleep(0.1)
        raise AssertionError(f"the browser never asked for {path}; saw {self.seen}")

    def report(self, timeout=15):
        """What the /probe page reported: {"dpr", "w", "h"}."""
        end = time.time() + timeout
        while time.time() < end:
            for p, _ in self.seen:
                if p.startswith("/report?"):
                    return {k: float(v[0]) for k, v in urllib.parse.parse_qs(p.split("?", 1)[1]).items()}
            time.sleep(0.1)
        raise AssertionError(f"the probe page never reported; saw {self.seen}")

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


@unittest.skipUnless(chrome_binary(), "Google Chrome is not installed")
class RealChrome(Env):
    def setUp(self):
        super().setUp()
        os.environ["BROWSERC_APP"] = chrome_binary()
        os.environ["BROWSERC_EXTRA_ARGS"] = "--headless=new"
        self.server = Server()
        self.activated = []
        self.patch(browserc, "activate", lambda pid: self.activated.append(pid) or True)  # never an app in front

    def tearDown(self):
        # Before Env's tearDown deletes the profiles, and with them the SingletonLock that finds each Chrome.
        self.stop_all()
        self.server.close()
        super().tearDown()

    def stop_all(self):
        for name in os.listdir(self.profiles) if os.path.isdir(self.profiles) else []:
            pid = browserc.running_pid(os.path.join(self.profiles, name))
            if pid:
                os.kill(pid, signal.SIGKILL)

    def run_cli(self, *args):
        self.assertEqual(browserc.main(list(args)), 0, args)

    def window_is_headless(self):
        """Modes as Herdr uses them, with "window" headless so no window ever opens."""
        del os.environ["BROWSERC_EXTRA_ARGS"]
        os.environ["BROWSERC_WINDOW_ARGS"] = "--headless=new"

    def arm(self, port, path):
        """Type into the tab at path, so its beforeunload handler counts (Chrome asks only then)."""
        end, url = time.time() + 15, None
        while time.time() < end and not url:
            tab = next((t for t in browserc.devtools(port, "/json/list") or [] if str(t.get("url", "")).endswith(path)), None)
            ready = tab and browserc.cdp(tab.get("webSocketDebuggerUrl"), "Runtime.evaluate", {"expression": "document.readyState", "returnByValue": True})
            if ready and ready.get("result", {}).get("value") == "complete":
                url = tab["webSocketDebuggerUrl"]
            else:
                time.sleep(0.1)
        self.assertTrue(url, f"no tab at {path}")
        for kind in ("mousePressed", "mouseReleased"):
            browserc.cdp(url, "Input.dispatchMouseEvent", {"type": kind, "x": 20, "y": 20, "button": "left", "clickCount": 1})
        browserc.cdp(url, "Input.insertText", {"text": "draft"})
        armed = browserc.cdp(url, "Runtime.evaluate", {"expression": "navigator.userActivation.hasBeenActive && document.querySelector('input').value", "returnByValue": True})
        self.assertEqual((armed or {}).get("result", {}).get("value"), "draft", "the page is armed")

    def test_a_page_that_asks_before_leaving_holds_up_neither_a_quit_nor_a_move_and_the_login_stays(self):
        self.window_is_headless()
        a = self.folder("work", "alpha")
        port = self.cli_json("ensure", "--mode", "panel", "--cwd", a)["port"]
        self.run_cli("open", "--cwd", a, "--url", self.server.url + "/set")
        self.server.cookie_for("/set")
        self.run_cli("open", "--cwd", a, "--url", self.server.url + "/guard?a")
        self.arm(port, "/guard?a")
        took = time.time()
        self.run_cli("quit", "--cwd", a)
        self.assertLess(time.time() - took, 5, "quit isn't held up by the page")
        self.assertIsNone(browserc.running_pid(browserc.profile_dir(a)))
        self.assertFalse(os.path.lexists(os.path.join(browserc.profile_dir(a), "SingletonLock")), "Chrome quit cleanly, not killed")
        self.cli_json("ensure", "--mode", "panel", "--cwd", a)
        self.run_cli("open", "--cwd", a, "--url", self.server.url + "/after-quit")
        self.assertIn("who=a", self.server.cookie_for("/after-quit"), "the login made just before the quit is kept")

        self.run_cli("open", "--cwd", a, "--url", self.server.url + "/guard?b")
        self.arm(port, "/guard?b")
        took = time.time()
        s = self.cli_json("mode", "window", "--cwd", a)
        self.assertLess(time.time() - took, 10, "a move isn't held up by the page")
        self.assertEqual((s["running"], s["mode"], s["port"]), (True, "window", port))

    def test_workspaces_get_their_own_chrome_cookies_stay_apart_and_survive_a_restart(self):
        a, b = self.folder("work", "alpha"), self.folder("work", "beta")
        self.run_cli("open", "--cwd", a, "--url", self.server.url + "/set")
        self.server.cookie_for("/set")
        pa = browserc.ensure_profile(a)["port"]
        self.assertTrue(browserc.running_pid(browserc.profile_dir(a)))
        self.assertTrue(browserc.status(a)["running"])

        self.run_cli("open", self.server.url + "/echo-a1", "--cwd", a)  # the URL as people type it, without --url
        self.assertIn("who=a", self.server.cookie_for("/echo-a1"))
        self.assertGreaterEqual(len(browserc.pages(pa)), 2, "a second open adds a tab to the running Chrome")

        self.run_cli("open", "--cwd", b, "--url", self.server.url + "/echo-b1")
        self.assertEqual(self.server.cookie_for("/echo-b1"), "", "another workspace has none of alpha's cookies")
        self.assertNotEqual(browserc.ensure_profile(b)["port"], pa)

        self.run_cli("quit", "--cwd", a)
        self.assertIsNone(browserc.running_pid(browserc.profile_dir(a)))
        self.run_cli("open", "--cwd", a, "--url", self.server.url + "/echo-a2")
        self.assertIn("who=a", self.server.cookie_for("/echo-a2"), "logins survive a quit and reopen")
        self.assertEqual(browserc.ensure_profile(a)["port"], pa, "the same port after a restart")

        # What Chrome kept of the seeded profile after running and quitting.
        d = browserc.profile_dir(a)
        with open(os.path.join(d, "Local State")) as f:
            self.assertEqual(json.load(f)["profile"]["info_cache"]["Default"]["name"], "alpha")
        with open(os.path.join(d, "Default", "Preferences")) as f:
            self.assertEqual(json.load(f)["profile"]["name"], "alpha")

        self.run_cli("clear", "--cwd", a)
        self.assertFalse(os.path.exists(browserc.profile_dir(a)))
        self.assertTrue(os.path.isdir(browserc.profile_dir(b)))
        self.run_cli("quit", "--cwd", b)

    def test_port_starts_chrome_for_agents_and_prints_the_port(self):
        a = self.folder("work", "alpha")
        out = subprocess.run([sys.executable, "-I", browserc.__file__, "port", "--cwd", a], capture_output=True, text=True, env=os.environ.copy())
        self.assertEqual(out.returncode, 0, out.stderr)
        port = int(out.stdout.strip())
        self.assertEqual(port, browserc.ensure_profile(a)["port"])
        self.assertTrue(browserc.version(port))

    def test_in_herdr_chrome_is_headless_on_a_scaled_screen_and_open_only_adds_a_tab(self):
        self.window_is_headless()
        a = self.folder("work", "alpha")
        s = self.cli_json("ensure", "--mode", "panel", "--cwd", a)
        self.assertEqual((s["running"], s["mode"], s["scale"], s["key"]), (True, "panel", 2, os.path.basename(browserc.profile_dir(a))))
        command = browserc.command_of(browserc.running_pid(browserc.profile_dir(a)))
        self.assertIn(" --headless=new ", command)
        screen = command.split("--screen-info={0,0 ", 1)[1].split(" ")[0]  # WxH in device pixels
        before = len(browserc.pages(s["port"]))
        calls = []
        devtools = browserc.devtools
        self.patch(browserc, "devtools", lambda port, path, *a, **k: calls.append(path) or devtools(port, path, *a, **k))
        code, out, err = self.cli("open", self.server.url + "/probe", "--cwd", a)
        self.assertEqual(out, f"Opened {self.server.url}/probe in the alpha browser in Herdr: it shows there now, or when the globe opens it.\n", err)
        seen = self.server.report()
        width, height = (int(n) for n in screen.split("x"))
        self.assertEqual((seen["dpr"], seen["w"], seen["h"]), (2, width / 2, height / 2))
        self.assertEqual(len(browserc.pages(s["port"])), before + 1)
        self.assertFalse([c for c in calls if c.startswith("/json/activate")], calls)
        self.assertEqual(self.activated, [])

    def test_a_mode_switch_keeps_the_port_the_logins_and_the_tabs(self):
        self.window_is_headless()
        a = self.folder("work", "alpha")
        d = browserc.profile_dir(a)
        port = self.cli_json("ensure", "--mode", "panel", "--cwd", a)["port"]
        self.run_cli("open", "--cwd", a, "--url", self.server.url + "/set")
        self.server.cookie_for("/set")
        self.run_cli("open", "--cwd", a, "--url", self.server.url + "/two")
        self.assertIn("who=a", self.server.cookie_for("/two"))
        tabs = Counter(t["url"] for t in browserc.pages(port))

        s = self.cli_json("mode", "window", "--cwd", a)
        self.assertEqual((s["running"], s["mode"], s["port"]), (True, "window", port))
        self.assertNotIn("--screen-info", browserc.command_of(browserc.running_pid(d)))
        self.assertFalse(tabs - Counter(t["url"] for t in browserc.pages(port)), "the tabs came along")
        pid = browserc.running_pid(d)
        self.assertEqual(self.cli_json("ensure", "--mode", "panel", "--cwd", a)["mode"], "window", "ensure doesn't switch")
        self.assertEqual(browserc.running_pid(d), pid)
        self.run_cli("open", "--cwd", a, "--url", self.server.url + "/in-window")
        self.assertIn("who=a", self.server.cookie_for("/in-window"), "the login came along")

        s = self.cli_json("mode", "panel", "--cwd", a)
        self.assertEqual((s["running"], s["mode"], s["port"]), (True, "panel", port))
        self.assertFalse(tabs - Counter(t["url"] for t in browserc.pages(port)), "and back")
        self.run_cli("open", "--cwd", a, "--url", self.server.url + "/in-herdr")
        self.assertIn("who=a", self.server.cookie_for("/in-herdr"))
        self.assertEqual(self.activated, [], "a headless Chrome is never activated")


if __name__ == "__main__":
    unittest.main()
