"""Content-based farmer matching using existing account and farm records."""
import math
import os
from collections import defaultdict
from datetime import datetime, timezone
from typing import Annotated

from bson import ObjectId
from fastapi import APIRouter, Depends, Query, HTTPException
from pymongo.errors import DuplicateKeyError

from .auth import CurrentUser, get_account, require_farmer
from .database import connection as db

router = APIRouter(prefix="/farmer-connect", tags=["farmer connect"])
Farmer = Annotated[CurrentUser, Depends(require_farmer)]
MAX_SUGGESTIONS = 100
MATCH_FIELDS = dict.fromkeys((
    "name", "phone", "uid", "location", "blocked_users", "previous_crops", "farming_method",
    "farming_experience", "preferred_language", "communities",
), 1)
DEFAULT_WEIGHTS = {"location": 30, "current_crop": 30, "previous_crop": 15, "method": 10, "language": 10, "communities": 5}


def weights():
    return {key: max(0.0, float(os.getenv(f"FARMER_MATCH_WEIGHT_{key.upper()}", value))) for key, value in DEFAULT_WEIGHTS.items()}


def terms(value):
    if not value:
        return set()
    if not isinstance(value, list):
        value = [value]
    return {str(item).strip().casefold() for item in value if item and str(item).strip()}


def distance(a, b):
    try:
        lat1, lon1 = float(a["latitude"]), float(a["longitude"])
        lat2, lon2 = float(b["latitude"]), float(b["longitude"])
        if not (-90 <= lat1 <= 90 and -90 <= lat2 <= 90 and -180 <= lon1 <= 180 and -180 <= lon2 <= 180):
            return None
        lat1, lon1, lat2, lon2 = (round(value, 1) for value in (lat1, lon1, lat2, lon2))
        p1, p2 = math.radians(lat1), math.radians(lat2)
        h = math.sin((p2-p1)/2)**2 + math.cos(p1)*math.cos(p2)*math.sin(math.radians(lon2-lon1)/2)**2
        return 12742 * math.asin(math.sqrt(min(1, h)))
    except (TypeError, KeyError, ValueError):
        return None


def distance_band(kilometres):
    if kilometres is None:
        return None
    for limit in (25, 50, 100):
        if kilometres <= limit:
            return f"Within {limit} km"
    return "More than 100 km"


def match_profile(account, farms):
    return {
        "locations": [farm.get("location") for farm in farms if isinstance(farm.get("location"), dict)],
        "current_crop": terms([farm.get("crop_name") for farm in farms]),
        "previous_crop": terms(account.get("previous_crops")),
        "method": terms(account.get("farming_method")),
        "language": terms(account.get("preferred_language")),
        "communities": terms(account.get("communities")),
    }


def similarity(left, right, configured):
    distances = [distance(a, b) for a in left["locations"] for b in right["locations"]]
    distances = [value for value in distances if value is not None]
    nearest = min(distances) if distances else None
    scores = {}
    if nearest is not None:
        scores["location"] = max(0, 1 - nearest / 100)
    for key in ("current_crop", "previous_crop", "method", "language", "communities"):
        if left[key] and right[key]:
            scores[key] = len(left[key] & right[key]) / len(left[key] | right[key])
    total = sum(configured[key] for key in scores)
    score = round(100 * sum(configured[key] * value for key, value in scores.items()) / total) if total else None
    return score, nearest, scores


