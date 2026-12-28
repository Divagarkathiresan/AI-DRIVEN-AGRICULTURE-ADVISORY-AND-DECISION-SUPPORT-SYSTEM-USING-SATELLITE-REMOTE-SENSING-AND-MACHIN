from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from io import BytesIO
from threading import Barrier, Event
from types import SimpleNamespace

import jwt
import pytest
import requests
from bson import ObjectId
from PIL import Image

from app import india_date, routes
from app.auth import _jwt_secret
from app.database import connection
from app.india_date import today
from irrigation import irrigation_service, weather
from irrigation.recommendation import IrrigationRecommendation
from irrigation.soil_moisture import SoilMoistureEstimator
from irrigation.water_requirement import WaterRequirementCalculator
from irrigation.weather import WeatherService


TODAY = today()
original_weather = WeatherService.get_weather
PAST = TODAY - timedelta(days=8)
BOUNDARY = [[77, 11], [77.001, 11], [77, 11.001]]
FARM = {
    "farm_name": "Same name", "crop_name": "Pepper",
    "area": {"value": 0.5, "unit": "hectare"},
    "location": {"latitude": 11, "longitude": 77}, "boundary": BOUNDARY,
}
WEATHER = {
    "temperature": 30, "humidity": 50, "rainfall": 0, "wind_speed": None, "rain_probability": None,
}


@pytest.fixture
def example(api, account, monkeypatch, tmp_path):
    uid, farmer = account()
    farm_id = api.post("/farm", headers=farmer, json=FARM).json()["farm_id"]
    monkeypatch.setattr(irrigation_service, "OUTPUT_DIR", tmp_path / "output")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(WeatherService, "get_weather", lambda *_: WEATHER.copy())

    calls = []

    def satellite(lat, lon, day, *, area_m2, boundary):
        calls.append((lat, lon, day, area_m2, boundary))
        return {
            "average_ndvi": 0.42, "health_score": 65, "status": "Moderate", "healthy_area": 40.5,
            "satellite_image_url": "https://stub.invalid/rgb", "ndvi_image_url": "https://stub.invalid/ndvi",
        }

    image = BytesIO()
    Image.new("RGB", (2, 2), "green").save(image, format="PNG")
    monkeypatch.setattr(irrigation_service, "generate_ndvi", satellite)
    monkeypatch.setattr(irrigation_service.requests, "get", lambda *args, **kw: SimpleNamespace(
        raise_for_status=lambda: None, content=image.getvalue(),
    ))
    return f"/farm/{farm_id}/irrigation", uid, farmer, farm_id, calls, tmp_path


def request_report(api, url, farmer, day=PAST):
    response = api.get(url, headers=farmer, params={"report_date": day.isoformat()})
    assert response.status_code == 200, response.text
    return response.json()


def test_reports_pass_polygon_and_sign_images_per_farm(api, example):
    url, _, farmer, farm_id, calls, tmp_path = example
    report = request_report(api, url, farmer)
    assert report["recommendation"]["irrigation_status"] == "Immediate Irrigation"
    assert report["weather"]["rain_probability"] is None
    assert report["water_requirement"]["water_requirement_mm_per_day"] == WaterRequirementCalculator.CROP_WATER_REQUIREMENT["pepper"]
    assert calls == [(11.0, 77.0, PAST.isoformat(), 5000, BOUNDARY)]

    other_farm = api.post("/farm", headers=farmer, json={**FARM, "boundary": None}).json()["farm_id"]
    request_report(api, f"/farm/{other_farm}/irrigation", farmer)
    assert calls[-1][-1] is None
    for identifier in (farm_id, other_farm):
        image_folder = tmp_path / "output" / "ndvi_images" / f"{identifier}_{PAST}"
        assert {file.name for file in image_folder.iterdir()} == {"ndvi.png", "satellite.png"}

    for field in irrigation_service.IMAGE_FILES:
        signed_url = report["satellite"][field]
        assert signed_url.startswith("/irrigation-images/")
        token = signed_url.rsplit("/", 1)[-1]
        claims = jwt.decode(token, _jwt_secret(), algorithms=["HS256"], audience="irrigation-images")
        assert claims["exp"] - claims["iat"] == 3600
        response = api.get(signed_url)
        assert response.status_code == 200 and response.headers["content-type"] == "image/png"
        assert api.get("/farms", headers={"Authorization": f"Bearer {token}"}).status_code == 401
        expired = jwt.encode({**claims, "exp": claims["iat"] - 1}, _jwt_secret(), algorithm="HS256")
        assert api.get(f"/irrigation-images/{expired}").status_code == 404
    login_token = farmer["Authorization"].split()[-1]
    assert api.get(f"/irrigation-images/{login_token}").status_code == 404
    assert api.get(f"/media/{token}").status_code == 404
    assert api.get(f"/output/ndvi_images/{farm_id}_{PAST}/ndvi.png").status_code == 404
    stored = connection.irrigation_reports_collection.find_one({"farm_id": farm_id})
    assert stored["satellite"]["ndvi_image_url"] == f"output/ndvi_images/{farm_id}_{PAST}/ndvi.png"


