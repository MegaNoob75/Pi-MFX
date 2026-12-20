#!/usr/bin/env python3
"""Pi-MFX application extension host, protocol 1. Python standard library only.

Runs as the Pi-MFX account, without sudo, package managers, shell commands, or
audio-device access. stdin/stdout are bounded JSON lines owned by the adapter.
"""
import argparse
import base64
import hashlib
import json
import os
import platform
from pathlib import Path, PurePosixPath
import re
import selectors
import shutil
import signal
import subprocess
import sys
import tempfile
import time

LIMIT = 12 * 1024 * 1024
PACKAGE_LIMIT = 8 * 1024 * 1024
MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json", ".txt": "text/plain; charset=utf-8"}


def atomic_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".pending")
    with temporary.open("w", encoding="utf-8") as stream:
        json.dump(value, stream, separators=(",", ":"), allow_nan=False)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)
    if os.name == "posix":
        descriptor = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)


def durable_text(path, content):
    with path.open("w", encoding="utf-8") as stream:
        stream.write(content)
        stream.flush()
        os.fsync(stream.fileno())


def file_bytes(item):
    if item.get("encoding", "utf8") == "base64":
        if item["path"] != "native/libpigts_detector.so":
            raise ValueError("only the native detector may contain binary data")
        value = base64.b64decode(item["content"], validate=True)
        if not value.startswith(b"\x7fELF"):
            raise ValueError("native detector must be a Linux ELF library")
        return value
    if item.get("encoding", "utf8") != "utf8":
        raise ValueError("unsupported package file encoding")
    return item["content"].encode("utf-8")


def relative_path(value):
    if not isinstance(value, str) or not value or "\\" in value or ":" in value or "\x00" in value:
        raise ValueError("invalid package path")
    path = PurePosixPath(value)
    if path.is_absolute() or any(part in (".", "..", "") for part in value.split("/")):
        raise ValueError("package paths must stay inside the extension")
    return path


