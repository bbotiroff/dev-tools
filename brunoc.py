#!/usr/bin/env python3
"""Helper for the `brunoc` shell function (see aliasrc) and the Herdr API client.

Opens a checkout's Bruno collection (or OpenAPI file) in a Bruno of its own: a
second Bruno.app started with its own data folder (--user-data-dir), holding a
workspace that lists only that collection. Your everyday Bruno and its data are
never written. Quitting that Bruno deletes its data folder.

  brunoc.py find <folder>        What could be opened, one per line:
                                 kind TAB name TAB absolute path TAB path as shown.
                                 Collections first; OpenAPI files only when there
                                 is no collection.
  brunoc.py open <kind> <path>   Open it in its own Bruno, or bring that Bruno to
                                 the front when it is open already.
  brunoc.py cleanup <folder>     Delete a data folder no Bruno uses any more (open
                                 runs it when its Bruno quits).

Data folders: ~/Library/Caches/dev-tools/bruno/<name>-<hash of the path>; only
folders right inside that one are ever deleted.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys

# Not searched. .claude holds Claude Code's worktrees: whole copies of the repo.
SKIP = {"node_modules", ".git", "dist", "build", ".claude"}
MAX_DEPTH = 6
MAX_SPEC_BYTES = 20 << 20
SECTION = {"collection": "collections", "openapi": "specs"}
APPS = ("/Applications/Bruno.app", os.path.expanduser("~/Applications/Bruno.app"))


def support_dir():
    """Your everyday Bruno's data: only read, for a collection's sandbox mode."""
    return os.environ.get("BRUNOC_SUPPORT_DIR") or os.path.expanduser("~/Library/Application Support/bruno")


def cache_dir():
    return os.path.realpath(os.environ.get("BRUNOC_CACHE_DIR") or os.path.expanduser("~/Library/Caches/dev-tools/bruno"))


def read_text(path):
    with open(path, encoding="utf-8", errors="replace") as handle:
        return handle.read()


def read_json(path):
    try:
        return json.loads(read_text(path))
    except (OSError, ValueError):
        return None


def yaml_value(raw):
    """The value of a plain one-line YAML scalar: unquoted, or in quotes."""
    raw = re.sub(r"\s+#.*$", "", raw.strip()) if not raw.strip().startswith(("'", '"')) else raw.strip()
    if raw.startswith('"'):
        try:
            return json.loads(raw)
        except ValueError:
            return raw.strip('"')
    if raw.startswith("'") and raw.endswith("'") and len(raw) >= 2:
        return raw[1:-1].replace("''", "'")
    return raw


def info_field(text, field):
    """info.<field> of a YAML file, read line by line: `info:` then an indented `<field>:`."""
    inside = False
    for line in text.splitlines():
        if re.match(r"^info:\s*$", line):
            inside = True
            continue
        if inside:
            if line.strip() and not line[0].isspace():
                return None
            match = re.match(r"^\s+" + field + r":\s*(.+)$", line)
            if match:
                return yaml_value(match.group(1)) or None
    return None


# --- finding what to open -------------------------------------------------------


def collection_name(folder):
    if os.path.isfile(os.path.join(folder, "opencollection.yml")):
        name = info_field(read_text(os.path.join(folder, "opencollection.yml")), "name")
    else:
        data = read_json(os.path.join(folder, "bruno.json"))
        name = data.get("name") if isinstance(data, dict) else None
    return name or os.path.basename(folder)


def is_collection(folder):
    return any(os.path.isfile(os.path.join(folder, f)) for f in ("opencollection.yml", "bruno.json"))


def walk(root):
    """Every folder under root, MAX_DEPTH deep, without the ones in SKIP."""
    for current, folders, files in os.walk(root):
        depth = os.path.relpath(current, root).count(os.sep) + (current != root)
        folders[:] = sorted(f for f in folders if f not in SKIP) if depth < MAX_DEPTH else []
        yield current, sorted(files)


def spec_title(path):
    """The title of an OpenAPI or Swagger file, or None if path is not one."""
    try:
        if os.path.getsize(path) > MAX_SPEC_BYTES:
            return None
        with open(path, "rb") as handle:
            head = handle.read(64 << 10)
    except OSError:
        return None
    if b"openapi" not in head and b"swagger" not in head:
        return None  # most files: package.json, tsconfig.json, ...
    if path.endswith(".json"):
        data = read_json(path)
        if not isinstance(data, dict) or not ("openapi" in data or "swagger" in data):
            return None
        info = data.get("info")
        title = info.get("title") if isinstance(info, dict) else None
        return title if isinstance(title, str) and title else os.path.basename(path)
    try:
        text = read_text(path)
    except OSError:
        return None
    if not re.search(r"^(openapi|swagger)\s*:", text, re.M):  # a top-level key
        return None
    return info_field(text, "title") or os.path.basename(path)


def find(root):
    root = os.path.realpath(root)
    if not os.path.isdir(root):
        print(f"brunoc: no such folder: {root}", file=sys.stderr)
        return 1
    found = []
    # Inside a collection: that one.
    folder = root
    while True:
        if is_collection(folder):
            found.append(("collection", collection_name(folder), folder))
            break
        parent = os.path.dirname(folder)
        if parent == folder:
            break
        folder = parent
    if not found:
        for current, files in walk(root):
            if "opencollection.yml" in files or "bruno.json" in files:
                found.append(("collection", collection_name(current), current))
    if not found:
        for current, files in walk(root):
            for name in files:
                if name.endswith((".json", ".yaml", ".yml")):
                    path = os.path.join(current, name)
                    title = spec_title(path)
                    if title:
                        found.append(("openapi", title, path))
    if not found:
        print(f"brunoc: no Bruno collection (opencollection.yml, bruno.json) or OpenAPI file in {root}", file=sys.stderr)
        return 1
    def one_line(s):
        return s.replace("\t", " ").replace("\n", " ")

    for kind, name, path in found:
        print("\t".join([kind, one_line(name), path, one_line(os.path.relpath(path, root))]))
    return 0


# --- a Bruno of its own -----------------------------------------------------------


def slug(name):
    return "-".join(re.findall(r"[a-z0-9]+", name.lower()))[:40].strip("-") or "collection"


def data_dir(path, name):
    """The data folder of the Bruno that shows path: one per collection path."""
    digest = hashlib.sha256(os.path.realpath(path).encode()).hexdigest()[:12]
    return os.path.join(cache_dir(), f"{slug(name)}-{digest}")


def inside_cache(path):
    """Whether path is a data folder: right inside the cache folder."""
    return os.path.dirname(os.path.realpath(path)) == cache_dir()


def remove_data(path):
    if not inside_cache(path):
        raise ValueError(f"not a brunoc data folder: {path}")
    shutil.rmtree(os.path.realpath(path), ignore_errors=True)


def checkout_name(path):
    """The checkout path is in: the folder with a .git (a worktree's is a file),
    else the folder above path's."""
    folder = os.path.realpath(path if os.path.isdir(path) else os.path.dirname(path))
    current = folder
    while True:
        if os.path.exists(os.path.join(current, ".git")):
            return os.path.basename(current)
        parent = os.path.dirname(current)
        if parent == current:
            return os.path.basename(os.path.dirname(folder)) or os.path.basename(folder)
        current = parent


def sandbox_mode(path):
    """The JavaScript sandbox your everyday Bruno uses for path, else safe."""
    data = read_json(os.path.join(support_dir(), "collection-security.json"))
    entries = data.get("collections") if isinstance(data, dict) else None
    for entry in entries if isinstance(entries, list) else []:
        if isinstance(entry, dict) and entry.get("path") == path:
            mode = (entry.get("securityConfig") or {}).get("jsSandboxMode")
            if mode in ("safe", "developer"):
                return mode
    return "safe"


def workspace_yaml(kind, name, path):
    """A Bruno workspace that lists only path, named after it and its checkout."""
    quote = lambda s: json.dumps(s, ensure_ascii=False)  # a YAML double-quoted string
    entry = f"  - name: {quote(name)}\n    path: {quote(path)}\n"
    listed = {key: entry if SECTION[kind] == key else "" for key in ("collections", "specs")}
    title = name + " · " + checkout_name(path)
    return (f"opencollection: 1.0.0\ninfo:\n  name: {quote(title)}\n  type: workspace\n\n"
            f"collections:\n{listed['collections']}\nspecs:\n{listed['specs']}\ndocs: ''\n")


def write(path, text):
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)


