from collections.abc import Generator
import logging
import shutil
from sqlalchemy import create_engine, event, select, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import settings

logger = logging.getLogger("noten.db")


class Base(DeclarativeBase):
    pass


def _make_engine():
    settings.ensure_dirs()
    db_url = f"sqlite:///{settings.db_path}"
    eng = create_engine(
        db_url,
        connect_args={"check_same_thread": False, "timeout": 15},
        pool_pre_ping=True,
    )

    @event.listens_for(eng, "connect")
    def _set_sqlite_pragmas(dbapi_connection, _connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA journal_mode=WAL;")
        cursor.execute("PRAGMA synchronous=NORMAL;")
        cursor.execute("PRAGMA foreign_keys=ON;")
        cursor.execute("PRAGMA busy_timeout=10000;")
        cursor.close()

    return eng


engine = _make_engine()
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def init_db() -> None:
    """
    Initializes SQLite tables and performs safe, zero-data-loss migration:
      1. Backs up existing DB before adding user_id column (once).
      2. Creates `users` table if missing.
      3. Adds `snippets.user_id` via ALTER TABLE if missing (preserving all existing rows!).
      4. Seeds initial account `mori` (password `herz`) if missing.
      5. Assigns all unowned snippets (user_id IS NULL) to `mori`.
    """
    from app import models  # noqa: F401
    from app.core.auth import hash_password

    settings.ensure_dirs()

    # Check if an existing snippets table needs non-destructive migration
    with engine.begin() as conn:
        tables = {
            row[0]
            for row in conn.execute(text("SELECT name FROM sqlite_master WHERE type='table'")).fetchall()
        }
        if "snippets" in tables:
            cols = {
                row[1]
                for row in conn.execute(text("PRAGMA table_info(snippets)")).fetchall()
            }
            if "user_id" not in cols:
                # Create safety backup before schema alteration
                backup_path = settings.data_dir / "noten.db.bak_pre_accounts"
                if settings.db_path.exists() and not backup_path.exists():
                    try:
                        shutil.copy2(settings.db_path, backup_path)
                        logger.info("DB-Backup erstellt: %s", backup_path)
                    except Exception as exc:
                        logger.warning("Konnte Backup nicht erstellen: %s", exc)
                conn.execute(text("ALTER TABLE snippets ADD COLUMN user_id VARCHAR(36)"))
                conn.execute(text("CREATE INDEX IF NOT EXISTS ix_snippets_user_id ON snippets (user_id)"))
                logger.info("Migration abgeschlossen: Spalte snippets.user_id hinzugefügt.")
            if "folder_id" not in cols:
                conn.execute(text("ALTER TABLE snippets ADD COLUMN folder_id VARCHAR(36)"))
                conn.execute(text("CREATE INDEX IF NOT EXISTS ix_snippets_folder_id ON snippets (folder_id)"))
                logger.info("Migration abgeschlossen: Spalte snippets.folder_id hinzugefügt.")

    Base.metadata.create_all(bind=engine)

    # Seed default account 'mori' / 'herz' and claim all pre-existing snippets
    with SessionLocal() as db:
        mori = db.scalars(select(models.User).where(models.User.username == "mori")).first()
        if mori is None:
            mori = models.User(
                username="mori",
                display_name="Mori",
                password_hash=hash_password("herz"),
            )
            db.add(mori)
            db.commit()
            db.refresh(mori)
            logger.info("Initial-Account 'mori' wurde erstellt.")

        res = db.execute(
            text("UPDATE snippets SET user_id = :uid WHERE user_id IS NULL"),
            {"uid": mori.id},
        )
        if res.rowcount and res.rowcount > 0:
            db.commit()
            logger.info("%d bestehende Takte wurden dem Account 'mori' zugeordnet.", res.rowcount)

        # Einmalige idempotente Migration: alle bestehenden Takte auf Standardtempo 60 BPM setzen
        db.execute(
            text("CREATE TABLE IF NOT EXISTS app_migrations (name VARCHAR(64) PRIMARY KEY, applied_at DATETIME DEFAULT CURRENT_TIMESTAMP)")
        )
        already = db.execute(
            text("SELECT 1 FROM app_migrations WHERE name = 'set_default_bpm_60'")
        ).first()
        if not already:
            upd = db.execute(text("UPDATE snippets SET bpm = 60, render_hash = ''"))
            db.execute(text("INSERT INTO app_migrations (name) VALUES ('set_default_bpm_60')"))
            db.commit()
            logger.info("Migration 'set_default_bpm_60': %d bestehende Takte auf 60 BPM gesetzt.", upd.rowcount or 0)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
