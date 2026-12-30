import logging
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from pathlib import Path
from shutil import copyfile
from tempfile import NamedTemporaryFile

import requests

from satellite.ndvi import find_scenes, scene_ndvi, thumbnail_url
from .recommendation import IrrigationRecommendation
from .soil_moisture import SoilMoistureEstimator
from .water_requirement import WaterRequirementCalculator
from .weather import WeatherService, has_required_weather


logger = logging.getLogger(__name__)
OUTPUT_DIR = Path(__file__).resolve().parents[1] / "output"
IMAGE_FILES = {"ndvi_image_url": "ndvi.png", "satellite_image_url": "satellite.png"}
SATELLITE_ADVICE = {
    "Excellent": "Crop is healthy. Continue current practices.",
    "Good": "Crop is doing well. Monitor for any changes.",
    "Moderate": "Crop health is moderate. Consider additional fertilization.",
    "Critical": "Crop health is critical. Immediate attention required.",
}


def download_image(farm_id, report_dates, field, roi, image, style):
    try:
        url = thumbnail_url(roi, image, style)
        response = requests.get(url, timeout=30)
        response.raise_for_status()
    except Exception:
        # Each picture is optional once the NDVI statistics are available.
        logger.warning("Could not download Earth Engine thumbnail", exc_info=True)
        return {}

    paths = {}
    root = OUTPUT_DIR / "ndvi_images"
    try:
        root.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=root, delete=False) as temporary:
            source = Path(temporary.name)
            try:
                temporary.write(response.content)
                temporary.close()
                for report_date in report_dates:
                    folder = root / f"{farm_id}_{report_date}"
                    path = folder / IMAGE_FILES[field]
                    staged = folder / source.name
                    try:
                        folder.mkdir(parents=True, exist_ok=True)
                        try:
                            staged.hardlink_to(source)
                        except OSError:
                            # Some disks have no hard links.
                            copyfile(source, staged)
                        try:
                            staged.replace(path)
                        finally:
                            staged.unlink(missing_ok=True)
                        paths[report_date] = "output/" + path.relative_to(OUTPUT_DIR).as_posix()
                    except OSError:
                        logger.warning("Could not store Earth Engine thumbnail for %s", report_date, exc_info=True)
            finally:
                source.unlink(missing_ok=True)
    except OSError:
        logger.warning("Could not stage Earth Engine thumbnail", exc_info=True)
    return paths


class IrrigationService:
    @staticmethod
    def get_report_inputs(farm_id: str, farm: dict, report_dates: list[str]):
        location = farm["location"]
        latitude, longitude = location["latitude"], location["longitude"]
        area = farm["area"]
        satellite = {}
        with ThreadPoolExecutor(max_workers=6) as pool:
            weather = WeatherService.get_weather_range(latitude, longitude, report_dates, pool)
            available_dates = [day for day in report_dates if has_required_weather(weather[day])]
            if available_dates:
                roi, selected = find_scenes(
                    latitude, longitude, available_dates,
                    area_m2=WaterRequirementCalculator.area_in_square_metres(area["value"], area["unit"]),
                    boundary=farm.get("boundary"),
                )
                dates_by_scene = {}
                for day, scene_id in selected.items():
                    dates_by_scene.setdefault(scene_id, []).append(day)

                pictures = []
                scenes = pool.map(partial(scene_ndvi, roi), dates_by_scene)
                for dates, scene in zip(dates_by_scene.values(), scenes):
                    if scene is None:
                        continue
                    data, images = scene
                    satellite.update((day, data.copy()) for day in dates)
                    for field, (image, style) in images.items():
                        job = pool.submit(download_image, farm_id, dates, field, roi, image, style)
                        pictures.append((field, job))
                for field, job in pictures:
                    for day, path in job.result().items():
                        satellite[day][field] = path
        return {day: (weather[day], satellite.get(day)) for day in report_dates}

    @staticmethod
    def generate_irrigation_plan(farm_id: str, farm: dict, report_date: str, inputs=None):
        location = farm["location"]
        crop = farm["crop_name"]
        area = farm["area"]
        water = WaterRequirementCalculator.calculate(crop, area["value"], area["unit"])
        if inputs is None:
            inputs = IrrigationService.get_report_inputs(farm_id, farm, [report_date])[report_date]
        weather, satellite = inputs
        return {
            "farm_id": farm_id, "report_date": report_date, "crop_name": crop, "location": location,
            "weather": weather, "water_requirement": water,
            **IrrigationService.build_advice(weather, satellite, water),
        }

    @staticmethod
    def build_advice(weather, satellite, water):
        weather_available = has_required_weather(weather)
        forecast = weather.get("source") == "forecast"

        if satellite:
            satellite["recommendation"] = SATELLITE_ADVICE[satellite["status"]]
            soil = SoilMoistureEstimator.estimate(
                satellite["average_ndvi"], weather["temperature"], weather["humidity"],
                0 if forecast else weather["rainfall"], weather.get("rain_probability"),
            )
            satellite["average_ndvi"] = round(satellite["average_ndvi"], 3)
        else:
            satellite = {
                "status": "Satellite data unavailable" if weather_available else "Weather data unavailable",
                "recommendation": None,
            }
            soil = {"soil_moisture_score": None, "soil_moisture_level": "Unavailable"}

        recommendation = IrrigationRecommendation.generate(
            **soil, rain_probability=weather.get("rain_probability"), rainfall=weather.get("rainfall"),
            temperature=weather.get("temperature"), water_required_liters=water["water_required_liters"],
            water_requirement_mm_per_day=water["water_requirement_mm_per_day"], forecast=forecast,
        )
        return {
            "satellite": satellite, "soil_moisture": soil, "recommendation": recommendation,
        }
