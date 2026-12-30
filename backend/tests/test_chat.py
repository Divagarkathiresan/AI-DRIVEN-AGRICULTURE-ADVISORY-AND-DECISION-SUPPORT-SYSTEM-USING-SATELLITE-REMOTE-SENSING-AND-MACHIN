import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from io import BytesIO

from bson import ObjectId
from PIL import Image

from app import conversations
from app.database import connection


def direct(api, headers, participant):
    return api.post("/conversations/direct", headers=headers, json={"participant_id": participant})


def test_direct_key_is_symmetric_and_old_conversations_are_reused(api, account):
    one, first = account("First")
    two, second = account("Second")
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda pair: direct(api, *pair), [(first, two.upper()), (second, one)]))
    assert all(response.status_code == 200 for response in responses)
    conversation_id = responses[0].json()["id"]
    assert responses[1].json()["id"] == conversation_id
    assert direct(api, first, one.upper()).status_code == 422
    stored = connection.conversations.find_one({"_id": ObjectId(conversation_id)})
    assert stored["direct_key"] == ":".join(sorted([one, two]))

    connection.conversations.update_one({"_id": stored["_id"]}, {"$unset": {"direct_key": ""}})
    assert direct(api, first, two).json()["id"] == conversation_id
    assert connection.conversations.count_documents({}) == 1


def test_chat_pagination_marks_only_returned_messages_read(api, account):
    sender, first = account("Sender")
    receiver, second = account("Receiver")
    outsider, outsider_headers = account("Outsider")
    cid = direct(api, first, receiver).json()["id"]
    url = f"/conversations/{cid}/messages"
    created = datetime.now(timezone.utc)
    connection.chat_messages.insert_many([
        {"conversation_id": cid, "sender_id": sender, "sender_name": "Sender", "text": str(index),
         "created_at": created, "unread_by": [receiver]}
        for index in range(205)
    ])
    foreign = direct(api, first, outsider).json()["id"]
    foreign_message = api.post(f"/conversations/{foreign}/messages", headers=first, json={"text": "Elsewhere"}).json()

    count_url = "/conversations/unread-count"
    assert api.get(count_url, headers=second).json() == {"count": 205}
    assert api.get(url, headers=outsider_headers).status_code == 404
    assert api.get(url, headers=second, params={"before": foreign_message["id"]}).status_code == 404
    assert api.get(url, headers=second, params={"before": "bad"}).status_code == 404

    page = api.get(url, headers=second).json()
    assert page["has_more"] is True
    assert [int(message["text"]) for message in page["messages"]] == list(range(5, 205))
    assert api.get(count_url, headers=second).json() == {"count": 5}
    assert api.get("/conversations", headers=second).json()["conversations"][0]["unread_count"] == 5
    next_page = api.get(url, headers=second, params={"before": page["messages"][0]["id"]}).json()
    assert next_page["has_more"] is False
    assert [int(message["text"]) for message in next_page["messages"]] == list(range(5))
    assert api.get(count_url, headers=second).json() == {"count": 0}
    assert api.get(count_url, headers=outsider_headers).json() == {"count": 1}


def test_chat_client_id_is_idempotent_and_photos_are_normalized(api, account):
    _, first = account("Sender")
    other_id, second = account("Receiver")
    cid = direct(api, first, other_id).json()["id"]
    url = f"/conversations/{cid}/messages"
    photo = BytesIO()
    Image.new("RGB", (1500, 1000), "green").save(photo, format="PNG")
    media = {"data": base64.b64encode(photo.getvalue()).decode(), "mime_type": "image/png", "file_name": "photo.png"}
    client_id = "client-test-id-01"
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: api.post(url, headers=first, json={
            "media": media, "client_id": client_id,
        }), range(2)))
    assert all(response.status_code == 200 for response in responses)
    result = responses[0].json()
    assert responses[1].json()["id"] == result["id"]
    assert api.post(url, headers=first, json={"text": "retry", "client_id": client_id}).json()["id"] == result["id"]
    assert result["media"]["mime_type"] == "image/jpeg"
    photo_url = result["media"]["url"]
    assert photo_url.startswith("/media/")
    photo = api.get(photo_url)
    assert photo.headers["cache-control"].startswith("private")
    assert photo.headers["x-content-type-options"] == "nosniff"
    with Image.open(BytesIO(photo.content)) as image:
        assert image.format == "JPEG" and image.size == (1200, 800)
    assert api.get("/conversations/unread-count", headers=second).json() == {"count": 1}
    assert api.post(url, headers=second, json={"text": "separate sender", "client_id": client_id}).json()["id"] != result["id"]
    assert api.post(url, headers=first, json={"text": "hello", "client_id": "bad"}).status_code == 422
    assert api.post(url, headers=first, json={"media": {**media, "data": "AAAA"}}).status_code == 422
    assert api.post(url, headers=first, json={"media": {**media, "data": "A" * (3 * 1024 * 1024)}}).status_code == 422


