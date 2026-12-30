"""Shared fixtures for isolated API integration tests."""

import os
from types import SimpleNamespace
from uuid import uuid4

import ee
import pytest
import requests
from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo.uri_parser import parse_uri

from app import auth_routes
from app.auth import create_access_token
from app.database import connection
from app.main import app


@pytest.fixture(autouse=True)
def block_external_services(monkeypatch):
    def unexpected_call(*args, **kwargs):
        pytest.fail("An external service was called without a stub")

    monkeypatch.setattr(requests.sessions.Session, "request", unexpected_call)
    monkeypatch.setattr(ee, "Initialize", unexpected_call)


@pytest.fixture
def mongo_uri():
    uri = os.environ.get("SUPPLY_TEST_MONGODB_URI")
    if not uri:
        pytest.skip("Set SUPPLY_TEST_MONGODB_URI to a local MongoDB replica set.")
    assert uri.startswith("mongodb://")
    assert all(host in {"127.0.0.1", "localhost", "::1"} for host, _ in parse_uri(uri)["nodelist"])
    return uri


@pytest.fixture
def api(monkeypatch, mongo_uri):
    test_database = f"backend_test_{uuid4().hex}"
    monkeypatch.setattr(connection, "MONGODB_URI", mongo_uri)
    monkeypatch.setattr(connection, "DATABASE_NAME", test_database)
    monkeypatch.setenv("JWT_SECRET_KEY", "integration-test-secret-key-at-least-32-bytes")
    monkeypatch.delenv("ENABLE_LOCAL_TEST_LOGIN", raising=False)
    monkeypatch.delenv("OTP_MAX_PER_IP_PER_HOUR", raising=False)

    def send_sms(*args, **kwargs):
        return SimpleNamespace(status_code=200, json=lambda: {"return": True})

    monkeypatch.setattr(auth_routes, "requests", SimpleNamespace(post=send_sms, RequestException=requests.RequestException))
    with TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000)) as client:
        assert connection.client.admin.command("hello")["setName"]
        try:
            yield client
        finally:
            connection.client.drop_database(test_database)


@pytest.fixture
def account(api):
    def create(name="Farmer", role="farmer", **fields):
        identifier = ObjectId()
        connection.users_collection.insert_one({"_id": identifier, "name": name, "role": role, **fields})
        return str(identifier), {"Authorization": f"Bearer {create_access_token(str(identifier))}"}

    return create


@pytest.fixture
def user_lookups(api, monkeypatch):
    """Record account queries (find_one uses find too), to catch one query per row."""
    calls = []
    find = connection.users_collection.find

    def counted(*args, **kwargs):
        calls.append(args)
        return find(*args, **kwargs)

    monkeypatch.setattr(connection.users_collection, "find", counted)
    return calls
