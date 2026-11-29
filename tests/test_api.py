import io
import math
import struct
import wave

import pytest

from commboard.app import create_app


def wav_bytes(freq=440.0, ms=120, rate=8000):
    n = int(rate * ms / 1000)
    frames = b"".join(
        struct.pack("<h", int(8000 * math.sin(2 * math.pi * freq * i / rate)))
        for i in range(n)
    )
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(frames)
    return buf.getvalue()


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("COMMBOARD_SEED", "0")
    app = create_app(tmp_path)
    app.config.update(TESTING=True)
    return app.test_client()


def upload(client, data=None, name="clip.wav"):
    return client.post(
        "/api/audio",
        data={"file": (io.BytesIO(data if data is not None else wav_bytes()), name)},
        content_type="multipart/form-data",
    )


def test_board_404_before_first_publish(client):
    assert client.get("/api/board").status_code == 404


def test_upload_dedupes_identical_wav(client):
    data = wav_bytes()
    r1 = upload(client, data)
    assert r1.status_code == 201
    aid = r1.get_json()["id"]
    assert r1.get_json()["reused"] is False

    r2 = upload(client, data, name="other-name.wav")
    assert r2.status_code == 200
    assert r2.get_json() == {"id": aid, "reused": True}

    audios = client.get("/api/audios").get_json()["audios"]
    assert len(audios) == 1  # same content stored once


def test_upload_rejects_non_wav(client):
    resp = upload(client, b"not a wav file at all")
    assert resp.status_code == 400
    assert resp.get_json()["error"] == "not_wav"


def test_publish_and_version_bumps(client):
    aid = upload(client).get_json()["id"]
    rows = [[{"label": "要", "audio": aid}], [{"label": "不要", "audio": aid}]]

    r1 = client.post("/api/board", json={"rows": rows})
    assert r1.status_code == 200
    assert r1.get_json()["version"] == 1

    r2 = client.post("/api/board", json={"rows": rows[:1]})
    assert r2.get_json()["version"] == 2

    board = client.get("/api/board").get_json()
    assert board["version"] == 2
    assert board["rows"] == rows[:1]


def test_publish_rejects_unknown_audio(client):
    resp = client.post(
        "/api/board", json={"rows": [[{"label": "x", "audio": "0" * 32}]]}
    )
    assert resp.status_code == 400
    assert resp.get_json()["error"] == "unknown_audio"


@pytest.mark.parametrize(
    "rows",
    [
        [],  # no rows
        [[]],  # empty row
        [[{"label": "", "audio": "x"}]],  # empty label
        [[{"label": "x", "audio": "not-an-id"}]],  # malformed id
        [[{"label": "x"}]],  # missing audio
        [["not-a-card"]],
    ],
)
def test_publish_validation(client, rows):
    assert client.post("/api/board", json={"rows": rows}).status_code == 400


def test_audio_download_roundtrip(client):
    data = wav_bytes(freq=555.0)
    aid = upload(client, data).get_json()["id"]
    resp = client.get(f"/api/audio/{aid}")
    assert resp.status_code == 200
    assert resp.data == data
    assert "immutable" in resp.headers["Cache-Control"]


def test_audio_404s(client):
    assert client.get(f"/api/audio/{'0' * 32}").status_code == 404
    assert client.get("/api/audio/../../etc").status_code == 404
    assert client.get("/api/audio/nothex").status_code == 404


def test_seed_creates_demo_board_with_shared_clip(tmp_path, monkeypatch):
    monkeypatch.delenv("COMMBOARD_SEED", raising=False)
    app = create_app(tmp_path)
    c = app.test_client()

    board = c.get("/api/board").get_json()
    assert board["version"] == 1
    labels = [card["label"] for row in board["rows"] for card in row]
    assert labels == ["我要", "我想", "喝水", "吃饭", "休息", "是", "不是"]

    ids = [card["audio"] for row in board["rows"] for card in row]
    assert len(ids) == 7 and len(set(ids)) == 6  # 喝水/吃饭 share one clip
    assert len(c.get("/api/audios").get_json()["audios"]) == 6

    # every seeded clip is downloadable
    for aid in set(ids):
        assert c.get(f"/api/audio/{aid}").status_code == 200


def test_pages_render(client):
    assert client.get("/").status_code == 302
    assert b"use-page.js" in client.get("/use").data
    assert b"edit-page.js" in client.get("/edit").data
