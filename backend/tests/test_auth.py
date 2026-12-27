from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from app import auth_routes
from app.database import connection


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


def test_wrong_guesses_carry_over_and_reset_after_one_hour(api, monkeypatch):
    clock = use_test_clock(monkeypatch)
    phone = "+919100000030"
    payload = signup_request(phone)

    def code():
        return connection.otp_collection.find_one({"_id": phone})["otp"]

    for minute in range(3):
        clock.minutes = minute
        assert api.post(SEND, json=payload).status_code == 200
        actual = code()
        wrong = "000000" if actual != "000000" else "111111"
        for _ in range(6):
            assert api.post(VERIFY, json={"phone": phone, "otp": wrong}).status_code == 400
        assert api.post(VERIFY, json={"phone": phone, "otp": actual}).status_code == 400
        record = connection.otp_collection.find_one({"_id": phone})
        assert record["attempts"] == 5
        assert len(record["wrong_guesses"]) == (minute + 1) * 5

    clock.minutes = 3
    assert api.post(SEND, json=payload).status_code == 200
    assert api.post(VERIFY, json={"phone": phone, "otp": code()}).status_code == 400
    clock.minutes = 63
    assert api.post(SEND, json=payload).status_code == 200
    actual = code()
    assert api.post(VERIFY, json={"phone": phone, "otp": actual}).status_code == 200
    assert api.post(VERIFY, json={"phone": phone, "otp": actual}).status_code == 400
