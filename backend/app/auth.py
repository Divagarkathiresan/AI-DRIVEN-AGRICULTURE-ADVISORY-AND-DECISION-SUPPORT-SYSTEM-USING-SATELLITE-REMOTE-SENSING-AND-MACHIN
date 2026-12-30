"""JWT creation and FastAPI dependencies for application authentication."""

import os
import secrets
from datetime import datetime, timedelta, timezone
from ipaddress import ip_address
from urllib.parse import urlsplit

import jwt
from bson import ObjectId
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel

from .database import connection


JWT_ALGORITHM = "HS256"
bearer_scheme = HTTPBearer(auto_error=False)
LOCAL_TEST_PHONE_ROLES = {
    "+911234567890": "farmer",
    "+911234567892": "farmer",
    "+911234567891": "buyer",
}


class CurrentUser(BaseModel):
    """Identity recovered from a validated application JWT."""

    user_id: str
    local_test: bool = False
    legacy_farm_owner: str | None = None
    session_id: str | None = None
    expires_at: int = 0

    @property
    def farm_owner_ids(self) -> tuple[str, ...]:
        if self.legacy_farm_owner:
            return self.user_id, self.legacy_farm_owner
        return (self.user_id,)


def _jwt_secret() -> str:
    secret = os.getenv("JWT_SECRET_KEY")
    if not secret or len(secret.strip()) < 32 or secret.strip() == "replace-with-a-long-random-secret":
        raise RuntimeError("JWT_SECRET_KEY must be at least 32 characters and different from the example value")
    return secret


def create_access_token(user_id: str, *, local_test: bool = False) -> str:
    """Create a short-lived token whose `userId` claim identifies the user."""
    expires_in_minutes = int(os.getenv("JWT_ACCESS_TOKEN_EXPIRE_MINUTES", "60"))
    now = datetime.now(timezone.utc)
    payload = {
        "sub": user_id,
        "userId": user_id,
        "iat": now,
        "exp": now + timedelta(minutes=expires_in_minutes),
        "sid": secrets.token_urlsafe(12),
    }
    if local_test:
        payload["local_test"] = True
    return jwt.encode(payload, _jwt_secret(), algorithm=JWT_ALGORITHM)


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> CurrentUser:
    """Require and validate an `Authorization: Bearer <token>` header."""
    unauthorized = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or expired authentication token",
        headers={"WWW-Authenticate": "Bearer"},
    )

    if not credentials or credentials.scheme.lower() != "bearer":
        raise unauthorized

    try:
        payload = jwt.decode(credentials.credentials, _jwt_secret(), algorithms=[JWT_ALGORITHM])
        user_id = payload.get("userId")
        if payload.get("purpose") or not isinstance(user_id, str) or not user_id:
            raise unauthorized
        # Tokens issued before logout reached the server have no "sid". Their times identify them.
        session_id = str(payload.get("sid") or f"{payload.get('iat')}-{payload.get('exp')}")
        return CurrentUser(
            user_id=user_id, local_test=payload.get("local_test") is True,
            session_id=session_id, expires_at=int(payload.get("exp") or 0),
        )
    except jwt.PyJWTError:
        raise unauthorized


def account_role(account: dict) -> str:
    return account.get("role", "farmer")


def _loopback(host: str | None) -> bool:
    if host == "localhost":
        return True
    if not host:
        return False
    try:
        return ip_address(host).is_loopback
    except ValueError:
        return False


def local_test_login_enabled(request: Request) -> bool:
    if os.getenv("ENABLE_LOCAL_TEST_LOGIN") != "1" or not request.client:
        return False
    if not _loopback(request.client.host) or not _loopback(request.url.hostname):
        return False
    if any(name in {"forwarded", "x-real-ip"} or name.startswith("x-forwarded-") for name in request.headers):
        return False
    origin = request.headers.get("origin")
    try:
        return origin is None or _loopback(urlsplit(origin).hostname)
    except ValueError:
        return False


def get_account(request: Request, current_user: CurrentUser = Depends(get_current_user)) -> dict:
    if not ObjectId.is_valid(current_user.user_id):
        raise HTTPException(status_code=401, detail="Account not found")
    account = connection.users_collection.find_one({"_id": ObjectId(current_user.user_id)})
    if not account or ((current_user.local_test or account.get("local_test"))
                       and not local_test_login_enabled(request)):
        raise HTTPException(status_code=401, detail="Account not found")
    if any(session["id"] == current_user.session_id for session in account.get("revoked_sessions", ())):
        raise HTTPException(status_code=401, detail="This session has ended. Please log in again.")
    if (current_user.local_test and not account.get("local_test")
            and LOCAL_TEST_PHONE_ROLES.get(account.get("phone")) != account_role(account)):
        raise HTTPException(status_code=401, detail="Test account is no longer enabled")
    return account


def require_farmer(account: dict = Depends(get_account)) -> CurrentUser:
    if account_role(account) != "farmer":
        raise HTTPException(status_code=403, detail="Farmer account required")
    user_id = str(account["_id"])
    phone = account.get("phone")
    legacy_owner = None
    if (
        not account.get("local_test")
        and isinstance(phone, str)
        and phone.startswith("+91")
        and account.get("uid") == phone
        and connection.users_collection.count_documents({"phone": phone}, limit=2) == 1
    ):
        legacy_owner = phone
    return CurrentUser(user_id=user_id, legacy_farm_owner=legacy_owner)


def require_buyer(account: dict = Depends(get_account)) -> dict:
    if account_role(account) != "buyer":
        raise HTTPException(status_code=403, detail="Buyer account required")
    return account
