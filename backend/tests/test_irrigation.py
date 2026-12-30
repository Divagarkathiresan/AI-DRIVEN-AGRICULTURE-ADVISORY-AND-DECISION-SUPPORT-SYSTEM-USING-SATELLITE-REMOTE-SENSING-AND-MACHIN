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

from app import india_date, irrigation_report_schema, routes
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
original_weather_range = WeatherService.get_weather_range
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
    monkeypatch.setattr(WeatherService, "get_weather_range", lambda lat, lon, dates, pool: {
        day: {**WEATHER, "source": "observed" if date.fromisoformat(day) < today() else "forecast"}
        for day in dates
    })

    calls = []

    def scenes(lat, lon, dates, *, area_m2, boundary):
        calls.extend((lat, lon, day, area_m2, boundary) for day in dates)
        return "farm", {day: day for day in dates}

    def satellite(roi, scene_id):
        return {
            "average_ndvi": 0.42, "health_score": 65, "status": "Moderate", "healthy_area": 40.5,
        }, {
            "satellite_image_url": ("https://stub.invalid/rgb", {}),
            "ndvi_image_url": ("https://stub.invalid/ndvi", {}),
        }

    image = BytesIO()
    Image.new("RGB", (2, 2), "green").save(image, format="PNG")
    monkeypatch.setattr(irrigation_service, "find_scenes", scenes)
    monkeypatch.setattr(irrigation_service, "scene_ndvi", satellite)
    monkeypatch.setattr(irrigation_service, "thumbnail_url", lambda roi, image, style: image)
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
        monkeypatch.setattr(irrigation_service, "scene_ndvi", lambda *a: None)
    else:
        monkeypatch.setattr(WeatherService, "get_weather_range", lambda lat, lon, dates, pool: {
            day: {**WEATHER, field: None} for day in dates
        })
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
    assert result == {**WEATHER, "humidity": 45, "source": "observed"}
    assert SoilMoistureEstimator.estimate(0.4, None, 45, 0, None)["soil_moisture_score"] is None
    assert SoilMoistureEstimator.estimate(0.4, 0, 45, 0, None)["soil_moisture_score"] == 40
    assert IrrigationRecommendation.generate(
        "Low", 30, None, None, 30, 100, water_requirement_mm_per_day=5, forecast=True,
    )["recommendation"] is None


def test_advice_survives_a_failed_image_download(api, example, monkeypatch):
    url, _, farmer, *_ = example

    def fail(*args, **kwargs):
        raise irrigation_service.requests.ConnectionError("no route")

    monkeypatch.setattr(irrigation_service.requests, "get", fail)
    report = request_report(api, url, farmer)
    assert report["recommendation"]["irrigation_status"] == "Immediate Irrigation"
    assert report["satellite"]["average_ndvi"] == 0.42
    assert all(report["satellite"][field] is None for field in irrigation_service.IMAGE_FILES)


def test_other_picture_and_advice_survive_thumbnail_creation_failure(api, example, monkeypatch):
    url, _, farmer, *_ = example

    def thumbnail_url(roi, image, style):
        if image.endswith("/rgb"):
            raise RuntimeError("Earth Engine thumbnail failed")
        return image

    monkeypatch.setattr(irrigation_service, "thumbnail_url", thumbnail_url)
    report = request_report(api, url, farmer)
    assert report["recommendation"]["irrigation_status"] == "Immediate Irrigation"
    assert report["satellite"]["average_ndvi"] == 0.42
    assert report["satellite"]["satellite_image_url"] is None
    assert api.get(report["satellite"]["ndvi_image_url"]).status_code == 200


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
        assert original_weather(11, 77, "2026-12-27") == {**dict.fromkeys(weather.WEATHER_KEYS), "source": "forecast"}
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


