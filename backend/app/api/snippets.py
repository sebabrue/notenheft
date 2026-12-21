from collections import defaultdict
import io
import json
import re
import time
import zipfile

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse, Response
from PIL import Image
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.core.audio_renderer import render_to_cached_file
from app.core.auth import require_user
from app.core.generate_samples import PIANO_ANCHOR_MIDIS, generate_all_samples
from app.core.music_validator import compute_render_hash, validate_bars
from app.core.vision_extractor import extract_snippet_from_image
from app.db import get_db
from app.models import Folder, Snippet, User
from app.schemas import (
    Bar,
    FolderCreate,
    FolderOut,
    FolderUpdate,
    SnippetOut,
    SnippetUpdate,
    SystemConfigOut,
    TimeSignature,
)

router = APIRouter(prefix="/api/v1", tags=["snippets"])

# Simple fair-use per-account AI request tracker (timestamps within last 3600s)
_ai_usage_by_user: dict[str, list[float]] = defaultdict(list)


def _check_ai_rate_limit(user_id: str) -> None:
    limit = settings.ai_max_requests_per_hour
    if limit <= 0:
        return
    now = time.time()
    recent = [ts for ts in _ai_usage_by_user[user_id] if now - ts < 3600.0]
    if len(recent) >= limit:
        raise HTTPException(
            status_code=429,
            detail=f"Stundenlimit ({limit} Erkennungen/Stunde pro Konto) erreicht. Bitte kurz warten oder manuell bearbeiten.",
        )
    recent.append(now)
    _ai_usage_by_user[user_id] = recent


def _safe_filename(text: str) -> str:
    clean = re.sub(r"[^a-zA-Z0-9äöüÄÖÜß_-]+", "_", text.strip())
    return clean.strip("_")[:50] or "noten"


def _get_owned_snippet(db: Session, snippet_id: str, user: User) -> Snippet:
    s = db.get(Snippet, snippet_id)
    if not s or s.user_id != user.id:
        raise HTTPException(status_code=404, detail="Ausschnitt nicht gefunden.")
    return s


def _serialize_folder(f: Folder) -> FolderOut:
    color = f.color if f.color in ("green", "yellow", "coral", "blue", "lavender") else "green"
    return FolderOut(id=f.id, name=f.name, color=color, created_at=f.created_at)


def _validate_owned_folder(db: Session, folder_id: str | None, user: User) -> str | None:
    if not folder_id or not folder_id.strip():
        return None
    f = db.get(Folder, folder_id.strip())
    if not f or f.user_id != user.id:
        raise HTTPException(status_code=404, detail="Ordner nicht gefunden.")
    return f.id


def _serialize(s: Snippet) -> SnippetOut:
    bars = [Bar.model_validate(b) for b in json.loads(s.bars_json or "[]")]
    warnings = json.loads(s.warnings_json or "[]")
    return SnippetOut(
        id=s.id,
        folder_id=s.folder_id,
        title=s.title,
        image_url=f"/api/v1/snippets/{s.id}/image" if s.image_path else None,
        playback_mode=s.playback_mode,
        staff_type=s.staff_type,
        key_signature=s.key_signature,
        time_signature=TimeSignature(numerator=s.time_sig_num, denominator=s.time_sig_den),
        bpm=s.bpm,
        count_in_bars=s.count_in_bars,
        empty_bar_behavior=s.empty_bar_behavior,
        warnings=warnings,
        render_hash=s.render_hash,
        bars=bars,
        created_at=s.created_at,
        updated_at=s.updated_at,
    )


@router.get("/health")
def health():
    return {"status": "ok"}


@router.get("/system/config", response_model=SystemConfigOut)
def system_config():
    return SystemConfigOut(
        groq_configured=settings.groq_configured,
        groq_model=settings.groq_model,
        registration_code_required=settings.registration_code_required,
        max_upload_mb=settings.max_upload_mb,
    )