def test_chat_lists_legacy_photos_without_fetching_bytes(api, account, monkeypatch):
    _, first = account("Sender")
    receiver, second = account("Receiver")
    cid = direct(api, first, receiver).json()["id"]
    messages = f"/conversations/{cid}/messages"
    image = base64.b64encode(b"legacy encoded photo").decode()
    record = {"conversation_id": cid, "sender_id": receiver, "sender_name": "Receiver",
              "created_at": datetime.now(timezone.utc),
              "media": {"mime_type": "image/jpeg", "file_name": "old.jpg", "data": image}}
    identifier = connection.chat_messages.insert_one(record).inserted_id
    find = connection.chat_messages.find

    def projected(query, projection):
        assert projection["media.data"] == 0
        return find(query, projection)

    with monkeypatch.context() as patch:
        patch.setattr(connection.chat_messages, "find", projected)
        photo_url = api.get(messages, headers=first).json()["messages"][0]["media"]["url"]
        assert api.get(messages, headers=second).json()["messages"][0]["media"]["url"] == photo_url
    token = photo_url.split("/")[-1]
    assert api.get(photo_url).content == b"legacy encoded photo"
    assert api.get("/auth/me", headers={"Authorization": f"Bearer {token}"}).status_code == 401
    assert api.get(f"/media/{first['Authorization'].split()[-1]}").status_code == 404
    assert api.get(f"/irrigation-images/{token}").status_code == 404
    connection.chat_messages.delete_one({"_id": identifier})
    assert api.get(photo_url).status_code == 404


def test_leave_group_clears_unread_and_allows_last_member_to_leave(api, account):
    _, owner = account()
    member, other = account()
    _, outsider = account()
    group = api.post("/conversations/group", headers=owner, json={"name": "Growers", "participant_ids": [member]}).json()["id"]
    url = f"/conversations/{group}"
    api.post(f"{url}/messages", headers=owner, json={"text": "Hello"})
    assert api.get("/conversations/unread-count", headers=other).json() == {"count": 1}
    assert api.post(f"{url}/leave", headers=outsider).status_code == 404
    assert api.post(f"{url}/leave", headers=other).status_code == 204
    assert api.get(f"{url}/messages", headers=other).status_code == 404
    assert api.get("/conversations/unread-count", headers=other).json() == {"count": 0}
    assert api.post(f"{url}/leave", headers=owner).status_code == 204
    direct_id = direct(api, owner, member).json()["id"]
    assert api.post(f"/conversations/{direct_id}/leave", headers=owner).status_code == 422


def test_blocks_prevent_chat_creation_and_direct_sends_in_both_directions(api, account):
    one, first = account("First")
    two, second = account("Second")
    cid = direct(api, first, two).json()["id"]
    connection.users_collection.update_one({"_id": ObjectId(two)}, {"$set": {"blocked_users": [one]}})
    assert direct(api, first, two).status_code == 403
    assert direct(api, second, one).status_code == 403
    assert api.post("/conversations/group", headers=first, json={"name": "Group", "participant_ids": [two]}).status_code == 403
    for headers in (first, second):
        assert api.post(f"/conversations/{cid}/messages", headers=headers, json={"text": "blocked"}).status_code == 403
    assert connection.chat_messages.count_documents({}) == 0


def test_chat_list_looks_up_members_once_and_rereading_does_not_write(api, account, monkeypatch, user_lookups):
    mine, me = account("Me")
    others = [account(f"Farmer {number}") for number in range(4)]
    chats = [direct(api, me, identifier).json()["id"] for identifier, _ in others]
    assert api.post(f"/conversations/{chats[0]}/messages", headers=others[0][1], json={"text": "Hello"}).status_code == 200
    user_lookups.clear()
    listed = api.get("/conversations", headers=me).json()["conversations"]
    assert len(user_lookups) == 2  # the login check and one lookup for the whole page
    assert {item["name"] for item in listed} == {f"Farmer {number}" for number in range(4)}
    assert {item["id"]: item["unread_count"] for item in listed} == {chat: int(chat == chats[0]) for chat in chats}

    messages = f"/conversations/{chats[0]}/messages"
    assert api.get(messages, headers=me).status_code == 200
    assert api.get("/conversations/unread-count", headers=me).json() == {"count": 0}

    def no_write(*args, **kwargs):
        raise AssertionError("Reading messages again must not write")

    monkeypatch.setattr(connection.chat_messages, "update_many", no_write)
    assert len(api.get(messages, headers=me).json()["messages"]) == 1


def test_messages_can_be_fetched_without_marking_them_read(api, account):
    _, me = account("Me")
    other_id, other = account("Other")
    cid = direct(api, me, other_id).json()["id"]
    messages = f"/conversations/{cid}/messages"
    assert api.post(messages, headers=other, json={"text": "Rain tomorrow"}).status_code == 200
    seen = api.get(messages, headers=me, params={"mark_read": False}).json()
    assert len(seen["messages"]) == 1 and seen["unread_count"] == 1 and seen["member_count"] == 2
    assert api.get("/conversations/unread-count", headers=me).json() == {"count": 1}
    assert api.get(messages, headers=me).json()["unread_count"] == 0
    assert api.get("/conversations/unread-count", headers=me).json() == {"count": 0}


def test_unread_count_includes_messages_beyond_the_page(api, account, monkeypatch):
    monkeypatch.setattr(conversations, "PAGE_SIZE", 2)
    _, me = account("Me")
    other_id, other = account("Other")
    messages = f"/conversations/{direct(api, me, other_id).json()['id']}/messages"
    for number in range(3):
        assert api.post(messages, headers=other, json={"text": f"Message {number}"}).status_code == 200
    assert api.get(messages, headers=me, params={"mark_read": False}).json()["unread_count"] == 3
    assert api.get(messages, headers=me).json()["unread_count"] == 1
