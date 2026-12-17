"""Runs the website editor on this computer.

Run:  python3 tools/editor_server.py          then open http://localhost:8000/editor/

The editor reads content/site.json. Publishing here writes site.json and any
new photos to disk and rebuilds the pages (it does not commit or push; do that
with git as usual). On the live site (blainewoodphoto.com/editor/) the same
editor publishes straight to GitHub instead.
"""
import base64
import http.server
import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
# New photos may only be written into these folders, as .jpg files.
UPLOAD_PATH = re.compile(r"^(portfolio|commissions|prints)/[a-z0-9][a-z0-9-]*\.jpg$|^(hero|portrait)\.jpg$")


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def log_message(self, fmt, *args):  # only report problems and saves
        if "/api/" in self.path or not str(args[1] if len(args) > 1 else "").startswith(("2", "3")):
            super().log_message(fmt, *args)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/api/status":
            return self._json(200, {"mode": "local"})
        return super().do_GET()

    def do_POST(self):
        if self.path != "/api/save":
            return self._json(404, {"error": "not found"})
        try:
            data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            content = data["content"]
            for u in data.get("uploads", []):
                if not UPLOAD_PATH.match(u["path"]):
                    return self._json(400, {"error": "bad photo path: " + u["path"]})
            for u in data.get("uploads", []):
                with open(os.path.join(ROOT, "images", u["path"]), "wb") as fh:
                    fh.write(base64.b64decode(u["data"]))
            with open(os.path.join(ROOT, "content", "site.json"), "w", encoding="utf-8") as fh:
                json.dump(content, fh, indent=1, ensure_ascii=False)
                fh.write("\n")
            out = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "build_site.py")],
                                 capture_output=True, text=True)
            if out.returncode:
                return self._json(500, {"error": out.stderr[-2000:]})
            return self._json(200, {"ok": True, "log": out.stdout})
        except Exception as ex:  # report anything else back to the editor
            return self._json(500, {"error": repr(ex)})


if __name__ == "__main__":
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print("Editor: http://localhost:%d/editor/" % PORT)
    srv.serve_forever()