@router.get("/samples/{filename}")
def serve_sample(filename: str):
    if "/" in filename or "\\" in filename or not filename.endswith(".wav"):
        raise HTTPException(status_code=400, detail="Ungültiger Sample-Name")
    sdir = settings.samples_dir
    if not (sdir / "clap.wav").exists() or not (sdir / f"piano_{PIANO_ANCHOR_MIDIS[0]}.wav").exists():
        generate_all_samples(sdir)
    target = (sdir / filename).resolve()
    if not str(target).startswith(str(sdir.resolve())) or not target.is_file():
        raise HTTPException(status_code=404, detail="Sample nicht gefunden")
    return FileResponse(path=target, media_type="audio/wav", headers={"Cache-Control": "public, max-age=86400"})


@router.get("/folders", response_model=list[FolderOut])
def list_folders(
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
):
    rows = db.scalars(
        select(Folder).where(Folder.user_id == user.id).order_by(Folder.created_at.asc())
    ).all()
    return [_serialize_folder(r) for r in rows]


@router.post("/folders", response_model=FolderOut, status_code=201)
def create_folder(
    body: FolderCreate,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
):
    name = body.name.strip()[:80]
    if not name:
        raise HTTPException(status_code=400, detail="Bitte einen Ordnernamen eingeben.")
    f = Folder(user_id=user.id, name=name, color=body.color)
    db.add(f)
    db.commit()
    db.refresh(f)
    return _serialize_folder(f)


@router.patch("/folders/{folder_id}", response_model=FolderOut)
def update_folder(
    folder_id: str,
    body: FolderUpdate,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
):
    f = db.get(Folder, folder_id)
    if not f or f.user_id != user.id:
        raise HTTPException(status_code=404, detail="Ordner nicht gefunden.")
    if body.name is not None:
        cleaned = body.name.strip()[:80]
        if cleaned:
            f.name = cleaned
    if body.color is not None:
        f.color = body.color
    db.commit()
    db.refresh(f)
    return _serialize_folder(f)


