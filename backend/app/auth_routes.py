"""Phone verification, registration, and buyer profile endpoints."""

import hmac
import os
import secrets
from datetime import datetime, timedelta, timezone
from ipaddress import IPv6Address, ip_address, ip_network
from math import ceil
from typing import Annotated, Literal

import requests
from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, StringConstraints
from pymongo.errors import DuplicateKeyError

from .auth import (
    CurrentUser, _jwt_secret, account_role, create_access_token, get_account, get_current_user,
    local_test_login_enabled, require_buyer, require_farmer,
)
from .database import connection
from .india_date import INDIA

router = APIRouter(tags=["authentication"])

Role = Literal["farmer", "buyer"]
Phone = Annotated[str, StringConstraints(pattern=r"^\+91[0-9]{10}$")]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=100)]
Location = Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)]
MAX_OTP_ATTEMPTS = 5
MAX_OTP_ATTEMPTS_TOTAL = 20
MAX_OTP_PER_PHONE_ADDRESS = 5
MAX_OTP_PER_PHONE = 15
OTP_LIFETIME = timedelta(minutes=10)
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
    name: Name | None = None
    role: Role | None = None


class LegacyRegistration(BaseModel):
    uid: str
    phone: Phone
    name: Name
    role: Role | None = None


class DiscoveryUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool


class ProfileUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name
    location: Location = ""


def find_by_phone(phone: str, *, session=None):
    # Earlier versions could insert duplicate phone records. Keep the original identity.
    return connection.users_collection.find_one({"phone": phone}, sort=[("_id", 1)], session=session)


def account_id(phone: str) -> ObjectId:
    # A stable ID serializes simultaneous registrations for the same phone. Other
    # users see IDs, so it is keyed: a plain hash can be reversed by trying every number.
    return ObjectId(hmac.digest(_jwt_secret().encode(), f"account:{phone}".encode(), "sha256")[:12])


