#!/usr/bin/env python3
"""Standalone Pi-GTS UI simulator. No Pi-MFX/audio device/dependencies needed."""
import argparse
import importlib.util
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import tempfile
import threading
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).parent.resolve()
specification = importlib.util.spec_from_file_location("pigts_service", ROOT / "pigts" / "service.py")
module = importlib.util.module_from_spec(specification)
specification.loader.exec_module(module)


def run(data, port):
    with tempfile.TemporaryDirectory(prefix="pigts-preview-") as runtime:
        service = module.Service(data, Path(runtime), simulated=True)
        lock = threading.Lock()
        stopped = threading.Event()
        def tick():
            while not stopped.wait(0.002):
                with lock:
                    service.housekeeping()
        ticker = threading.Thread(target=tick, daemon=True)
        ticker.start()
        class Handler(BaseHTTPRequestHandler):
            def reply(self, body, content_type="application/json", status=200):
                encoded = body.encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(encoded)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(encoded)

            def do_GET(self):
                parsed = urlparse(self.path)
                path = "web/index.html" if parsed.path == "/" else parse_qs(parsed.query).get("path", [""])[0]
                if path not in ("web/index.html", "web/style.css", "web/app.js", "web/guitar-voice.js", "web/setup.js", "web/lab.js", "web/lab.css", "web/arcade.js", "web/arcade.css", "web/pages.js", "web/pages.css", "web/harmony.js", "web/harmony.css", "web/rhythm.js", "web/rhythm.css", "web/repertoire.js", "web/repertoire.css", "web/import-worker.js", "web/alphaTab.min.js", "web/alphaTab.LICENSE.txt", "web/alphaTab.NOTICE.txt", "web/listening.js", "web/listening.css", "web/coaching.js", "web/learning.js", "web/studies.js", "web/training-layout.js", "web/Pi-GTS.LICENSE.txt"):
                    self.reply("Not found", "text/plain", 404)
                    return
                mime = {".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".txt": "text/plain"}
                asset = ROOT / "pigts" / path
                if Path(path).name in ("alphaTab.min.js","alphaTab.LICENSE.txt","alphaTab.NOTICE.txt"):
                    asset=ROOT/"pigts"/"third_party"/"alphatab"/Path(path).name
                self.reply(asset.read_text(encoding="utf-8"), mime[asset.suffix] + "; charset=utf-8")

            def do_POST(self):
                # Loopback development only; never accepts an arbitrary web origin.
                if self.path != "/service" or self.headers.get("Origin", "http://127.0.0.1:" + str(port)) != "http://127.0.0.1:" + str(port):
                    self.reply("{}", status=403)
                    return
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                    if not 0 < length <= 1024 * 1024:
                        raise ValueError("invalid request length")
                    request = json.loads(self.rfile.read(length))
                    with lock:
                        result = service.command(request["command"], request.get("payload", {}))
                    self.reply(json.dumps(result, allow_nan=False))
                except Exception as exception:
                    self.reply(json.dumps({"error": str(exception)}), status=400)

        server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
        print(f"Pi-GTS simulator: http://127.0.0.1:{port} · Ctrl+C to stop", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            stopped.set()
            ticker.join(timeout=2)
            service.detector.close()
            server.server_close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8091)
    parser.add_argument("--data", type=Path, default=Path(tempfile.gettempdir()) / "pigts-preview-data")
    arguments = parser.parse_args()
    run(arguments.data, arguments.port)
