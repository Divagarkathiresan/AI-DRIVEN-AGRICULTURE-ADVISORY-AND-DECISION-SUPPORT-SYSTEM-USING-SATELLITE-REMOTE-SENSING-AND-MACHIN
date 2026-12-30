import logging
from datetime import date, timedelta
from math import sqrt

import ee

from .config import initialize_gee


logger = logging.getLogger(__name__)
MASKED_SCL_CLASSES = (0, 1, 3, 7, 8, 9, 10, 11)
SENTINEL_COLLECTION = "COPERNICUS/S2_SR_HARMONIZED"
EPOCH = date(1970, 1, 1)
DAY_MS = 86_400_000
SEARCH_WINDOW = timedelta(days=30)
# Earth Engine filterDate excludes its end, so include the entire last day.
SEARCH_END = SEARCH_WINDOW + timedelta(days=1)


def calculate_health_score(avg_ndvi):
    if avg_ndvi >= 0.75:
        return 100, "Excellent"
    if avg_ndvi >= 0.60:
        return 85, "Good"
    if avg_ndvi >= 0.40:
        return 65, "Moderate"
    return 40, "Critical"


def farm_geometry(latitude, longitude, area_m2, boundary):
    if boundary:
        return ee.Geometry.Polygon([boundary])

    # Use a local projection with metre units to construct a square around the
    # farm. UTM covers most latitudes, with polar stereographic at the poles.
    zone = min(60, int((longitude + 180) / 6) + 1)
    epsg = (32600 if latitude >= 0 else 32700) + zone
    if latitude > 84:
        epsg = 3413
    elif latitude < -80:
        epsg = 3031
    projection = ee.Projection(f"EPSG:{epsg}")
    center = ee.Geometry.Point([longitude, latitude]).transform(projection, 1).coordinates()
    x, y = ee.Number(center.get(0)), ee.Number(center.get(1))
    half_side = sqrt(area_m2) / 2
    return ee.Geometry.Rectangle(
        [x.subtract(half_side), y.subtract(half_side), x.add(half_side), y.add(half_side)],
        proj=projection, geodesic=False,
    )


def nearest_scenes(scenes, target):
    midnight = (target - EPOCH).days * DAY_MS
    begin = midnight - SEARCH_WINDOW.days * DAY_MS
    end = midnight + SEARCH_END.days * DAY_MS
    candidates = [(abs(timestamp - midnight), index) for index, timestamp in scenes if begin <= timestamp < end]
    if not candidates:
        return []
    nearest = min(distance for distance, _ in candidates)
    return [index for distance, index in candidates if distance == nearest]


def _filter_scenes(collection, start, end):
    return collection.filterDate(start.isoformat(), end.isoformat()).filter(ee.Filter.lte("CLOUDY_PIXEL_PERCENTAGE", 20))


def _choose_tied_scene(collection, target):
    target_ee = ee.Date(target.isoformat())

    def with_date_difference(image):
        difference = ee.Date(image.get("system:time_start")).difference(target_ee, "day").abs()
        return image.set("date_difference", difference)

    return (
        _filter_scenes(collection, target - SEARCH_WINDOW, target + SEARCH_END)
        .map(with_date_difference).sort("date_difference").first().get("system:index")
    )


def find_scenes(latitude, longitude, report_dates, *, area_m2, boundary=None):
    if not initialize_gee():
        return None, {}
    try:
        roi = farm_geometry(latitude, longitude, area_m2, boundary)
        targets = {day: date.fromisoformat(day) for day in report_dates}
        targets = {day: target for day, target in targets.items() if target >= date.min + SEARCH_WINDOW}
        if not targets:
            return roi, {}
        collection = ee.ImageCollection(SENTINEL_COLLECTION).filterBounds(roi)
        ranged = _filter_scenes(
            collection, min(targets.values()) - SEARCH_WINDOW, max(targets.values()) + SEARCH_END,
        )
        scenes = ranged.reduceColumns(ee.Reducer.toList(2), ["system:index", "system:time_start"]).getInfo().get("list") or []
        candidates = {day: nearest_scenes(scenes, target) for day, target in targets.items()}
    except Exception:
        logger.warning("Earth Engine scene list is unavailable", exc_info=True)
        return None, {}

    selected = {day: matches[0] for day, matches in candidates.items() if len(matches) == 1}
    ties = {day: targets[day] for day, matches in candidates.items() if len(matches) > 1}
    if ties:
        # The server decides tie order. Reuse the original expression for tied days in one request.
        try:
            selected.update(ee.Dictionary({
                day: _choose_tied_scene(collection, target) for day, target in ties.items()
            }).getInfo())
        except Exception:
            logger.warning("Could not resolve Earth Engine scene ties", exc_info=True)
    return roi, selected


def scene_ndvi(roi, scene_id):
    try:
        image = ee.Image(f"{SENTINEL_COLLECTION}/{scene_id}")
        scl = image.select("SCL")
        clear = scl.remap(list(MASKED_SCL_CLASSES), [0] * len(MASKED_SCL_CLASSES), 1)
        image = image.updateMask(clear).clip(roi)
        # normalizedDifference masks negative inputs. An expression keeps low
        # reflectance pixels unless their difference is undefined.
        nir = image.select("B8").toFloat()
        red = image.select("B4").toFloat()
        ndvi = image.expression("(nir - red) / (nir + red)", {"nir": nir, "red": red})
        ndvi = ndvi.rename("NDVI").updateMask(nir.add(red).neq(0))

        region = {"reducer": ee.Reducer.mean(), "geometry": roi, "scale": 10, "maxPixels": 1e9}
        statistics = ee.Dictionary({
            "average": ndvi.reduceRegion(**region),
            "healthy": ndvi.gte(0.5).reduceRegion(**region),
        }).getInfo()
        average = (statistics.get("average") or {}).get("NDVI")
        healthy = (statistics.get("healthy") or {}).get("NDVI")
        if average is None or healthy is None:
            return None

        score, status = calculate_health_score(average)
        data = {
            "average_ndvi": average,
            "health_score": score,
            "status": status,
            "healthy_area": round(healthy * 100, 2),
        }
        return data, {
            "satellite_image_url": (image, {"bands": ["B4", "B3", "B2"], "min": 0, "max": 3000}),
            "ndvi_image_url": (ndvi, {"min": 0, "max": 1, "palette": ["red", "yellow", "green"]}),
        }
    except Exception:
        logger.warning("Earth Engine imagery is unavailable", exc_info=True)
        return None


def thumbnail_url(roi, image, style):
    return image.visualize(**style).getThumbURL({"region": roi, "dimensions": 1024, "format": "png"})
