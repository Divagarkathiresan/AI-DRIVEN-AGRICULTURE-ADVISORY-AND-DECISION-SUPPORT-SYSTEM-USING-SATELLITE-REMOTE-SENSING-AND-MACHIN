"""API integration tests against an isolated MongoDB replica-set database."""

import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from io import BytesIO
from types import SimpleNamespace
from uuid import uuid4

import pytest
from bson import ObjectId
from PIL import Image

from app import auth_routes, supply_chain
from app.database import connection
from test_auth import code_for

BASE = "/supply-chain"
FARMER = "+919100000001"
BUYER = "+919100000002"
OTHER_FARMER = "+919100000003"
OTHER_BUYER = "+919100000004"


def allow_resend(phone):
    connection.otp_collection.update_one(
        {"_id": phone}, {"$unset": {"cooldowns": ""}},
    )


def assert_status(response, code):
    assert response.status_code == code, response.text
    return response.json() if response.content else None


def verify(api, phone):
    otp = code_for(phone)
    session = assert_status(api.post("/auth/verify-otp", json={"phone": phone, "otp": otp}), 200)
    return session, {"Authorization": f"Bearer {session['access_token']}"}


def sign_up(api, phone, role, name):
    assert_status(api.post("/auth/send-otp", json={"phone": phone, "role": role, "name": name}), 200)
    return verify(api, phone)[1]


def legacy_farmer(api):
    result = connection.users_collection.insert_one({"uid": "legacy", "phone": FARMER, "name": "Original Farmer"})
    assert_status(api.post("/auth/send-otp", json={"phone": FARMER}), 200)
    session, headers = verify(api, FARMER)
    assert session["userId"] == str(result.inserted_id)
    assert session["role"] == "farmer"
    return headers


def listing_data(**updates):
    image = BytesIO()
    Image.new("RGB", (20, 20), "green").save(image, format="PNG")
    return {
        "crop_name": "Tomato", "variety": "Roma", "description": "Fresh harvest", "quality": "Grade A",
        "unit": "kg", "location": "Coimbatore", "price": "25.55", "quantity": "10.500",
        "available": True, "image": base64.b64encode(image.getvalue()).decode(), **updates,
    }


def submit(api, buyer, listing, quantity, request_id=None):
    return api.post(f"{BASE}/orders", headers=buyer, json={
        "listing_id": listing["id"], "quantity": quantity, "expected_price": listing["price"],
        "expected_unit": listing["unit"], "delivery_address": "12 Market Road, Coimbatore",
        "request_id": request_id or uuid4().hex,
    })


def change(api, headers, order, status):
    return api.patch(f"{BASE}/orders/{order['id']}/status", headers=headers, json={"status": status})


def stock(api, farmer):
    return assert_status(api.get(f"{BASE}/listings", headers=farmer), 200)["items"][0]["quantity"]


def notifications(api, headers):
    return assert_status(api.get(f"{BASE}/notifications", headers=headers), 200)["items"]


