"""Listings, marketplace, and transactional order management."""

import base64
import binascii
import re
from datetime import datetime, timezone
from io import BytesIO
from typing import Annotated, Literal
from urllib.parse import urlencode

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from PIL import Image, ImageOps, UnidentifiedImageError
from pymongo import ReturnDocument, UpdateMany
from pymongo.errors import DuplicateKeyError, OperationFailure
from pymongo.write_concern import WriteConcern
import requests

from .auth import CurrentUser, account_role, get_account, require_buyer, require_farmer
from .database import connection as db
from .media import media_url
from .supply_chain_schemas import (
    MAX_IMAGE_BYTES,
    MAX_QUANTITY,
    PRICE_SCALE,
    QUANTITY_SCALE,
    ListingCreate,
    ListingEdit,
    EquipmentChange,
    EquipmentCreate,
    OrderCreate,
    OrderUpdate,
    NotificationsRead,
    PriceSuggestionRequest,
    Price,
)

router = APIRouter(prefix="/supply-chain", tags=["supply chain"])
Farmer = Annotated[CurrentUser, Depends(require_farmer)]
Buyer = Annotated[dict, Depends(require_buyer)]
Account = Annotated[dict, Depends(get_account)]
Page = Annotated[int, Query(ge=1, le=10000)]
EquipmentPage = Annotated[int, Query(ge=1)]
PAGE_SIZE = 24
EQUIPMENT_PAGE_SIZE = 50
EQUIPMENT_PROJECTION = {
    field: 1 for field in (
        "farmer_id", "equipment_type", "price_minor", "rental_unit", "location", "start_at", "end_at",
        "active", "status", "requested_by", "lent_to", "created_at", "updated_at",
    )
}
EQUIPMENT_PROJECTION["image_count"] = {"$size": {"$ifNull": ["$images", []]}}
AVAILABLE_EQUIPMENT = [{"status": "available"}, {"status": {"$exists": False}, "active": True}]
VISIBLE = {"removed": False, "available": True, "stock": {"$gt": 0}}
FARMER_TRANSITIONS = {
    "Pending": {"Accepted", "Rejected"},
    "Accepted": {"Processing", "Cancelled"},
    "Processing": {"Completed", "Cancelled"},
}
BUYER_TRANSITIONS = {"Pending": {"Cancelled"}}
SORT_FIELDS = {"newest": "created_at", "crop": "crop_name", "price": "price_minor",
               "quality": "quality", "location": "location"}
MANDI_API_URL = "https://api.dharun.dev/v1/mandi"
NOMINATIM_REVERSE_URL = "https://nominatim.openstreetmap.org/reverse"
UNIT_KILOGRAMS = {
    "g": 0.001, "gram": 0.001, "grams": 0.001,
    "kg": 1, "kgs": 1, "kilogram": 1, "kilograms": 1,
    "q": 100, "quintal": 100, "quintals": 100,
    "t": 1000, "ton": 1000, "tons": 1000, "tonne": 1000, "tonnes": 1000,
}


def order_notification_response(document: dict):
    return {
        "id": str(document["_id"]), "order_id": document["order_id"], "status": document["status"],
        "title": document["title"], "message": document["message"], "read": document["read"],
        "created_at": document["created_at"],
    }


def add_order_notifications(order: dict, status: str, now: datetime, session):
    crop = f"{order['crop_name']} · {order['variety']}"
    if status == "Pending":
        whole, thousandths = divmod(order["quantity_units"], QUANTITY_SCALE)
        quantity = f"{whole}.{thousandths:03d}".rstrip("0").rstrip(".")
        messages = {
            order["buyer_id"]: ("Order placed", f"Your order for {crop} has been sent to the farmer."),
            order["farmer_id"]: ("New order received", f"A buyer ordered {quantity} {order['unit']} of {crop}."),
        }
    else:
        messages = {
            order["buyer_id"]: (f"Order {status.lower()}", f"Your order for {crop} is now {status.lower()}"),
            order["farmer_id"]: (f"Order {status.lower()}", f"The order for {crop} is now {status.lower()}"),
        }
    db.order_notifications.insert_many([
        {"recipient_id": recipient_id, "order_id": str(order["_id"]), "status": status,
         "title": title, "message": message, "read": False, "created_at": now}
        for recipient_id, (title, message) in messages.items()
    ], session=session)


