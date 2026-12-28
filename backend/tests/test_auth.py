from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from threading import Event
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app import auth_routes
from app.database import connection
from app.main import app


SEND = "/auth/send-otp"
VERIFY = "/auth/verify-otp"


def signup_request(phone):
    return {"phone": phone, "role": "farmer", "name": "Test farmer"}


def use_test_clock(monkeypatch):
    start = datetime.now(timezone.utc)

    class Clock(datetime):
        minutes = 0

        @classmethod
        def now(cls, tz):
            return (start + timedelta(minutes=cls.minutes)).astimezone(tz)

    monkeypatch.setattr(auth_routes, "datetime", Clock)
    return Clock


def test_otp_cooldown_and_phone_limit_are_atomic(api, monkeypatch):
    clock = use_test_clock(monkeypatch)
    phone = "+919100000010"
    payload = signup_request(phone)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: api.post(SEND, json=payload), range(2)))
    assert sorted(response.status_code for response in responses) == [200, 429]
    blocked = next(response for response in responses if response.status_code == 429)
    assert int(blocked.headers["Retry-After"]) == 60

    for minute in range(1, 5):
        clock.minutes = minute
        assert api.post(SEND, json=payload).status_code == 200
    clock.minutes = 6
    blocked = api.post(SEND, json=payload)
    assert blocked.status_code == 429 and int(blocked.headers["Retry-After"]) == 54 * 60
    clock.minutes = 60
    assert api.post(SEND, json=payload).status_code == 200


def test_otp_ip_quota(api, monkeypatch):
    monkeypatch.setenv("OTP_MAX_PER_IP_PER_HOUR", "2")
    clock = use_test_clock(monkeypatch)
    for suffix in (1, 2):
        assert api.post(SEND, json=signup_request(f"+91910000002{suffix}")).status_code == 200
    phone = "+919100000023"
    blocked = api.post(SEND, json=signup_request(phone))
    assert blocked.status_code == 429 and int(blocked.headers["Retry-After"]) == 3600
    assert connection.otp_collection.find_one({"_id": phone}) is None
    clock.minutes = 60
    assert api.post(SEND, json=signup_request(phone)).status_code == 200



def code_for(phone, index=-1):
    return connection.otp_collection.find_one({"_id": phone})["codes"][index]["otp"]


def client_at(address):
    return TestClient(app, base_url="http://localhost", client=(address, 50000))


def test_guess_limits_are_per_code_and_address(api, monkeypatch):
    clock = use_test_clock(monkeypatch)
    phone = "+919100000030"
    payload = signup_request(phone)
    assert api.post(SEND, json=payload).status_code == 200
    first_code = code_for(phone)
    clock.minutes = 1
    assert api.post(SEND, json=payload).status_code == 200
    second_code = code_for(phone)
    wrong = next(code for code in ("000000", "111111", "222222") if code not in (first_code, second_code))
    for _ in range(6):
        assert api.post(VERIFY, json={"phone": phone, "otp": wrong}).status_code == 400
    assert api.post(VERIFY, json={"phone": phone, "otp": first_code}).status_code == 400
    record = connection.otp_collection.find_one({"_id": phone})
    assert [code["attempts"] for code in record["codes"]] == [5, 5]
    owner = client_at("192.0.2.22")
    verify = {"phone": phone, "otp": first_code, "name": "Actual owner", "role": "buyer"}
    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(lambda _: owner.post(VERIFY, json=verify), range(2)))
    assert sorted(reply.status_code for reply in replies) == [200, 400]
    account = next(reply.json() for reply in replies if reply.is_success)
    assert account["name"] == "Actual owner" and account["role"] == "buyer"
    assert owner.post(VERIFY, json={"phone": phone, "otp": second_code}).status_code == 400


def test_overall_guess_limit_and_new_codes(api, monkeypatch):
    clock = use_test_clock(monkeypatch)
    phone = "+919100000031"
    assert api.post(SEND, json=signup_request(phone)).is_success
    actual = code_for(phone)
    wrong = "000000" if actual != "000000" else "111111"
    for number in range(4):
        guessing = client_at(f"192.0.2.{number + 1}")
        for _ in range(5):
            assert guessing.post(VERIFY, json={"phone": phone, "otp": wrong}).status_code == 400
    assert api.post(VERIFY, json={"phone": phone, "otp": actual}).status_code == 400
    clock.minutes = 1
    assert api.post(SEND, json=signup_request(phone)).is_success
    assert api.post(VERIFY, json={"phone": phone, "otp": code_for(phone)}).is_success


def test_phone_quota_allows_another_address_and_caps_total(api, monkeypatch):
    clock = use_test_clock(monkeypatch)
    phone = "+919100000032"
    payload = signup_request(phone)
    addresses = [api, client_at("192.0.2.2"), client_at("192.0.2.3")]
    for minute in range(5):
        clock.minutes = minute
        for client in addresses:
            assert client.post(SEND, json=payload).is_success
        if minute == 0:
            assert api.post(SEND, json=payload).status_code == 429
    clock.minutes = 5
    assert client_at("192.0.2.4").post(SEND, json=payload).status_code == 429


