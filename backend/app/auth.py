from __future__ import annotations

import hashlib
import hmac
import secrets
import time
from fastapi import HTTPException, Request, status

from . import config as cfg_module

COOKIE_NAME = "class_jukebox_session"


def verify_password(candidate: str, expected: str | None = None) -> bool:
    target = cfg_module.config.admin_password if expected is None else expected
    return hmac.compare_digest(candidate.encode("utf-8"), target.encode("utf-8"))


def create_session_token(
    secret_key: str | None = None,
    ttl_seconds: int | None = None,
) -> str:
    secret = cfg_module.config.admin_secret_key if secret_key is None else secret_key
    ttl = cfg_module.config.session_ttl_seconds if ttl_seconds is None else ttl_seconds
    exp_ts = int(time.time()) + ttl
    nonce = secrets.token_hex(12)
    payload = f"{exp_ts}.{nonce}"
    sig = hmac.new(secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload}.{sig}"


def verify_session_token(token: str, secret_key: str | None = None) -> bool:
    if not token or not isinstance(token, str):
        return False
    parts = token.strip().split(".")
    if len(parts) != 3:
        return False
    exp_str, nonce, sig = parts
    if not exp_str.isdigit() or not nonce or not sig:
        return False
    try:
        exp_ts = int(exp_str)
    except ValueError:
        return False
    if exp_ts <= int(time.time()):
        return False

    secret = cfg_module.config.admin_secret_key if secret_key is None else secret_key
    payload = f"{exp_str}.{nonce}"
    expected_sig = hmac.new(secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected_sig, sig)


def extract_token(request: Request) -> str | None:
    cookie_token = request.cookies.get(COOKIE_NAME)
    if cookie_token:
        return cookie_token
    auth_header = request.headers.get("Authorization", "")
    if auth_header.lower().startswith("bearer "):
        token = auth_header[7:].strip()
        if token:
            return token
    return None


def is_admin(request: Request) -> bool:
    token = extract_token(request)
    return verify_session_token(token) if token else False


def require_admin(request: Request) -> None:
    if not is_admin(request):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="需要管理员登录后才能执行此操作",
        )
