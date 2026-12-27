"""Phone verification, registration, and buyer profile endpoints."""

import os
from math import ceil
import secrets
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from typing import Annotated, Literal

import requests
from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, StringConstraints
from pymongo.errors import DuplicateKeyError

from .auth import account_role, create_access_token, get_account, local_test_login_enabled, require_buyer
from .database import connection

router = APIRouter(tags=["authentication"])

Role = Literal["farmer", "buyer"]
Phone = Annotated[str, StringConstraints(pattern=r"^\+91[0-9]{10}$")]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=100)]
Location = Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)]
MAX_OTP_ATTEMPTS = 5
MAX_OTP_GUESSES_PER_PHONE = 15
MAX_OTP_PER_PHONE = 5
OTP_WINDOW = timedelta(hours=1)
OTP_COOLDOWN = timedelta(seconds=60)
LOCAL_TEST_OTP = "123456"
LOCAL_TEST_ACCOUNTS = {
    "+911234567890": ("farmer", "Test Farmer"),
    "+911234567892": ("farmer", "Arjun"),
    "+911234567891": ("buyer", "Test Buyer"),
}


class SendOTP(BaseModel):
    phone: Phone
    role: Role = "farmer"
    name: Name | None = None


class VerifyOTP(BaseModel):
    phone: Phone
    otp: Annotated[str, StringConstraints(pattern=r"^[0-9]{6}$")]


class LegacyRegistration(BaseModel):
    uid: str
    phone: Phone
    name: Name
    role: Role | None = None


class ProfileUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name
    location: Location = ""


def find_by_phone(phone: str):
    # Earlier versions could insert duplicate phone records. Keep the original identity.
    return connection.users_collection.find_one({"phone": phone}, sort=[("_id", 1)])


def account_document(phone: str, name: str, role: Role, now: datetime):
    # A stable ID serializes simultaneous registrations for the same phone.
    return {
        "_id": ObjectId(sha256(phone.encode()).digest()[:12]),
        "uid": phone,
        "phone": phone,
        "name": name,
        "role": role,
        "created_at": now.date().isoformat(),
    }


def is_local_test_account(account: dict, role: str) -> bool:
    if account_role(account) != role:
        return False
    if account.get("local_test"):
        return True
    # A development database may already contain the demo phone number.  The
    # local-login guard has already limited this path to loopback requests, so
    # reuse that matching account rather than rejecting the demo login.
    test_account = LOCAL_TEST_ACCOUNTS.get(account.get("phone"))
    return test_account is not None and test_account[0] == role


def recent_times(document, key, now):
    return [stamp for stamp in (document or {}).get(key, []) if stamp > now - OTP_WINDOW]


def retry_otp(until, now):
    raise HTTPException(
        status_code=429, detail="Too many verification code requests. Try again later.",
        headers={"Retry-After": str(max(1, ceil((until - now).total_seconds())))},
    )


def store_challenge(data: SendOTP, otp: str, request: Request, *, test_account_id: ObjectId | None = None):
    address = request.client.host if request.client else "unknown"
    ip_limit = max(1, int(os.getenv("OTP_MAX_PER_IP_PER_HOUR", "30")))
    now = datetime.now(timezone.utc)

    def reserve(session):
        phone_query = {"_id": data.phone}
        ip_query = {"_id": address}
        phone_record = connection.otp_collection.find_one(phone_query, session=session)
        ip_record = connection.otp_ip_limits.find_one(ip_query, session=session)
        phone_sends = recent_times(phone_record, "sends", now)
        ip_sends = recent_times(ip_record, "sends", now)
        blocked_until = []
        if phone_sends and phone_sends[-1] + OTP_COOLDOWN > now:
            blocked_until.append(phone_sends[-1] + OTP_COOLDOWN)
        if len(phone_sends) >= MAX_OTP_PER_PHONE:
            blocked_until.append(phone_sends[-MAX_OTP_PER_PHONE] + OTP_WINDOW)
        if len(ip_sends) >= ip_limit:
            blocked_until.append(ip_sends[-ip_limit] + OTP_WINDOW)
        # Loopback-only test logins send no SMS and use a fixed code.
        if blocked_until and test_account_id is None:
            retry_otp(max(blocked_until), now)

        connection.otp_collection.update_one(
            phone_query,
            {"$set": {
                "otp": otp, "role": data.role, "name": data.name,
                "local_test": test_account_id is not None, "test_account_id": test_account_id,
                "attempts": 0, "code_expires_at": now + timedelta(minutes=5),
                "sends": [*phone_sends, now], "purge_at": now + OTP_WINDOW,
            }, "$unset": {"expires_at": ""}},
            upsert=True, session=session,
        )
        connection.otp_ip_limits.update_one(
            ip_query, {"$set": {"sends": [*ip_sends, now], "purge_at": now + OTP_WINDOW}},
            upsert=True, session=session,
        )

    # Concurrent first requests for the same phone or IP may race the upsert.
    # Retry after the winning transaction makes its rate history visible.
    for attempt in range(3):
        try:
            with connection.client.start_session() as session:
                session.with_transaction(reserve)
            return
        except DuplicateKeyError:
            if attempt == 2:
                raise


