from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import jwt
from bson import ObjectId

from app import media
from app.auth import _jwt_secret
from app.database import connection
from test_supply_chain import listing_data


BASE = "/supply-chain/equipment"


def equipment():
    now = datetime.now(timezone.utc)
    return {
        "equipment_type": "Tractor", "price": 10, "rental_unit": "day", "location": "Coimbatore",
        "start_at": now.isoformat(), "end_at": (now + timedelta(days=2)).isoformat(),
        "images": [listing_data()["image"]],
    }


def create(api, owner):
    response = api.post(BASE, headers=owner, json=equipment())
    assert response.status_code == 201, response.text
    item = response.json()
    assert item["status"] == "available" and item["requested_by"] is None and item["lent_to"] is None
    return item["id"]


def test_equipment_rejects_past_windows_and_naive_datetimes(api, account):
    _, owner = account("Owner")
    now = datetime.now(timezone.utc)
    data = equipment()
    for update in (
        {"start_at": (now - timedelta(days=2)).isoformat(), "end_at": (now - timedelta(days=1)).isoformat()},
        {"start_at": now.replace(tzinfo=None).isoformat()},
        {"end_at": (now + timedelta(days=1)).replace(tzinfo=None).isoformat()},
        {"end_at": data["start_at"]},
    ):
        response = api.post(BASE, headers=owner, json={**data, **update})
        assert response.status_code == 422, response.text


def test_equipment_serializes_competing_requests_and_owner_approval(api, account):
    _, owner = account("Owner")
    one, first = account("First borrower")
    two, second = account("Second borrower")
    item = create(api, owner)
    base = f"{BASE}/{item}"
    assert api.patch(f"{base}/lend", headers=first).status_code == 404
    assert api.patch(f"{base}/request", headers=owner).status_code == 403
    assert api.get(f"{BASE}/available", headers=first).json()["items"][0]["id"] == item
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda headers: api.patch(f"{base}/request", headers=headers), (first, second)))
    assert sorted(result.status_code for result in responses) == [200, 409]
    winner = 0 if responses[0].is_success else 1
    borrower = [first, second][winner]
    loser = [second, first][winner]
    identity = [{"id": one, "name": "First borrower"}, {"id": two, "name": "Second borrower"}][winner]
    result = responses[winner].json()
    assert result["status"] == "requested" and result["requested_by"] == identity and result["lent_to"] is None
    assert api.get(BASE, headers=owner).json()["items"][0]["requested_by"] == identity
    assert api.get(f"{BASE}/available", headers=loser).json()["items"] == []
    assert api.get(f"{BASE}/lent-to-me", headers=borrower).json()["items"][0]["status"] == "requested"
    assert api.patch(f"{base}/cancel", headers=loser).status_code == 403
    assert api.patch(f"{base}/approve", headers=borrower).status_code == 403

    with ThreadPoolExecutor(max_workers=2) as pool:
        approvals = list(pool.map(lambda _: api.patch(f"{base}/approve", headers=owner), range(2)))
    assert sorted(result.status_code for result in approvals) == [200, 409]
    loan = next(result.json() for result in approvals if result.is_success)
    assert loan["status"] == "lent" and loan["requested_by"] is None and loan["lent_to"] == identity
    assert api.get(f"{BASE}/lent-to-me", headers=borrower).json()["items"][0]["status"] == "lent"
    assert api.patch(f"{base}/cancel", headers=borrower).status_code == 409
    assert api.patch(f"{base}/revoke", headers=owner).status_code == 409
    assert api.patch(f"{base}/return", headers=borrower).status_code == 403

    create(api, owner)
    assert api.delete(BASE, headers=owner).json() == {"deleted": 1, "skipped": 1}
    assert api.patch(f"{base}/return", headers=owner).json()["status"] == "available"


def test_decline_cancel_revoke_and_expire_preserve_legacy_statuses(api, account):
    _, owner = account("Owner")
    borrower_id, borrower = account("Borrower")
    item = create(api, owner)
    base = f"{BASE}/{item}"
    key = {"_id": ObjectId(item)}
    connection.equipment_listings.update_one(key, {"$unset": {"status": ""}})
    for action, actor in (("decline", owner), ("cancel", borrower), ("revoke", owner)):
        assert api.patch(f"{base}/request", headers=borrower).json()["status"] == "requested"
        result = api.patch(f"{base}/{action}", headers=actor)
        assert result.status_code == 200, result.text
        assert result.json()["status"] == ("revoked" if action == "revoke" else "available")
    assert api.patch(f"{base}/request", headers=borrower).status_code == 409

    past = datetime.now(timezone.utc) - timedelta(days=1)
    for status in ("available", "requested", "lent"):
        expired = create(api, owner)
        connection.equipment_listings.update_one({"_id": ObjectId(expired)}, {"$set": {
            "status": status, "end_at": past, "requested_by": borrower_id, "lent_to": borrower_id,
        }})
    assert api.get(f"{BASE}/available", headers=borrower).json()["items"] == []
    loans = api.get(f"{BASE}/lent-to-me", headers=borrower).json()["items"]
    assert len(loans) == 1 and loans[0]["overdue"] and loans[0]["lent_to"]["id"] == borrower_id
    assert api.patch(f"{BASE}/{loans[0]['id']}/return", headers=owner).json()["status"] == "expired"
    statuses = [row["status"] for row in api.get(BASE, headers=owner).json()["items"]]
    assert sorted(statuses) == ["expired", "expired", "expired", "revoked"]

    old_lent = create(api, owner)
    connection.equipment_listings.update_one({"_id": ObjectId(old_lent)}, {"$set": {
        "status": "lent", "active": False, "lent_to": borrower_id,
    }})
    assert api.get(f"{BASE}/lent-to-me", headers=borrower).json()["items"][0]["id"] == old_lent
    assert api.patch(f"{BASE}/{old_lent}/return", headers=owner).json()["status"] == "available"

    old_expired = create(api, owner)
    key = {"_id": ObjectId(old_expired)}
    connection.equipment_listings.update_one(key, {"$set": {"status": "expired", "active": False, "end_at": past}})
    assert api.get(f"{BASE}/{old_expired}", headers=owner).json()["status"] == "expired"
    connection.equipment_listings.update_one(key, {"$set": {"lent_to": borrower_id}})
    assert api.get(f"{BASE}/{old_expired}", headers=borrower).json()["overdue"] is True
    assert api.delete(BASE, headers=owner).json()["skipped"] == 1


