from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from bson import ObjectId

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
    assert api.get(f"{BASE}/lent-to-me", headers=borrower).json()["items"] == []
    statuses = [row["status"] for row in api.get(BASE, headers=owner).json()["items"]]
    assert sorted(statuses) == ["expired", "expired", "expired", "revoked"]

    old_lent = create(api, owner)
    connection.equipment_listings.update_one({"_id": ObjectId(old_lent)}, {"$set": {
        "status": "lent", "active": False, "lent_to": borrower_id,
    }})
    assert api.get(f"{BASE}/lent-to-me", headers=borrower).json()["items"][0]["id"] == old_lent
    assert api.patch(f"{BASE}/{old_lent}/return", headers=owner).json()["status"] == "available"
