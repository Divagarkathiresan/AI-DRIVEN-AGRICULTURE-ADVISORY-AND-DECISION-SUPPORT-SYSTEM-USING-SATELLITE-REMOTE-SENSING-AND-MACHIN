import asyncio

import pytest
from fastapi.testclient import TestClient

from app.database import connection
from app.main import app
from app.request_body import RequestBodyLimit
from test_farm_carbon import FARM


ORIGIN = "http://localhost:8081"
EQUIPMENT = "/supply-chain/equipment"


@pytest.mark.parametrize(("path", "limit_mb"), [("/farm", 4), (EQUIPMENT, 15)])
def test_body_cap_checks_declared_and_streamed_bytes_before_auth(path, limit_mb):
    limit = limit_mb * 1024 * 1024
    client = TestClient(app)
    headers = {"Origin": ORIGIN, "Content-Type": "application/json"}
    declared = client.post(path, headers={**headers, "Content-Length": str(limit + 1)}, content=b"")
    assert declared.status_code == 413
    assert declared.headers["access-control-allow-origin"] == ORIGIN

    def stream():
        chunk = b" " * (1024 * 1024)
        for _ in range(limit_mb):
            yield chunk
        yield b" "

    for length in ({}, {"Content-Length": "1"}):
        streamed = client.post(path, headers={**headers, **length}, content=stream())
        assert streamed.status_code == 413
        assert streamed.headers["access-control-allow-origin"] == ORIGIN


def test_body_limit_uses_route_path_under_a_proxy_prefix():
    client = TestClient(app, root_path="/api")
    large = b'{"payload":"' + b" " * (4 * 1024 * 1024) + b'"}'
    response = client.post(f"/api{EQUIPMENT}", headers={"Content-Type": "application/json"}, content=large)
    assert response.status_code == 401
    assert client.post("/api/farm", headers={"Content-Type": "application/json"}, content=large).status_code == 413


def test_body_limit_counts_separate_asgi_messages_before_calling_route():
    async def route(*args):
        pytest.fail("Oversized body reached the route")

    mib = b"x" * (1024 * 1024)
    incoming = iter([mib, mib, mib, mib, b"x"])
    outgoing = []

    async def receive():
        return {"type": "http.request", "body": next(incoming), "more_body": True}

    async def send(message):
        outgoing.append(message)

    scope = {"type": "http", "method": "POST", "path": "/farm", "headers": [], "query_string": b""}
    asyncio.run(RequestBodyLimit(route)(scope, receive, send))
    assert outgoing[0]["status"] == 413


def test_cors_preflight_and_unhandled_server_errors(api, account, monkeypatch):
    allowed = api.options("/farm", headers={
        "Origin": ORIGIN, "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Authorization, Content-Type, Idempotency-Key",
    })
    assert allowed.status_code == 200
    _, farmer = account()

    def fail(*args, **kwargs):
        raise RuntimeError("forced server failure")

    monkeypatch.setattr(connection.farms_collection, "insert_one", fail)
    errors = TestClient(app, base_url="http://localhost", raise_server_exceptions=False)
    failed = errors.post("/farm", headers={**farmer, "Origin": ORIGIN}, json=FARM)
    assert failed.status_code == 500
    assert failed.headers["access-control-allow-origin"] == ORIGIN
    assert failed.headers["access-control-expose-headers"] == "Retry-After"


@pytest.mark.parametrize("content", [
    b'{"value":NaN}', b'{"value":Infinity}', b'{"value":-Infinity}', b'{"value":1e999}',
    b'{"nested":[{"string":"bad\\u0000value"}]}', b'{"bad\\u0000key":"value"}',
])
def test_invalid_json_numbers_and_null_characters_return_422(content):
    client = TestClient(app)
    for path in ("/farm", "/predict", "/auth/send-otp", "/supply-chain/listings"):
        assert client.post(path, content=content, headers={"Content-Type": "application/json"}).status_code == 422
    assert client.get("/farmer-connect/recommendations", params={"q": "sample\0"}).status_code == 422
