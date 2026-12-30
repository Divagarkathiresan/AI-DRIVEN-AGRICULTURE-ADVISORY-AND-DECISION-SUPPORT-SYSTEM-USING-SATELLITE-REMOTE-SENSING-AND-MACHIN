from concurrent.futures import ThreadPoolExecutor
from math import cos, sin, tau

import pytest

from app import farm_schema
from app.database import connection


FARM = {
    "farm_name": "Test Farm", "crop_name": "Pepper",
    "area": {"value": 1, "unit": "Acre"},
    "location": {"latitude": 11, "longitude": 77},
    "boundary": [[77, 11], [77.001, 11], [77, 11.001], [77, 11]],
}


@pytest.mark.parametrize("invalid", [
    {"area": {"value": 1, "unit": "sqm"}}, {"area": {"value": 0}},
    {"location": {"latitude": 91, "longitude": 77}},
    {"location": {"latitude": 11, "longitude": 181}},
    {"location": {"latitude": 0, "longitude": 0}},
    {"boundary": [[77, 11], [78, 11]]},
    {"boundary": [[77, 11], [78, 11], [79, 11]]},
    {"boundary": [[77, 11], [78, 12], [77, 12], [80, 11]]},
    {"boundary": [[77, 11], [181, 11], [77, 12]]},
])
def test_farm_validation(api, account, invalid):
    _, farmer = account()
    assert api.post("/farm", headers=farmer, json={**FARM, **invalid}).status_code == 422


def test_farm_idempotency_is_per_user_and_atomic(api, account):
    _, farmer = account()
    _, other = account("Other farmer")
    key = {"Idempotency-Key": "saved-farm-key-01"}
    headers = {**farmer, **key}
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: api.post("/farm", headers=headers, json=FARM), range(2)))
    assert all(response.status_code == 200 for response in results)
    farm_id = results[0].json()["farm_id"]
    assert results[1].json()["farm_id"] == farm_id
    assert api.post("/farm", headers=headers, json={**FARM, "farm_name": "changed"}).json()["farm_id"] == farm_id
    assert api.post("/farm", headers={**other, **key}, json=FARM).json()["farm_id"] != farm_id
    farms = api.get("/farms", headers=farmer).json()["farms"]
    assert len(farms) == 1 and farms[0]["farm_name"] == "Test Farm"
    assert farms[0]["area"]["unit"] == "acre"
    assert "idempotency_key" not in farms[0]


def test_carbon_recalculates_and_converts_hectares(api, account):
    _, farmer = account()
    farm_id = api.post("/farm", headers=farmer, json=FARM).json()["farm_id"]
    data = {
        "farm_id": farm_id, "crop": "Pepper", "farm_area": 1, "area_unit": "hectare",
        "irrigation_method": "Drip", "fertilizer_type": "Organic", "tillage_practice": "Reduced",
        "residue_management": "Retained",
    }
    first = api.post("/carbon-credit", headers=farmer, json=data)
    assert first.status_code == 201, first.text
    assert first.json()["baseline_emission_tco2e"] == round(1.10 * 10000 / 4046.86, 4)
    second = api.post("/carbon-credit", headers=farmer, json={**data, "irrigation_method": "Flood"})
    assert second.status_code == 201, second.text
    assert second.json()["project_emission_tco2e"] > first.json()["project_emission_tco2e"]
    assert connection.carbon_reports_collection.count_documents({"farm_id": farm_id}) == 1
    history = api.get(f"/farm/{farm_id}/carbon-credit", headers=farmer).json()["reports"]
    assert history[0]["practices"]["irrigation"] == "Flood"
    for field in ("irrigation_method", "fertilizer_type", "tillage_practice", "residue_management", "area_unit"):
        assert api.post("/carbon-credit", headers=farmer, json={**data, field: "invalid"}).status_code == 422
def test_farm_limits_and_idempotency_key_validation(api, account, monkeypatch):
    _, farmer = account()

    def polygon_check(*args):
        raise AssertionError("Oversized polygon reached segment intersection checks")

    monkeypatch.setattr(farm_schema, "edges_intersect", polygon_check)
    points = [[77 + cos(i * tau / 201), 11 + sin(i * tau / 201)] for i in range(201)]
    invalid = {field: "a" * 101 for field in ("farm_name", "crop_name", "soil_type", "irrigation_type")}
    cases = [{field: value} for field, value in invalid.items()]
    cases += [{"description": "a" * 2001}, {"boundary": points}]
    for case in cases:
        assert api.post("/farm", headers=farmer, json={**FARM, **case}).status_code == 422
    for key in ("", "a" * 15, "a" * 81, "valid-length-but!"):
        assert api.post("/farm", headers={**farmer, "Idempotency-Key": key}, json=FARM).status_code == 422


def test_old_area_units_are_returned_in_the_form_the_app_knows(api, account):
    identifier, headers = account("Farmer")
    connection.farms_collection.insert_many([
        {"user_id": identifier, "farm_name": name, "area": area} for name, area in (
            ("a", {"value": 2, "unit": "Acres"}), ("b", {"value": 1, "unit": "hectare"}), ("c", {"value": 1}),
        )
    ])
    units = {farm["farm_name"]: farm["area"].get("unit") for farm in api.get("/farms", headers=headers).json()["farms"]}
    assert units == {"a": "acre", "b": "hectare", "c": None}
