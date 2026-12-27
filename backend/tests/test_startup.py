from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from importlib import reload
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from pymongo import MongoClient
from pymongo.errors import DuplicateKeyError, ServerSelectionTimeoutError

from app import main
from app.database import connection
from app.database.models import get_irrigation_reports_by_farm, save_irrigation_report


@pytest.mark.parametrize("secret", ["short-secret", "replace-with-a-long-random-secret", "  "])
def test_startup_rejects_placeholder_and_short_jwt_secrets(monkeypatch, secret):
    monkeypatch.setenv("JWT_SECRET_KEY", secret)
    monkeypatch.setattr(connection, "connect", lambda: pytest.fail("Database should not be contacted"))
    with pytest.raises(RuntimeError, match="JWT_SECRET_KEY"):
        with TestClient(main.app):
            pass


def test_startup_fails_if_mongo_does_not_respond(monkeypatch):
    monkeypatch.setenv("JWT_SECRET_KEY", "a-valid-test-secret-key-with-32-characters")
    monkeypatch.setattr(connection, "MONGODB_URI", "mongodb://127.0.0.1:27101")
    monkeypatch.setattr(connection, "DATABASE_NAME", "local_unreachable")
    calls = []

    class UnreachableMongo:
        def __init__(self, uri, **options):
            self.admin = self

        def command(self, name):
            calls.append(name)
            raise ServerSelectionTimeoutError("Unreachable test database")

        def close(self):
            calls.append("close")

    monkeypatch.setattr(connection, "MongoClient", UnreachableMongo)
    with pytest.raises(ServerSelectionTimeoutError, match="Unreachable test database"):
        with TestClient(main.app):
            pass
    assert calls == ["ping", "close"]


def test_existing_duplicate_reports_do_not_prevent_indexes_or_upserts(mongo_uri, monkeypatch, caplog):
    database_name = f"backend_duplicate_test_{uuid4().hex}"
    monkeypatch.setattr(connection, "MONGODB_URI", mongo_uri)
    monkeypatch.setattr(connection, "DATABASE_NAME", database_name)
    monkeypatch.setenv("JWT_SECRET_KEY", "a-valid-test-secret-key-with-32-characters")
    key = {"farm_id": "farm", "report_date": "2026-01-01"}
    now = datetime.now(timezone.utc)
    with MongoClient(mongo_uri) as mongo:
        database = mongo[database_name]
        ids = database.irrigation_reports.insert_many([
            {**key, "created_at": now - timedelta(days=1), "crop_name": "Original"},
            {**key, "created_at": now, "crop_name": "Newer"},
        ]).inserted_ids
        database.carbon_reports.insert_many([{"farm_id": "farm"}, {"farm_id": "farm"}])
        try:
            with TestClient(main.app):
                assert connection.carbon_reports_collection is not None
                assert connection.otp_collection is not None
                assert "direct_conversation_key" in database.conversations.index_information()
                assert "purge_at_1" in database.otp_collection.index_information()
                assert "irrigation_current_farm_date" in database.irrigation_reports.index_information()
                assert "Could not create index on irrigation_reports" in caplog.text
                assert "Could not create index on carbon_reports" in caplog.text
                assert get_irrigation_reports_by_farm("farm")[0]["_id"] == str(ids[1])
                saved = save_irrigation_report({**key, "created_at": now, "crop_name": "Updated"})
                assert saved == ids[1]
                assert database.irrigation_reports.count_documents(key) == 2
                assert len(get_irrigation_reports_by_farm("farm")) == 1
                with pytest.raises(DuplicateKeyError):
                    database.irrigation_reports.insert_one({**key, "current": True})

                new_key = {**key, "report_date": "2026-01-02"}
                with ThreadPoolExecutor(max_workers=2) as pool:
                    saved = list(pool.map(lambda _: save_irrigation_report({**new_key, "created_at": now}), range(2)))
                assert saved[0] == saved[1]
                assert database.irrigation_reports.count_documents(new_key) == 1
        finally:
            mongo.drop_database(database_name)


def test_cors_defaults_and_explicit_allowlist(api, monkeypatch):
    headers = {"Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "Authorization"}
    for host in ("localhost", "127.0.0.1"):
        for port in (8081, 19006, 3000):
            origin = f"http://{host}:{port}"
            result = api.options("/", headers={**headers, "Origin": origin})
            assert result.headers["Access-Control-Allow-Origin"] == origin
            assert "Access-Control-Allow-Credentials" not in result.headers
    assert api.options("/", headers={**headers, "Origin": "https://third-party.example"}).status_code == 400

    with monkeypatch.context() as patch:
        patch.setenv("CORS_ALLOWED_ORIGINS", " https://app.example , https://other.example ")
        app = reload(main).app
        client = TestClient(app)
        origin = "https://app.example"
        result = client.options("/", headers={**headers, "Origin": origin})
        assert result.status_code == 200 and result.headers["Access-Control-Allow-Origin"] == origin
        assert client.options("/", headers={**headers, "Origin": "http://localhost:8081"}).status_code == 400
    reload(main)
