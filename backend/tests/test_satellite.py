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
        assert ndvi.generate_ndvi(11, 77, "2026-01-01", area_m2=10000) is None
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


def test_ndvi_reduction_keeps_low_clear_pixels_and_builds_both_thumbnails(monkeypatch):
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
            return {"NDVI": SimpleNamespace(getInfo=lambda: sum(self.levels) / len(self.levels))}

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

        def size(self):
            return SimpleNamespace(getInfo=lambda: 1)

        def map(self, callback):
            return self

        def sort(self, key):
            return self

        def first(self):
            return Image()

    monkeypatch.setattr(ndvi, "initialize_gee", lambda: True)
    def farm_geometry(*args):
        calls.append(("geometry", *args))
        return "farm"

    monkeypatch.setattr(ndvi, "farm_geometry", farm_geometry)
    monkeypatch.setattr(ndvi, "ee", SimpleNamespace(
        Date=lambda value: value, ImageCollection=lambda name: Collection(),
        Filter=SimpleNamespace(lte=lambda *args: args), Reducer=SimpleNamespace(mean=lambda: "mean"),
    ))
    result = ndvi.generate_ndvi(11, 77, "2026-01-01", area_m2=10000)
    assert calls == [
        ("geometry", 11, 77, 10000, None), ("bounds", "farm"), ("dates", "2025-12-02", "2026-02-01"),
        ("filter", ("CLOUDY_PIXEL_PERCENTAGE", 20)),
    ]
    assert result["average_ndvi"] == pytest.approx(0.233)
    assert result["healthy_area"] == pytest.approx(33.33)
    assert result["satellite_image_url"] == "https://stub.invalid/rgb"
    assert result["ndvi_image_url"] == "https://stub.invalid/ndvi"

    def fail_after_initializing(value):
        raise RuntimeError("Earth Engine remote error")

    monkeypatch.setattr(ndvi.ee, "Date", fail_after_initializing)
    assert ndvi.generate_ndvi(11, 77, "2026-01-01", area_m2=10000) is None