def test_legacy_images_signed_and_stored_path_rechecked(api, example, account):
    url, _, farmer, farm_id, _, tmp_path = example
    request_report(api, url, farmer)
    key = {"farm_id": farm_id, "report_date": PAST.isoformat()}
    legacy = tmp_path / "output" / "ndvi_images" / f"Same_name_{PAST}" / "ndvi.png"
    legacy.parent.mkdir()
    legacy.write_bytes(b"legacy image")
    connection.irrigation_reports_collection.update_one(key, {"$set": {
        "satellite.ndvi_image_url": f"output/ndvi_images/Same_name_{PAST}/ndvi.png",
        "satellite.satellite_image_url": "https://earthengine.example/expired",
    }})
    _, other = account("Other")
    assert api.get(f"{url}/reports", headers=other).status_code == 403
    snapshot = api.get(f"{url}/reports", headers=farmer).json()["reports"][0]
    assert snapshot["satellite"]["satellite_image_url"] is None
    image = snapshot["satellite"]["ndvi_image_url"]
    assert api.get(image).content == b"legacy image"

    outside = tmp_path / "secret.png"
    outside.write_bytes(b"not public")
    legacy.unlink()
    legacy.symlink_to(outside)
    assert api.get(image).status_code == 404
    connection.irrigation_reports_collection.update_one(key, {"$set": {
        "satellite.ndvi_image_url": "output/ndvi_images/../../secret.png",
    }})
    assert api.get(image).status_code == 404
    assert api.get(f"{url}/reports", headers=farmer).json()["reports"][0]["satellite"]["ndvi_image_url"] is None


@pytest.mark.parametrize("field", ["temperature", "humidity", "rainfall", "satellite"])
def test_unavailable_reports_have_no_advice_and_are_not_saved(api, example, monkeypatch, field):
    url, _, farmer, _, _, _ = example
    if field == "satellite":
        monkeypatch.setattr(irrigation_service, "generate_ndvi", lambda *a, **kw: None)
    else:
        monkeypatch.setattr(WeatherService, "get_weather", lambda *_: {**WEATHER, field: None})
    result = request_report(api, url, farmer)
    advice = result["recommendation"]
    assert advice["irrigation_status"] == "Unavailable"
    for key in ("recommendation", "best_irrigation_time", "estimated_water_required_liters", "estimated_water_saved_liters"):
        assert advice[key] is None
    assert connection.irrigation_reports_collection.count_documents({}) == 0
    assert api.post(f"{url}/report", headers=farmer, json=result).status_code == 422
    assert connection.irrigation_reports_collection.count_documents({}) == 0


def test_stale_current_reports_and_past_reports_missing_weather_are_regenerated(api, example):
    url, _, farmer, farm_id, calls, _ = example
    collection = connection.irrigation_reports_collection
    for target in (PAST, TODAY, TODAY + timedelta(days=3)):
        key = {"farm_id": farm_id, "report_date": target.isoformat()}
        original = request_report(api, url, farmer, target)
        changes = {"created_at": datetime.now(timezone.utc) - timedelta(days=1)}
        if target == PAST:
            changes["weather.temperature"] = None
        collection.update_one(key, {"$set": changes})
        refreshed = request_report(api, url + "/report", farmer, target)
        assert refreshed["weather"]["temperature"] == original["weather"]["temperature"]
        assert collection.count_documents(key) == 1
        request_report(api, url, farmer, target)
    assert len(calls) == 6


def test_irrigation_dates_ids_and_concurrent_upserts(api, example):
    url, _, farmer, farm_id, _, _ = example
    assert api.get("/farm/bad/irrigation", headers=farmer).status_code == 404
    assert api.get("/farm/bad/irrigation/reports", headers=farmer).status_code == 404
    assert api.get(f"/farm/{ObjectId()}/irrigation/report", headers=farmer).status_code == 404
    assert api.get(url, headers=farmer, params={"report_date": TODAY + timedelta(days=16)}).status_code == 422
    assert api.get(f"{url}/bulk", headers=farmer, params={"start_date": PAST - timedelta(days=31), "end_date": PAST}).status_code == 422
    assert api.get(f"{url}/bulk", headers=farmer, params={"start_date": TODAY, "end_date": TODAY + timedelta(days=16)}).status_code == 422
    with ThreadPoolExecutor(max_workers=2) as pool:
        reports = list(pool.map(lambda _: request_report(api, url, farmer), range(2)))
    assert all(report["satellite"]["average_ndvi"] == 0.42 for report in reports)
    assert connection.irrigation_reports_collection.count_documents({"farm_id": farm_id}) == 1


def test_irrigation_accepts_a_stored_plural_area_unit(api, example):
    url, _, farmer, farm_id, calls, _ = example
    connection.farms_collection.update_one({"_id": ObjectId(farm_id)}, {"$set": {"area": {"value": 2, "unit": "acres"}}})
    assert request_report(api, url, farmer)["water_requirement"]["farm_area"] == 2
    assert calls[0][3] == 2 * 4046.86


