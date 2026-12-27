from bson import ObjectId

from app.database import connection


def test_recommendations_batch_phone_ownership_and_farms(api, account, monkeypatch):
    mine, headers = account("Current", previous_crops=["Rice"], preferred_language="Tamil")
    unique, _ = account("Unique legacy", phone="+919100000041", uid="+919100000041")
    duplicate, _ = account("Duplicate legacy", phone="+919100000042", uid="+919100000042")
    account("Duplicate buyer", role="buyer", phone="+919100000042")
    blocked, _ = account("Blocked", blocked_users=[mine])
    connection.farms_collection.insert_many([
        {"user_id": ObjectId(mine), "crop_name": "Rice", "location": {"latitude": 11, "longitude": 77}},
        {"user_id": "+919100000041", "crop_name": "Rice", "location": {"latitude": 11, "longitude": 77}},
        {"user_id": "+919100000042", "crop_name": "Rice", "location": {"latitude": 11, "longitude": 77}},
        {"user_id": ObjectId(duplicate), "crop_name": "Pepper"},
        {"user_id": ObjectId(blocked), "crop_name": "Rice"},
    ])

    def deny_candidate_counts(*a, **kw):
        raise AssertionError("Recommendations must batch legacy phone checks")

    monkeypatch.setattr(connection.users_collection, "count_documents", deny_candidate_counts)
    url = "/farmer-connect/recommendations"
    response = api.get(url, headers=headers)
    assert response.status_code == 200, response.text
    results = response.json()["farmers"]
    assert [result["id"] for result in results] == [unique, duplicate]
    assert results[0]["crops"] == ["Rice"] and results[0]["score"] == 100 and results[0]["distance_km"] == 0
    assert results[1]["crops"] == ["Pepper"] and results[1]["score"] == 0
    assert [result["id"] for result in api.get(url, headers=headers, params={"q": "Pepper"}).json()["farmers"]] == [duplicate]