@router.post("/auth/send-otp")
def send_otp(data: SendOTP, request: Request):
    account = find_by_phone(data.phone)
    test_account = LOCAL_TEST_ACCOUNTS.get(data.phone)
    if test_account and data.name is None and local_test_login_enabled(request):
        role, name = test_account
        if data.role != role:
            raise HTTPException(status_code=400, detail="Select the matching role for this test number.")
        if account is None:
            new_account = {**account_document(data.phone, name, role, datetime.now(timezone.utc)), "local_test": True}
            connection.users_collection.update_one(
                {"_id": new_account["_id"]}, {"$setOnInsert": new_account}, upsert=True,
            )
            account = find_by_phone(data.phone)
        if not account or not is_local_test_account(account, role):
            raise HTTPException(status_code=409, detail="This phone is already in use. Use a separate local test database.")
        store_challenge(data, LOCAL_TEST_OTP, request, test_account_id=account["_id"])
        return {"success": True, "message": "Local test code ready", "test_otp": LOCAL_TEST_OTP}

    if data.name is not None and account:
        raise HTTPException(status_code=409, detail="This phone already has an account. Please log in.")
    if data.name is None and (not account or account.get("local_test") or data.role != account_role(account)):
        raise HTTPException(status_code=400, detail="No account matches this phone and role.")

    otp = f"{secrets.randbelow(1_000_000):06d}"
    store_challenge(data, otp, request)
    try:
        response = requests.post(
            "https://www.fast2sms.com/dev/bulkV2",
            headers={"authorization": os.getenv("FAST2SMS_API_KEY")},
            json={"message": otp, "route": "q", "numbers": data.phone},
            timeout=8,
        )
        if response.status_code != 200 or not response.json().get("return"):
            raise ValueError("SMS delivery failed")
    except (requests.RequestException, ValueError) as error:
        connection.otp_collection.update_one({"_id": data.phone, "otp": otp}, {"$unset": {"otp": ""}})
        raise HTTPException(status_code=502, detail="Unable to send verification code") from error

    return {"success": True, "message": "OTP sent successfully"}


@router.post("/auth/verify-otp")
def verify_otp(data: VerifyOTP, request: Request):
    now = datetime.now(timezone.utc)
    query = {"_id": data.phone}
    allow_test = local_test_login_enabled(request)

    def verify(session):
        challenge = connection.otp_collection.find_one(query, session=session)
        if not challenge or not challenge.get("otp") or (challenge.get("local_test") and not allow_test):
            return None
        expires = challenge.get("code_expires_at") or challenge["expires_at"]
        guesses = recent_times(challenge, "wrong_guesses", now)
        if expires <= now or challenge["attempts"] >= MAX_OTP_ATTEMPTS or len(guesses) >= MAX_OTP_GUESSES_PER_PHONE:
            return None
        if not secrets.compare_digest(challenge["otp"], data.otp):
            connection.otp_collection.update_one(
                query, {"$inc": {"attempts": 1}, "$set": {
                    "wrong_guesses": [*guesses, now], "purge_at": now + OTP_WINDOW,
                }},
                session=session,
            )
            return None
        connection.otp_collection.update_one(query, {"$unset": {"otp": ""}}, session=session)
        return challenge

    with connection.client.start_session() as session:
        challenge = session.with_transaction(verify)
    if challenge is None:
        raise HTTPException(status_code=400, detail="Invalid, expired, or used code. Request a new code if needed.")

    account = find_by_phone(data.phone)
    if challenge["name"] is not None:
        if account:
            raise HTTPException(status_code=409, detail="This phone already has an account. Please log in.")
        account = account_document(data.phone, challenge["name"], challenge["role"], now)
        try:
            connection.users_collection.insert_one(account)
        except DuplicateKeyError as error:
            raise HTTPException(status_code=409, detail="This phone already has an account. Please log in.") from error
    elif challenge.get("local_test"):
        if (not account or account["_id"] != challenge.get("test_account_id")
                or not is_local_test_account(account, challenge["role"])):
            raise HTTPException(status_code=403, detail="Test account does not match the verification request.")
    elif not account or account_role(account) != challenge["role"] or account.get("local_test"):
        raise HTTPException(status_code=403, detail="Account does not match the selected role.")

    connection.users_collection.update_one({"_id": account["_id"]}, {"$set": {"last_login": now}})
    user_id = str(account["_id"])
    return {
        "success": True,
        "message": "OTP verified successfully",
        **account_identity(account),
        "access_token": create_access_token(user_id, local_test=bool(challenge.get("local_test"))),
        "token_type": "bearer",
    }


def account_identity(account: dict):
    return {
        "userId": str(account["_id"]),
        "name": account.get("name", ""),
        "phone": account.get("phone", ""),
        "role": account_role(account),
    }


@router.get("/auth/me")
def current_account(account: dict = Depends(get_account)):
    return account_identity(account)


@router.post("/register")
def legacy_register(data: LegacyRegistration, account: dict = Depends(get_account)):
    if (data.uid != str(account["_id"]) or data.phone != account.get("phone")
            or (data.role is not None and data.role != account_role(account))):
        raise HTTPException(status_code=403, detail="Account identity and role must match")
    connection.users_collection.update_one({"_id": account["_id"]}, {"$set": {"name": data.name}})
    return {"message": "User registered successfully"}


def profile(account: dict):
    return {"name": account.get("name", ""), "phone": account["phone"], "location": account.get("location", "")}


@router.get("/buyer/profile")
def get_profile(account: dict = Depends(require_buyer)):
    return profile(account)


@router.patch("/buyer/profile")
def update_profile(data: ProfileUpdate, account: dict = Depends(require_buyer)):
    updates = data.model_dump()
    connection.users_collection.update_one({"_id": account["_id"]}, {"$set": updates})
    return profile({**account, **updates})