def test_bulk_batches_weather_and_reuses_scene_pictures_for_each_date(api, example, monkeypatch):
    url, _, farmer, farm_id, _, tmp_path = example
    start = PAST - timedelta(days=30)
    dates = [(start + timedelta(days=i)).isoformat() for i in range(31)]
    weather_calls, scene_calls, statistics, thumbnails, downloads = [], [], [], [], []
    original_ndvi = irrigation_service.scene_ndvi

    def find_scenes(lat, lon, requested, **kwargs):
        scene_calls.append(requested)
        return "farm", {day: "first" if day < dates[20] else "second" for day in requested}

    def scene_ndvi(roi, scene):
        statistics.append(scene)
        data, images = original_ndvi(roi, scene)
        return data, {field: (f"{image}/{scene}", style) for field, (image, style) in images.items()}

    def thumbnail_url(roi, image, style):
        thumbnails.append(image)
        return image

    def get(url, params=None, **kwargs):
        if url == WeatherService.ARCHIVE_URL:
            weather_calls.append((params["start_date"], params["end_date"]))
            return SimpleNamespace(raise_for_status=lambda: None, json=lambda: {"daily": {
                "time": dates, "temperature_2m_mean": [30] * 31, "relative_humidity_2m_mean": [50] * 31,
                "precipitation_sum": list(range(31)),
            }})
        downloads.append(url)
        return SimpleNamespace(raise_for_status=lambda: None, content=url.encode())

    def unexpected_read(*args):
        pytest.fail("Bulk read queried a report by date")

    monkeypatch.setattr(WeatherService, "get_weather_range", original_weather_range)
    monkeypatch.setattr(irrigation_service.requests, "get", get)
    monkeypatch.setattr(irrigation_service, "find_scenes", find_scenes)
    monkeypatch.setattr(irrigation_service, "scene_ndvi", scene_ndvi)
    monkeypatch.setattr(irrigation_service, "thumbnail_url", thumbnail_url)
    monkeypatch.setattr(routes, "get_irrigation_report_by_date", unexpected_read)
    response = api.get(f"{url}/bulk", headers=farmer, params={"start_date": start, "end_date": PAST})
    assert response.status_code == 200, response.text
    assert weather_calls == [(dates[0], dates[-1])]
    assert scene_calls == [dates]
    assert sorted(statistics) == ["first", "second"]
    expected_downloads = [f"https://stub.invalid/{kind}/{scene}" for kind in ("ndvi", "rgb") for scene in ("first", "second")]
    assert sorted(thumbnails) == sorted(downloads) == sorted(expected_downloads)
    inodes = {}
    for i, result in enumerate(response.json()["results"]):
        assert result["date"] == dates[i] and result["status"] == "success"
        report = result["report"]
        assert report["weather"]["rainfall"] == i
        assert report["satellite"]["average_ndvi"] == 0.42
        folder = tmp_path / "output" / "ndvi_images" / f"{farm_id}_{dates[i]}"
        scene = "first" if i < 20 else "second"
        for field, filename in irrigation_service.IMAGE_FILES.items():
            assert report["satellite"][field].startswith("/irrigation-images/")
            kind = "ndvi" if field == "ndvi_image_url" else "rgb"
            assert (folder / filename).read_bytes() == f"https://stub.invalid/{kind}/{scene}".encode()
            inode = (folder / filename).stat().st_ino
            assert inodes.setdefault((scene, field), inode) == inode
    assert connection.irrigation_reports_collection.count_documents({"farm_id": farm_id}) == 31


def test_bulk_missing_weather_affects_only_its_date_and_skips_satellite_if_all_missing(api, example, monkeypatch):
    url, _, farmer, farm_id, scenes, _ = example
    dates = [(TODAY + timedelta(days=i)).isoformat() for i in (-2, -1, 0, 1)]
    calls = {}
    all_missing = False

    def get_weather(url, params=None, **kwargs):
        if params is None:
            return SimpleNamespace(raise_for_status=lambda: None, content=b"image")
        calls[url] = params
        if url == WeatherService.ARCHIVE_URL:
            days = dates[:1]
        else:
            days = dates[2:]
        if all_missing:
            days = []
        return SimpleNamespace(raise_for_status=lambda: None, json=lambda: {"daily": {
            "time": days, "temperature_2m_mean": [30] * len(days), "relative_humidity_2m_mean": [50] * len(days),
            "precipitation_sum": [0] * len(days),
        }})

    monkeypatch.setattr(WeatherService, "get_weather_range", original_weather_range)
    monkeypatch.setattr(irrigation_service.requests, "get", get_weather)
    response = api.get(f"{url}/bulk", headers=farmer, params={"start_date": dates[0], "end_date": dates[-1]})
    assert response.status_code == 200, response.text
    assert [result["report"]["satellite"]["status"] for result in response.json()["results"]] == [
        "Moderate", "Weather data unavailable", "Moderate", "Moderate",
    ]
    archive = calls[WeatherService.ARCHIVE_URL]
    assert (archive["start_date"], archive["end_date"]) == (dates[0], dates[1])
    assert calls[WeatherService.FORECAST_URL]["forecast_days"] == 2
    assert [call[2] for call in scenes] == [dates[0], *dates[2:]]
    assert connection.irrigation_reports_collection.count_documents({"farm_id": farm_id}) == 3

    all_missing = True
    scenes.clear()
    response = api.get(f"{url}/bulk", headers=farmer, params={"start_date": dates[1], "end_date": dates[1]})
    assert response.json()["results"][0]["report"]["satellite"]["status"] == "Weather data unavailable"
    assert scenes == []