def validate_package(package):
    if not isinstance(package, dict) or package.get("format") != "pimfx-extension-v1":
        raise ValueError("select a Pi-MFX extension package")
    manifest = package.get("manifest", {})
    if manifest.get("id") != "pigts" or manifest.get("hostApi") not in (1, 2) or manifest.get("dataSchema") != 1:
        raise ValueError("this host supports Pi-GTS, host API 1–2, data schema 1")
    if manifest.get("architecture", platform.machine()) != platform.machine():
        raise ValueError("extension package architecture does not match this Pi")
    if manifest.get("service") != "service.py" or manifest.get("entry") != "web/index.html":
        raise ValueError("unsupported service or interface entry")
    if not re.fullmatch(r"\d{1,3}\.\d{1,3}\.\d{1,3}", str(manifest.get("version", ""))):
        raise ValueError("extension version must be major.minor.patch")
    files = package.get("files")
    if not isinstance(files, list) or not 1 <= len(files) <= 128:
        raise ValueError("package must contain 1–128 files")
    names, total = set(), 0
    for item in files:
        name = str(relative_path(item["path"]))
        if name in names or not isinstance(item.get("content"), str):
            raise ValueError("duplicate file or invalid text content")
        if not re.fullmatch(r"[a-z_]+\.py", name) and name != "native/libpigts_detector.so" and not name.startswith(("web/", "content/")):
            raise ValueError("package files must be the service, web assets, or content")
        names.add(name)
        encoded = file_bytes(item)
        total += len(encoded)
        if len(encoded) > 2 * 1024 * 1024 or total > PACKAGE_LIMIT:
            raise ValueError("extension package exceeds its size limit")
        if hashlib.sha256(encoded).hexdigest() != item.get("sha256"):
            raise ValueError("package integrity check failed: " + name)
    if not {"service.py", "web/index.html", "web/app.js", "web/style.css"}.issubset(names):
        raise ValueError("package is missing its service or interface")
    if manifest.get("hostApi") == 2 and not {"detector.py", "checks.py", "native/libpigts_detector.so"}.issubset(names):
        raise ValueError("Phase 2 package is missing detector components")
    if "guided-setup-v1" in manifest.get("capabilities", []) and not {"setup.py", "web/setup.js"}.issubset(names):
        raise ValueError("extension package is missing guided setup components")
    if "fretboard-practice-v1" in manifest.get("capabilities", []) and not {"music.py", "practice.py", "web/lab.js", "web/lab.css"}.issubset(names):
        raise ValueError("extension package is missing Fretboard Lab/practice components")
    if "arcade-v1" in manifest.get("capabilities", []) and not {"arcade.py", "web/arcade.js", "web/arcade.css"}.issubset(names):
        raise ValueError("extension package is missing arcade components")
    if "page-navigation-v1" in manifest.get("capabilities", []) and not {"web/pages.js", "web/pages.css"}.issubset(names):
        raise ValueError("extension package is missing page navigation components")
    if "harmony-training-v1" in manifest.get("capabilities", []) and not {"harmony.py", "web/harmony.js", "web/harmony.css", "web/pages.js", "web/pages.css"}.issubset(names):
        raise ValueError("extension package is missing harmony/technique components")
    if "rhythm-training-v1" in manifest.get("capabilities", []) and not {"rhythm.py", "web/rhythm.js", "web/rhythm.css"}.issubset(names):
        raise ValueError("extension package is missing rhythm components")
    if "repertoire-v1" in manifest.get("capabilities",[]) and not {"score_import.py","repertoire.py","web/repertoire.js","web/repertoire.css","web/import-worker.js","web/alphaTab.min.js","web/alphaTab.LICENSE.txt","web/alphaTab.NOTICE.txt","web/Pi-GTS.LICENSE.txt"}.issubset(names):
        raise ValueError("extension package is missing repertoire or parser/license components")
    if "guitar-preview-voices-v1" in manifest.get("capabilities",[]) and "web/guitar-voice.js" not in names:
        raise ValueError("guitar preview package is incomplete")
    if "interactive-studies-v1" in manifest.get("capabilities",[]) and not {"studies.py","web/studies.js","web/training-layout.js"}.issubset(names):
        raise ValueError("interactive lesson package is incomplete")
    if "live-playing-v1" in manifest.get("capabilities",[]) and "web/live-reading.js" not in names:
        raise ValueError("Incomplete live playing display package")
    if "string-lanes-v1" in manifest.get("capabilities",[]) and "web/highway.js" not in names:
        raise ValueError("Incomplete string lanes package")
    if "guitar-setups-v1" in manifest.get("capabilities",[]) and not {"guitars.py","web/guitars.js"}.issubset(names):
        raise ValueError("Incomplete guitar setup package")
    if "instrument-calibration-v1" in manifest.get("capabilities",[]) and not {"instrument.py","web/instrument.js"}.issubset(names):
        raise ValueError("Incomplete guitar calibration package")
    if "chord-identity-v1" in manifest.get("capabilities",[]) and not {"chords.py","detector.py"}.issubset(names):
        raise ValueError("chord identification package is incomplete; update the whole extension")
    if "learning-tools-v1" in manifest.get("capabilities",[]) and not {"learning.py","web/learning.js"}.issubset(names):
        raise ValueError("learning tools package is incomplete")
    if "listening-coach-v1" in manifest.get("capabilities",[]) and not {"listening.py","coach.py","backup.py","web/listening.js","web/listening.css","web/coaching.js"}.issubset(names):
        raise ValueError("extension package is missing listening/coach/backup components")
    return manifest


