"""Flask backend for the single-switch communication board.

Pages:
  /use   scanning page (switch user)
  /edit  caregiver editor

API:
  GET  /api/board          current published board -> {version, rows, published_at}
  POST /api/board          publish a new board     <- {rows: [[{label, audio}]]}
  GET  /api/audios         audio library for reuse -> {audios: [...]}
  POST /api/audio          upload a WAV (multipart field "file"), deduped by hash
  GET  /api/audio/<id>     WAV bytes
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from flask import (
    Flask,
    abort,
    g,
    jsonify,
    redirect,
    render_template,
    request,
    send_file,
    url_for,
)

MAX_AUDIO_BYTES = 10 * 1024 * 1024
MAX_ROWS = 8
MAX_CARDS_PER_ROW = 8
MAX_LABEL_LEN = 40
AUDIO_ID_RE = re.compile(r"[0-9a-f]{32}")

SCHEMA = """
CREATE TABLE IF NOT EXISTS audio (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    size       INTEGER NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS board (
    id           INTEGER PRIMARY KEY CHECK (id = 1),
    version      INTEGER NOT NULL,
    payload      TEXT NOT NULL,
    published_at TEXT NOT NULL
);
"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _is_wav(data: bytes) -> bool:
    return len(data) >= 12 and data[0:4] == b"RIFF" and data[8:12] == b"WAVE"


def _validate_rows(rows, db) -> str | None:
    if not isinstance(rows, list) or not (1 <= len(rows) <= MAX_ROWS):
        return "bad_rows"
    for row in rows:
        if not isinstance(row, list) or not (1 <= len(row) <= MAX_CARDS_PER_ROW):
            return "bad_row"
        for card in row:
            if not isinstance(card, dict):
                return "bad_card"
            label = card.get("label")
            if not isinstance(label, str) or not (1 <= len(label.strip()) <= MAX_LABEL_LEN):
                return "bad_label"
            aid = card.get("audio")
            if not isinstance(aid, str) or not AUDIO_ID_RE.fullmatch(aid):
                return "bad_audio"
            if db.execute("SELECT 1 FROM audio WHERE id = ?", (aid,)).fetchone() is None:
                return "unknown_audio"
    return None


def create_app(data_dir: str | os.PathLike | None = None) -> Flask:
    app = Flask(__name__)
    root = Path(data_dir or os.environ.get("COMMBOARD_DATA", "data")).resolve()
    audio_dir = root / "audio"
    audio_dir.mkdir(parents=True, exist_ok=True)
    db_path = root / "commboard.db"

    def connect() -> sqlite3.Connection:
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        return conn

    with connect() as conn:
        conn.executescript(SCHEMA)

    if os.environ.get("COMMBOARD_SEED", "1") != "0":
        from .seed import seed_if_empty

        try:
            with connect() as conn:
                seed_if_empty(conn, audio_dir)
        except sqlite3.IntegrityError:
            pass  # another worker seeded first

    def get_db() -> sqlite3.Connection:
        if "db" not in g:
            g.db = connect()
        return g.db

    @app.teardown_appcontext
    def close_db(_exc):
        db = g.pop("db", None)
        if db is not None:
            db.close()

    # ---------------- pages ----------------

    @app.get("/")
    def index():
        return redirect(url_for("use_page"))

    @app.get("/use")
    def use_page():
        return render_template("use.html")

    @app.get("/edit")
    def edit_page():
        return render_template("edit.html")

    # ---------------- board API ----------------

    @app.get("/api/board")
    def get_board():
        row = get_db().execute(
            "SELECT version, payload, published_at FROM board WHERE id = 1"
        ).fetchone()
        if row is None:
            return jsonify({"error": "no_board"}), 404
        payload = json.loads(row["payload"])
        resp = jsonify(
            {
                "version": row["version"],
                "rows": payload["rows"],
                "published_at": row["published_at"],
            }
        )
        resp.headers["Cache-Control"] = "no-store"
        return resp

    @app.post("/api/board")
    def publish_board():
        data = request.get_json(silent=True) or {}
        rows = data.get("rows")
        db = get_db()
        err = _validate_rows(rows, db)
        if err:
            return jsonify({"error": err}), 400
        prev = db.execute("SELECT version FROM board WHERE id = 1").fetchone()
        version = 1 if prev is None else prev["version"] + 1
        payload = json.dumps({"rows": rows}, ensure_ascii=False)
        db.execute(
            "INSERT INTO board (id, version, payload, published_at) VALUES (1, ?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET version = excluded.version, "
            "payload = excluded.payload, published_at = excluded.published_at",
            (version, payload, _now()),
        )
        db.commit()
        return jsonify({"version": version})

    # ---------------- audio API ----------------

    @app.get("/api/audios")
    def list_audios():
        rows = get_db().execute(
            "SELECT id, name, size, created_at FROM audio ORDER BY created_at DESC"
        ).fetchall()
        return jsonify({"audios": [dict(r) for r in rows]})

    @app.post("/api/audio")
    def upload_audio():
        f = request.files.get("file")
        if f is None:
            return jsonify({"error": "missing_file"}), 400
        data = f.read(MAX_AUDIO_BYTES + 1)
        if len(data) > MAX_AUDIO_BYTES:
            return jsonify({"error": "too_large"}), 400
        if not _is_wav(data):
            return jsonify({"error": "not_wav"}), 400
        aid = hashlib.sha256(data).hexdigest()[:32]
        db = get_db()
        if db.execute("SELECT 1 FROM audio WHERE id = ?", (aid,)).fetchone():
            return jsonify({"id": aid, "reused": True})
        (audio_dir / f"{aid}.wav").write_bytes(data)
        name = (f.filename or "clip.wav")[:120]
        db.execute(
            "INSERT INTO audio (id, name, size, created_at) VALUES (?, ?, ?, ?)",
            (aid, name, len(data), _now()),
        )
        db.commit()
        return jsonify({"id": aid, "reused": False}), 201

    @app.get("/api/audio/<aid>")
    def get_audio(aid: str):
        if not AUDIO_ID_RE.fullmatch(aid):
            abort(404)
        if get_db().execute("SELECT 1 FROM audio WHERE id = ?", (aid,)).fetchone() is None:
            abort(404)
        resp = send_file(audio_dir / f"{aid}.wav", mimetype="audio/wav")
        resp.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return resp

    return app