def account_document(phone: str, name: str, role: Role, now: datetime):
    return {
        "_id": account_id(phone),
        "uid": phone,
        "phone": phone,
        "name": name,
        "role": role,
        "created_at": now.astimezone(INDIA).date().isoformat(),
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
    return sorted(stamp for stamp in (document or {}).get(key, []) if stamp > now - OTP_WINDOW)


def retry_otp(until, now):
    raise HTTPException(
        status_code=429, detail="Too many verification code requests. Try again later.",
        headers={"Retry-After": str(max(1, ceil((until - now).total_seconds())))},
    )


def client_address(request):
    host = request.client.host if request.client else "unknown"
    try:
        address = ip_address(host)
    except ValueError:
        return host
    if isinstance(address, IPv6Address):
        if address.ipv4_mapped:
            return str(address.ipv4_mapped)
        return str(ip_network((address, 64), strict=False))
    return str(address)


def otp_transaction(callback):
    for attempt in range(3):
        try:
            with connection.client.start_session() as session:
                return session.with_transaction(callback)
        except DuplicateKeyError:
            if attempt == 2:
                raise


def charge_address(address, now):
    ip_limit = max(1, int(os.getenv("OTP_MAX_PER_IP_PER_HOUR", "30")))
    query = {"_id": address}

    def reserve(session):
        record = connection.otp_ip_limits.find_one(query, session=session)
        sends = recent_times(record, "sends", now)
        if len(sends) >= ip_limit:
            retry_otp(sends[-ip_limit] + OTP_WINDOW, now)
        connection.otp_ip_limits.update_one(
            query, {"$set": {"sends": [*sends, now]}, "$max": {"purge_at": now + OTP_WINDOW}},
            upsert=True, session=session,
        )

    otp_transaction(reserve)


LEGACY_CHALLENGE_FIELDS = {
    key: "" for key in ("otp", "role", "name", "attempts", "local_test", "test_account_id",
                        "code_expires_at", "expires_at", "wrong_guesses", "address_attempts")
}


def active_codes(record, now):
    codes = list(record.get("codes", []))
    if record.get("otp"):
        legacy = {key: record[key] for key in LEGACY_CHALLENGE_FIELDS if key in record}
        legacy["code_expires_at"] = record.get("code_expires_at") or record.get("expires_at")
        codes.append(legacy)
    return [code for code in codes if code["code_expires_at"] is not None and code["code_expires_at"] > now]


def reserve_phone(phone, address, now):
    query = {"_id": phone}
    reservation = ObjectId()

    def reserve(session):
        record = connection.otp_collection.find_one(query, session=session) or {}
        old_sends = (send if isinstance(send, dict) else {"at": send} for send in record.get("sends", []))
        sends = sorted((send for send in old_sends if send["at"] > now - OTP_WINDOW), key=lambda send: send["at"])
        address_sends = [send for send in sends if send.get("address") == address]
        cooldowns = [entry for entry in record.get("cooldowns", []) if entry["at"] > now - OTP_COOLDOWN]
        blocked_until = [entry["at"] + OTP_COOLDOWN for entry in cooldowns if entry["address"] == address]
        if len(sends) >= MAX_OTP_PER_PHONE:
            blocked_until.append(sends[-MAX_OTP_PER_PHONE]["at"] + OTP_WINDOW)
        if len(address_sends) >= MAX_OTP_PER_PHONE_ADDRESS:
            blocked_until.append(address_sends[-MAX_OTP_PER_PHONE_ADDRESS]["at"] + OTP_WINDOW)
        if blocked_until:
            retry_otp(max(blocked_until), now)

        codes = active_codes(record, now)
        used = {code["otp"] for code in codes} | {send.get("otp") for send in sends}
        otp = f"{secrets.randbelow(1_000_000):06d}"
        while otp in used:
            otp = f"{secrets.randbelow(1_000_000):06d}"
        generation = record.get("generation") or ObjectId()
        connection.otp_collection.update_one(
            query, {"$set": {
                "sends": [*sends, {"id": reservation, "address": address, "at": now, "otp": otp}],
                "cooldowns": [*cooldowns, {"address": address, "at": now}],
                "codes": codes, "generation": generation,
            }, "$max": {"purge_at": now + OTP_WINDOW}, "$unset": LEGACY_CHALLENGE_FIELDS},
            upsert=True, session=session,
        )
        return otp, generation

    otp, generation = otp_transaction(reserve)
    return reservation, otp, generation


def challenge_fields(data, otp, now, test_account_id=None):
    return {
        "otp": otp, "role": data.role, "name": data.name,
        "local_test": test_account_id is not None, "test_account_id": test_account_id,
        "attempts": 0, "address_attempts": [], "code_expires_at": now + OTP_LIFETIME,
    }


def store_test_challenge(data, test_account_id):
    query = {"_id": data.phone}
    now = datetime.now(timezone.utc)

    def store(session):
        record = connection.otp_collection.find_one(query, session=session) or {}
        codes = [code for code in active_codes(record, now) if not code.get("local_test")]
        codes.append(challenge_fields(data, LOCAL_TEST_OTP, now, test_account_id))
        connection.otp_collection.update_one(
            query, {"$set": {"codes": codes}, "$max": {"purge_at": now + OTP_WINDOW},
                    "$unset": LEGACY_CHALLENGE_FIELDS}, upsert=True, session=session,
        )

    otp_transaction(store)


@router.post("/auth/send-otp")
def send_otp(data: SendOTP, request: Request):
    test_account = LOCAL_TEST_ACCOUNTS.get(data.phone)
    if test_account and data.name is None and local_test_login_enabled(request):
        account = find_by_phone(data.phone)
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
        store_test_challenge(data, account["_id"])
        return {"success": True, "message": "Local test code ready", "test_otp": LOCAL_TEST_OTP}

    now = datetime.now(timezone.utc)
    address = client_address(request)
    charge_address(address, now)
    account = find_by_phone(data.phone)
    if data.name is not None and account:
        raise HTTPException(status_code=409, detail="This phone already has an account. Please log in.")
    if data.name is None and (not account or account.get("local_test") or data.role != account_role(account)):
        raise HTTPException(status_code=400, detail="No account matches this phone and role.")

    reservation, otp, generation = reserve_phone(data.phone, address, now)
    phone_query = {"_id": data.phone}
    try:
        response = requests.post(
            "https://www.fast2sms.com/dev/bulkV2",
            headers={"authorization": os.getenv("FAST2SMS_API_KEY")},
            json={"message": otp, "route": "q", "numbers": data.phone},
            timeout=8,
        )
        result = response.json() if response.status_code == 200 else None
        if not isinstance(result, dict) or not result.get("return"):
            raise ValueError("SMS delivery failed")
    except (requests.RequestException, ValueError) as error:
        connection.otp_collection.update_one(phone_query, {"$pull": {"sends": {"id": reservation}}})
        raise HTTPException(status_code=502, detail="Unable to send verification code") from error

    now = datetime.now(timezone.utc)

    def publish(session):
        connection.otp_collection.update_one(
            {**phone_query, "generation": generation},
            {"$push": {"codes": challenge_fields(data, otp, now)}, "$max": {"purge_at": now + OTP_LIFETIME}},
            session=session,
        )
        connection.otp_collection.update_one(
            {**phone_query, "sends.id": reservation}, {"$unset": {"sends.$.otp": ""}}, session=session,
        )

    otp_transaction(publish)
    return {"success": True, "message": "OTP sent successfully"}


@router.post("/auth/verify-otp")
def verify_otp(data: VerifyOTP, request: Request):
    now = datetime.now(timezone.utc)
    query = {"_id": data.phone}
    allow_test = local_test_login_enabled(request)
    address = client_address(request)

    def verify(session):
        record = connection.otp_collection.find_one(query, session=session)
        if not record:
            return None
        codes = active_codes(record, now)
        compared = []
        challenge = None
        for code in codes:
            if code.get("local_test") and not allow_test:
                continue
            addresses = {item["address"]: item["count"] for item in code.get("address_attempts", [])}
            if code.get("attempts", 0) >= MAX_OTP_ATTEMPTS_TOTAL or addresses.get(address, 0) >= MAX_OTP_ATTEMPTS:
                continue
            if secrets.compare_digest(code["otp"], data.otp):
                challenge = code
            compared.append((code, addresses))
        if challenge is None:
            if compared:
                for code, addresses in compared:
                    addresses[address] = addresses.get(address, 0) + 1
                    code["attempts"] = code.get("attempts", 0) + 1
                    code["address_attempts"] = [{"address": host, "count": count} for host, count in addresses.items()]
                connection.otp_collection.update_one(
                    query, {"$set": {"codes": codes}, "$unset": LEGACY_CHALLENGE_FIELDS,
                            "$max": {"purge_at": now + OTP_WINDOW}},
                    session=session,
                )
            return None

        account = find_by_phone(data.phone, session=session)
        local_test = bool(challenge.get("local_test"))
        if local_test:
            if (not account or account["_id"] != challenge.get("test_account_id")
                    or not is_local_test_account(account, challenge["role"])):
                raise HTTPException(403, "Test account does not match the verification request.")
        elif account is None:
            signup_name = challenge.get("name")
            if not signup_name and (data.name is None or data.role is None):
                raise HTTPException(422, "Provide both a name and a role to create an account.")
            account = account_document(data.phone, data.name or signup_name, data.role or challenge["role"], now)
            connection.users_collection.insert_one(account, session=session)
        elif account.get("local_test"):
            raise HTTPException(403, "Account does not match the verification request.")

        connection.otp_collection.update_one(
            query, {"$set": {"codes": [], "generation": ObjectId()}, "$unset": LEGACY_CHALLENGE_FIELDS,
                    "$max": {"purge_at": now + OTP_WINDOW}},
            session=session,
        )
        connection.users_collection.update_one({"_id": account["_id"]}, {"$set": {"last_login": now}}, session=session)
        return account, local_test

    result = otp_transaction(verify)
    if result is None:
        raise HTTPException(status_code=400, detail="Invalid, expired, or used code. Request a new code if needed.")
    account, local_test = result
    user_id = str(account["_id"])
    return {
        "success": True,
        "message": "OTP verified successfully",
        **account_identity(account),
        "access_token": create_access_token(user_id, local_test=local_test),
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
    return {**account_identity(account), "discovery_enabled": account.get("discovery_enabled") is not False}


@router.patch("/auth/discovery")
def update_discovery(data: DiscoveryUpdate, farmer: CurrentUser = Depends(require_farmer)):
    """Let a farmer choose whether other farmers can find them."""
    connection.users_collection.update_one(
        {"_id": ObjectId(farmer.user_id)}, {"$set": {"discovery_enabled": data.enabled}},
    )
    return {"discovery_enabled": data.enabled}


@router.post("/auth/logout", status_code=204)
def logout(account: dict = Depends(get_account), session: CurrentUser = Depends(get_current_user)):
    """End this session on the server, so a copied token stops working."""
    now = int(datetime.now(timezone.utc).timestamp())
    active = {"$filter": {
        "input": {"$ifNull": ["$revoked_sessions", []]}, "cond": {"$gt": ["$$this.expires_at", now]},
    }}
    ended = {"id": session.session_id, "expires_at": session.expires_at}
    connection.users_collection.update_one(
        {"_id": account["_id"]}, [{"$set": {"revoked_sessions": {"$concatArrays": [active, [ended]]}}}],
    )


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