def test_bulk_preserves_other_reports_when_one_date_fails(api, example, monkeypatch):
    url, _, farmer, farm_id, _, _ = example
    start = PAST - timedelta(days=2)
    failed = (PAST - timedelta(days=1)).isoformat()
    save_report = routes.save_irrigation_report

    def save(data):
        if data["report_date"] == failed:
            raise RuntimeError("Could not save")
        return save_report(data)

    monkeypatch.setattr(routes, "save_irrigation_report", save)
    response = api.get(f"{url}/bulk", headers=farmer, params={"start_date": start, "end_date": PAST})
    assert response.status_code == 200, response.text
    results = response.json()["results"]
    assert [result["status"] for result in results] == ["success", "error", "success"]
    assert results[1] == {"date": failed, "status": "error", "detail": "Could not generate report"}
    assert connection.irrigation_reports_collection.count_documents({"farm_id": farm_id}) == 2


def test_bulk_uses_one_slot_and_only_generates_missing_or_stale_reports(api, example, monkeypatch):
    url, _, farmer, farm_id, scenes, _ = example
    missing = TODAY - timedelta(days=2)
    saved = TODAY - timedelta(days=1)
    request_report(api, url, farmer, saved)
    request_report(api, url, farmer, TODAY)
    connection.irrigation_reports_collection.update_one(
        {"farm_id": farm_id, "report_date": TODAY.isoformat()},
        {"$set": {"created_at": datetime.now(timezone.utc) - timedelta(days=1)}},
    )
    scenes.clear()

    original_inputs = routes.IrrigationService.get_report_inputs

    def get_inputs(*args):
        assert not routes.report_slots.acquire(blocking=False)
        return original_inputs(*args)

    monkeypatch.setattr(routes.IrrigationService, "get_report_inputs", get_inputs)
    params = {"start_date": missing, "end_date": TODAY}
    for _ in range(3):
        assert routes.report_slots.acquire(blocking=False)
    try:
        response = api.get(f"{url}/bulk", headers=farmer, params=params)
        assert response.status_code == 200, response.text
        assert all(result["status"] == "success" for result in response.json()["results"])
        assert [call[2] for call in scenes] == [missing.isoformat(), TODAY.isoformat()]

        assert routes.report_slots.acquire(blocking=False)
        try:
            scenes.clear()
            response = api.get(f"{url}/bulk", headers=farmer, params=params)
            assert response.status_code == 200, response.text
            assert all(result["status"] == "success" for result in response.json()["results"])
            assert scenes == []
        finally:
            routes.report_slots.release()
    finally:
        for _ in range(3):
            routes.report_slots.release()