def test_local_auto_login_for_both_roles(api, monkeypatch):
    def unexpected_sms(*args, **kwargs):
        pytest.fail("Local test login tried to send SMS")

    monkeypatch.setattr(auth_routes, "requests", SimpleNamespace(post=unexpected_sms))
    farmer = {"phone": "+911234567890", "role": "farmer"}
    buyer = {"phone": "+911234567891", "role": "buyer"}
    assert_status(api.post("/auth/send-otp", json=farmer), 400)
    monkeypatch.setenv("ENABLE_LOCAL_TEST_LOGIN", "1")
    assert_status(api.post("/auth/send-otp", json={**farmer, "role": "buyer"}), 400)

    for account, endpoint in ((farmer, "/farms"), (buyer, "/buyer/profile")):
        challenge = assert_status(api.post(
            "/auth/send-otp", json=account, headers={"Origin": "http://localhost:8081"},
        ), 200)
        assert challenge["test_otp"] == "123456"
        credentials = {"phone": account["phone"], "otp": challenge["test_otp"]}
        assert_status(api.post("/auth/verify-otp", json=credentials, headers={"Origin": "https://example.com"}), 400)
        session, headers = verify(api, account["phone"])
        assert session["role"] == account["role"]
        assert_status(api.get(endpoint, headers=headers), 200)
        assert_status(api.post("/auth/verify-otp", json=credentials), 400)
        assert_status(api.post("/auth/send-otp", json=account), 200)
        second_session, _ = verify(api, account["phone"])
        assert session["userId"] == second_session["userId"]

    assert_status(api.post("/auth/send-otp", json=buyer), 200)
    monkeypatch.delenv("ENABLE_LOCAL_TEST_LOGIN")
    assert_status(api.post("/auth/verify-otp", json=credentials), 400)
    assert_status(api.get("/buyer/profile", headers=headers), 401)


def test_local_login_preserves_existing_account(api, monkeypatch):
    monkeypatch.setenv("ENABLE_LOCAL_TEST_LOGIN", "1")
    phone = "+911234567890"
    legacy = connection.users_collection.insert_one({"uid": "legacy", "phone": phone, "name": "Original Farmer"})
    assert_status(api.post("/auth/send-otp", json={"phone": phone, "role": "farmer"}), 200)
    session, _ = verify(api, phone)
    assert session["userId"] == str(legacy.inserted_id)
    original = connection.users_collection.find_one({"_id": legacy.inserted_id})
    assert original["name"] == "Original Farmer"
    assert "local_test" not in original


def test_test_phone_loads_original_profile_and_farms(api, monkeypatch):
    phone = "+911234567890"
    farmer = connection.users_collection.insert_one({"uid": phone, "phone": phone, "name": "Original Test Farmer"})
    farm_ids = [
        connection.farms_collection.insert_one({"user_id": owner, "farm_name": "Sample Farm"}).inserted_id
        for owner in (str(farmer.inserted_id), farmer.inserted_id, phone)
    ]
    connection.farms_collection.insert_one({"user_id": "someone-else", "farm_name": "Private Farm"})
    monkeypatch.setenv("ENABLE_LOCAL_TEST_LOGIN", "1")

    assert_status(api.post("/auth/send-otp", json={"phone": phone, "role": "farmer"}), 200)
    session, headers = verify(api, phone)
    assert session["userId"] == str(farmer.inserted_id)
    assert assert_status(api.get("/auth/me", headers=headers), 200) == {
        "userId": str(farmer.inserted_id), "phone": phone, "role": "farmer", "name": "Original Test Farmer",
        "discovery_enabled": True,
    }
    farms = assert_status(api.get("/farms", headers=headers), 200)["farms"]
    assert {farm["_id"] for farm in farms} == {str(farm_id) for farm_id in farm_ids}
    assert_status(api.get(f"/farm/{farm_ids[-1]}/irrigation/reports", headers=headers), 200)
    assert_status(api.get("/auth/me", headers={**headers, "Origin": "https://example.com"}), 401)
    monkeypatch.delenv("ENABLE_LOCAL_TEST_LOGIN")
    assert_status(api.get("/auth/me", headers=headers), 401)


