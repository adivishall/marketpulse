"""DEV-ONLY token auth so the reference server can run on its own.

In the real backend, keep your existing login system and make `current_user()`
return {"user_id", "username", "roles"} from it. Roles come from the new
`user_roles` table (migration 001). Everything else only relies on that dict.
"""
from __future__ import annotations

import hashlib
import secrets
from datetime import timedelta
from decimal import Decimal
from functools import wraps

from flask import g, request
from werkzeug.security import check_password_hash, generate_password_hash

from .db import utcnow
from .errors import ApiError

TOKEN_TTL = timedelta(days=7)
DEV_STARTING_CASH = Decimal("100000.00")


def _h(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def roles_for(db, user_id: int) -> list[str]:
    return [r["role"] for r in db.q("SELECT role FROM user_roles WHERE user_id = ? ORDER BY role", (user_id,))]


def public_user(db, u: dict) -> dict:
    return {"user_id": u["user_id"], "username": u["username"], "roles": roles_for(db, u["user_id"])}


def register(db, username: str, password: str) -> dict:
    username = (username or "").strip()
    if not (3 <= len(username) <= 30 and username.replace("_", "").isalnum()):
        raise ApiError(400, "INVALID_USERNAME", "Username must be 3–30 letters, digits or underscores.")
    if len(password or "") < 8:
        raise ApiError(400, "WEAK_PASSWORD", "Password must be at least 8 characters.")
    now = utcnow()
    with db.transaction():
        if db.one("SELECT 1 AS x FROM users WHERE username = ?", (username,)):
            raise ApiError(409, "USERNAME_TAKEN", "That username is taken.")
        uid = db.x("INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)",
                   (username, generate_password_hash(password), now))
        db.x("INSERT INTO portfolios (user_id, cash_balance, created_at, updated_at) VALUES (?, ?, ?, ?)",
             (uid, DEV_STARTING_CASH, now, now))
    return login(db, username, password)


def login(db, username: str, password: str) -> dict:
    u = db.one("SELECT * FROM users WHERE username = ?", ((username or "").strip(),))
    if not u or not check_password_hash(u["password_hash"], password or ""):
        raise ApiError(401, "INVALID_CREDENTIALS", "Incorrect username or password.")
    token = secrets.token_urlsafe(32)
    with db.transaction():
        db.x("INSERT INTO api_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
             (_h(token), u["user_id"], utcnow() + TOKEN_TTL))
    return {"token": token, "user": public_user(db, u)}


def logout(db, token: str) -> None:
    with db.transaction():
        db.x("DELETE FROM api_tokens WHERE token_hash = ?", (_h(token),))


def bearer() -> str | None:
    h = request.headers.get("Authorization", "")
    return h[7:].strip() if h.startswith("Bearer ") else None


def current_user(db) -> dict | None:
    tok = bearer()
    if not tok:
        return None
    r = db.one("SELECT u.user_id, u.username FROM api_tokens t JOIN users u ON u.user_id = t.user_id "
               "WHERE t.token_hash = ? AND t.expires_at > ?", (_h(tok), utcnow()))
    return public_user(db, r) if r else None


def login_required(fn):
    @wraps(fn)
    def wrapper(*a, **kw):
        g.user = current_user(g.db)
        if not g.user:
            raise ApiError(401, "AUTH_REQUIRED", "Please sign in.")
        return fn(*a, **kw)
    return wrapper


def admin_required(fn):
    @wraps(fn)
    @login_required
    def wrapper(*a, **kw):
        if "admin" not in g.user["roles"]:
            raise ApiError(403, "FORBIDDEN", "Admin only.")
        return fn(*a, **kw)
    return wrapper
