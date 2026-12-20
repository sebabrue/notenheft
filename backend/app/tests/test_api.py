import io
from PIL import Image
from fastapi.testclient import TestClient

from app.db import init_db
from app.main import app


def _make_png_bytes() -> bytes:
    img = Image.new("RGB", (600, 180), color=(255, 255, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_snippet_paste_rename_edit_and_export():
    init_db()
    client = TestClient(app)

    # 1. Public health & config
    assert client.get("/api/v1/health").status_code == 200
    cfg = client.get("/api/v1/system/config").json()
    assert "groq_model" in cfg
    assert "registration_code_required" in cfg

    # 2. Protected without login
    assert client.get("/api/v1/snippets").status_code == 401

    # 3. Login as seeded initial account mori / herz
    r_login = client.post("/api/v1/auth/login", json={"username": "mori", "password": "herz"})
    assert r_login.status_code == 200
    assert r_login.json()["username"] == "mori"

    # 4. Upload screenshot (without external AI call during unit test)
    r_up = client.post(
        "/api/v1/snippets/analyze",
        files={"file": ("takt.png", io.BytesIO(_make_png_bytes()), "image/png")},
        data={"mode": "clap", "use_ai": "false"},
    )
    assert r_up.status_code == 201
    snippet = r_up.json()
    sid = snippet["id"]
    old_hash = snippet["render_hash"]
    assert snippet["image_url"] == f"/api/v1/snippets/{sid}/image"

    # 5. Fetch image back
    r_img = client.get(snippet["image_url"])
    assert r_img.status_code == 200
    assert r_img.headers["content-type"].startswith("image/png")

    # 6. Rename + edit snippet: fill bar 1, keep bar 2 empty!
    r_put = client.put(
        f"/api/v1/snippets/{sid}",
        json={
            "title": "Frühlingsrhythmus 3/4",
            "bpm": 100,
            "playback_mode": "clap",
            "time_signature": {"numerator": 4, "denominator": 4},
            "bars": [
                {
                    "bar_number": 1,
                    "events": [
                        {"kind": "note", "duration_base": 4},
                        {"kind": "note", "duration_base": 8},
                        {"kind": "note", "duration_base": 8},
                        {"kind": "note", "duration_base": 2},
                    ],
                },
                {"bar_number": 2, "events": []},
            ],
        },
    )
    assert r_put.status_code == 200
    updated = r_put.json()
    assert updated["title"] == "Frühlingsrhythmus 3/4"
    assert updated["render_hash"] != old_hash
    assert updated["bars"][0]["status"] == "playable"
    assert updated["bars"][1]["status"] == "empty_bar"

    # 7. Export WAV & MP3
    r_wav = client.get(f"/api/v1/snippets/{sid}/export?format=wav")
    assert r_wav.status_code == 200
    assert len(r_wav.content) > 10000

    r_mp3 = client.get(f"/api/v1/snippets/{sid}/export?format=mp3")
    assert r_mp3.status_code == 200
    assert len(r_mp3.content) > 2000

    # 8. Delete snippet
    assert client.delete(f"/api/v1/snippets/{sid}").status_code == 204
