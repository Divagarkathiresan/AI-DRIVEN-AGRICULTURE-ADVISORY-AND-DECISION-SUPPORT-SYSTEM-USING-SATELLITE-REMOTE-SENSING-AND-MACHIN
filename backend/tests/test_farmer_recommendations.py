from bson import ObjectId

from app import farmer_recommendations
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
    assert results[0]["crops"] == ["Rice"] and results[0]["score"] == 100 and results[0]["distance_band"] == "Within 25 km"
    assert results[1]["crops"] == ["Pepper"] and results[1]["score"] == 0
    assert [result["id"] for result in api.get(url, headers=headers, params={"q": "Pepper"}).json()["farmers"]] == [duplicate]


def test_same_coordinate_cells_give_same_score_and_distance_band(api, account):
    mine, headers = account("Current")
    nearby, nearby_headers = account("Nearby")
    url = "/farmer-connect"
    connection.farms_collection.insert_one({"user_id": mine, "location": {"latitude": 11.02, "longitude": 77.02}})
    other = connection.farms_collection.insert_one({"user_id": nearby, "location": {"latitude": 11.23, "longitude": 77.04}})
    first = api.get(f"{url}/recommendations", headers=headers).json()["farmers"][0]
    connection.farms_collection.update_one({"_id": other.inserted_id}, {"$set": {"location": {"latitude": 11.16, "longitude": 76.96}}})
    second = api.get(f"{url}/recommendations", headers=headers).json()["farmers"][0]
    assert first == second and first["distance_band"] == "Within 25 km" and "distance_km" not in first
    assert api.post(f"{url}/requests/{mine.upper()}", headers=headers).status_code == 422
    assert api.post(f"{url}/requests/{nearby.upper()}", headers=headers).status_code == 200
    assert api.post(f"{url}/requests/{nearby}", headers=headers).status_code == 409
    assert api.post(f"{url}/requests/{mine.upper()}/accept", headers=nearby_headers).status_code == 200


def test_suggestions_are_capped_but_keep_connections(api, account, monkeypatch):
    monkeypatch.setattr(farmer_recommendations, "MAX_SUGGESTIONS", 2)
    mine, headers = account("Current", previous_crops=["Rice"])
    for number in range(3):
        account(f"Match {number}", previous_crops=["Rice"])
    pending, sender = account("Zero match", previous_crops=["Pepper"])
    assert api.post(f"/farmer-connect/requests/{mine}", headers=sender).status_code == 200
    farmers = api.get("/farmer-connect/recommendations", headers=headers).json()["farmers"]
    assert len(farmers) == 3
    assert farmers[-1]["id"] == pending and farmers[-1]["connection_status"] == "accept"

    # A connection that ranks high must not use up a suggestion.
    assert api.post(f"/farmer-connect/requests/{farmers[0]['id']}", headers=headers).status_code == 200
    statuses = [farmer["connection_status"] for farmer in api.get("/farmer-connect/recommendations", headers=headers).json()["farmers"]]
    assert sorted(statuses) == ["accept", "connect", "connect", "requested"]