@router.get("/folders/{folder_id}/export")
def export_folder_zip(
    folder_id: str,
    format: str = Query(default="mp3", pattern="^(wav|mp3)$"),
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
):
    f = db.get(Folder, folder_id)
    if not f or f.user_id != user.id:
        raise HTTPException(status_code=404, detail="Ordner nicht gefunden.")

    items = db.scalars(
        select(Snippet)
        .where(Snippet.user_id == user.id, Snippet.folder_id == f.id)
        .order_by(Snippet.created_at.asc())
    ).all()
    if not items:
        raise HTTPException(status_code=400, detail="Dieser Ordner enthält noch keine Takte zum Herunterladen.")

    buf = io.BytesIO()
    used_names: set[str] = set()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for idx, s in enumerate(items, start=1):
            bars = [Bar.model_validate(b) for b in json.loads(s.bars_json or "[]")]
            ts = TimeSignature(numerator=s.time_sig_num, denominator=s.time_sig_den)
            rhash = compute_render_hash(
                bars, ts, s.bpm, s.playback_mode, s.count_in_bars, s.empty_bar_behavior
            )
            if rhash != s.render_hash:
                s.render_hash = rhash
                db.commit()
            file_path = render_to_cached_file(
                render_hash=rhash,
                fmt=format,
                bars=bars,
                time_signature=ts,
                bpm=s.bpm,
                playback_mode=s.playback_mode,
                count_in_bars=s.count_in_bars,
                empty_bar_behavior=s.empty_bar_behavior,
            )
            base_name = f"{idx:02d}_{_safe_filename(s.title)}_{s.playback_mode}_{s.bpm}bpm"
            arcname = f"{base_name}.{format}"
            n = 2
            while arcname in used_names:
                arcname = f"{base_name}_{n}.{format}"
                n += 1
            used_names.add(arcname)
            zf.write(file_path, arcname=arcname)

    zip_filename = f"{_safe_filename(f.name)}_{format}.zip"
    return Response(
        content=buf.getvalue(),
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{zip_filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.delete("/folders/{folder_id}", status_code=204)
def delete_folder(
    folder_id: str,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
):
    f = db.get(Folder, folder_id)
    if not f or f.user_id != user.id:
        raise HTTPException(status_code=404, detail="Ordner nicht gefunden.")
    # Takte behalten! Nur Zuordnung aufheben.
    owned = db.scalars(
        select(Snippet).where(Snippet.user_id == user.id, Snippet.folder_id == f.id)
    ).all()
    for sn in owned:
        sn.folder_id = None
    db.delete(f)
    db.commit()


@router.get("/snippets", response_model=list[SnippetOut])
def list_snippets(
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
):
    rows = db.scalars(
        select(Snippet)
        .where(Snippet.user_id == user.id)
        .order_by(Snippet.created_at.desc())
        .limit(200)
    ).all()
    return [_serialize(r) for r in rows]


@router.post("/snippets/empty", response_model=SnippetOut, status_code=201)
def create_empty_snippet(
    mode: str = Form(default="clap"),
    title: str = Form(default="Neuer Takt"),
    folder_id: str = Form(default=""),
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
):
    valid_folder = _validate_owned_folder(db, folder_id, user)
    playback_mode = "piano" if mode == "piano" else "clap"
    staff_type = "treble_5line" if playback_mode == "piano" else "rhythm_1line"
    ts = TimeSignature(numerator=4, denominator=4)
    bars, _ = validate_bars([Bar(bar_number=i, events=[]) for i in range(1, 5)], ts, playback_mode)
    rhash = compute_render_hash(bars, ts, 60, playback_mode, 1, "metronome_click")

    s = Snippet(
        user_id=user.id,
        folder_id=valid_folder,
        title=(title or "Neuer Takt").strip()[:255] or "Neuer Takt",
        image_path=None,
        playback_mode=playback_mode,
        staff_type=staff_type,
        key_signature="C",
        time_sig_num=4,
        time_sig_den=4,
        bpm=60,
        count_in_bars=1,
        empty_bar_behavior="metronome_click",
        bars_json=json.dumps([b.model_dump() for b in bars], ensure_ascii=False),
        warnings_json="[]",
        render_hash=rhash,
    )
    db.add(s)
    db.commit()
    db.refresh(s)
    return _serialize(s)


@router.post("/snippets/analyze", response_model=SnippetOut, status_code=201)
async def analyze_snippet(
    file: UploadFile = File(...),
    mode: str = Form(default="auto"),
    use_ai: bool = Form(default=True),
    folder_id: str = Form(default=""),
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
):
    valid_folder = _validate_owned_folder(db, folder_id, user)
    raw = await file.read()
    max_bytes = settings.max_upload_mb * 1024 * 1024
    if not raw:
        raise HTTPException(status_code=400, detail="Leere Bilddatei.")
    if len(raw) > max_bytes:
        raise HTTPException(status_code=413, detail=f"Bild ist größer als {settings.max_upload_mb} MB.")

    try:
        img = Image.open(io.BytesIO(raw))
        img = img.convert("RGB")
        if img.width > 2200:
            ratio = 2200 / float(img.width)
            img = img.resize((2200, max(1, int(img.height * ratio))), Image.Resampling.LANCZOS)
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Bitte ein gültiges Bild (PNG, JPG oder Screenshot) einfügen.") from exc

    if use_ai and settings.groq_configured:
        _check_ai_rate_limit(user.id)

    s = Snippet(user_id=user.id, folder_id=valid_folder, title="Notenausschnitt")
    db.add(s)
    db.flush()

    settings.ensure_dirs()
    rel_img = f"snippets/{s.id}.png"
    abs_img = settings.data_dir / rel_img
    img.save(abs_img, format="PNG", optimize=True)
    s.image_path = rel_img

    if not use_ai:
        ts = TimeSignature(numerator=4, denominator=4)
        p_mode = "piano" if mode == "piano" else "clap"
        bars, _ = validate_bars([Bar(bar_number=i, events=[]) for i in range(1, 5)], ts, p_mode)
        s.playback_mode = p_mode
        s.staff_type = "treble_5line" if p_mode == "piano" else "rhythm_1line"
        s.bpm = 60
        s.bars_json = json.dumps([b.model_dump() for b in bars], ensure_ascii=False)
        s.warnings_json = "[]"
        s.render_hash = compute_render_hash(bars, ts, 60, p_mode, 1, "metronome_click")
        db.commit()
        db.refresh(s)
        return _serialize(s)

    try:
        extracted = extract_snippet_from_image(abs_img, mime_type="image/png", mode_override=mode)
    except Exception as exc:
        ts = TimeSignature(numerator=4, denominator=4)
        p_mode = "piano" if mode == "piano" else "clap"
        bars, _ = validate_bars([Bar(bar_number=i, events=[]) for i in range(1, 5)], ts, p_mode)
        s.playback_mode = p_mode
        s.staff_type = "treble_5line" if p_mode == "piano" else "rhythm_1line"
        s.bpm = 60
        s.bars_json = json.dumps([b.model_dump() for b in bars], ensure_ascii=False)
        s.warnings_json = json.dumps(
            [f"Erkennung fehlgeschlagen ({exc}). Du kannst die Noten über 'Bearbeiten' eingeben oder erneut erkennen."],
            ensure_ascii=False,
        )
        s.render_hash = compute_render_hash(bars, ts, 60, p_mode, 1, "metronome_click")
        db.commit()
        db.refresh(s)
        return _serialize(s)

    s.title = extracted.title
    s.playback_mode = extracted.playback_mode
    s.staff_type = extracted.staff_type
    s.key_signature = extracted.key_signature
    s.time_sig_num = extracted.time_signature.numerator
    s.time_sig_den = extracted.time_signature.denominator
    s.bpm = extracted.bpm
    s.bars_json = json.dumps([b.model_dump() for b in extracted.bars], ensure_ascii=False)
    s.warnings_json = json.dumps(extracted.warnings, ensure_ascii=False)
    s.render_hash = compute_render_hash(
        extracted.bars,
        extracted.time_signature,
        extracted.bpm,
        extracted.playback_mode,
        s.count_in_bars,
        s.empty_bar_behavior,
    )
    db.commit()
    db.refresh(s)
    return _serialize(s)


@router.post("/snippets/{snippet_id}/reanalyze", response_model=SnippetOut)
def reanalyze_snippet(
    snippet_id: str,
    mode: str = Query(default="auto"),
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
):
    s = _get_owned_snippet(db, snippet_id, user)
    if not s.image_path:
        raise HTTPException(status_code=404, detail="Zu diesem Takt existiert kein Bild.")
    abs_img = settings.data_dir / s.image_path
    if not abs_img.exists():
        raise HTTPException(status_code=404, detail="Bilddatei nicht mehr vorhanden.")

    if settings.groq_configured:
        _check_ai_rate_limit(user.id)

    extracted = extract_snippet_from_image(abs_img, mime_type="image/png", mode_override=mode)
    # Keep custom user title if they already renamed it from default
    if s.title in ("Notenausschnitt", "Neuer Takt") and extracted.title:
        s.title = extracted.title
    s.playback_mode = extracted.playback_mode
    s.staff_type = extracted.staff_type
    s.key_signature = extracted.key_signature
    s.time_sig_num = extracted.time_signature.numerator
    s.time_sig_den = extracted.time_signature.denominator
    s.bpm = extracted.bpm
    s.bars_json = json.dumps([b.model_dump() for b in extracted.bars], ensure_ascii=False)
    s.warnings_json = json.dumps(extracted.warnings, ensure_ascii=False)
    s.render_hash = compute_render_hash(
        extracted.bars,
        extracted.time_signature,
        extracted.bpm,
        extracted.playback_mode,
        s.count_in_bars,
        s.empty_bar_behavior,
    )
    db.commit()
    db.refresh(s)
    return _serialize(s)


@router.put("/snippets/{snippet_id}", response_model=SnippetOut)
def update_snippet(
    snippet_id: str,
    body: SnippetUpdate,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
):
    s = _get_owned_snippet(db, snippet_id, user)

    if "folder_id" in body.model_fields_set:
        s.folder_id = _validate_owned_folder(db, body.folder_id, user)
    if body.title is not None:
        cleaned_title = body.title.strip()[:255]
        if cleaned_title:
            s.title = cleaned_title
    if body.playback_mode is not None:
        s.playback_mode = body.playback_mode
    if body.staff_type is not None:
        s.staff_type = body.staff_type
    if body.key_signature is not None:
        s.key_signature = body.key_signature[:8]
    if body.time_signature is not None:
        s.time_sig_num = body.time_signature.numerator
        s.time_sig_den = body.time_signature.denominator
    if body.bpm is not None:
        s.bpm = body.bpm
    if body.count_in_bars is not None:
        s.count_in_bars = body.count_in_bars
    if body.empty_bar_behavior is not None:
        s.empty_bar_behavior = body.empty_bar_behavior

    ts = TimeSignature(numerator=s.time_sig_num, denominator=s.time_sig_den)
    bars_in = (
        body.bars
        if body.bars is not None
        else [Bar.model_validate(b) for b in json.loads(s.bars_json or "[]")]
    )
    validated_bars, warnings = validate_bars(bars_in, ts, s.playback_mode)
    s.bars_json = json.dumps([b.model_dump() for b in validated_bars], ensure_ascii=False)
    s.warnings_json = json.dumps(warnings, ensure_ascii=False)
    s.render_hash = compute_render_hash(
        validated_bars,
        ts,
        s.bpm,
        s.playback_mode,
        s.count_in_bars,
        s.empty_bar_behavior,
    )
    db.commit()
    db.refresh(s)
    return _serialize(s)


@router.delete("/snippets/{snippet_id}", status_code=204)
def delete_snippet(
    snippet_id: str,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
):
    s = _get_owned_snippet(db, snippet_id, user)
    img_path = (settings.data_dir / s.image_path) if s.image_path else None
    db.delete(s)
    db.commit()
    if img_path and img_path.exists():
        img_path.unlink(missing_ok=True)


@router.get("/snippets/{snippet_id}/image")
def get_snippet_image(
    snippet_id: str,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
):
    s = _get_owned_snippet(db, snippet_id, user)
    if not s.image_path:
        raise HTTPException(status_code=404, detail="Bild nicht gefunden.")
    target = settings.data_dir / s.image_path
    if not target.is_file():
        raise HTTPException(status_code=404, detail="Bilddatei fehlt.")
    return FileResponse(path=target, media_type="image/png", headers={"Cache-Control": "private, max-age=3600"})


@router.get("/snippets/{snippet_id}/export")
def export_snippet_audio(
    snippet_id: str,
    format: str = Query(default="mp3", pattern="^(wav|mp3)$"),
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
):
    s = _get_owned_snippet(db, snippet_id, user)
    bars = [Bar.model_validate(b) for b in json.loads(s.bars_json or "[]")]
    ts = TimeSignature(numerator=s.time_sig_num, denominator=s.time_sig_den)
    rhash = compute_render_hash(
        bars, ts, s.bpm, s.playback_mode, s.count_in_bars, s.empty_bar_behavior
    )
    if rhash != s.render_hash:
        s.render_hash = rhash
        db.commit()
    file_path = render_to_cached_file(
        render_hash=rhash,
        fmt=format,
        bars=bars,
        time_signature=ts,
        bpm=s.bpm,
        playback_mode=s.playback_mode,
        count_in_bars=s.count_in_bars,
        empty_bar_behavior=s.empty_bar_behavior,
    )
    filename = f"{_safe_filename(s.title)}_{s.playback_mode}_{s.bpm}bpm.{format}"
    media_type = "audio/wav" if format == "wav" else "audio/mpeg"
    return FileResponse(
        path=file_path,
        media_type=media_type,
        filename=filename,
        headers={"Cache-Control": "no-store"},
    )