def test_weather_archive_and_unknowns(monkeypatch):
    def archive(url, params, **kwargs):
        assert url == WeatherService.ARCHIVE_URL
        assert "precipitation_probability_max" not in params["daily"]
        return SimpleNamespace(raise_for_status=lambda: None, json=lambda: {"daily": {
            "time": [PAST.isoformat()], "temperature_2m_mean": [30], "relative_humidity_2m_mean": [45],
            "precipitation_sum": [0], "precipitation_probability_max": [None],
        }})

    monkeypatch.setattr(irrigation_service.requests, "get", archive)
    result = WeatherService.get_weather(11, 77, PAST.isoformat())
    assert result == {**WEATHER, "humidity": 45}
    assert SoilMoistureEstimator.estimate(0.4, None, 45, 0, None)["soil_moisture_score"] is None
    assert SoilMoistureEstimator.estimate(0.4, 0, 45, 0, None)["soil_moisture_score"] == 40
    assert IrrigationRecommendation.generate("Low", 30, None, None, 30, 100)["recommendation"] is None


def test_advice_survives_a_failed_image_download(api, example, monkeypatch):
    url, _, farmer, *_ = example

    def fail(*args, **kwargs):
        raise irrigation_service.requests.ConnectionError("no route")

    monkeypatch.setattr(irrigation_service.requests, "get", fail)
    report = request_report(api, url, farmer)
    assert report["recommendation"]["irrigation_status"] == "Immediate Irrigation"
    assert report["satellite"]["average_ndvi"] == 0.42
    assert all(report["satellite"][field] is None for field in irrigation_service.IMAGE_FILES)


def test_india_midnight_forecast_and_future_planting(api, example, monkeypatch):
    url, _, farmer, farm_id, *_ = example
    boundary = datetime(2026, 12, 26, 18, 35, tzinfo=timezone.utc)

    class Clock(datetime):
        @classmethod
        def now(cls, tz):
            return boundary.astimezone(tz)

    monkeypatch.setattr(india_date, "datetime", Clock)
    assert today().isoformat() == "2026-12-27"
    assert api.get(url, headers=farmer).json()["report_date"] == "2026-12-27"

    def forecast(url, params, **kwargs):
        assert url == WeatherService.FORECAST_URL and params["forecast_days"] == 1
        return SimpleNamespace(raise_for_status=lambda: None, json=lambda: {"daily": {"time": ["2026-12-27"]}})

    with monkeypatch.context() as patch:
        patch.setattr(weather.requests, "get", forecast)
        assert original_weather(11, 77, "2026-12-27") == dict.fromkeys(weather.WEATHER_KEYS)
    connection.farms_collection.update_one({"_id": ObjectId(farm_id)}, {"$set": {
        "planting_date": datetime(2026, 12, 27, 19, tzinfo=timezone.utc),
    }})
    result = request_report(api, url, farmer, date(2026, 12, 27))
    assert result["crop_day"] is None and result["crop_stage"] is None
    assert api.get(f"{url}/reports", headers=farmer).json()["reports"][0]["crop_day"] is None


def test_irrigation_generation_rejects_a_fifth_request_and_releases_slots(api, example, monkeypatch):
    url, _, farmer, *_ = example
    entered = Barrier(5)
    release = Event()
    original = routes.IrrigationService.generate_irrigation_plan

    def slow(*args):
        entered.wait(timeout=10)
        assert release.wait(timeout=10)
        return original(*args)

    with monkeypatch.context() as patch, ThreadPoolExecutor(max_workers=4) as pool:
        patch.setattr(routes.IrrigationService, "generate_irrigation_plan", slow)
        jobs = [pool.submit(request_report, api, url, farmer) for _ in range(4)]
        try:
            entered.wait(timeout=10)
            overflow = api.get(f"{url}/bulk", headers={**farmer, "Origin": "http://localhost:8081"},
                               params={"start_date": PAST, "end_date": PAST})
            assert overflow.status_code == 503 and int(overflow.headers["Retry-After"]) > 0
            assert overflow.headers["access-control-expose-headers"] == "Retry-After"
        finally:
            release.set()
        for job in jobs:
            assert job.result(timeout=10)["weather"]["humidity"] == 50

    def fail(*args):
        raise RuntimeError("generation failed")

    with monkeypatch.context() as patch:
        patch.setattr(routes.IrrigationService, "generate_irrigation_plan", fail)
        for _ in range(5):
            with pytest.raises(RuntimeError, match="generation failed"):
                request_report(api, url, farmer, PAST - timedelta(days=1))
    request_report(api, url, farmer, PAST - timedelta(days=1))


def test_weather_logs_error_type_and_status_without_url_or_coordinates(monkeypatch, caplog):
    def fail(*args, **kwargs):
        response = requests.Response()
        response.status_code = 502
        raise requests.HTTPError("https://weather.example/?latitude=11.238&longitude=77.534", response=response)

    monkeypatch.setattr(weather.requests, "get", fail)
    assert WeatherService.get_weather(11.238, 77.534, PAST.isoformat()) == dict.fromkeys(weather.WEATHER_KEYS)
    assert "HTTPError" in caplog.text and "502" in caplog.text
    assert all(text not in caplog.text for text in ("https://", "11.238", "77.534"))
