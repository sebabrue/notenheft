import hmac
import re

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import settings
from app.core.auth import (
    clear_session_cookie,
    get_optional_user,
    hash_password,
    normalize_username,
    set_session_cookie,
    verify_password,
)
from app.db import get_db
from app.models import User
from app.schemas import AuthLoginRequest, AuthMeOut, AuthRegisterRequest, UserOut

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])

USERNAME_RE = re.compile(r"^[a-z0-9äöüß._-]{2,40}$")


def _serialize_user(u: User) -> UserOut:
    return UserOut(
        id=u.id,
        username=u.username,
        display_name=u.display_name,
        created_at=u.created_at,
    )


@router.get("/me", response_model=AuthMeOut)
def get_me(user: User | None = Depends(get_optional_user)):
    return AuthMeOut(
        user=_serialize_user(user) if user else None,
        registration_code_required=settings.registration_code_required,
    )


@router.post("/register", response_model=UserOut, status_code=201)
def register(
    body: AuthRegisterRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    if settings.registration_code_required:
        expected = settings.registration_code.strip()
        provided = (body.registration_code or "").strip()
        if not hmac.compare_digest(provided, expected):
            raise HTTPException(status_code=403, detail="Registrierungs-Code ist nicht korrekt.")

    raw_name = body.username.strip()
    uname = normalize_username(raw_name)
    if not USERNAME_RE.match(uname):
        raise HTTPException(
            status_code=400,
            detail="Benutzername darf nur Buchstaben, Zahlen, Punkt, Unterstrich oder Bindestrich enthalten (2–40 Zeichen).",
        )

    existing = db.scalars(select(User).where(User.username == uname)).first()
    if existing:
        raise HTTPException(status_code=409, detail="Dieser Benutzername ist bereits vergeben.")

    user = User(
        username=uname,
        display_name=raw_name[:64],
        password_hash=hash_password(body.password),
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    set_session_cookie(response, request, user.id)
    return _serialize_user(user)


@router.post("/login", response_model=UserOut)
def login(
    body: AuthLoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    uname = normalize_username(body.username)
    user = db.scalars(select(User).where(User.username == uname)).first()
    if not user or not verify_password(body.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Benutzername oder Passwort stimmt nicht.")

    set_session_cookie(response, request, user.id)
    return _serialize_user(user)


@router.post("/logout", status_code=204)
def logout(response: Response):
    clear_session_cookie(response)
