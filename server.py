#!/usr/bin/env python3
"""Local server for Sonic Bench.

Serves the page and saves donated recordings to Donations/to-review/ for the team
to vet. Recordings the team moves into Donations/approved/ are mixed into future blends. Uses only the standard library,
so it runs offline on a Mac or a Raspberry Pi.

    python3 server.py            # then open http://localhost:8000
    PORT=8080 python3 server.py  # use another port
"""
import json
import os
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parent
DONATIONS_DIR = ROOT / "Donations"
REVIEW_DIR = DONATIONS_DIR / "to-review"   # new donations land here
APPROVED_DIR = DONATIONS_DIR / "approved"  # the team moves vetted ones here; mixed into future blends
AUDIO_EXTENSIONS = {".wav", ".m4a", ".mp3", ".aif", ".aiff", ".ogg", ".flac"}
MAX_UPLOAD_BYTES = 20 * 1024 * 1024
PORT = int(os.environ.get("PORT", "8000"))


def write_atomically(path, data):
    """Write to a temp file and rename, so a power cut never leaves half a file."""
    tmp = path.with_name(path.name + ".tmp")
    with open(tmp, "wb") as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def save_donation(wav, library_sound):
    REVIEW_DIR.mkdir(parents=True, exist_ok=True)
    now = datetime.now()
    # Named only by date and time; which library sound it was paired with goes in the .json.
    base = f"{now:%Y-%m-%d_%H-%M-%S}"
    path = REVIEW_DIR / f"{base}.wav"
    n = 2
    while path.exists():
        path = REVIEW_DIR / f"{base}_{n}.wav"
        n += 1
    write_atomically(path, wav)
    meta = {
        "donated_at": now.isoformat(timespec="seconds"),
        "paired_with_library_sound": library_sound,
        "bytes": len(wav),
    }
    write_atomically(path.with_suffix(".json"), (json.dumps(meta, indent=2) + "\n").encode())
    return path


def list_donated_sounds():
    if not APPROVED_DIR.is_dir():
        return []
    return sorted(
        p.name for p in APPROVED_DIR.iterdir()
        if p.is_file() and p.suffix.lower() in AUDIO_EXTENSIONS and not p.name.startswith(".")
    )


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self):
        # Always serve fresh files, so edits show up on reload.
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        # Only approved donations are served (the blend plays them); nothing
        # waiting for review ever leaves the server.
        target = Path(self.translate_path(self.path)).resolve()
        if target.is_relative_to(DONATIONS_DIR) and not (
            target.is_relative_to(APPROVED_DIR) and target != APPROVED_DIR
        ):
            self.send_error(404)
            return
        if self.path == "/donated-sounds.json":
            self.send_json(200, list_donated_sounds())
            return
        super().do_GET()

    def send_json(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path != "/donate":
            self.send_error(404)
            return
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 < length <= MAX_UPLOAD_BYTES:
            self.send_error(413 if length else 411)
            return
        wav = self.rfile.read(length)
        if wav[:4] != b"RIFF" or wav[8:12] != b"WAVE":
            self.send_error(400, "Expected a WAV file")
            return
        library_sound = unquote(self.headers.get("X-Library-Sound", ""))
        path = save_donation(wav, library_sound)
        print(f"Saved donation: {path.relative_to(ROOT)}")
        self.send_json(201, {"saved": path.name})


if __name__ == "__main__":
    # localhost only: the browser allows the microphone there, and nothing else can reach it.
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"Sonic Bench running at http://localhost:{PORT}  (Ctrl+C to stop)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