def test_authentication_and_legacy_farms(api):
    farmer = legacy_farmer(api)
    buyer = sign_up(api, BUYER, "buyer", "Buyer")
    assert_status(api.post("/auth/send-otp", json={"phone": FARMER, "role": "buyer"}), 400)
    assert_status(api.post("/auth/send-otp", json={"phone": BUYER, "role": "farmer", "name": "Buyer"}), 409)
    assert_status(api.post("/auth/send-otp", json={"phone": BUYER, "role": "admin"}), 422)

    allow_resend(BUYER)
    assert_status(api.post("/auth/send-otp", json={"phone": BUYER, "role": "buyer"}), 200)
    otp = code_for(BUYER)
    session, _ = verify(api, BUYER)
    assert session["role"] == "buyer"
    assert_status(api.post("/auth/verify-otp", json={"phone": BUYER, "otp": otp}), 400)

    allow_resend(BUYER)
    assert_status(api.post("/auth/send-otp", json={"phone": BUYER, "role": "buyer"}), 200)
    otp = code_for(BUYER)
    wrong = "000000" if otp != "000000" else "111111"
    for _ in range(auth_routes.MAX_OTP_ATTEMPTS):
        assert_status(api.post("/auth/verify-otp", json={"phone": BUYER, "otp": wrong}), 400)
    assert_status(api.post("/auth/verify-otp", json={"phone": BUYER, "otp": otp}), 400)

    assert_status(api.get("/farms"), 401)
    assert_status(api.get("/farms", headers=buyer), 403)
    assert_status(api.get(f"{BASE}/marketplace", headers=farmer), 403)
    assert_status(api.get(f"{BASE}/listings", headers=buyer), 403)
    assert_status(api.get("/buyer/profile", headers=farmer), 403)
    assert_status(api.patch("/buyer/profile", headers=buyer, json={"name": "Buyer", "role": "farmer"}), 422)
    assert_status(api.patch("/buyer/profile", headers=buyer, json={"name": "Updated Buyer", "location": "Erode"}), 200)
    assert assert_status(api.get("/buyer/profile", headers=buyer), 200) == {
        "name": "Updated Buyer", "phone": BUYER, "location": "Erode",
    }

    farm = assert_status(api.post("/farm", headers=farmer, json={
        "user_id": "ignored", "farm_name": "Test Farm", "crop_name": "Tomato",
        "area": {"value": 1, "unit": "acre"}, "location": {"latitude": 11, "longitude": 77},
    }), 200)
    assert assert_status(api.get("/farms", headers=farmer), 200)["farms"][0]["_id"] == farm["farm_id"]
    assert_status(api.get(f"/farm/{farm['farm_id']}/irrigation/reports", headers=farmer), 200)
    other = sign_up(api, OTHER_FARMER, "farmer", "Another Farmer")
    assert_status(api.get(f"/farm/{farm['farm_id']}/irrigation/reports", headers=other), 403)
    prediction = assert_status(api.post("/predict", headers=farmer, json={
        "phone": FARMER, "N": 90, "P": 42, "K": 43, "temperature": 24, "humidity": 80, "ph": 6.5, "rainfall": 200,
    }), 200)
    assert prediction["recommended_crop"]

    carbon = assert_status(api.post("/carbon-credit", headers=farmer, json={
        "farm_id": farm["farm_id"], "crop": "Tomato", "farm_area": 1,
        "irrigation_method": "Drip", "fertilizer_type": "Organic",
        "tillage_practice": "Reduced", "residue_management": "Retained",
    }), 201)
    assert carbon["estimated_carbon_credit_potential"] > 0
    carbon_history = assert_status(api.get(f"/farm/{farm['farm_id']}/carbon-credit", headers=farmer), 200)
    assert carbon_history["reports"][0]["farm_id"] == farm["farm_id"]

    connection.market_prices_collection.insert_many([
        {"crop": "Tomato", "location": "Coimbatore, Tamil Nadu, India", "market": "Coimbatore",
         "variety": "Hybrid", "grade": "Local", "date": (date(2026, 1, 1) + timedelta(days=day)).isoformat(),
         "modal_price": 3000, "min_price": 2700, "max_price": 3300}
        for day in range(30)
    ])
    price = assert_status(api.post("/market/predict", headers=farmer, json={"crop": "Tomato", "variety": "Hybrid"}), 200)
    assert price["current_price"] == 3000
    assert isinstance(price["predicted_price"], (int, float))


