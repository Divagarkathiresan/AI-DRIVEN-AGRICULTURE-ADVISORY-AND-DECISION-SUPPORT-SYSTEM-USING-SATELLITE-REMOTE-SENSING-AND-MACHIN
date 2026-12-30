"""Account IDs, sessions and who can find a farmer."""

import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

import jwt
from bson import ObjectId

import migrate_account_ids
from app.auth import JWT_ALGORITHM, _jwt_secret, create_access_token
from app.auth_routes import account_id
from app.database import connection
from test_supply_chain import FARMER, assert_status, sign_up


def guessable(phone):
    return ObjectId(sha256(phone.encode()).digest()[:12])


def test_new_account_ids_cannot_be_recomputed_from_the_phone(api, monkeypatch):
    headers = sign_up(api, FARMER, "farmer", "New Farmer")
    identifier = assert_status(api.get("/auth/me", headers=headers), 200)["userId"]
    assert identifier != str(guessable(FARMER))
    assert identifier == str(account_id(FARMER))
    monkeypatch.setenv("JWT_SECRET_KEY", "another-integration-secret-key-of-32-bytes")
    assert identifier != str(account_id(FARMER))


def test_logout_ends_only_this_session(api, account):
    identifier, first = account("Farmer")
    second = {"Authorization": f"Bearer {create_access_token(identifier)}"}
    connection.users_collection.update_one(
        {"_id": ObjectId(identifier)}, {"$set": {"revoked_sessions": [{"id": "old", "expires_at": 1}]}},
    )
    assert api.post("/auth/logout").status_code == 401
    assert api.post("/auth/logout", headers=first).status_code == 204
    for path in ("/auth/me", "/farms"):
        assert api.get(path, headers=first).status_code == 401
        assert api.get(path, headers=second).status_code == 200
    # Entries are kept only as long as the token would have worked.
    ended = connection.users_collection.find_one({"_id": ObjectId(identifier)})["revoked_sessions"]
    claims = jwt.decode(first["Authorization"].split()[1], _jwt_secret(), algorithms=[JWT_ALGORITHM])
    assert ended == [{"id": claims["sid"], "expires_at": claims["exp"]}]


def test_logout_also_ends_sessions_from_before_the_upgrade(api, account):
    identifier, _ = account("Farmer")
    now = datetime.now(timezone.utc)
    token = jwt.encode({"sub": identifier, "userId": identifier, "iat": now, "exp": now + timedelta(minutes=5)},
                       _jwt_secret(), algorithm=JWT_ALGORITHM)
    headers = {"Authorization": f"Bearer {token}"}
    assert api.get("/auth/me", headers=headers).status_code == 200
    assert api.post("/auth/logout", headers=headers).status_code == 204
    assert api.get("/auth/me", headers=headers).status_code == 401


def test_farmers_choose_whether_others_can_find_them(api, account):
    hidden_id, hidden = account("Hidden")
    _, other = account("Other")
    _, buyer = account("Buyer", role="buyer")

    def visible():
        listed = api.get("/conversations/farmers", headers=other).json()["farmers"]
        suggested = api.get("/farmer-connect/recommendations", headers=other).json()["farmers"]
        return [any(item["id"] == hidden_id for item in items) for items in (listed, suggested)]

    assert api.get("/auth/me", headers=hidden).json()["discovery_enabled"] is True
    assert visible() == [True, True]
    assert api.patch("/auth/discovery", headers=buyer, json={"enabled": False}).status_code == 403
    assert api.patch("/auth/discovery", headers=hidden, json={"enabled": False}).json() == {"discovery_enabled": False}
    assert api.get("/auth/me", headers=hidden).json()["discovery_enabled"] is False
    assert visible() == [False, False]
    api.patch("/auth/discovery", headers=hidden, json={"enabled": True})
    assert visible() == [True, True]


def test_blocked_farmers_are_missing_from_the_chat_picker(api, account):
    mine, me = account("Me")
    account("Blocker", blocked_users=[mine])
    account("Blocker with an old record", blocked_users=[ObjectId(mine)])
    blocked, them = account("Blocked")
    connection.users_collection.update_one({"_id": ObjectId(mine)}, {"$set": {"blocked_users": [blocked]}})
    assert api.get("/conversations/farmers", headers=me).json()["farmers"] == []
    assert mine not in [item["id"] for item in api.get("/conversations/farmers", headers=them).json()["farmers"]]
    assert api.get("/farmer-connect/recommendations", headers=me).json()["farmers"] == []


