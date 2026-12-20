"""
Lightweight, zero-dependency authentication:
- Salted scrypt password hashing (Python stdlib hashlib.scrypt)
- HMAC-SHA256 signed HttpOnly session cookies (valid for 30 days)
- Works seamlessly over both HTTPS (DuckDNS domain) and HTTP (LAN IP 192.168.0.11:8420)
"""

import base64
import hashlib
import hmac
import json
import secrets
import time

from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy.orm import Session

from app.config import settings
from app.db import get_db
from app.models import User

COOKIE_NAME = "noten_session"
SESSION_TTL_SEC = 60 * 60 * 24 * 30  # 30 Tage

_cached_secret: str | None = None


def _get_session_secret() -> str:
    global _cached_secret
    if settings.session_secret and settings.session_secret.strip():
        return settings.session_secret.strip()
    if _cached_secret:
        return _cached_secret

    settings.ensure_dirs()
    secret_file = settings.data_dir / ".session_secret"
    if secret_file.exists():
        val = secret_file.read_text(encoding="utf-8").strip()
        if len(val) >= 32:
            _cached_secret = val
            return val
    val = secrets.token_urlsafe(48)
    secret_file.write_text(val, encoding="utf-8")
    _cached_secret = val
    return val


def normalize_username(raw: str) -> str:
    return raw.strip().lower()


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt.encode("ascii"), n=16384, r=8, p=1, dklen=32)
    return f"scrypt${salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        scheme, salt, hex_dk = stored_hash.split("$", 2)
        if scheme != "scrypt":
            return False
        dk = hashlib.scrypt(password.encode("utf-8"), salt=salt.encode("ascii"), n=16384, r=8, p=1, dklen=32)
        return hmac.compare_digest(dk.hex(), hex_dk)
    except Exception:
        return False


def create_session_token(user_id: str) -> str:
    payload = {"uid": user_id, "exp": int(time.time()) + SESSION_TTL_SEC}
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    sig = hmac.new(_get_session_secret().encode("utf-8"), b64.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}"


def verify_session_token(token: str) -> str | None:
    if not token or "." not in token:
        return None
    try:
        b64, sig = token.rsplit(".", 1)
        expected = hmac.new(_get_session_secret().encode("utf-8"), b64.encode("ascii"), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected):
            return None
        pad = "=" * (-len(b64) % 4)
        payload = json.loads(base64.urlsafe_b64decode(b64 + pad).decode("utf-8"))
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        uid = payload.get("uid")
        return str(uid) if uid else None
    except Exception:
        return None


def set_session_cookie(response: Response, request: Request, user_id: str) -> None:
    proto = request.headers.get("x-forwarded-proto", request.url.scheme).lower()
    is_https = proto == "https"
    response.set_cookie(
        key=COOKIE_NAME,
        value=create_session_token(user_id),
        httponly=True,
        samesite="lax",
        secure=is_https,
        max_age=SESSION_TTL_SEC,
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(key=COOKIE_NAME, path="/")


def get_optional_user(request: Request, db: Session = Depends(get_db)) -> User | None:
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        return None
    uid = verify_session_token(token)
    if not uid:
        return None
    return db.get(User, uid)


def require_user(user: User | None = Depends(get_optional_user)) -> User:
    if user is None:
        raise HTTPException(status_code=401, detail="Bitte zuerst anmelden.")
    return user
