import logging
from datetime import date, timedelta
from math import sqrt

import ee

from .config import initialize_gee


logger = logging.getLogger(__name__)
MASKED_SCL_CLASSES = (0, 1, 3, 7, 8, 9, 10, 11)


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


def generate_ndvi(latitude, longitude, target_date, *, area_m2, boundary=None, search_days=30):
    if not initialize_gee():
        return None
    try:
        roi = farm_geometry(latitude, longitude, area_m2, boundary)
        target = date.fromisoformat(target_date)
        target_ee = ee.Date(target_date)

        def with_date_difference(image):
            difference = ee.Date(image.get("system:time_start")).difference(target_ee, "day").abs()
            return image.set("date_difference", difference)

        collection = (
            ee.ImageCollection("COPERNICUS/S2_SR_HARMONIZED")
            .filterBounds(roi)
            .filterDate(
                (target - timedelta(days=search_days)).isoformat(),
                (target + timedelta(days=search_days + 1)).isoformat(),
            )
            .filter(ee.Filter.lte("CLOUDY_PIXEL_PERCENTAGE", 20))
        )
        if collection.size().getInfo() == 0:
            return None

        image = collection.map(with_date_difference).sort("date_difference").first()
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
        average = ndvi.reduceRegion(**region).get("NDVI").getInfo()
        if average is None:
            return None
        healthy = ndvi.gte(0.5).reduceRegion(**region).get("NDVI").getInfo()
        if healthy is None:
            return None

        score, status = calculate_health_score(average)
        thumbnail = {"region": roi, "dimensions": 1024, "format": "png"}
        return {
            "average_ndvi": round(average, 3),
            "health_score": score,
            "status": status,
            "healthy_area": round(healthy * 100, 2),
            "satellite_image_url": image.visualize(bands=["B4", "B3", "B2"], min=0, max=3000).getThumbURL(thumbnail),
            "ndvi_image_url": ndvi.visualize(min=0, max=1, palette=["red", "yellow", "green"]).getThumbURL(thumbnail),
        }
    except Exception:
        logger.warning("Earth Engine imagery is unavailable", exc_info=True)
        return None
