import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from io import BytesIO

from bson import ObjectId
from PIL import Image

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
    normalized = result["media"]["url"].removeprefix("data:image/jpeg;base64,")
    with Image.open(BytesIO(base64.b64decode(normalized))) as image:
        assert image.format == "JPEG" and image.size == (1200, 800)
    assert api.get("/conversations/unread-count", headers=second).json() == {"count": 1}
    assert api.post(url, headers=second, json={"text": "separate sender", "client_id": client_id}).json()["id"] != result["id"]
    assert api.post(url, headers=first, json={"text": "hello", "client_id": "bad"}).status_code == 422
    assert api.post(url, headers=first, json={"media": {**media, "data": "AAAA"}}).status_code == 422
    assert api.post(url, headers=first, json={"media": {**media, "data": "A" * (3 * 1024 * 1024)}}).status_code == 422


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
