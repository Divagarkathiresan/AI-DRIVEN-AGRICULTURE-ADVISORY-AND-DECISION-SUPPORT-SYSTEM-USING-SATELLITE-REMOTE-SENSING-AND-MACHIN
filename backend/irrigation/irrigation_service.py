import logging
from pathlib import Path
from tempfile import NamedTemporaryFile

import requests

from .recommendation import IrrigationRecommendation
from .soil_moisture import SoilMoistureEstimator
from .water_requirement import WaterRequirementCalculator
from .weather import WeatherService, has_required_weather
from satellite.ndvi import generate_ndvi


logger = logging.getLogger(__name__)
OUTPUT_DIR = Path(__file__).resolve().parents[1] / "output"
IMAGE_FILES = {"ndvi_image_url": "ndvi.png", "satellite_image_url": "satellite.png"}
SATELLITE_ADVICE = {
    "Excellent": "Crop is healthy. Continue current practices.",
    "Good": "Crop is doing well. Monitor for any changes.",
    "Moderate": "Crop health is moderate. Consider additional fertilization.",
    "Critical": "Crop health is critical. Immediate attention required.",
}


def download_images(farm_id: str, report_date: str, satellite: dict):
    folder = OUTPUT_DIR / "ndvi_images" / f"{farm_id}_{report_date}"
    folder.mkdir(parents=True, exist_ok=True)
    for field, filename in IMAGE_FILES.items():
        path = folder / filename
        url = satellite.get(field)
        if not url:
            continue
        response = requests.get(url, timeout=30)
        response.raise_for_status()
        with NamedTemporaryFile(dir=folder, delete=False) as temporary:
            temporary_path = Path(temporary.name)
            try:
                temporary.write(response.content)
                temporary.close()
                temporary_path.replace(path)
            finally:
                temporary_path.unlink(missing_ok=True)
        satellite[field] = "output/" + path.relative_to(OUTPUT_DIR).as_posix()


class IrrigationService:
    @staticmethod
    def generate_irrigation_plan(farm_id: str, farm: dict, report_date: str):
        location = farm["location"]
        crop = farm["crop_name"]
        area = farm["area"]
        water = WaterRequirementCalculator.calculate(crop, area["value"], area["unit"])
        weather = WeatherService.get_weather(location["latitude"], location["longitude"], report_date)
        satellite = None
        weather_available = has_required_weather(weather)
        if weather_available:
            satellite = generate_ndvi(
                location["latitude"], location["longitude"], report_date,
                area_m2=WaterRequirementCalculator.area_in_square_metres(area["value"], area["unit"]),
                boundary=farm.get("boundary"),
            )
            if satellite:
                try:
                    download_images(farm_id, report_date, satellite)
                except (OSError, requests.RequestException):
                    # The advice needs only the NDVI values, so keep it without pictures.
                    logger.warning("Could not store Earth Engine thumbnails", exc_info=True)
                    for field in IMAGE_FILES:
                        if not str(satellite.get(field)).startswith("output/"):
                            satellite[field] = None

        if satellite:
            satellite["recommendation"] = SATELLITE_ADVICE[satellite["status"]]
            soil = SoilMoistureEstimator.estimate(
                satellite["average_ndvi"], weather["temperature"], weather["humidity"],
                weather["rainfall"], weather.get("rain_probability"),
            )
        else:
            satellite = {
                "status": "Satellite data unavailable" if weather_available else "Weather data unavailable",
                "recommendation": None,
            }
            soil = {"soil_moisture_score": None, "soil_moisture_level": "Unavailable"}

        recommendation = IrrigationRecommendation.generate(
            **soil, rain_probability=weather.get("rain_probability"), rainfall=weather.get("rainfall"),
            temperature=weather.get("temperature"), water_required_liters=water["water_required_liters"],
        )
        return {
            "farm_id": farm_id, "report_date": report_date, "crop_name": crop, "location": location,
            "weather": weather, "satellite": satellite, "soil_moisture": soil,
            "water_requirement": water, "recommendation": recommendation,
        }