def test_equipment_paging_signed_legacy_photos_and_projections(api, account, monkeypatch):
    owner_id, owner = account()
    _, borrower = account()
    now = datetime.now(timezone.utc)
    hour = now.replace(minute=0, second=0, microsecond=0)

    class Clock(datetime):
        minute = 0

        @classmethod
        def now(cls, tz):
            return (hour + timedelta(minutes=cls.minute)).astimezone(tz)

    monkeypatch.setattr(media, "datetime", Clock)
    template = {"farmer_id": owner_id, "equipment_type": "Tractor", "images": [b"first", b"second"],
                "price_minor": 100, "rental_unit": "day", "location": "Coimbatore", "active": True,
                "end_at": now + timedelta(days=1), "created_at": now, "updated_at": now}
    connection.equipment_listings.insert_many([template.copy() for _ in range(51)])
    find = connection.equipment_listings.find

    def projected(query, projection=None, **kwargs):
        assert projection and "images" not in projection and "image_count" in projection
        return find(query, projection, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(connection.equipment_listings, "find", projected)
        first = api.get(BASE, headers=owner).json()
        second = api.get(BASE, headers=owner, params={"page": 2}).json()
        available = api.get(f"{BASE}/available", headers=borrower).json()
        assert api.get(f"{BASE}/lent-to-me", headers=borrower, params={"page": 2}).json() == {"items": [], "has_more": False}
    assert len(first["items"]) == 50 and first["has_more"]
    assert len(second["items"]) == 1 and not second["has_more"]
    assert first["items"][0]["images"] == available["items"][0]["images"]
    assert api.get(BASE, headers=owner, params={"page": 0}).status_code == 422
    item = second["items"][0]
    Clock.minute = 59
    detail = api.get(f"{BASE}/{item['id']}", headers=borrower).json()
    assert detail["images"] == item["images"]
    assert [api.get(url).content for url in detail["images"]] == [b"first", b"second"]
    claims = jwt.decode(detail["images"][0].split("/")[-1], _jwt_secret(), algorithms=["HS256"], audience="media")
    assert claims["iat"] == int(hour.timestamp()) and claims["exp"] == int((hour + timedelta(hours=2)).timestamp())
    expired = jwt.encode({**claims, "exp": claims["iat"]}, _jwt_secret(), algorithm="HS256")
    assert api.get(f"/media/{expired}").status_code == 404
    assert api.delete(BASE, headers=owner).json() == {"deleted": 51, "skipped": 0}
    assert api.get(detail["images"][0]).status_code == 404


def test_equipment_lists_look_up_names_once_per_page(api, account, user_lookups):
    owner_id, owner = account("Owner")
    borrower_id, borrower = account("Borrower")
    items = [create(api, owner) for _ in range(4)]
    for item in items[:3]:
        assert api.patch(f"{BASE}/{item}/request", headers=borrower).status_code == 200
    connection.users_collection.delete_one({"_id": ObjectId(owner_id)})
    user_lookups.clear()
    listed = api.get(f"{BASE}/lent-to-me", headers=borrower).json()["items"]
    assert len(user_lookups) == 2  # the login check and one lookup for the whole page
    assert len(listed) == 3
    assert all(item["requested_by"] == {"id": borrower_id, "name": "Borrower"} for item in listed)
    # A removed account keeps its listings readable.
    assert {item["farmer_name"] for item in listed} == {"Farmer"}


def test_owner_acts_only_on_the_borrower_they_saw(api, account):
    _, owner = account("Owner")
    first_id, first = account("First")
    second_id, second = account("Second")
    base = f"{BASE}/{create(api, owner)}"
    assert api.patch(f"{base}/request", headers=first).status_code == 200
    assert api.patch(f"{base}/cancel", headers=first).status_code == 200
    assert api.patch(f"{base}/request", headers=second).status_code == 200
    for action in ("approve", "decline"):
        assert api.patch(f"{base}/{action}", headers=owner, json={"borrower_id": first_id}).status_code == 409
    approved = api.patch(f"{base}/approve", headers=owner, json={"borrower_id": second_id})
    assert approved.status_code == 200 and approved.json()["lent_to"]["id"] == second_id
    assert api.patch(f"{base}/return", headers=owner, json={"borrower_id": first_id}).status_code == 409
    assert api.patch(f"{base}/return", headers=owner, json={"borrower_id": second_id}).status_code == 200