def test_listings_filters_permissions_and_order_lifecycle(api):
    farmer = legacy_farmer(api)
    buyer = sign_up(api, BUYER, "buyer", "Buyer")
    other = sign_up(api, OTHER_FARMER, "farmer", "Other Farmer")
    other_buyer = sign_up(api, OTHER_BUYER, "buyer", "Other Buyer")
    assert_status(api.post(f"{BASE}/listings", headers=farmer, json=listing_data(image="AAAA")), 422)
    assert_status(api.post(f"{BASE}/listings", headers=farmer, json=listing_data(price=-1)), 422)
    assert_status(api.post(f"{BASE}/listings", headers=farmer, json=listing_data(quantity="1.0001")), 422)
    assert_status(api.post(f"{BASE}/listings", headers=buyer, json=listing_data()), 403)
    listing = assert_status(api.post(f"{BASE}/listings", headers=farmer, json=listing_data()), 201)
    assert_status(api.post(f"{BASE}/listings", headers=other, json=listing_data(
        crop_name="Potato", variety="Kufri", quality="Grade B", location="Ooty", price=15,
    )), 201)
    path = f"{BASE}/listings/{listing['id']}"
    detail_path = f"{BASE}/marketplace/{listing['id']}"
    edit = {key: value for key, value in listing_data(price=40).items() if key != "image"}
    assert_status(api.put(path, headers=other, json={**edit, "version": 1}), 404)
    assert_status(api.delete(path, headers=other), 404)
    assert_status(api.get(detail_path, headers=farmer), 403)
    details = assert_status(api.get(detail_path, headers=buyer), 200)
    assert details["farmer"] == {"name": "Original Farmer", "location": "Coimbatore"}
    assert details["image"].startswith("data:image/jpeg;base64,")
    filters = {"crop": "roma", "quality": "grade a", "location": "coim", "min_price": 25, "max_price": 26}
    assert [item["id"] for item in assert_status(api.get(f"{BASE}/marketplace", headers=buyer, params=filters), 200)["items"]] == [listing["id"]]
    sorted_crops = assert_status(api.get(f"{BASE}/marketplace", headers=buyer, params={"sort": "price", "direction": "asc"}), 200)
    assert [item["price"] for item in sorted_crops["items"]] == [15, 25.55]

    assert_status(submit(api, buyer, listing, 0), 422)
    assert_status(submit(api, buyer, listing, 11), 409)
    assert_status(submit(api, buyer, {**listing, "price": 1}, 1), 409)
    key = uuid4().hex
    order = assert_status(submit(api, buyer, listing, "2.500", key), 201)
    assert order["total_price"] == 63.88
    assert order["status"] == "Pending"
    assert order["buyer"]["phone"] == BUYER
    assert order["delivery_address"] == "12 Market Road, Coimbatore"
    assert notifications(api, buyer)[0]["status"] == "Pending"
    assert notifications(api, farmer)[0]["title"] == "New order received"
    assert_status(api.patch(f"{BASE}/notifications/read", headers=buyer), 204)
    assert notifications(api, buyer)[0]["read"]
    assert not notifications(api, farmer)[0]["read"]
    assert_status(api.delete(f"{BASE}/notifications", headers=buyer), 204)
    assert notifications(api, buyer) == []
    assert len(notifications(api, farmer)) == 1
    assert assert_status(submit(api, buyer, listing, "2.500", key), 201)["id"] == order["id"]
    assert_status(submit(api, buyer, listing, 1, key), 409)
    assert stock(api, farmer) == 8
    assert_status(api.put(path, headers=farmer, json={**edit, "version": 1}), 409)
    current = assert_status(api.get(f"{BASE}/listings", headers=farmer), 200)["items"][0]
    assert_status(api.put(path, headers=farmer, json={**edit, "unit": "bag", "version": current["version"]}), 409)
    updated = assert_status(api.put(path, headers=farmer, json={
        **edit, "available": False, "quantity": current["quantity"], "version": current["version"],
    }), 200)
    assert_status(api.get(detail_path, headers=buyer), 404)

    assert_status(change(api, other, order, "Accepted"), 404)
    assert_status(change(api, other_buyer, order, "Cancelled"), 404)
    assert_status(change(api, buyer, order, "Accepted"), 403)
    assert_status(change(api, farmer, order, "Completed"), 409)
    assert_status(change(api, farmer, order, "Accepted"), 200)
    assert_status(change(api, buyer, order, "Cancelled"), 409)
    assert_status(change(api, farmer, order, "Processing"), 200)
    completed = assert_status(change(api, farmer, order, "Completed"), 200)
    assert [item["status"] for item in notifications(api, buyer)[:3]] == ["Completed", "Processing", "Accepted"]
    assert [item["status"] for item in notifications(api, farmer)[:4]] == ["Completed", "Processing", "Accepted", "Pending"]
    assert completed["unit_price"] == 25.55 and completed["total_price"] == 63.88
    assert stock(api, farmer) == 8 and updated["price"] == 40
    assert [step["status"] for step in completed["history"]] == ["Pending", "Accepted", "Processing", "Completed"]
    for headers in (buyer, farmer):
        assert assert_status(api.get(f"{BASE}/orders", headers=headers), 200)["items"] == []
        assert assert_status(api.get(f"{BASE}/orders?history=true", headers=headers), 200)["items"][0]["id"] == order["id"]
    assert assert_status(api.get(f"{BASE}/orders?history=true", headers=other_buyer), 200)["items"] == []