def test_a_hidden_farmers_request_can_still_be_accepted(api, account):
    hidden_id, hidden = account("Hidden", discovery_enabled=False)
    mine, me = account("Me")
    assert api.post(f"/farmer-connect/requests/{mine}", headers=hidden).status_code == 200
    farmers = api.get("/farmer-connect/recommendations", headers=me).json()["farmers"]
    assert [(item["id"], item["connection_status"]) for item in farmers] == [(hidden_id, "accept")]


def test_migration_replaces_guessable_ids_everywhere(api, account, capsys):
    phone = "+919100000077"
    old, new = guessable(phone), account_id(phone)
    before, after = str(old), str(new)
    connection.users_collection.insert_one({"_id": old, "uid": phone, "phone": phone, "name": "Old", "role": "farmer"})
    friend, friend_headers = account("Friend", blocked_users=[before, old])
    now = datetime.now(timezone.utc)
    members = sorted([before, friend])
    connection.farms_collection.insert_many([
        {"user_id": owner, "farm_name": name} for owner, name in ((before, "Text"), (old, "Object"), (phone, "Phone"))
    ])
    connection.predictions_collection.insert_one({"user_id": before})
    connection.crop_listings.insert_one({"farmer_id": before})
    connection.equipment_listings.insert_many([
        {"farmer_id": before}, {"farmer_id": friend, "requested_by": before}, {"farmer_id": friend, "lent_to": before},
    ])
    connection.buyer_orders.insert_many([
        {"farmer_id": before, "buyer_id": "x", "request_id": "1"}, {"farmer_id": "x", "buyer_id": before, "request_id": "2"},
    ])
    connection.order_notifications.insert_one({"recipient_id": before})
    chat = connection.conversations.insert_one({
        "kind": "direct", "direct_key": ":".join(members), "member_ids": members, "created_by": before,
        "created_at": now, "last_message_at": now,
    }).inserted_id
    connection.chat_messages.insert_many([
        {"conversation_id": str(chat), "sender_id": before, "sender_name": "Old", "text": "Hi", "created_at": now, "unread_by": [friend]},
        {"conversation_id": str(chat), "sender_id": friend, "sender_name": "Friend", "text": "Hello", "created_at": now, "unread_by": [before]},
    ])
    connection.otp_collection.insert_one({"_id": phone, "codes": [{"otp": "1", "test_account_id": old}]})
    connection.farmer_connections.insert_one(
        {"_id": ":".join(members), "members": members, "sender_id": before, "status": "accepted", "created_at": now},
    )

    migrate_account_ids.main()
    assert "1 account(s)" in capsys.readouterr().out
    assert connection.users_collection.find_one({"_id": old})

    for _ in range(2):
        migrate_account_ids.main(apply=True)
    database = connection.client[connection.DATABASE_NAME]
    for name in database.list_collection_names():
        for document in database[name].find():
            assert before not in str(document), (name, document)
        assert "migrate_account_ids" not in database[name].index_information()
    headers = {"Authorization": f"Bearer {create_access_token(after)}"}
    assert len(api.get("/farms", headers=headers).json()["farms"]) == 3
    assert api.get("/conversations/unread-count", headers=headers).json() == {"count": 1}
    renamed = sorted([after, friend])
    assert connection.conversations.find_one({"_id": chat})["direct_key"] == ":".join(renamed)
    link = connection.farmer_connections.find_one()
    assert (link["_id"], link["members"], link["sender_id"]) == (":".join(renamed), renamed, after)
    assert connection.users_collection.find_one({"_id": ObjectId(friend)})["blocked_users"] == [after, new]
    assert api.get("/conversations", headers=friend_headers).json()["conversations"][0]["name"] == "Old"


def test_migration_leaves_duplicate_phones_alone(api, capsys):
    phone = "+919100000078"
    old = guessable(phone)
    connection.users_collection.insert_many([
        {"_id": old, "phone": phone, "name": "First"}, {"_id": ObjectId("f" * 24), "phone": phone, "name": "Second"},
    ])
    migrate_account_ids.main(apply=True)
    assert str(old) in capsys.readouterr().out
    assert connection.users_collection.find_one({"_id": old})["name"] == "First"


def test_migration_report_does_not_write(api, mongo_uri):
    database = f"backend_test_{uuid4().hex}"
    script = Path(migrate_account_ids.__file__)
    result = subprocess.run(
        [sys.executable, script.name], cwd=script.parent, capture_output=True, text=True, timeout=60,
        env={**os.environ, "MONGODB_URI": mongo_uri, "DATABASE_NAME": database},
    )
    assert result.returncode == 0, result.stderr
    assert "0 account(s)" in result.stdout
    assert database not in connection.client.list_database_names()