def source_package(source, native=None):
    """Only explicit extension-owned source trees; no dependency/build scans."""
    manifest = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
    files = []
    paths = sorted(source.glob("*.py"))
    for directory in ("web", "content"):
        paths += sorted(path for path in (source / directory).rglob("*") if path.is_file()
                        and path.suffix in (".html", ".css", ".js", ".json", ".svg", ".txt"))
    for path in paths:
        if path.is_symlink():
            raise ValueError("source packages cannot contain symlinks")
        content = path.read_text(encoding="utf-8")
        files.append({"path": path.relative_to(source).as_posix(), "content": content,
                      "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest()})
    if "repertoire-v1" in manifest.get("capabilities",[]):
        for name in ("alphaTab.min.js","alphaTab.LICENSE.txt","alphaTab.NOTICE.txt"):
            path=source/"third_party"/"alphatab"/name
            if path.is_symlink():raise ValueError("parser dependencies cannot be symlinks")
            raw=path.read_bytes()
            if name=="alphaTab.min.js" and hashlib.sha256(raw).hexdigest()!="2d0335501b875453d52359de23cd9cebfcf71aed3d5739f1cf95117acfd52bec":raise ValueError("alphaTab 1.8.4 integrity mismatch")
            content=raw.decode("utf-8")
            files.append({"path":"web/"+name,"content":content,"sha256":hashlib.sha256(content.encode("utf-8")).hexdigest()})
    if manifest.get("hostApi") == 2:
        library = native or source / "native" / "libpigts_detector.so"
        if not library.is_file():
            raise ValueError("build the Pi-GTS native detector on the Pi and pass --native when packaging")
        content = library.read_bytes()
        files.append({"path": "native/libpigts_detector.so", "encoding": "base64",
                      "content": base64.b64encode(content).decode("ascii"), "sha256": hashlib.sha256(content).hexdigest()})
        manifest["architecture"] = platform.machine()
    result = {"format": "pimfx-extension-v1", "manifest": manifest, "files": files}
    validate_package(result)
    return result


class Host:
    def __init__(self, root):
        self.root = root.resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.versions = self.root / "pigts" / "versions"
        self.data = self.root / "data" / "pigts"
        self.registry = self.root / "registry.json"
        self.worker = None
        self.runtime = None
        self.reply_buffer = b""
        self.error = ""
        self.state = {"schema": 1, "enabled": False, "active": "", "previous": ""}
        if self.registry.exists():
            saved = json.loads(self.registry.read_text(encoding="utf-8"))
            if saved.get("schema") != 1:
                raise ValueError("unsupported extension registry schema")
            self.state.update(saved)
        journal = self.root / "activation.json"
        backup = self.root / "pigts" / "activation-backup"
        if journal.exists():
            transaction = json.loads(journal.read_text(encoding="utf-8"))
            if self.state["active"] != transaction["target"]:
                self.remove_owned(self.data)
                if transaction["hadData"]:
                    shutil.copytree(backup, self.data)
                self.state = transaction["previousState"]
                atomic_json(self.registry, self.state)
            journal.unlink()
        self.remove_owned(backup)
        # Cleanup only a transaction directory owned by this host. The registry
        # remains the committed source of truth after interrupted installs.
        staging = self.root / "pigts" / "staging"
        if staging.exists():
            self.remove_owned(staging)

    def remove_owned(self, path):
        resolved = path.resolve()
        if self.root not in resolved.parents or path.is_symlink():
            raise ValueError("refusing to remove a path outside extension storage")
        if path.exists():
            shutil.rmtree(path)

    def version_path(self, release=None):
        release = self.state["active"] if release is None else release
        if not re.fullmatch(r"\d{1,3}\.\d{1,3}\.\d{1,3}-[a-f0-9]{12}", release):
            raise ValueError("invalid installed release")
        path = self.versions / release
        if self.root not in path.resolve().parents or path.is_symlink():
            raise ValueError("installed release escapes extension storage")
        return path

    def alive(self):
        if self.worker is not None and self.worker.poll() is not None:
            self.error = "Pi-GTS stopped unexpectedly. Start it again; Pi-MFX audio continues."
            self.stop_worker()
        return self.worker is not None

    def stop_worker(self):
        worker, self.worker = self.worker, None
        if worker is not None:
            if worker.poll() is None:
                worker.terminate()
                try:
                    worker.wait(timeout=3.0)
                except subprocess.TimeoutExpired:
                    worker.kill()
                    worker.wait(timeout=0.3)
            worker.stdin.close()
            worker.stdout.close()
        if self.runtime is not None:
            # tempfile created this directory; never accept its path from clients.
            shutil.rmtree(self.runtime, ignore_errors=True)
            self.runtime = None
        self.reply_buffer = b""

    def worker_request(self, command, payload=None):
        if not self.alive():
            raise ValueError("Pi-GTS is stopped; start it from Extensions")
        line = json.dumps({"command": command, "payload": payload or {}}, allow_nan=False).encode() + b"\n"
        if len(line) > 1024 * 1024:
            raise ValueError("service request is too large")
        deadline, offset = time.monotonic() + (8.0 if command=="hello" else 15.0 if command.startswith("backup/") else 20.0 if command.startswith("repertoire/") else 2.0), 0
        with selectors.DefaultSelector() as poll:
            poll.register(self.worker.stdin, selectors.EVENT_WRITE)
            while time.monotonic() < deadline:
                if not poll.select(max(0, deadline - time.monotonic())):
                    break
                if offset < len(line):
                    try:
                        offset += os.write(self.worker.stdin.fileno(), line[offset:])
                    except BlockingIOError:
                        continue
                    if offset == len(line):
                        poll.unregister(self.worker.stdin)
                        poll.register(self.worker.stdout, selectors.EVENT_READ)
                else:
                    chunk = os.read(self.worker.stdout.fileno(), 65536)
                    if not chunk:
                        break
                    self.reply_buffer += chunk
                    if len(self.reply_buffer) > 2 * 1024 * 1024:
                        break
                    if b"\n" in self.reply_buffer:
                        response, self.reply_buffer = self.reply_buffer.split(b"\n", 1)
                        reply = json.loads(response)
                        if not reply.get("ok"):
                            raise ValueError(reply.get("error", "service request failed"))
                        return reply["result"]
        self.stop_worker()
        self.error = "Pi-GTS did not respond within the command deadline and was stopped"
        raise ValueError(self.error)

    def start_worker(self, path=None):
        if self.alive():
            return
        if path is None:
            if not self.state["enabled"]:
                raise ValueError("enable Pi-GTS first")
            path = self.version_path()
        self.data.mkdir(parents=True, exist_ok=True)
        self.runtime = Path(tempfile.mkdtemp(prefix="pimfx-gts-"))
        try:
            self.worker = subprocess.Popen(
                [sys.executable, "-I", "-B", str(path / "service.py"), "--data", str(self.data),
                 "--runtime", str(self.runtime)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=sys.stderr, close_fds=True, env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"})
            os.set_blocking(self.worker.stdin.fileno(), False)
            os.set_blocking(self.worker.stdout.fileno(), False)
            hello = self.worker_request("hello")
            manifest = json.loads((path / "manifest.json").read_text(encoding="utf-8"))
            if hello.get("id") != "pigts" or hello.get("hostApi") != manifest["hostApi"] or hello.get("dataSchema") != 1:
                raise ValueError("extension handshake is incompatible")
            self.error = ""
        except BaseException:
            self.stop_worker()
            raise

    def status(self):
        running = self.alive()
        manifest = {}
        if self.state["active"]:
            manifest = json.loads((self.version_path() / "manifest.json").read_text(encoding="utf-8"))
        return {"id": "pigts", "name": "Pi-GTS", "installed": bool(manifest),
                "enabled": self.state["enabled"], "running": running, "manifest": manifest,
                "canRollback": bool(self.state["previous"]), "error": self.error,
                "hostApi": 2, "dataRetained": self.data.exists()}

    def install(self, package):
        manifest = validate_package(package)
        digest = hashlib.sha256(json.dumps(package, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:12]
        release = manifest["version"] + "-" + digest
        if release == self.state["active"]:
            return self.status()
        staging = self.root / "pigts" / "staging"
        self.remove_owned(staging)
        staging.mkdir(parents=True)
        for item in package["files"]:
            target = staging / str(relative_path(item["path"]))
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("wb") as stream:
                stream.write(file_bytes(item)); stream.flush(); os.fsync(stream.fileno())
        atomic_json(staging / "manifest.json", manifest)
        self.versions.mkdir(parents=True, exist_ok=True)
        destination = self.version_path(release)
        created = not destination.exists()
        if not created:
            # Installed releases are immutable, including the rollback target.
            for item in package["files"]:
                existing = destination / item["path"]
                if existing.is_symlink() or existing.read_bytes() != file_bytes(item):
                    raise ValueError("installed release has changed; refusing to overwrite it")
            self.remove_owned(staging)
        else:
            os.replace(staging, destination)
        previous = dict(self.state)
        was_running = self.alive()
        self.stop_worker()
        # Schema 1 packages cannot migrate data. Preserve a recovery copy before
        # running a candidate so failed activation cannot change saved progress.
        backup = self.root / "pigts" / "activation-backup"
        self.remove_owned(backup)
        had_data = self.data.exists()
        if had_data:
            shutil.copytree(self.data, backup, symlinks=False)
        journal = self.root / "activation.json"
        atomic_json(journal, {"target": release, "previousState": previous, "hadData": had_data})
        finished = False
        try:
            self.start_worker(destination)
            self.state.update(active=release, previous=previous["active"], enabled=True)
            atomic_json(self.registry, self.state)
            finished = True
        except BaseException:
            self.stop_worker()
            self.remove_owned(self.data)
            if had_data:
                shutil.copytree(backup, self.data)
            self.state = previous
            atomic_json(self.registry, self.state)
            if created:
                self.remove_owned(destination)
            finished = True
            if was_running:
                self.start_worker()
            raise
        finally:
            # A killed process leaves the journal + backup for startup recovery.
            if finished:
                if journal.exists():
                    journal.unlink()
                self.remove_owned(backup)
        # Retain just the active and previous versions after committing activation.
        for path in self.versions.iterdir():
            if path.name not in (self.state["active"], self.state["previous"]):
                self.remove_owned(path)
        return self.status()

    def dispatch(self, action, payload):
        if action == "status":
            return self.status()
        if action == "view":
            if payload.get("active") and self.state["enabled"] and self.state["active"]:
                self.start_worker()
            else:self.stop_worker()
            return self.status()
        if action == "install-bundled":
            bundled = Path(__file__).with_name("pigts.pimfx-extension")
            package = json.loads(bundled.read_text(encoding="utf-8")) if bundled.exists() else source_package(Path(__file__).with_name("pigts"))
            return self.install(package)
        if action == "install":
            return self.install(payload.get("package"))
        if action in ("enable", "disable", "start", "stop", "rollback", "uninstall"):
            previous = dict(self.state)
            if action in ("enable", "start"):
                self.state["enabled"] = True
                try:
                    self.start_worker()
                except BaseException:
                    self.state = previous
                    raise
            elif action in ("disable", "stop"):
                self.stop_worker()
                if action == "disable":
                    self.state["enabled"] = False
            elif action == "rollback":
                if not self.state["previous"]:
                    raise ValueError("no previous release is available")
                self.stop_worker()
                self.state.update(active=previous["previous"], previous=previous["active"])
                try:
                    if self.state["enabled"]:
                        self.start_worker()
                except BaseException:
                    self.state = previous
                    if self.state["enabled"]:
                        self.start_worker()
                    raise
            else:
                if payload.get("confirm") != "pigts":
                    raise ValueError("confirm the Pi-GTS uninstall")
                self.stop_worker()
                self.state.update(active="", previous="", enabled=False)
                # Commit removal before deleting programs; interrupted cleanup
                # cannot leave an active registry pointing to deleted files.
                atomic_json(self.registry, self.state)
                self.remove_owned(self.root / "pigts")
                if payload.get("deleteData") is True:
                    self.remove_owned(self.data)
            try:
                atomic_json(self.registry, self.state)
            except BaseException:
                self.stop_worker()
                self.state = previous
                raise
            return self.status()
        if action == "asset":
            if not self.state["enabled"]:
                raise ValueError("Pi-GTS is disabled")
            relative = relative_path(payload.get("path", "web/index.html"))
            if relative.parts[0] != "web":
                raise ValueError("only extension web assets are public")
            root = self.version_path()
            path = root / str(relative)
            if root.resolve() not in path.resolve().parents or path.suffix not in MIME:
                raise ValueError("invalid web asset")
            if path.stat().st_size > 2 * 1024 * 1024:
                raise ValueError("web asset is too large")
            return {"body": path.read_text(encoding="utf-8"), "contentType": MIME[path.suffix]}
        if action == "service":
            command = payload.get("command")
            if command not in ("state", "studies/catalog", "studies/settings", "studies/preview", "studies/start", "studies/answer", "studies/listen", "studies/progress", "learning/catalog", "learning/guidance", "learning/checkpoint", "learning/guided", "learning/favorite", "learning/remove", "learning/reviewed", "learning/apply", "learning/drill", "appearance/settings", "profile/create", "profile/select", "profile/update", "simulate", "pack/install",
                               "detection/config", "calibration/start", "calibration/cancel", "check/start", "check/stop",
                               "guitar/create", "guitar/select", "guitar/rename", "instrument/enable", "instrument/start", "instrument/capture", "instrument/pause", "instrument/save", "instrument/cancel", "setup/start", "setup/action", "setup/cancel", "setup/finish", "setup/dismiss",
                               "lab/catalog", "lab/settings", "lab/preview", "practice/start", "practice/stop", "practice/hint", "practice/progress",
                               "arcade/catalog", "arcade/settings", "arcade/preview", "arcade/start", "arcade/hint", "arcade/progress",
                               "harmony/catalog", "harmony/settings", "harmony/preview", "harmony/start", "harmony/progress", "harmony/review",
                               "rhythm/catalog", "rhythm/settings", "rhythm/preview", "rhythm/start", "rhythm/arm", "rhythm/progress", "repertoire/catalog", "repertoire/get", "repertoire/settings", "repertoire/preview", "repertoire/start", "repertoire/fingering", "repertoire/progress", "repertoire/delete", "repertoire/import/begin", "repertoire/import/chunk", "repertoire/import/finish", "repertoire/import/cancel", "listening/catalog", "listening/settings", "listening/preview", "listening/start", "listening/answer", "listening/replay", "listening/progress", "coach/plan", "coach/settings", "coach/apply", "coach/review-due", "coach/review", "coach/results", "backup/export", "backup/read", "backup/begin", "backup/chunk", "backup/restore", "backup/cancel"):
                raise ValueError("unsupported Pi-GTS service command")
            return self.worker_request(command, payload.get("payload", {}))
        raise ValueError("unknown extension action")


def run(root):
    if hasattr(os, "setpriority"):
        # Inherit neither the engine's elevated nice priority nor its urgency.
        os.setpriority(os.PRIO_PROCESS, 0, max(5, os.getpriority(os.PRIO_PROCESS, 0)))
    host = Host(root)
    def terminate(_signum, _frame):
        raise SystemExit(0)
    signal.signal(signal.SIGTERM, terminate)
    signal.signal(signal.SIGINT, terminate)
    try:
        while True:
            raw = sys.stdin.buffer.readline(LIMIT + 1)
            if not raw:
                break
            if len(raw) > LIMIT or not raw.endswith(b"\n"):
                break
            try:
                request = json.loads(raw)
                result = host.dispatch(request["action"], request.get("payload", {}))
                reply = {"ok": True, "result": result}
            except Exception as exception:
                reply = {"ok": False, "error": str(exception), "result": {}}
            reply["audioSocket"] = str(host.runtime / "audio.sock") if host.alive() else ""
            reply["audioProtocol"] = host.status()["manifest"].get("audioProtocol", 1) if host.alive() else 1
            print(json.dumps(reply, separators=(",", ":"), allow_nan=False), flush=True)
    finally:
        host.stop_worker()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True, type=Path)
    run(parser.parse_args().root)