@router.get("/recommendations")
def recommendations(
    farmer: Farmer, me: Annotated[dict, Depends(get_account)], q: str = Query(default="", max_length=100),
):
    blocked = set(map(str, me.get("blocked_users") or []))
    connections = {item["_id"]: item for item in db.farmer_connections.find({"members": farmer.user_id})}
    # Hiding from discovery must not hide someone who already sent or accepted a request.
    linked = [ObjectId(member) for item in connections.values() for member in item["members"] if member != farmer.user_id]
    candidates = [
        account for account in db.users_collection.find({
            "_id": {"$ne": me["_id"]}, "role": {"$in": ["farmer", None]},
            "$or": [{"discovery_enabled": {"$ne": False}}, {"_id": {"$in": linked}}],
        }, MATCH_FIELDS, batch_size=1000)
        if str(account["_id"]) not in blocked and farmer.user_id not in map(str, account.get("blocked_users") or [])
    ]
    accounts = [me, *candidates]
    phones = {
        account["phone"] for account in accounts
        if account.get("phone") and account.get("uid") == account["phone"]
    }
    unique_phones = {
        entry["_id"] for entry in db.users_collection.aggregate([
            {"$match": {"phone": {"$in": list(phones)}}},
            {"$group": {"_id": "$phone", "count": {"$sum": 1}}},
            {"$match": {"count": 1}},
        ])
    }

    owner_ids = {}
    farm_owners = []
    for account in accounts:
        identifier = account["_id"]
        owners = [str(identifier), identifier]
        phone = account.get("phone")
        if phone in unique_phones and account.get("uid") == phone:
            owners.append(phone)
        farms_owner_keys = set(map(str, owners))
        owner_ids[identifier] = farms_owner_keys
        farm_owners.extend(owners)

    farms_by_owner = defaultdict(list)
    for farm in db.farms_collection.find(
        {"user_id": {"$in": farm_owners}}, {"user_id": 1, "location": 1, "crop_name": 1}, batch_size=1000,
    ):
        farms_by_owner[str(farm["user_id"])].append(farm)

    def farms_for(account):
        return [farm for owner in owner_ids[account["_id"]] for farm in farms_by_owner[owner]]

    own_profile = match_profile(me, farms_for(me))
    configured = weights()
    search = q.strip().casefold()
    result = []
    for account in candidates:
        user_id = str(account["_id"])
        farms = farms_for(account)
        profile = match_profile(account, farms)
        crops = sorted({str(farm.get("crop_name")) for farm in farms if farm.get("crop_name")})
        location = account.get("location") if isinstance(account.get("location"), str) else ""
        name = account.get("name") or "Farmer"
        if search not in " ".join([name, location, *crops]).casefold():
            continue
        score, nearest, factors = similarity(own_profile, profile, configured)
        reasons = []
        if factors.get("current_crop", 0) > 0: reasons.append("Same crop")
        if nearest is not None and nearest <= 25: reasons.append("nearby")
        connection = connections.get(":".join(sorted([farmer.user_id, user_id])))
        status = "connect" if not connection else "connected" if connection["status"] == "accepted" else "requested" if connection["sender_id"] == farmer.user_id else "accept"
        result.append({"id": user_id, "name": name, "location": location, "distance_band": distance_band(nearest), "crops": crops, "farming_method": account.get("farming_method"), "experience": account.get("farming_experience"), "score": score, "same_crop": factors.get("current_crop", 0) > 0, "connection_status": status, "reason": " and ".join(reasons) if reasons else "Suggested farmer"})
    result.sort(key=lambda item: (item["score"] is not None, item["score"] or 0), reverse=True)
    # Existing connections and requests always stay in the list and do not use up suggestions.
    suggestions = [item["id"] for item in result if item["connection_status"] == "connect"]
    dropped = set(suggestions[MAX_SUGGESTIONS:])
    return {"farmers": [item for item in result if item["id"] not in dropped]}


@router.post("/requests/{target_id}")
def request_connection(target_id: str, farmer: Farmer):
    if not ObjectId.is_valid(target_id):
        raise HTTPException(422, "Choose another farmer.")
    target_id = str(ObjectId(target_id))
    if target_id == farmer.user_id:
        raise HTTPException(422, "Choose another farmer.")
    target = db.users_collection.find_one({"_id": ObjectId(target_id), "role": {"$in": ["farmer", None]}, "discovery_enabled": {"$ne": False}})
    me = db.users_collection.find_one({"_id": ObjectId(farmer.user_id)})
    if not target or target_id in me.get("blocked_users", []) or farmer.user_id in target.get("blocked_users", []):
        raise HTTPException(404, "Farmer unavailable.")
    members = sorted([farmer.user_id, target_id])
    try:
        db.farmer_connections.insert_one({"_id": ":".join(members), "members": members, "sender_id": farmer.user_id, "status": "pending", "created_at": datetime.now(timezone.utc)})
    except DuplicateKeyError:
        raise HTTPException(409, "A connection or request already exists.")
    return {"status": "requested"}


@router.post("/requests/{target_id}/accept")
def accept_connection(target_id: str, farmer: Farmer):
    if not ObjectId.is_valid(target_id):
        raise HTTPException(404, "Pending request not found.")
    target_id = str(ObjectId(target_id))
    pair = ":".join(sorted([farmer.user_id, target_id]))
    result = db.farmer_connections.update_one({"_id": pair, "members": farmer.user_id, "sender_id": target_id, "status": "pending"}, {"$set": {"status": "accepted"}})
    if not result.modified_count:
        raise HTTPException(404, "Pending request not found.")
    return {"status": "connected"}
