"""
Minimal HTTP server that lets the frontend trigger a snapshot regeneration.

    GET  /trigger   →  runs generate_command_center, returns JSON status
    GET  /health    →  liveness check

Run alongside watch_snapshot.py (or instead of it):
    python3 processor/trigger_server.py
"""
from __future__ import annotations

import json
import sys
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

# Make sure generate_command_center is importable from the same directory
sys.path.insert(0, str(Path(__file__).resolve().parent))
from generate_command_center import generate_command_center, write_snapshot

BASE_DIR = Path(__file__).resolve().parents[1]
DATA_DIR = BASE_DIR / "data"
OUTPUT_PATH = BASE_DIR / "output" / "command_center.json"
FRONTEND_OUTPUT = BASE_DIR / "frontend" / "public" / "command_center.json"

PORT = 5174  # one above Vite default (5173) so they never clash


def run_generate() -> dict:
    start = time.monotonic()
    result = generate_command_center(DATA_DIR, OUTPUT_PATH)
    write_snapshot(FRONTEND_OUTPUT, result)
    elapsed = round(time.monotonic() - start, 3)
    print(f"[trigger] Regenerated {len(result['emails'])} emails in {elapsed}s")
    return {"ok": True, "emails": len(result["emails"]), "elapsed_s": elapsed}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):  # silence default access log
        pass

    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        if self.path in ("/trigger", "/trigger/"):
            try:
                info = run_generate()
                self._send_json(200, info)
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
        elif self.path in ("/health", "/health/"):
            self._send_json(200, {"ok": True})
        else:
            self._send_json(404, {"ok": False, "error": "Not found"})


if __name__ == "__main__":
    server = HTTPServer(("127.0.0.1", PORT), Handler)
    print(f"Trigger server listening on http://127.0.0.1:{PORT}")
    print(f"  GET /trigger  →  regenerate snapshot")
    print(f"  GET /health   →  liveness check")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