def test_concurrent_stock_and_retries_restore_once(api):
    farmer = legacy_farmer(api)
    buyer = sign_up(api, BUYER, "buyer", "Buyer")
    other = sign_up(api, OTHER_BUYER, "buyer", "Other Buyer")
    listing = assert_status(api.post(f"{BASE}/listings", headers=farmer, json=listing_data(quantity=10)), 201)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda headers: submit(api, headers, listing, 7), (buyer, other)))
    assert sorted(response.status_code for response in responses) == [201, 409]
    winner_index = next(index for index, response in enumerate(responses) if response.status_code == 201)
    winner = (buyer, other)[winner_index]
    order = responses[winner_index].json()
    assert stock(api, farmer) == 3

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: change(api, winner, order, "Cancelled"), range(2)))
    assert all(response.status_code == 200 for response in responses)
    assert stock(api, farmer) == 10
    assert len(responses[0].json()["history"]) == 2

    key = uuid4().hex
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: submit(api, buyer, listing, 4, key), range(2)))
    assert all(response.status_code == 201 for response in responses)
    assert responses[0].json()["id"] == responses[1].json()["id"]
    assert stock(api, farmer) == 6

    order = responses[0].json()
    assert_status(api.delete(f"{BASE}/listings/{listing['id']}", headers=farmer), 204)
    assert_status(api.delete(f"{BASE}/listings/{listing['id']}", headers=farmer), 204)
    assert_status(submit(api, buyer, listing, 1), 409)
    assert_status(change(api, farmer, order, "Rejected"), 200)
    assert_status(change(api, farmer, order, "Rejected"), 200)
    stored = connection.crop_listings.find_one({"_id": ObjectId(listing["id"])})
    assert stored["stock"] == 10_000 and stored["reserved"] == 0 and stored["removed"]
    assert assert_status(api.get(f"{BASE}/listings", headers=farmer), 200)["items"] == []


