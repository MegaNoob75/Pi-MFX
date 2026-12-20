#!/usr/bin/env python3
"""Maintainer-run Linux tests: python3 -I -B extensions/tests/test_host.py."""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
specification = importlib.util.spec_from_file_location("extension_host", ROOT / "host.py")
host_module = importlib.util.module_from_spec(specification)
specification.loader.exec_module(host_module)


class ExtensionLifecycleTests(unittest.TestCase):
    def setUp(self):
        if not os.environ.get("PIGTS_NATIVE_LIBRARY"):
            self.skipTest("Set PIGTS_NATIVE_LIBRARY to the Pi-built detector library")
        self.temporary = tempfile.TemporaryDirectory(prefix="pigts-tests-")
        self.root = Path(self.temporary.name) / "extensions"
        self.host = host_module.Host(self.root)
        self.package = host_module.source_package(ROOT / "pigts", Path(os.environ["PIGTS_NATIVE_LIBRARY"]))
        self.base_version = self.package["manifest"]["version"]
        parts = self.base_version.split(".")
        self.next_version = ".".join(parts[:2] + [str(int(parts[2]) + 1)])

    def tearDown(self):
        self.host.stop_worker()
        self.temporary.cleanup()

    def install(self):
        return self.host.install(copy.deepcopy(self.package))

    def profile(self):
        return self.host.dispatch("service", {"command": "profile/create", "payload": {"name": "Test player"}})

    def test_install_disable_enable_and_preserve_data(self):
        status = self.install()
        self.assertTrue(status["running"])
        before = self.profile()
        self.host.dispatch("disable", {})
        self.assertFalse(self.host.status()["running"])
        self.assertFalse(self.host.status()["enabled"])
        self.host.dispatch("enable", {})
        after = self.host.worker_request("state")
        self.assertEqual(before["activeProfile"], after["activeProfile"])

    def test_stop_does_not_disable(self):
        self.install()
        status = self.host.dispatch("stop", {})
        self.assertTrue(status["enabled"])
        self.assertFalse(status["running"])
        self.assertTrue(self.host.dispatch("start", {})["running"])

    def test_uninstall_keep_and_reinstall(self):
        self.install()
        before = self.profile()
        status = self.host.dispatch("uninstall", {"confirm": "pigts"})
        self.assertFalse(status["installed"])
        self.assertTrue(status["dataRetained"])
        self.install()
        self.assertEqual(before["activeProfile"], self.host.worker_request("state")["activeProfile"])

    def test_uninstall_delete_data_is_scoped(self):
        self.install()
        self.profile()
        sentinel = self.root.parent / "banks" / "sentinel.json"
        sentinel.parent.mkdir()
        sentinel.write_text("preserve me", encoding="utf-8")
        self.host.dispatch("uninstall", {"confirm": "pigts", "deleteData": True})
        self.assertFalse(self.host.data.exists())
        self.assertEqual(sentinel.read_text(encoding="utf-8"), "preserve me")

    def test_uninstall_requires_confirmation(self):
        self.install()
        with self.assertRaises(ValueError):
            self.host.dispatch("uninstall", {})
        self.assertTrue(self.host.status()["running"])

    def test_update_and_rollback(self):
        self.install()
        before = self.profile()
        updated = copy.deepcopy(self.package)
        updated["manifest"]["version"] = self.next_version
        self.host.install(updated)
        self.assertTrue(self.host.status()["canRollback"])
        self.assertEqual(self.host.dispatch("rollback", {})["manifest"]["version"], self.base_version)
        self.assertEqual(before["activeProfile"], self.host.worker_request("state")["activeProfile"])

    def test_failed_activation_restores_program_and_data(self):
        self.install()
        before = self.profile()
        updated = copy.deepcopy(self.package)
        updated["manifest"]["version"] = self.next_version
        service = next(item for item in updated["files"] if item["path"] == "service.py")
        service["content"] = "raise SystemExit('intentional activation failure')\n"
        service["sha256"] = hashlib.sha256(service["content"].encode()).hexdigest()
        with self.assertRaises(ValueError):
            self.host.install(updated)
        self.assertEqual(self.host.status()["manifest"]["version"], self.base_version)
        self.assertTrue(self.host.status()["running"])
        self.assertEqual(before["activeProfile"], self.host.worker_request("state")["activeProfile"])

    def test_view_sleep_stops_worker_and_preserves_player_data(self):
        self.install()
        created=self.host.worker_request("profile/create",{"name":"Sleep test"})
        player=created["activeProfile"]
        self.assertFalse(self.host.dispatch("view",{"active":False})["running"])
        self.assertTrue(self.host.status()["enabled"])
        self.assertTrue(self.host.dispatch("view",{"active":True})["running"])
        self.assertEqual(self.host.worker_request("state")["activeProfile"],player)

    def test_view_cannot_enable_a_disabled_extension(self):
        self.install();self.host.dispatch("disable",{})
        result=self.host.dispatch("view",{"active":True})
        self.assertFalse(result["running"]);self.assertFalse(result["enabled"])

    def test_worker_crash_is_detected_and_restartable(self):
        self.install()
        self.host.worker.kill()
        self.host.worker.wait(timeout=2)
        self.assertFalse(self.host.status()["running"])
        self.assertTrue(self.host.dispatch("start", {})["running"])

    def test_invalid_paths_and_integrity_rejected(self):
        for path in ("../settings.json", "/tmp/outside", "web/../../banks", "web\\escape", "web/./app.js"):
            with self.subTest(path=path):
                with self.assertRaises(ValueError):
                    host_module.relative_path(path)
        self.package["files"][0]["content"] += "tamper"
        with self.assertRaises(ValueError):
            self.install()
        self.assertFalse(self.host.status()["installed"])

    def test_web_assets_cannot_read_service_or_data(self):
        self.install()
        self.assertIn("Pi-GTS", self.host.dispatch("asset", {"path": "web/index.html"})["body"])
        for path in ("service.py", "web/../../data/pigts/profiles.json"):
            with self.assertRaises(ValueError):
                self.host.dispatch("asset", {"path": path})

    def test_restart_preserves_committed_registry(self):
        self.install()
        self.host.stop_worker()
        self.host = host_module.Host(self.root)
        self.assertTrue(self.host.status()["installed"])
        self.assertTrue(self.host.status()["enabled"])

    def test_interrupted_activation_recovers_data(self):
        self.install()
        before = self.profile()
        self.host.stop_worker()
        import shutil
        backup = self.root / "pigts" / "activation-backup"
        shutil.copytree(self.host.data, backup)
        host_module.atomic_json(self.root / "activation.json", {
            "target": "0.1.1-000000000000", "previousState": self.host.state, "hadData": True})
        (self.host.data / "profiles.json").write_text("broken", encoding="utf-8")
        self.host = host_module.Host(self.root)
        self.host.start_worker()
        self.assertEqual(before["activeProfile"], self.host.worker_request("state")["activeProfile"])

    def test_pack_import_validates_before_saving(self):
        self.install()
        pack = {"schema": 1, "id": "test-pack", "name": "Test", "exercises": [
            {"id": "one-note", "title": "One note", "skill": "pitch", "difficulty": "beginner",
             "instructions": "Play E2", "events": [{"beat": 0, "duration": 1, "notes": [40]}],
             "scoring": {"mode": "pitch"}, "games": []}]}
        self.host.worker_request("pack/install", {"pack": pack})
        pack["exercises"][0]["events"][0]["notes"] = [200]
        with self.assertRaises(ValueError):
            self.host.worker_request("pack/install", {"pack": pack})
        saved = json.loads((self.host.data / "packs" / "test-pack.json").read_text(encoding="utf-8"))
        self.assertEqual(saved["exercises"][0]["events"][0]["notes"], [40])


if __name__ == "__main__":
    unittest.main()