@pytest.mark.parametrize("bulk", [False, True])
def test_past_forecasts_keep_the_snapshot_until_archive_data_arrives(api, example, monkeypatch, bulk):
    url, _, farmer, farm_id, scenes, _ = example
    observed_day, boundary_day, target = map(date.fromisoformat, ("2027-01-08", "2027-01-09", "2027-01-10"))
    clock = datetime(2027, 1, 11, 3, tzinfo=timezone.utc)

    class Clock(datetime):
        @classmethod
        def now(cls, tz):
            return clock.astimezone(tz)

    request_report(api, url, farmer)
    reports = connection.irrigation_reports_collection
    template = reports.find_one({"farm_id": farm_id}, {"_id": 0})
    for day, created in (
        (observed_day, datetime(2027, 1, 8, 18, 30, tzinfo=timezone.utc)),
        (boundary_day, datetime(2027, 1, 9, 18, 29, tzinfo=timezone.utc)),
        (target, datetime(2027, 1, 1, 3, tzinfo=timezone.utc)),
    ):
        reports.insert_one({
            **template, "report_date": day.isoformat(), "created_at": created,
            "weather": {**WEATHER, "rainfall": 5, "rain_probability": 60},
            "recommendation": {**template["recommendation"], "recommendation": "Recent rainfall is sufficient."},
        })
    monkeypatch.setattr(india_date, "datetime", Clock)
    monkeypatch.setattr(irrigation_report_schema, "datetime", Clock)
    archive_calls = []
    scenes.clear()

    def fake_get(url, params=None, **kwargs):
        if params is None:
            return SimpleNamespace(raise_for_status=lambda: None, content=b"image")
        assert url == WeatherService.ARCHIVE_URL
        archive_calls.append((params["start_date"], params["end_date"]))
        days = [target.isoformat()] if clock.day == 12 else []
        return SimpleNamespace(raise_for_status=lambda: None, json=lambda: {"daily": {
            "time": days, "temperature_2m_mean": [32], "relative_humidity_2m_mean": [45], "precipitation_sum": [8],
        }})

    def read_report():
        if bulk:
            result = api.get(f"{url}/bulk", headers=farmer, params={"start_date": observed_day, "end_date": target})
            assert result.status_code == 200, result.text
            records = result.json()["results"]
            assert all(record["status"] == "success" for record in records)
            assert records[0]["report"]["weather"].get("source") is None
            assert records[1]["report"]["weather"]["source"] == "forecast"
            return records[2]["report"]
        return request_report(api, f"{url}/report", farmer, target)

    monkeypatch.setattr(WeatherService, "get_weather_range", original_weather_range)
    monkeypatch.setattr(irrigation_service.requests, "get", fake_get)
    bounds = ((boundary_day if bulk else target).isoformat(), target.isoformat())
    retained = read_report()
    assert retained["weather"]["source"] == "forecast" and retained["weather"]["rainfall"] == 5
    assert "If " in retained["recommendation"]["recommendation"]
    assert "Recent rainfall" not in retained["recommendation"]["recommendation"]
    assert "_archive_checked_on" not in retained
    assert archive_calls == [bounds] and scenes == []
    assert request_report(api, url, farmer, target)["weather"]["source"] == "forecast"
    assert read_report()["weather"]["source"] == "forecast"
    assert archive_calls == [bounds]
    listing = api.get(f"{url}/reports", headers=farmer).json()["reports"]
    assert next(report for report in listing if report["report_date"] == target.isoformat())["weather"]["source"] == "forecast"
    assert all("_archive_checked_on" not in report for report in listing)

    clock += timedelta(days=1)
    observed = read_report()
    assert observed["weather"]["source"] == "observed" and observed["weather"]["rainfall"] == 8
    assert archive_calls == [bounds, bounds]
    assert [call[2] for call in scenes] == [target.isoformat()]
    assert request_report(api, url, farmer, target)["weather"]["source"] == "observed"
    assert read_report()["weather"]["source"] == "observed"
    assert archive_calls == [bounds, bounds]
    assert reports.find_one({"farm_id": farm_id, "report_date": target.isoformat()})["weather"]["source"] == "observed"