def object_id(value: str):
    if not ObjectId.is_valid(value):
        raise HTTPException(status_code=404, detail="Resource not found")
    return ObjectId(value)


def farm_market_location(farm: dict) -> tuple[str, str]:
    """Return cached administrative location, resolving old coordinate-only farms once."""
    cached = farm.get("market_location") or {}
    if cached.get("state") and cached.get("district"):
        return cached["state"], cached["district"]

    location = farm.get("location") or {}
    try:
        latitude, longitude = float(location["latitude"]), float(location["longitude"])
        response = requests.get(
            NOMINATIM_REVERSE_URL,
            params={"lat": latitude, "lon": longitude, "format": "jsonv2", "zoom": 10},
            headers={"User-Agent": "SmartAgricultureAdvisory/1.0"}, timeout=5,
        )
        response.raise_for_status()
        address = response.json().get("address", {})
        state = address.get("state") or address.get("state_district")
        district = address.get("state_district") or address.get("county") or address.get("district")
        if not state or not district:
            raise ValueError("State or district was not returned")
    except (KeyError, TypeError, ValueError, requests.RequestException) as error:
        raise HTTPException(status_code=422, detail="We could not determine the selected farm's state and district for a mandi price lookup.") from error

    db.farms_collection.update_one({"_id": farm["_id"]}, {"$set": {"market_location": {"state": state, "district": district}}})
    return state, district


def mandi_records(commodity: str, state: str, district: str | None = None) -> list[dict]:
    """Fetch every price record returned by the Dharun mandi endpoint."""
    request_params = {
        "commodity": commodity,
        "state": state,
        **({"district": district} if district else {}),
    }
    request_url = f"{MANDI_API_URL}?{urlencode(request_params)}"
    try:
        response = requests.get(request_url, timeout=10)
        response.raise_for_status()
        payload = response.json()
    except (ValueError, requests.RequestException) as error:
        raise HTTPException(status_code=502, detail="Unable to retrieve mandi prices. Please try again shortly.") from error
    return payload.get("data", []) if isinstance(payload, dict) else []


def average_modal_price(records: list[dict]) -> float | None:
    """Dharun returns modal_price in rupees per quintal."""
    prices = []
    for record in records:
        try:
            price = float(record["modal_price"])
            if price > 0:
                prices.append(price)
        except (KeyError, TypeError, ValueError):
            continue
    return sum(prices) / len(prices) if prices else None


def suggested_price(data: PriceSuggestionRequest, farmer: CurrentUser) -> float:
    farm = db.farms_collection.find_one({"_id": object_id(data.farm_id)})
    if not farm:
        raise HTTPException(status_code=404, detail="Selected farm not found.")
    if str(farm.get("user_id")) not in farmer.farm_owner_ids:
        raise HTTPException(status_code=403, detail="You do not have access to the selected farm.")
    unit_kg = UNIT_KILOGRAMS.get(data.unit.lower().replace(" ", ""))
    if unit_kg is None:
        raise HTTPException(status_code=422, detail="Mandi prices can be converted only to grams, kilograms, quintals, or tonnes.")
    state, farm_district = farm_market_location(farm)
    # The listing's existing Location value represents the District sent to the
    # price API. Keep the farm-derived value as a safe fallback for older calls.
    district = data.location.strip() or farm_district
    # Average every returned modal_price. District data is preferred; state
    # data is only used if there are no district records.
    for location_district in (district, None):
        records = mandi_records(data.crop_name, state, location_district)
        average_per_quintal = average_modal_price(records)
        if average_per_quintal is not None:
            price = round(average_per_quintal * unit_kg / 100, 2)
            if price <= 0:
                raise HTTPException(status_code=422, detail="The mandi price for this unit is below one paisa. Choose a larger unit.")
            return price
    raise HTTPException(status_code=404, detail="No current mandi price is available for this crop in the selected farm's district or state.")


