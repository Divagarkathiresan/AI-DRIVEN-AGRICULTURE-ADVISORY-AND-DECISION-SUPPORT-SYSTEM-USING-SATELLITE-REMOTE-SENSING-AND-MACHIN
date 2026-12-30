from datetime import date, datetime, time, timedelta, timezone
from random import Random
from types import SimpleNamespace

import pytest

from satellite import config, ndvi


def test_earth_engine_is_initialized_once_and_uses_project(monkeypatch):
    calls = []
    transports = []
    monkeypatch.setenv("EE_PROJECT_ID", "local-test")
    monkeypatch.setattr(config, "_initialized", False)
    monkeypatch.setattr(config.ee, "Initialize", lambda **kwargs: calls.append(kwargs))
    monkeypatch.setattr(config.ee.data, "setMaxRetries", lambda count: calls.append(count))

    def transport(timeout):
        transports.append(timeout)
        return SimpleNamespace(request=lambda url: url)

    monkeypatch.setattr(config.httplib2, "Http", transport)
    assert config.initialize_gee() is True
    assert config.initialize_gee() is True
    assert len(calls) == 2 and calls[0] == 0 and calls[1]["project"] == "local-test"
    assert calls[1]["http_transport"].request("stub") == "stub"
    assert transports == [30]


def test_earth_engine_failure_is_logged_and_unavailable(monkeypatch, caplog):
    calls = []

    def initialize(**kwargs):
        calls.append(kwargs)
        raise RuntimeError("No Earth Engine credentials")

    monkeypatch.setattr(config, "_initialized", False)
    monkeypatch.setattr(config.ee, "Initialize", initialize)
    monkeypatch.delenv("EE_PROJECT_ID", raising=False)
    for _ in range(2):
        assert ndvi.find_scenes(11, 77, ["2026-01-01"], area_m2=10000) == (None, {})
    # Every request retries, so a brief outage recovers without a restart.
    assert [call["project"] for call in calls] == ["smart-agriculture-ai-503703"] * 2
    assert "Earth Engine initialization failed" in caplog.text


def test_ee_geometry_is_polygon_or_area_matched_projected_square(monkeypatch):
    class Number(float):
        def add(self, value):
            return self + value

        def subtract(self, value):
            return self - value

    class Point:
        def __init__(self, point):
            assert point == [77, 11]

        def transform(self, projection, tolerance):
            assert projection == "EPSG:32643" and tolerance == 1
            return self

        def coordinates(self):
            return {0: 1000, 1: 3000}

    monkeypatch.setattr(ndvi, "ee", SimpleNamespace(
        Geometry=SimpleNamespace(
            Point=Point, Polygon=lambda rings: rings,
            Rectangle=lambda coords, **kwargs: (coords, kwargs),
        ),
        Projection=lambda code: code, Number=Number,
    ))
    boundary = [[77, 11], [78, 11], [77, 12]]
    assert ndvi.farm_geometry(11, 77, 10000, boundary) == [boundary]
    coordinates, settings = ndvi.farm_geometry(11, 77, 10000, None)
    assert coordinates == [950, 2950, 1050, 3050]
    assert settings == {"proj": "EPSG:32643", "geodesic": False}


@pytest.mark.parametrize("missing", [None, "average", "healthy"])
def test_ndvi_reduction_keeps_low_clear_pixels_and_builds_both_thumbnails(monkeypatch, missing):
    calls = []

    class Values:
        def __init__(self, levels):
            self.levels = levels

        def remap(self, classes, values, fallback):
            mapping = dict(zip(classes, values))
            assert {3, 8, 9, 10} <= mapping.keys()
            return Values([mapping.get(level, fallback) for level in self.levels])

        def toFloat(self):
            return self

        def add(self, other):
            return Values([a + b for a, b in zip(self.levels, other.levels)])

        def neq(self, value):
            return Values([level != value for level in self.levels])

        def rename(self, name):
            assert name == "NDVI"
            return self

        def updateMask(self, mask):
            return Values([value for value, keep in zip(self.levels, mask.levels) if keep])

        def gte(self, limit):
            return Values([level >= limit for level in self.levels])

        def reduceRegion(self, **kwargs):
            assert kwargs["geometry"] == "farm"
            return {"NDVI": sum(self.levels) / len(self.levels)}

        def visualize(self, **kwargs):
            assert kwargs["palette"]
            return SimpleNamespace(getThumbURL=lambda settings: "https://stub.invalid/ndvi")

    class Image:
        def __init__(self):
            self.bands = {"SCL": Values([4, 5, 9, 4]), "B8": Values([9, 11, 60, 17]), "B4": Values([11, 9, 1, 3])}

        def select(self, band):
            return self.bands[band]

        def updateMask(self, clear):
            assert clear.levels == [1, 1, 0, 1]
            self.bands = {key: column.updateMask(clear) for key, column in self.bands.items()}
            return self

        def clip(self, roi):
            assert roi == "farm"
            return self

        def expression(self, expression, bands):
            assert expression == "(nir - red) / (nir + red)"
            return Values([(nir - red) / (nir + red) for nir, red in zip(bands["nir"].levels, bands["red"].levels)])

        def visualize(self, **kwargs):
            assert kwargs["bands"] == ["B4", "B3", "B2"]
            return SimpleNamespace(getThumbURL=lambda settings: "https://stub.invalid/rgb")

    def get_info(statistics):
        calls.append("getInfo")
        if missing:
            statistics[missing]["NDVI"] = None
        return statistics

    monkeypatch.setattr(ndvi, "ee", SimpleNamespace(
        Image=lambda asset: Image(),
        Reducer=SimpleNamespace(mean=lambda: "mean"),
        Dictionary=lambda data: SimpleNamespace(getInfo=lambda: get_info(data)),
    ))
    result = ndvi.scene_ndvi("farm", "scene")
    assert calls == ["getInfo"]
    if missing:
        assert result is None
        return
    data, images = result
    assert data["average_ndvi"] == pytest.approx(0.7 / 3)
    assert data["healthy_area"] == pytest.approx(33.33)
    assert ndvi.thumbnail_url("farm", *images["satellite_image_url"]) == "https://stub.invalid/rgb"
    assert ndvi.thumbnail_url("farm", *images["ndvi_image_url"]) == "https://stub.invalid/ndvi"