@pytest.mark.parametrize("processing", [False, True])
def test_farmer_can_cancel_in_progress_order_once(api, account, processing):
    _, farmer = account("Seller")
    _, buyer = account("Buyer", role="buyer", phone=BUYER)
    listing = assert_status(api.post(f"{BASE}/listings", headers=farmer, json=listing_data()), 201)
    order = assert_status(submit(api, buyer, listing, "2.500"), 201)
    assert_status(change(api, farmer, order, "Cancelled"), 409)
    assert_status(change(api, farmer, order, "Accepted"), 200)
    if processing:
        assert_status(change(api, farmer, order, "Processing"), 200)
    assert_status(change(api, buyer, order, "Cancelled"), 409)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: change(api, farmer, order, "Cancelled"), range(2)))
    for response in results:
        history = assert_status(response, 200)["history"]
        assert sum(event["status"] == "Cancelled" for event in history) == 1
    assert stock(api, farmer) == 10.5
    assert [event["status"] for event in notifications(api, buyer)].count("Cancelled") == 1


def test_notification_read_can_target_a_subset(api, account):
    uid, seller = account("Seller")
    other_uid, _ = account("Other")
    ids = connection.order_notifications.insert_many([
        {"recipient_id": user_id, "read": False} for user_id in (uid, uid, other_uid)
    ]).inserted_ids
    url = f"{BASE}/notifications/read"
    assert_status(api.patch(url, headers=seller, json={"ids": []}), 204)
    assert connection.order_notifications.count_documents({"read": True}) == 0
    assert_status(api.patch(url, headers=seller, json={"ids": [str(ids[0]), str(ids[2])]}), 204)
    assert [item["_id"] for item in connection.order_notifications.find({"read": True})] == ids[:1]
    assert_status(api.patch(url, headers=seller), 204)
    assert connection.order_notifications.count_documents({"read": True}) == 2


def test_order_notice_uses_all_stored_thousandths(api, account):
    _, farmer = account()
    _, buyer = account(role="buyer")
    listing = assert_status(api.post(f"{BASE}/listings", headers=farmer, json=listing_data(quantity="999999.999")), 201)
    assert_status(submit(api, buyer, listing, quantity="999999.999"), 201)
    assert "999999.999 kg" in notifications(api, farmer)[0]["message"]


def test_listing_accepts_first_mpo_frame_and_rejects_decode_syntax_error(api, account, monkeypatch):
    _, farmer = account()
    file = BytesIO()
    first = Image.new("RGB", (32, 16), "red")
    first.save(file, format="MPO", save_all=True, append_images=[Image.new("RGB", (16, 16), "blue")])
    data = listing_data(image=base64.b64encode(file.getvalue()).decode())
    listing = assert_status(api.post(f"{BASE}/listings", headers=farmer, json=data), 201)
    stored = connection.crop_listings.find_one({"_id": ObjectId(listing["id"])})
    with Image.open(BytesIO(stored["image"])) as photo:
        assert photo.size == (32, 16) and photo.getpixel((0, 0))[0] > 200

    def damaged(*args, **kwargs):
        raise SyntaxError("invalid image structure")

    monkeypatch.setattr(supply_chain.Image, "open", damaged)
    assert_status(api.post(f"{BASE}/listings", headers=farmer, json=data), 422)


def test_mandi_prices_still_average_and_do_not_log_payload(api, account, monkeypatch, caplog):
    from app import supply_chain

    identifier, farmer = account()
    farm = connection.farms_collection.insert_one({
        "user_id": identifier, "market_location": {"state": "Tamil Nadu", "district": "Private district"},
    })
    requests_to_mandi = []

    def get_mandi(url, **kwargs):
        requests_to_mandi.append(url)
        return SimpleNamespace(
            status_code=200, raise_for_status=lambda: None,
            json=lambda: {"data": [{"modal_price": 1000, "private": "Third-party payload"}, {"modal_price": 3000}]},
        )

    monkeypatch.setattr(supply_chain.requests, "get", get_mandi)
    with caplog.at_level("INFO"):
        result = assert_status(api.post(f"{BASE}/price-suggestion", headers=farmer, json={
            "farm_id": str(farm.inserted_id), "crop_name": "Tomato", "unit": "kg", "quantity": 7,
            "location": "Private district", "variety": "Private variety",
        }), 200)
    assert result == {"price": 20}
    assert len(requests_to_mandi) == 1 and "district=Private+district" in requests_to_mandi[0]
    assert all(term not in caplog.text for term in ("Private district", "Private variety", "Third-party payload"))


