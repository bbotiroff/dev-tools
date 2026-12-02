"""Tests of brunoc.py: a checkout's Bruno collection opened in a Bruno of its own.

Run: python3 -I -m unittest discover -s test/brunoc
Nothing here starts Bruno; the data folders live in a temporary folder.
"""
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")))
import brunoc  # noqa: E402


class Env(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = os.path.realpath(self.tmp.name)
        self.cache = os.path.join(self.root, "cache")
        self.support = os.path.join(self.root, "support")
        os.makedirs(self.support)
        self.saved = {k: os.environ.get(k) for k in ("BRUNOC_CACHE_DIR", "BRUNOC_SUPPORT_DIR")}
        os.environ["BRUNOC_CACHE_DIR"] = self.cache
        os.environ["BRUNOC_SUPPORT_DIR"] = self.support

    def tearDown(self):
        for k, v in self.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.tmp.cleanup()

    def collection(self, rel=".tools/bruno/shop", name="Shop API", git="file"):
        checkout = os.path.join(self.root, "work", "shop-wt")
        folder = os.path.join(checkout, rel)
        os.makedirs(folder)
        if git == "file":  # a worktree has a .git file
            with open(os.path.join(checkout, ".git"), "w") as f:
                f.write("gitdir: /elsewhere\n")
        with open(os.path.join(folder, "opencollection.yml"), "w") as f:
            f.write(f"opencollection: 1.0.0\ninfo:\n  name: {name}\n")
        return checkout, folder


class DataDir(Env):
    def test_one_folder_per_collection_path_under_the_cache(self):
        _, folder = self.collection()
        d = brunoc.data_dir(folder, "Shop API")
        self.assertEqual(os.path.dirname(d), self.cache)
        self.assertTrue(os.path.basename(d).startswith("shop-api-"))
        self.assertEqual(d, brunoc.data_dir(folder, "Shop API"))
        self.assertNotEqual(d, brunoc.data_dir(folder + "-other", "Shop API"))

    def test_a_name_without_letters_still_gets_a_folder(self):
        self.assertTrue(os.path.basename(brunoc.data_dir("/x/y", "???")).startswith("collection-"))

    def test_only_folders_inside_the_cache_are_ever_removed(self):
        os.makedirs(os.path.join(self.cache, "a-1"))
        brunoc.remove_data(os.path.join(self.cache, "a-1"))
        self.assertFalse(os.path.exists(os.path.join(self.cache, "a-1")))
        for outside in (self.cache, self.root, os.path.join(self.cache, "..", "support"), "/"):
            with self.assertRaises(ValueError):
                brunoc.remove_data(outside)
        self.assertTrue(os.path.isdir(self.support))


class Seed(Env):
    def test_the_workspace_lists_only_this_collection_under_the_checkouts_name(self):
        checkout, folder = self.collection()
        d = brunoc.data_dir(folder, "Shop API")
        brunoc.seed(d, "collection", "Shop API", folder)
        ws = os.path.join(d, "default-workspace")
        self.assertTrue(os.path.isdir(os.path.join(ws, "collections")))
        self.assertTrue(os.path.isdir(os.path.join(ws, "environments")))
        text = open(os.path.join(ws, "workspace.yml")).read()
        self.assertIn('name: "Shop API · shop-wt"', text)
        self.assertEqual(text.count("path:"), 1)
        self.assertIn(f"path: {json.dumps(folder)}", text)
        try:
            import yaml
        except ImportError:
            return
        data = yaml.safe_load(text)
        self.assertEqual(data["info"]["type"], "workspace")
        self.assertEqual(data["collections"], [{"name": "Shop API", "path": folder}])
        self.assertFalse(data.get("specs"))

    def test_an_openapi_file_goes_under_specs(self):
        _, folder = self.collection()
        spec = os.path.join(folder, "openapi.yaml")
        open(spec, "w").write("openapi: 3.0.0\ninfo:\n  title: Pets\n")
        d = brunoc.data_dir(spec, "Pets")
        brunoc.seed(d, "openapi", "Pets", spec)
        text = open(os.path.join(d, "default-workspace", "workspace.yml")).read()
        self.assertIn(f"specs:\n  - name: \"Pets\"\n    path: {json.dumps(spec)}\n", text)
        self.assertIn("collections:\n\n", text)

    def test_the_sandbox_mode_is_the_everyday_brunos_for_this_path_else_safe(self):
        _, folder = self.collection()
        d = brunoc.data_dir(folder, "Shop API")
        brunoc.seed(d, "collection", "Shop API", folder)
        sec = json.load(open(os.path.join(d, "collection-security.json")))
        self.assertEqual(sec, {"collections": [{"path": folder, "securityConfig": {"jsSandboxMode": "safe"}}]})
        with open(os.path.join(self.support, "collection-security.json"), "w") as f:
            json.dump({"collections": [{"path": "/other", "securityConfig": {"jsSandboxMode": "safe"}},
                                       {"path": folder, "securityConfig": {"jsSandboxMode": "developer"}}]}, f)
        brunoc.remove_data(d)
        brunoc.seed(d, "collection", "Shop API", folder)
        sec = json.load(open(os.path.join(d, "collection-security.json")))
        self.assertEqual(sec["collections"][0]["securityConfig"], {"jsSandboxMode": "developer"})

    def test_preferences_only_skip_the_welcome_and_take_nothing_from_the_everyday_bruno(self):
        with open(os.path.join(self.support, "preferences.json"), "w") as f:
            json.dump({"preferences": {"proxy": {"config": {"auth": {"password": "secret"}}}}}, f)
        _, folder = self.collection()
        d = brunoc.data_dir(folder, "Shop API")
        brunoc.seed(d, "collection", "Shop API", folder)
        self.assertEqual(json.load(open(os.path.join(d, "preferences.json"))), {"preferences": {"onboarding": {"hasLaunchedBefore": True}}})

    def test_a_checkout_without_git_is_named_by_the_folder_above(self):
        _, folder = self.collection(rel="api/bruno", git=None)
        self.assertEqual(brunoc.checkout_name(folder), "api")


class Running(Env):
    def lock(self, d, target):
        os.makedirs(d, exist_ok=True)
        os.symlink(target, os.path.join(d, "SingletonLock"))

    def test_no_lock_or_a_dead_or_other_process_is_not_running(self):
        d = os.path.join(self.cache, "a-1")
        self.assertIsNone(brunoc.running_pid(d))
        self.lock(d, "host-999999")
        self.assertIsNone(brunoc.running_pid(d))
        os.remove(os.path.join(d, "SingletonLock"))
        self.lock(d, f"host-{os.getpid()}")  # alive, but not a Bruno of this folder
        self.assertIsNone(brunoc.running_pid(d))

    def test_a_live_process_started_with_this_folder_is_running(self):
        d = os.path.join(self.cache, "a-1")
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)", f"--user-data-dir={d}"])
        try:
            time.sleep(0.2)
            self.lock(d, f"some.host-{child.pid}")
            self.assertEqual(brunoc.running_pid(d), child.pid)
        finally:
            child.kill()
            child.wait()

    def test_cleanup_removes_a_folder_no_bruno_uses_and_keeps_one_in_use(self):
        d = os.path.join(self.cache, "a-1")
        self.lock(d, "host-999999")
        self.assertEqual(brunoc.cleanup(d), 0)
        self.assertFalse(os.path.exists(d))
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)", f"--user-data-dir={d}"])
        try:
            time.sleep(0.2)
            self.lock(d, f"host-{child.pid}")
            self.assertEqual(brunoc.cleanup(d), 0)
            self.assertTrue(os.path.isdir(d))
        finally:
            child.kill()
            child.wait()
        self.assertNotEqual(brunoc.cleanup(self.support), 0)
        self.assertTrue(os.path.isdir(self.support))


if __name__ == "__main__":
    unittest.main()