def test_candidate_list_uses_original_filters_and_only_resolves_exact_ties_remotely(monkeypatch):
    calls = []
    midnight = datetime(2026, 1, 1, tzinfo=timezone.utc)
    timestamp = int(midnight.timestamp() * 1000)

    class Collection:
        def filterBounds(self, roi):
            calls.append(("bounds", roi))
            return self

        def filterDate(self, start, end):
            calls.append(("dates", start, end))
            return self

        def filter(self, predicate):
            calls.append(("filter", predicate))
            return self

        def reduceColumns(self, reducer, columns):
            calls.append(("columns", reducer, columns))
            return SimpleNamespace(getInfo=list_scenes)

    def list_scenes():
        calls.append("list_scenes")
        return {"list": [
            ("early", timestamp - 3_600_000), ("late", timestamp + 3_600_000),
        ]}

    monkeypatch.setattr(ndvi, "initialize_gee", lambda: True)

    def farm_geometry(*args):
        calls.append(("geometry", *args))
        return "farm"

    def image_collection(name):
        assert name == "COPERNICUS/S2_SR_HARMONIZED"
        return Collection()

    def resolve_tie(collection, target):
        calls.append(("tie", target.isoformat()))
        return "late"

    def choices(data):
        calls.append("choices")
        return data

    monkeypatch.setattr(ndvi, "farm_geometry", farm_geometry)
    monkeypatch.setattr(ndvi, "_choose_tied_scene", resolve_tie)
    monkeypatch.setattr(ndvi, "ee", SimpleNamespace(
        ImageCollection=image_collection,
        Filter=SimpleNamespace(lte=lambda *args: args), Reducer=SimpleNamespace(toList=lambda size: size),
        Dictionary=lambda data: SimpleNamespace(getInfo=lambda: choices(data)),
    ))
    roi, selected = ndvi.find_scenes(11, 77, ["2026-01-01", "2026-01-02"], area_m2=10000)
    assert roi == "farm" and selected == {"2026-01-01": "late", "2026-01-02": "late"}
    assert calls == [
        ("geometry", 11, 77, 10000, None), ("bounds", "farm"), ("dates", "2025-12-02", "2026-02-02"),
        ("filter", ("CLOUDY_PIXEL_PERCENTAGE", 20)), ("columns", 2, ["system:index", "system:time_start"]),
        "list_scenes", ("tie", "2026-01-01"), "choices",
    ]

    def fail_after_initializing(*args):
        raise RuntimeError("Earth Engine remote error")

    monkeypatch.setattr(ndvi.ee, "ImageCollection", fail_after_initializing)
    assert ndvi.find_scenes(11, 77, ["2026-01-01"], area_m2=10000) == (None, {})


def test_nearest_scene_candidates_match_the_previous_day_window_and_distance():
    random = Random(128)
    initial = date(2026, 1, 1)

    def reference(scenes, target):
        midnight = datetime.combine(target, time.min, timezone.utc)
        start = midnight - timedelta(days=30)
        end = midnight + timedelta(days=31)
        scores = [
            (scene, abs((captured - midnight) / timedelta(days=1)))
            for scene, captured in scenes if start <= captured < end
        ]
        scores.sort(key=lambda row: row[1])
        return [scene for scene, distance in scores if distance == scores[0][1]]

    for _ in range(100):
        for offset in range(31):
            target = initial + timedelta(days=offset)
            midnight = datetime.combine(target, time.min, timezone.utc)
            offsets = [timedelta(hours=random.randrange(-24 * 60, 24 * 60)) for _ in range(random.randrange(50))]
            offsets += [
                timedelta(days=-30), timedelta(days=-30, milliseconds=-1),
                timedelta(days=31), timedelta(days=31, milliseconds=-1),
            ]
            if random.choice([True, False]):
                offsets += [timedelta(hours=-5, minutes=-30), timedelta(hours=5, minutes=30)] * 2
            scenes = [(scene, midnight + distance) for scene, distance in enumerate(offsets)]
            random.shuffle(scenes)
            encoded = [(scene, round(captured.timestamp() * 1000)) for scene, captured in scenes]
            assert ndvi.nearest_scenes(encoded, target) == reference(scenes, target)

    assert ndvi.nearest_scenes([], initial) == []
    midnight = round(datetime.combine(initial, time.min, timezone.utc).timestamp() * 1000)
    assert ndvi.nearest_scenes([("inside", midnight + 31 * 86_400_000 - 1)], initial) == ["inside"]
    assert ndvi.nearest_scenes([("outside", midnight + 31 * 86_400_000)], initial) == []