def test_reserved_listing_stays_the_same_product(api, account):
    _, farmer = account("Farmer")
    _, buyer = account("Buyer", role="buyer", phone=BUYER)
    listing = assert_status(api.post(f"{BASE}/listings", headers=farmer, json=listing_data(quantity=10)), 201)
    assert listing["reserved"] == 0
    order = assert_status(submit(api, buyer, listing, 4), 201)
    listed = assert_status(api.get(f"{BASE}/listings", headers=farmer), 200)["items"][0]
    assert (listed["quantity"], listed["reserved"]) == (6, 4)

    fields = {key: value for key, value in listing_data(quantity=6).items() if key != "image"}
    url = f"{BASE}/listings/{listing['id']}"
    for change_ in ({"crop_name": "Potato"}, {"variety": "Cherry"}, {"quality": "Grade B"}, {"unit": "g"}):
        assert_status(api.put(url, headers=farmer, json={**fields, **change_, "version": listed["version"]}), 409)
    edited = assert_status(api.put(url, headers=farmer, json={**fields, "price": 30, "version": listed["version"]}), 200)
    assert_status(change(api, buyer, order, "Cancelled"), 200)
    assert stock(api, farmer) == 10
    renamed = {**fields, "crop_name": "Potato", "version": edited["version"] + 1}
    assert assert_status(api.put(url, headers=farmer, json=renamed), 200)["crop_name"] == "Potato"


def test_order_is_refused_if_the_listing_became_another_product(api, account):
    _, farmer = account("Farmer")
    _, buyer = account("Buyer", role="buyer", phone=BUYER)
    listing = assert_status(api.post(f"{BASE}/listings", headers=farmer, json=listing_data()), 201)
    fields = {key: value for key, value in listing_data().items() if key != "image"}
    assert_status(api.put(f"{BASE}/listings/{listing['id']}", headers=farmer,
                          json={**fields, "crop_name": "Potato", "version": 1}), 200)
    order = {
        "listing_id": listing["id"], "quantity": 1, "expected_price": listing["price"], "expected_unit": "kg",
        "expected_variety": "Roma", "expected_quality": "Grade A",
        "delivery_address": "12 Market Road, Coimbatore", "request_id": uuid4().hex,
    }
    assert_status(api.post(f"{BASE}/orders", headers=buyer, json={**order, "expected_crop_name": "Tomato"}), 409)
    placed = assert_status(api.post(f"{BASE}/orders", headers=buyer, json={**order, "expected_crop_name": "Potato"}), 201)
    # A repeat after the listing changes again still returns the same order.
    connection.crop_listings.update_one({}, {"$set": {"variety": "Other"}})
    repeat = api.post(f"{BASE}/orders", headers=buyer, json={**order, "expected_crop_name": "Potato"})
    assert assert_status(repeat, 201)["id"] == placed["id"]


def test_unread_notification_count_covers_every_page(api, account):
    identifier, headers = account("Farmer")
    connection.order_notifications.insert_many([
        {"recipient_id": identifier, "order_id": "x", "status": "Pending", "title": "New order", "message": "Text",
         "read": False, "created_at": datetime.now(timezone.utc)} for _ in range(25)
    ])
    page = assert_status(api.get(f"{BASE}/notifications", headers=headers), 200)
    assert len(page["items"]) == 24 and page["unread_count"] == 25
    assert_status(api.patch(f"{BASE}/notifications/read", headers=headers,
                            json={"ids": [item["id"] for item in page["items"]]}), 204)
    assert assert_status(api.get(f"{BASE}/notifications", headers=headers), 200)["unread_count"] == 1