def test_failed_sms_preserves_existing_codes_and_phone_allowance(api, monkeypatch):
    clock = use_test_clock(monkeypatch)
    phone = "+919100000033"
    payload = signup_request(phone)
    failed = False

    def send(*args, **kwargs):
        return SimpleNamespace(status_code=200, json=lambda: {"return": not failed})

    monkeypatch.setattr(auth_routes.requests, "post", send)
    assert api.post(SEND, json=payload).is_success
    first = code_for(phone)
    clock.minutes = 1
    failed = True
    assert api.post(SEND, json=payload).status_code == 502
    assert api.post(SEND, json=payload).status_code == 429
    assert code_for(phone) == first
    failed = False
    for clock.minutes in range(2, 6):
        assert api.post(SEND, json=payload).is_success
    clock.minutes = 6
    assert api.post(SEND, json=payload).status_code == 429
    assert api.post(VERIFY, json={"phone": phone, "otp": first}).is_success
    assert len(connection.otp_ip_limits.find_one({"_id": "127.0.0.1"})["sends"]) == 8


@pytest.mark.parametrize("first,second", [
    ("2001:db8:1:2::1", "2001:db8:1:2:abcd::2"),
    ("::ffff:192.0.2.10", "192.0.2.10"),
])
def test_address_quota_groups_ipv6_and_mapped_ipv4(api, monkeypatch, first, second):
    monkeypatch.setenv("OTP_MAX_PER_IP_PER_HOUR", "2")
    phone = "+919100000034"
    account = {"phone": phone, "name": "Existing"}
    connection.users_collection.insert_one(account)
    assert client_at(first).post(SEND, json={"phone": "+919100000035"}).status_code == 400
    assert client_at(second).post(SEND, json=signup_request(phone)).status_code == 409
    assert client_at(second).post(SEND, json={"phone": phone}).status_code == 429


@pytest.mark.parametrize("header", ["Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Real-IP"])
def test_forwarding_headers_disable_local_test_login(api, monkeypatch, header):
    monkeypatch.setenv("ENABLE_LOCAL_TEST_LOGIN", "1")
    phone = "+911234567890"
    headers = {header: "127.0.0.1"}
    assert api.post(SEND, json={"phone": phone}, headers=headers).status_code == 400
    assert api.post(SEND, json={"phone": phone}).is_success
    payload = {"phone": phone, "otp": auth_routes.LOCAL_TEST_OTP}
    assert api.post(VERIFY, json=payload, headers=headers).status_code == 400
    token = api.post(VERIFY, json=payload).json()["access_token"]
    assert api.get("/auth/me", headers={**headers, "Authorization": f"Bearer {token}"}).status_code == 401


def test_legacy_code_and_ten_minute_sms_expiry(api, monkeypatch):
    clock = use_test_clock(monkeypatch)
    phone = "+919100000037"
    now = auth_routes.datetime.now(timezone.utc)
    connection.otp_collection.insert_one({"_id": phone, "otp": "482263", "role": "farmer",
                                          "attempts": 0, "expires_at": now + timedelta(minutes=5)})
    assert api.post(VERIFY, json={"phone": phone, "otp": "482263", "name": "Owner"}).status_code == 422
    assert api.post(VERIFY, json={"phone": phone, "otp": "482263", "name": "Owner", "role": "buyer"}).is_success
    phone = "+919100000038"
    assert api.post(SEND, json=signup_request(phone)).is_success
    record = connection.otp_collection.find_one({"_id": phone})
    assert record["codes"][0]["code_expires_at"] - record["sends"][0]["at"] == timedelta(minutes=10)
    clock.minutes = 10
    assert api.post(VERIFY, json={"phone": phone, "otp": code_for(phone)}).status_code == 400


def test_successful_verification_invalidates_an_inflight_resend(api, monkeypatch):
    phone = "+919100000039"
    payload = signup_request(phone)
    assert api.post(SEND, json=payload).is_success
    first = code_for(phone)
    sending, release = Event(), Event()
    sent = []

    def slow_send(url, *, json, **kwargs):
        sent.append(json["message"])
        sending.set()
        assert release.wait(timeout=10)
        return SimpleNamespace(status_code=200, json=lambda: {"return": True})

    monkeypatch.setattr(auth_routes.requests, "post", slow_send)
    other = client_at("192.0.2.22")
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(other.post, SEND, json=payload)
        try:
            assert sending.wait(timeout=10)
            assert api.post(VERIFY, json={"phone": phone, "otp": first}).is_success
        finally:
            release.set()
        assert pending.result(timeout=10).is_success
    assert other.post(VERIFY, json={"phone": phone, "otp": sent[0]}).status_code == 400
