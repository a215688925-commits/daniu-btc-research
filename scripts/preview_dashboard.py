#!/usr/bin/env python3
"""Serve the offline workbench on loopback; never import the application backend.

python scripts/preview_dashboard.py --port 8765
No API routes, credentials, directory listings, proxying, or external requests.
The UI starts disconnected; simulation is an explicit user action in the page.
"""
from __future__ import annotations

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
ALLOWED = {
    "/workbench/": "frontend/workbench/index.html",
    **{f"/workbench/{name}": f"frontend/workbench/{name}" for name in
       ("index.html", "style.css", "app.js", "planner.js", "drafts.js")},
    "/dashboard/static/evidence.js": "frontend/dashboard/static/evidence.js",
}
MIME = {".html": "text/html", ".js": "text/javascript", ".css": "text/css"}


class PreviewHandler(BaseHTTPRequestHandler):
    """Explicit static allowlist, including for requests with query parameters."""

    def do_GET(self) -> None:
        path = urlsplit(self.path).path
        if path == "/":
            self.send_response(302)
            self.send_header("Location", "/workbench/")
            self.end_headers()
            return
        if path == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
            return
        rel = ALLOWED.get(path)
        if rel is None:
            self.send_error(404, "Offline preview has no API or other routes")
            return
        target = ROOT / rel
        if target.is_symlink() or not target.resolve().is_relative_to(ROOT / "frontend") or not target.is_file():
            self.send_error(404)
            return
        body = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(target.suffix, "application/octet-stream") + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self) -> None:
        self.send_error(405, "Offline preview is static and has no write API")

    def log_message(self, format: str, *args: object) -> None:
        # Avoid echoing user-supplied URL/query content into shared logs.
        return


def make_server(port: int = 8765) -> ThreadingHTTPServer:
    """Return an unstarted loopback static server (port 0 is useful in tests)."""
    return ThreadingHTTPServer(("127.0.0.1", port), PreviewHandler)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    server = make_server(args.port)
    print(f"Offline candidate: http://127.0.0.1:{server.server_port}/workbench/", flush=True)
    print("No account connection, API, production service or automatic trading.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
