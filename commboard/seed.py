"""Seed a demo board (with generated tone WAVs) on first run.

Two cards intentionally share one audio clip so the reuse / dedupe path
is visible out of the box. Disable with COMMBOARD_SEED=0.
"""

from __future__ import annotations

import hashlib
import io
import json
import math
import struct
import wave
from datetime import datetime, timezone
from pathlib import Path

# label -> tone frequency (Hz); 喝水/吃饭 share one clip on purpose
_DEMO_ROWS = [
    [("我要", 440.0), ("我想", 494.0)],
    [("喝水", 523.0), ("吃饭", 523.0), ("休息", 587.0)],
    [("是", 659.0), ("不是", 349.0)],
]


def _tone_wav(freq: float, ms: int = 400, rate: int = 8000) -> bytes:
    n = int(rate * ms / 1000)
    frames = bytearray()
    for i in range(n):
        env = min(1.0, i / (rate * 0.02), (n - i) / (rate * 0.06))
        frames += struct.pack("<h", int(12000 * env * math.sin(2 * math.pi * freq * i / rate)))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(bytes(frames))
    return buf.getvalue()


def seed_if_empty(conn, audio_dir: Path) -> bool:
    if conn.execute("SELECT COUNT(*) FROM board").fetchone()[0]:
        return False
    now = datetime.now(timezone.utc).isoformat()
    ids: dict[float, str] = {}
    for row in _DEMO_ROWS:
        for label, freq in row:
            if freq in ids:
                continue
            data = _tone_wav(freq)
            aid = hashlib.sha256(data).hexdigest()[:32]
            (audio_dir / f"{aid}.wav").write_bytes(data)
            conn.execute(
                "INSERT OR IGNORE INTO audio (id, name, size, created_at) VALUES (?, ?, ?, ?)",
                (aid, f"demo-{int(freq)}hz.wav", len(data), now),
            )
            ids[freq] = aid
    rows = [[{"label": label, "audio": ids[freq]} for label, freq in row] for row in _DEMO_ROWS]
    # INSERT OR IGNORE: concurrent workers (gunicorn -w N) may seed at the
    # same time; the content is deterministic so either may win.
    conn.execute(
        "INSERT OR IGNORE INTO board (id, version, payload, published_at) VALUES (1, 1, ?, ?)",
        (json.dumps({"rows": rows}, ensure_ascii=False), now),
    )
    return True
