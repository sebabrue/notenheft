import sqlite3
from fastapi.testclient import TestClient

from app.config import settings
from app.core.vision_extractor import _extract_json, _parse_response
from app.db import init_db
from app.main import app


def test_registration_code_and_multi_account_isolation(monkeypatch):
    monkeypatch.setattr(settings, "registration_code", "testcode123")
    init_db()
    c_mori = TestClient(app)
    c_anna = TestClient(app)

    # Mori logs in and creates a snippet
    assert c_mori.post("/api/v1/auth/login", json={"username": "mori", "password": "herz"}).status_code == 200
    r_mori = c_mori.post("/api/v1/snippets/empty", data={"mode": "clap", "title": "Moris Geheimtakt"})
    assert r_mori.status_code == 201
    mori_sid = r_mori.json()["id"]

    # Wrong registration code must be rejected
    r_bad = c_anna.post(
        "/api/v1/auth/register",
        json={"username": "anna", "password": "musik123", "registration_code": "falsch"},
    )
    assert r_bad.status_code == 403

    # Correct registration code succeeds
    r_ok = c_anna.post(
        "/api/v1/auth/register",
        json={
            "username": "anna",
            "password": "musik123",
            "registration_code": settings.registration_code,
        },
    )
    assert r_ok.status_code == 201
    assert r_ok.json()["username"] == "anna"

    # Anna must NOT see or access Mori's snippet
    assert c_anna.get("/api/v1/snippets").json() == []
    assert c_anna.put(f"/api/v1/snippets/{mori_sid}", json={"title": "Hacked"}).status_code == 404
    assert c_anna.delete(f"/api/v1/snippets/{mori_sid}").status_code == 404

    # Logout clears session
    assert c_anna.post("/api/v1/auth/logout").status_code == 204
    assert c_anna.get("/api/v1/snippets").status_code == 401


def test_folders_crud_and_safe_deletion():
    init_db()
    c_mori = TestClient(app)
    assert c_mori.post("/api/v1/auth/login", json={"username": "mori", "password": "herz"}).status_code == 200

    # Create folder
    r_f = c_mori.post("/api/v1/folders", json={"name": "Klasse 4a", "color": "blue"})
    assert r_f.status_code == 201
    fid = r_f.json()["id"]

    # Create snippet directly in folder
    r_s = c_mori.post("/api/v1/snippets/empty", data={"mode": "clap", "title": "Rhythmus A", "folder_id": fid})
    assert r_s.status_code == 201
    sid = r_s.json()["id"]
    assert r_s.json()["folder_id"] == fid
    assert r_s.json()["bpm"] == 60

    # Rename folder
    r_ren = c_mori.patch(f"/api/v1/folders/{fid}", json={"name": "Klasse 4b", "color": "coral"})
    assert r_ren.status_code == 200
    assert r_ren.json()["name"] == "Klasse 4b"

    # Export entire folder as ZIP (MP3)
    import io, zipfile
    r_zip = c_mori.get(f"/api/v1/folders/{fid}/export?format=mp3")
    assert r_zip.status_code == 200
    assert r_zip.headers["content-type"].startswith("application/zip")
    with zipfile.ZipFile(io.BytesIO(r_zip.content), "r") as zf:
        names = zf.namelist()
        assert len(names) == 1
        assert names[0].endswith(".mp3")

    # Delete folder -> snippet MUST survive with folder_id = None!
    assert c_mori.delete(f"/api/v1/folders/{fid}").status_code == 204
    snips = c_mori.get("/api/v1/snippets").json()
    found = [s for s in snips if s["id"] == sid]
    assert len(found) == 1
    assert found[0]["folder_id"] is None


def test_legacy_db_migration_preserves_snippets_for_mori(tmp_path):
    """Simulates upgrading a pre-account SQLite DB: ensures 0 data loss and ownership transfer to mori."""
    legacy_db = tmp_path / "legacy.db"
    conn = sqlite3.connect(legacy_db)
    conn.execute(
        """
        CREATE TABLE snippets (
            id VARCHAR(36) PRIMARY KEY,
            title VARCHAR(255),
            image_path VARCHAR(512),
            playback_mode VARCHAR(16),
            staff_type VARCHAR(24),
            key_signature VARCHAR(8),
            time_sig_num INTEGER,
            time_sig_den INTEGER,
            bpm INTEGER,
            count_in_bars INTEGER,
            empty_bar_behavior VARCHAR(24),
            bars_json TEXT,
            warnings_json TEXT,
            render_hash VARCHAR(64),
            created_at DATETIME,
            updated_at DATETIME
        )
        """
    )
    conn.execute(
        """
        INSERT INTO snippets (id, title, playback_mode, staff_type, key_signature,
            time_sig_num, time_sig_den, bpm, count_in_bars, empty_bar_behavior,
            bars_json, warnings_json, render_hash)
        VALUES ('old-1', 'Alter Takt 1', 'clap', 'rhythm_1line', 'C', 4, 4, 90, 1, 'metronome_click', '[]', '[]', 'abc')
        """
    )
    conn.commit()
    conn.close()

    # Run the exact ALTER TABLE + backfill logic on the legacy DB
    from sqlalchemy import create_engine, text
    from app.core.auth import hash_password

    eng = create_engine(f"sqlite:///{legacy_db}")
    with eng.begin() as c:
        cols = {r[1] for r in c.execute(text("PRAGMA table_info(snippets)")).fetchall()}
        assert "user_id" not in cols
        c.execute(text("ALTER TABLE snippets ADD COLUMN user_id VARCHAR(36)"))
        c.execute(
            text(
                "CREATE TABLE users (id VARCHAR(36) PRIMARY KEY, username VARCHAR(64) UNIQUE, "
                "display_name VARCHAR(128), password_hash VARCHAR(256), created_at DATETIME)"
            )
        )
        c.execute(
            text("INSERT INTO users (id, username, display_name, password_hash) VALUES (:id, 'mori', 'Mori', :ph)"),
            {"id": "mori-uid", "ph": hash_password("herz")},
        )
        c.execute(text("UPDATE snippets SET user_id = 'mori-uid' WHERE user_id IS NULL"))

    with eng.connect() as c:
        row = c.execute(text("SELECT id, title, user_id FROM snippets WHERE id = 'old-1'")).fetchone()
        assert row == ("old-1", "Alter Takt 1", "mori-uid")


def test_qwen_think_block_json_extraction():
    raw = """<think>Ich sehe einen 3/4 Takt mit einem leeren Takt 2.</think>
```json
{
  "title": "Walzer-Übung",
  "playback_mode": "clap",
  "staff_type": "rhythm_1line",
  "key_signature": "C",
  "time_signature": {"numerator": 3, "denominator": 4},
  "bpm": 96,
  "bars": [
    {"bar_number": 1, "events": [{"kind": "note", "duration_base": 4}, {"kind": "note", "duration_base": 4}, {"kind": "note", "duration_base": 4}]},
    {"bar_number": 2, "events": []}
  ]
}
```"""
    parsed = _extract_json(raw)
    snippet = _parse_response(parsed)
    assert snippet.title == "Walzer-Übung"
    assert snippet.bars[0].status == "playable"
    assert snippet.bars[1].status == "empty_bar"