@pytest.mark.parametrize(("crop", "ndvi", "rainfall", "source", "status", "required", "saved"), [
    ("Sugarcane", 0.42, 5, "forecast", "Immediate Irrigation", 100_000, 0),
    ("Sugarcane", 0.42, 5, "observed", "Light Irrigation", 70_000, 30_000),
    ("Tomato", 0.42, 5, "observed", "No Irrigation Needed", 0, 50_000),
    ("Tomato", 0.55, 0, "observed", "Light Irrigation", 35_000, 15_000),
])
def test_rain_advice_and_net_liters_match_the_crop_need(
    api, example, monkeypatch, crop, ndvi, rainfall, source, status, required, saved,
):
    url, _, farmer, farm_id, _, _ = example
    connection.farms_collection.update_one(
        {"_id": ObjectId(farm_id)}, {"$set": {"crop_name": crop, "area": {"value": 1, "unit": "hectare"}}},
    )
    monkeypatch.setattr(WeatherService, "get_weather_range", lambda lat, lon, dates, pool: {
        day: {**WEATHER, "temperature": 32, "humidity": 60, "rainfall": rainfall,
              "rain_probability": 60 if source == "forecast" else None, "source": source}
        for day in dates
    })
    original = irrigation_service.scene_ndvi

    def scene(roi, scene_id):
        data, images = original(roi, scene_id)
        return {**data, "average_ndvi": ndvi}, images

    monkeypatch.setattr(irrigation_service, "scene_ndvi", scene)
    day = TODAY + timedelta(days=1) if source == "forecast" else PAST
    report = request_report(api, url, farmer, day)
    advice = report["recommendation"]
    assert advice["irrigation_status"] == status
    assert advice["estimated_water_required_liters"] == required
    assert advice["estimated_water_saved_liters"] == saved
    assert report["water_requirement"]["water_required_liters"] == required + saved
    assert report["water_requirement"]["is_estimate"] is False
    assert advice["best_irrigation_time"] == ("06:00 AM - 09:00 AM" if required else None)
    if source == "forecast":
        assert advice["recommendation"].startswith("If ")
        assert report["soil_moisture"]["soil_moisture_level"] == "Low"
    if status == "No Irrigation Needed":
        connection.irrigation_reports_collection.update_one({"farm_id": farm_id, "report_date": day.isoformat()}, {"$set": {
            "recommendation.best_irrigation_time": "06:00 AM - 09:00 AM",
            "recommendation.estimated_water_required_liters": 50_000,
        }})
        cached = request_report(api, url, farmer, day)["recommendation"]
        assert cached["best_irrigation_time"] is None
        assert cached["estimated_water_required_liters"] == 0
        assert cached["estimated_water_saved_liters"] == 50_000


def test_report_flags_fallback_crop_water_and_uses_full_ndvi_precision(api, example, monkeypatch):
    url, _, farmer, farm_id, _, _ = example
    connection.farms_collection.update_one(
        {"_id": ObjectId(farm_id)}, {"$set": {"crop_name": "Apple", "area": {"value": 1, "unit": "hectare"}}},
    )
    monkeypatch.setattr(WeatherService, "get_weather_range", lambda lat, lon, dates, pool: {
        day: {**WEATHER, "temperature": 36, "humidity": 40, "source": "observed"} for day in dates
    })
    original = irrigation_service.scene_ndvi

    def scene(roi, scene_id):
        data, images = original(roi, scene_id)
        return {**data, "average_ndvi": 0.6996}, images

    monkeypatch.setattr(irrigation_service, "scene_ndvi", scene)
    report = request_report(api, url, farmer)
    assert report["satellite"]["average_ndvi"] == 0.700
    assert report["soil_moisture"]["soil_moisture_score"] == 40
    assert report["recommendation"]["irrigation_status"] == "Immediate Irrigation"
    assert report["water_requirement"]["is_estimate"] is True
    assert report["water_requirement"]["water_requirement_mm_per_day"] == 5
    assert report["water_requirement"]["water_required_liters"] == 50_000
    report["weather"].pop("source")
    report["water_requirement"].pop("is_estimate")
    legacy = irrigation_report_schema.IrrigationReport(**report)
    assert legacy.weather.source is None and legacy.water_requirement.is_estimate is None


def test_weather_logs_error_type_and_status_without_url_or_coordinates(monkeypatch, caplog):
    def fail(*args, **kwargs):
        response = requests.Response()
        response.status_code = 502
        raise requests.HTTPError("https://weather.example/?latitude=11.238&longitude=77.534", response=response)

    monkeypatch.setattr(weather.requests, "get", fail)
    assert WeatherService.get_weather(11.238, 77.534, PAST.isoformat()) == dict.fromkeys(weather.WEATHER_KEYS)
    assert "HTTPError" in caplog.text and "502" in caplog.text
    assert all(text not in caplog.text for text in ("https://", "11.238", "77.534"))


def test_pictures_are_copied_where_the_disk_has_no_hard_links(api, example, monkeypatch):
    url, _, farmer, *_ = example

    def unsupported(*args):
        raise OSError("Hard links are not supported")

    monkeypatch.setattr(irrigation_service.Path, "hardlink_to", unsupported)
    report = request_report(api, url, farmer)
    for field in irrigation_service.IMAGE_FILES:
        assert api.get(report["satellite"][field]).status_code == 200