def normalize_image(encoded: str) -> bytes:
    try:
        if len(encoded) > 4 * ((MAX_IMAGE_BYTES + 2) // 3):
            raise ValueError("Image too large")
        raw = base64.b64decode(encoded, validate=True)
        if len(raw) > MAX_IMAGE_BYTES:
            raise ValueError("Image too large")
        with Image.open(BytesIO(raw), formats=["JPEG", "PNG", "WEBP"]) as image:
            if image.width * image.height > 12_000_000 or (
                image.format != "MPO" and getattr(image, "is_animated", False)
            ):
                raise ValueError("Unsupported image")
            image = ImageOps.exif_transpose(image)
            image.thumbnail((1200, 1200))
            output = BytesIO()
            image.convert("RGB").save(output, format="JPEG", quality=82)
            return output.getvalue()
    except (binascii.Error, UnidentifiedImageError, OSError, ValueError, SyntaxError, Image.DecompressionBombError) as error:
        raise HTTPException(status_code=422, detail="Use a valid JPEG, PNG, or WebP image up to 2 MB and 12 megapixels.") from error


def listing_fields(data: ListingCreate | ListingEdit):
    fields = data.model_dump(exclude={"image", "version", "quantity", "price"})
    fields["stock"] = int(data.quantity * QUANTITY_SCALE)
    fields["price_minor"] = int(data.price * PRICE_SCALE)
    fields["updated_at"] = datetime.now(timezone.utc)
    if data.image is not None:
        fields["image"] = normalize_image(data.image)
    return fields


def listing_response(document: dict):
    fields = ("crop_name", "variety", "description", "quality", "unit", "location",
              "available", "version", "created_at", "updated_at", "farmer_id")
    return {
        **{field: document[field] for field in fields},
        "id": str(document["_id"]),
        "quantity": document["stock"] / QUANTITY_SCALE,
        "price": document["price_minor"] / PRICE_SCALE,
    }


def farmer_listing_response(document: dict):
    return {**listing_response(document), "reserved": document.get("reserved", 0) / QUANTITY_SCALE}


def equipment_names(documents):
    ids = {
        ObjectId(value) for document in documents
        for value in (document["farmer_id"], document.get("requested_by"), document.get("lent_to"))
        if value and ObjectId.is_valid(value)
    }
    if not ids:
        return {}
    accounts = db.users_collection.find({"_id": {"$in": list(ids)}}, {"name": 1})
    return {str(account["_id"]): account.get("name", "Farmer") for account in accounts}


def equipment_party(user_id, names):
    return {"id": user_id, "name": names.get(user_id, "Farmer")} if user_id else None


def equipment_response(document: dict, names=None):
    names = equipment_names([document]) if names is None else names
    status = document.get("status", "available" if document.get("active") else "revoked")
    end_at = document.get("end_at")
    return {
        "id": str(document["_id"]),
        "equipment_type": document["equipment_type"],
        "price": document["price_minor"] / PRICE_SCALE,
        "rental_unit": document["rental_unit"],
        "location": document["location"],
        "start_at": document.get("start_at"),
        "end_at": end_at,
        "active": status == "available",
        "status": status,
        "overdue": status == "lent" and end_at is not None and end_at <= datetime.now(timezone.utc),
        "requested_by": equipment_party(document.get("requested_by"), names) if status == "requested" else None,
        "lent_to": equipment_party(document.get("lent_to"), names) if status == "lent" else None,
        "created_at": document["created_at"],
        "updated_at": document["updated_at"],
        "images": [media_url("equipment", document["_id"], index) for index in range(document["image_count"])],
    }


def expire_equipment():
    now = datetime.now(timezone.utc)
    db.equipment_listings.bulk_write([
        UpdateMany(
            {"status": "expired", "lent_to": {"$type": "string", "$ne": ""}},
            {"$set": {"status": "lent", "active": False, "updated_at": now}, "$unset": {"requested_by": ""}},
        ),
        UpdateMany(
            {
                "end_at": {"$lte": now},
                "$or": [
                    {"status": {"$in": ["available", "requested"]}},
                    {"status": {"$exists": False}, "active": True},
                ],
            },
            {"$set": {"active": False, "status": "expired", "updated_at": now},
             "$unset": {"requested_by": "", "lent_to": ""}},
        ),
    ])


@router.post("/price-suggestion")
def price_suggestion(data: PriceSuggestionRequest, farmer: Farmer):
    return {"price": suggested_price(data, farmer)}


@router.post("/equipment", status_code=201)
def create_equipment_listing(data: EquipmentCreate, farmer: Farmer):
    if data.end_at <= data.start_at:
        raise HTTPException(status_code=422, detail="The equipment end time must be after its start time.")
    now = datetime.now(timezone.utc)
    if data.end_at <= now:
        raise HTTPException(status_code=422, detail="The equipment window must end in the future.")
    equipment = {
        "farmer_id": farmer.user_id,
        "equipment_type": data.equipment_type,
        "price_minor": int(data.price * PRICE_SCALE),
        "rental_unit": data.rental_unit,
        "location": data.location,
        "start_at": data.start_at,
        "end_at": data.end_at,
        "images": [normalize_image(image) for image in data.images],
        "active": True,
        "status": "available",
        "created_at": now,
        "updated_at": now,
    }
    db.equipment_listings.insert_one(equipment)
    return equipment_response({**equipment, "image_count": len(equipment["images"])})


def equipment_with_owner(item, names=None):
    names = equipment_names([item]) if names is None else names
    return {**equipment_response(item, names), "farmer_name": equipment_party(item["farmer_id"], names)["name"]}


def equipment_page(query, page, serialize, *, sort_by="created_at"):
    cursor = db.equipment_listings.find(query, EQUIPMENT_PROJECTION).sort([(sort_by, -1), ("_id", -1)])
    result = page_results(cursor, page, dict, size=EQUIPMENT_PAGE_SIZE)
    names = equipment_names(result["items"])
    return {**result, "items": [serialize(item, names) for item in result["items"]]}


@router.get("/equipment")
def farmer_equipment_listings(farmer: Farmer, page: EquipmentPage = 1):
    expire_equipment()
    return equipment_page({"farmer_id": farmer.user_id}, page, equipment_response)


@router.get("/equipment/available")
def available_equipment_listings(
    farmer: Farmer,
    equipment_type: Annotated[str, Query(max_length=120)] = "",
    location: Annotated[str, Query(max_length=120)] = "",
    page: EquipmentPage = 1,
):
    expire_equipment()
    query = {
        "farmer_id": {"$ne": farmer.user_id}, "end_at": {"$gt": datetime.now(timezone.utc)},
        "$or": AVAILABLE_EQUIPMENT,
    }
    for field, value in (("equipment_type", equipment_type), ("location", location)):
        if value.strip():
            query[field] = {"$regex": re.escape(value.strip()), "$options": "i"}
    return equipment_page(query, page, equipment_with_owner)


@router.get("/equipment/lent-to-me")
def equipment_lent_to_farmer(farmer: Farmer, page: EquipmentPage = 1):
    expire_equipment()
    query = {"$or": [
        {"requested_by": farmer.user_id, "status": "requested"},
        {"lent_to": farmer.user_id, "status": "lent"},
    ]}
    return equipment_page(query, page, equipment_with_owner, sort_by="updated_at")


@router.get("/equipment/{equipment_id}")
def equipment_detail(equipment_id: str, farmer: Farmer):
    identifier = object_id(equipment_id)
    expire_equipment()
    item = db.equipment_listings.find_one({"_id": identifier, "$or": [
        {"farmer_id": farmer.user_id},
        {"requested_by": farmer.user_id, "status": "requested"},
        {"lent_to": farmer.user_id, "status": "lent"},
        {"$or": AVAILABLE_EQUIPMENT, "end_at": {"$gt": datetime.now(timezone.utc)}},
    ]}, EQUIPMENT_PROJECTION)
    if not item:
        raise HTTPException(404, "Equipment listing not found.")
    return equipment_with_owner(item)


EQUIPMENT_TRANSITIONS = {
    "request": (("available",), "requested"),
    "approve": (("requested",), "lent"),
    "decline": (("requested",), "available"),
    "return": (("lent",), "available"),
    "cancel": (("requested",), "available"),
    "revoke": (("available", "requested"), "revoked"),
}


def change_equipment(equipment_id: str, farmer: CurrentUser, action: str, borrower_id: str | None = None):
    identifier = object_id(equipment_id)
    expire_equipment()
    current, target = EQUIPMENT_TRANSITIONS[action]
    now = datetime.now(timezone.utc)
    owner = farmer.user_id
    query = {"_id": identifier}
    if action != "return":
        query["end_at"] = {"$gt": now}
    states = [{"status": {"$in": current}}]
    if "available" in current:
        states.append({"status": {"$exists": False}, "active": True})
    query["$or"] = states
    if action == "request":
        query["farmer_id"] = {"$ne": owner}
    elif action == "cancel":
        query["requested_by"] = owner
    else:
        query["farmer_id"] = owner
        if borrower_id is not None:
            query["lent_to" if action == "return" else "requested_by"] = borrower_id

    update = {
        "status": target, "active": target == "available", "updated_at": now,
        "requested_by": owner if action == "request" else "$$REMOVE",
        "lent_to": "$requested_by" if action == "approve" else "$$REMOVE",
    }
    if action == "return":
        in_window = {"$gt": ["$end_at", now]}
        update.update(status={"$cond": [in_window, "available", "expired"]}, active=in_window)
    changed = db.equipment_listings.find_one_and_update(
        query, [{"$set": update}], projection=EQUIPMENT_PROJECTION, return_document=ReturnDocument.AFTER,
    )
    if changed:
        return equipment_response(changed)

    item = db.equipment_listings.find_one({"_id": identifier}, {"farmer_id": 1, "requested_by": 1, "status": 1})
    if not item:
        raise HTTPException(status_code=404, detail="Equipment listing not found.")
    if action == "request":
        authorized = item["farmer_id"] != owner
    elif action == "cancel":
        authorized = item.get("requested_by") in (None, owner)
    else:
        authorized = item["farmer_id"] == owner
    if not authorized:
        raise HTTPException(status_code=403, detail="You cannot make that equipment status change.")
    raise HTTPException(status_code=409, detail="That equipment status change is no longer available.")


@router.patch("/equipment/{equipment_id}/request")
def request_equipment(equipment_id: str, farmer: Farmer):
    return change_equipment(equipment_id, farmer, "request")


@router.patch("/equipment/{equipment_id}/approve")
def approve_equipment(equipment_id: str, farmer: Farmer, data: EquipmentChange | None = None):
    return change_equipment(equipment_id, farmer, "approve", data and data.borrower_id)


@router.patch("/equipment/{equipment_id}/decline")
def decline_equipment(equipment_id: str, farmer: Farmer, data: EquipmentChange | None = None):
    return change_equipment(equipment_id, farmer, "decline", data and data.borrower_id)


@router.patch("/equipment/{equipment_id}/return")
def return_equipment(equipment_id: str, farmer: Farmer, data: EquipmentChange | None = None):
    return change_equipment(equipment_id, farmer, "return", data and data.borrower_id)


@router.patch("/equipment/{equipment_id}/cancel")
def cancel_equipment(equipment_id: str, farmer: Farmer):
    return change_equipment(equipment_id, farmer, "cancel")


@router.patch("/equipment/{equipment_id}/revoke")
def revoke_equipment(equipment_id: str, farmer: Farmer):
    return change_equipment(equipment_id, farmer, "revoke")


@router.delete("/equipment", status_code=200)
def remove_all_equipment_listings(farmer: Farmer):
    expire_equipment()
    owner = {"farmer_id": farmer.user_id}

    def remove(session):
        skipped = db.equipment_listings.count_documents({**owner, "status": "lent"}, session=session)
        result = db.equipment_listings.delete_many({**owner, "status": {"$ne": "lent"}}, session=session)
        return {"deleted": result.deleted_count, "skipped": skipped}

    return run_transaction(remove)


def order_response(document: dict):
    fields = ("buyer_id", "farmer_id", "listing_id", "crop_name", "variety", "unit",
              "location", "status", "history", "buyer", "farmer", "created_at", "updated_at")
    return {
        **{field: document[field] for field in fields},
        "delivery_address": document.get("delivery_address", "Not provided"),
        "id": str(document["_id"]),
        "quantity": document["quantity_units"] / QUANTITY_SCALE,
        "unit_price": document["price_minor"] / PRICE_SCALE,
        "total_price": document["total_minor"] / PRICE_SCALE,
    }


def page_results(cursor, page: int, serialize, *, size=PAGE_SIZE):
    offset = (page - 1) * size
    documents = list(cursor.skip(offset).limit(size + 1)) if offset < 2**63 else []
    return {"items": [serialize(doc) for doc in documents[:size]], "has_more": len(documents) > size}


def contact(account: dict):
    return {"name": account.get("name", ""), "phone": account.get("phone", ""), "location": account.get("location", "")}


def party_view(role: str, user_id: str):
    if role == "farmer":
        return {"farmer_id": user_id}
    if role == "buyer":
        return {"buyer_id": user_id}
    raise HTTPException(status_code=403, detail="Supply chain account required")


def run_transaction(callback):
    try:
        with db.client.start_session() as session:
            return session.with_transaction(callback, write_concern=WriteConcern("majority"))
    except OperationFailure as error:
        if error.code == 20:
            raise HTTPException(status_code=503, detail="Order changes require a MongoDB replica set.") from error
        raise


@router.post("/listings", status_code=201)
def create_listing(data: ListingCreate, farmer: Farmer):
    fields = listing_fields(data)
    listing = {
        **fields, "farmer_id": farmer.user_id, "removed": False, "version": 1, "reserved": 0,
        "created_at": fields["updated_at"],
    }
    db.crop_listings.insert_one(listing)
    return farmer_listing_response(listing)


@router.get("/listings")
def farmer_listings(farmer: Farmer, page: Page = 1):
    cursor = db.crop_listings.find(
        {"farmer_id": farmer.user_id, "removed": False}, {"image": 0}
    ).sort([("created_at", -1), ("_id", -1)])
    return page_results(cursor, page, farmer_listing_response)


@router.put("/listings/{listing_id}")
def edit_listing(listing_id: str, data: ListingEdit, farmer: Farmer):
    owned = {"_id": object_id(listing_id), "farmer_id": farmer.user_id, "removed": False}
    listing = db.crop_listings.find_one(owned, {"image": 0})
    if not listing:
        raise HTTPException(status_code=404, detail="Listing not found")
    if listing["version"] != data.version:
        raise HTTPException(status_code=409, detail="Listing changed. Reload it before editing.")
    fields = listing_fields(data)
    # Cancelled orders return their stock to this listing, so it must still be the same product.
    if listing["reserved"] and any(
        fields[name] != listing[name] for name in ("crop_name", "variety", "quality", "unit")
    ):
        raise HTTPException(status_code=409, detail="Finish open orders before changing the crop, variety, quality or unit.")
    if fields["stock"] + listing["reserved"] > MAX_QUANTITY * QUANTITY_SCALE:
        raise HTTPException(status_code=422, detail="Available and reserved stock together exceed the stock limit.")

    updated = db.crop_listings.find_one_and_update(
        {**owned, "version": data.version}, {"$set": fields, "$inc": {"version": 1}},
        projection={"image": 0}, return_document=ReturnDocument.AFTER,
    )
    if not updated:
        raise HTTPException(status_code=409, detail="Listing changed. Reload it before editing.")
    return farmer_listing_response(updated)


@router.delete("/listings/{listing_id}", status_code=204)
def remove_listing(listing_id: str, farmer: Farmer):
    owned = {"_id": object_id(listing_id), "farmer_id": farmer.user_id}
    result = db.crop_listings.update_one(
        {**owned, "removed": False},
        {"$set": {"removed": True, "available": False, "updated_at": datetime.now(timezone.utc)},
         "$inc": {"version": 1}},
    )
    if result.matched_count == 0 and not db.crop_listings.find_one(owned, {"_id": 1}):
        raise HTTPException(status_code=404, detail="Listing not found")
    return Response(status_code=204)


@router.get("/marketplace")
def marketplace(
    buyer: Buyer,
    crop: Annotated[str, Query(max_length=120)] = "",
    quality: Annotated[str, Query(max_length=120)] = "",
    location: Annotated[str, Query(max_length=120)] = "",
    min_price: Price | None = None,
    max_price: Price | None = None,
    sort: Literal["newest", "crop", "price", "quality", "location"] = "newest",
    direction: Literal["asc", "desc"] = "desc",
    page: Page = 1,
):
    query = dict(VISIBLE)
    if crop.strip():
        pattern = {"$regex": re.escape(crop.strip()), "$options": "i"}
        query["$or"] = [{"crop_name": pattern}, {"variety": pattern}]
    for field, value in (("quality", quality), ("location", location)):
        if value.strip():
            query[field] = {"$regex": re.escape(value.strip()), "$options": "i"}
    if min_price is not None and max_price is not None and min_price > max_price:
        raise HTTPException(status_code=422, detail="Maximum price must be at least the minimum price.")
    price_range = {}
    if min_price is not None:
        price_range["$gte"] = int(min_price * PRICE_SCALE)
    if max_price is not None:
        price_range["$lte"] = int(max_price * PRICE_SCALE)
    if price_range:
        query["price_minor"] = price_range

    order = 1 if direction == "asc" else -1
    cursor = db.crop_listings.find(query, {"image": 0}).sort([(SORT_FIELDS[sort], order), ("_id", order)])
    return page_results(cursor, page, listing_response)


@router.get("/marketplace/{listing_id}")
def marketplace_detail(listing_id: str, buyer: Buyer):
    listing = db.crop_listings.find_one({"_id": object_id(listing_id), **VISIBLE})
    if not listing:
        raise HTTPException(status_code=404, detail="This listing is no longer available.")
    farmer = db.users_collection.find_one({"_id": object_id(listing["farmer_id"])}, {"name": 1})
    image = base64.b64encode(listing["image"]).decode("ascii")
    return {
        **listing_response(listing),
        "image": f"data:image/jpeg;base64,{image}",
        "farmer": {"name": (farmer or {}).get("name", ""), "location": listing["location"]},
    }


@router.get("/orders")
def list_orders(account: Account, page: Page = 1, history: bool = False):
    query = party_view(account_role(account), str(account["_id"]))
    terminal = ["Completed", "Rejected", "Cancelled"]
    query["status"] = {"$in" if history else "$nin": terminal}
    cursor = db.buyer_orders.find(query).sort([("created_at", -1), ("_id", -1)])
    return page_results(cursor, page, order_response)


@router.get("/notifications")
def list_order_notifications(account: Account, page: Page = 1):
    mine = {"recipient_id": str(account["_id"])}
    cursor = db.order_notifications.find(mine).sort([("created_at", -1), ("_id", -1)])
    return {
        **page_results(cursor, page, order_notification_response),
        "unread_count": db.order_notifications.count_documents({**mine, "read": False}),
    }


@router.patch("/notifications/read")
def mark_order_notifications_read(account: Account, data: NotificationsRead | None = None):
    query = {"recipient_id": str(account["_id"]), "read": False}
    if data is not None and data.ids is not None:
        query["_id"] = {"$in": [object_id(value) for value in data.ids]}
    db.order_notifications.update_many(query, {"$set": {"read": True}})
    return Response(status_code=204)


@router.delete("/notifications", status_code=204)
def clear_order_notifications(account: Account):
    db.order_notifications.delete_many({"recipient_id": str(account["_id"])})
    return Response(status_code=204)


@router.post("/orders", status_code=201)
def place_order(data: OrderCreate, buyer: Buyer):
    listing_id = object_id(data.listing_id)
    units = int(data.quantity * QUANTITY_SCALE)
    expected_price = int(data.expected_price * PRICE_SCALE)
    expected_product = {
        name: value for name in ("crop_name", "variety", "quality")
        if (value := getattr(data, f"expected_{name}")) is not None
    }
    request = {"buyer_id": str(buyer["_id"]), "request_id": data.request_id}

    def verify_replay(order):
        if (order["listing_id"] != str(listing_id) or order["quantity_units"] != units
                or order["price_minor"] != expected_price or order["unit"] != data.expected_unit
                or order.get("delivery_address") != data.delivery_address):
            raise HTTPException(status_code=409, detail="Order request ID is already in use.")
        return order

    def reserve(session):
        existing = db.buyer_orders.find_one(request, session=session)
        if existing:
            return verify_replay(existing)
        now = datetime.now(timezone.utc)
        listing = db.crop_listings.find_one_and_update(
            {"_id": listing_id, **VISIBLE, "stock": {"$gte": units},
             "price_minor": expected_price, "unit": data.expected_unit, **expected_product},
            {"$inc": {"stock": -units, "reserved": units, "version": 1}, "$set": {"updated_at": now}},
            projection={"image": 0}, session=session,
        )
        if not listing:
            raise HTTPException(status_code=409, detail="The product, stock, or price changed. Refresh the listing.")
        farmer = db.users_collection.find_one({"_id": object_id(listing["farmer_id"])}, session=session)
        if not farmer or account_role(farmer) != "farmer":
            raise HTTPException(status_code=409, detail="Seller account is unavailable.")

        order = {
            **request, **{field: listing[field] for field in ("farmer_id", "crop_name", "variety", "unit", "location", "price_minor")},
            "listing_id": str(listing_id), "quantity_units": units,
            "delivery_address": data.delivery_address,
            "total_minor": (listing["price_minor"] * units + QUANTITY_SCALE // 2) // QUANTITY_SCALE,
            "buyer": contact(buyer), "farmer": contact(farmer), "status": "Pending",
            "history": [{"status": "Pending", "at": now}], "created_at": now, "updated_at": now,
        }
        db.buyer_orders.insert_one(order, session=session)
        add_order_notifications(order, "Pending", now, session)
        return order

    try:
        order = run_transaction(reserve)
    except DuplicateKeyError:
        order = db.buyer_orders.find_one(request)
        if not order:
            raise
        order = verify_replay(order)
    return order_response(order)


@router.patch("/orders/{order_id}/status")
def update_order(order_id: str, data: OrderUpdate, account: Account):
    role = account_role(account)
    owned = {"_id": object_id(order_id), **party_view(role, str(account["_id"]))}
    transitions = FARMER_TRANSITIONS if role == "farmer" else BUYER_TRANSITIONS
    allowed_targets = set().union(*transitions.values())
    if data.status not in allowed_targets:
        raise HTTPException(status_code=403, detail="This role cannot set that order status.")

    def transition(session):
        order = db.buyer_orders.find_one(owned, session=session)
        if not order:
            raise HTTPException(status_code=404, detail="Order not found")
        if data.status == order["status"]:
            return order
        if data.status not in transitions.get(order["status"], ()):
            raise HTTPException(status_code=409, detail="That status change is no longer available.")

        now = datetime.now(timezone.utc)
        if data.status in {"Rejected", "Cancelled", "Completed"}:
            units = order["quantity_units"]
            stock_delta = units if data.status in {"Rejected", "Cancelled"} else 0
            result = db.crop_listings.update_one(
                {"_id": object_id(order["listing_id"]), "reserved": {"$gte": units}},
                {"$inc": {"stock": stock_delta, "reserved": -units, "version": 1}, "$set": {"updated_at": now}},
                session=session,
            )
            if result.matched_count != 1:
                raise HTTPException(status_code=409, detail="Order reservation is unavailable.")

        updated = db.buyer_orders.find_one_and_update(
            owned, {"$set": {"status": data.status, "updated_at": now},
                    "$push": {"history": {"status": data.status, "at": now}}},
            return_document=ReturnDocument.AFTER, session=session,
        )
        add_order_notifications(updated, data.status, now, session)
        return updated

    return order_response(run_transaction(transition))