def seed(d, kind, name, path):
    """A new data folder: Bruno takes its default-workspace as the workspace,
    knows the collection's sandbox mode, and skips its welcome."""
    workspace = os.path.join(d, "default-workspace")
    os.makedirs(os.path.join(workspace, "collections"), exist_ok=True)
    os.makedirs(os.path.join(workspace, "environments"), exist_ok=True)
    write(os.path.join(workspace, "workspace.yml"), workspace_yaml(kind, name, path))
    security = {"collections": [{"path": path, "securityConfig": {"jsSandboxMode": sandbox_mode(path)}}]}
    write(os.path.join(d, "collection-security.json"), json.dumps(security) + "\n")
    write(os.path.join(d, "preferences.json"), json.dumps({"preferences": {"onboarding": {"hasLaunchedBefore": True}}}) + "\n")


def running_pid(d):
    """The pid of the Bruno that has data folder d open, or None. Chromium's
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
    command = subprocess.run(["ps", "-ww", "-p", str(pid), "-o", "command="], capture_output=True, text=True).stdout
    return pid if f"--user-data-dir={d}" in command else None


def cleanup(d):
    if not inside_cache(d):
        print(f"brunoc: not a brunoc data folder: {d}", file=sys.stderr)
        return 1
    if running_pid(d) is None:
        remove_data(d)
    return 0


def open_bruno(kind, path):
    if kind not in SECTION:
        print(f"brunoc: unknown kind {kind}", file=sys.stderr)
        return 1
    path = os.path.realpath(path)
    if kind == "collection" and not is_collection(path):
        print(f"brunoc: no Bruno collection (opencollection.yml, bruno.json) in {path}", file=sys.stderr)
        return 1
    if kind == "openapi" and not os.path.isfile(path):
        print(f"brunoc: no such file: {path}", file=sys.stderr)
        return 1
    app = next((a for a in APPS if os.path.isdir(a)), None)
    if not app:
        print("brunoc: Bruno.app is not in /Applications or ~/Applications", file=sys.stderr)
        return 1
    name = collection_name(path) if kind == "collection" else spec_title(path) or os.path.basename(path)
    shown = f'"{name}" from {checkout_name(path)}'
    d = data_dir(path, name)
    if running_pid(d):
        # Started again with the same folder, Bruno brings that window up and quits.
        subprocess.run(["open", "-n", "-a", app, "--args", f"--user-data-dir={d}"], check=False)
        print(f"{shown} is open in its own Bruno already: brought it to the front.")
        return 0
    if os.path.exists(d):
        remove_data(d)  # left by a Bruno that did not quit cleanly
    seed(d, kind, name, path)
    # Detached, so the caller returns at once; the data goes when that Bruno quits.
    subprocess.Popen(
        ["/bin/sh", "-c", 'open -n -W -a "$2" --args --user-data-dir="$1"; exec "$3" -I "$4" cleanup "$1"',
         "sh", d, app, sys.executable, os.path.abspath(__file__)],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, close_fds=True)
    print(f"Opened {shown} in its own Bruno; quitting that Bruno deletes its data.")
    return 0


def main(args):
    if len(args) == 2 and args[0] == "find":
        return find(args[1])
    if len(args) == 3 and args[0] == "open":
        return open_bruno(args[1], args[2])
    if len(args) == 2 and args[0] == "cleanup":
        return cleanup(args[1])
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
