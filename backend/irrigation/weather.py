import logging
from datetime import date
from math import isfinite

import requests
from app.india_date import INDIA, today


logger = logging.getLogger(__name__)
WEATHER_KEYS = {
    "temperature": "temperature_2m_mean",
    "humidity": "relative_humidity_2m_mean",
    "rainfall": "precipitation_sum",
    "wind_speed": "wind_speed_10m_max",
    "rain_probability": "precipitation_probability_max",
}


def has_required_weather(weather):
    return bool(weather) and all(weather.get(field) is not None for field in ("temperature", "humidity", "rainfall"))


class WeatherService:
    FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
    ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"

    @staticmethod
    def get_weather(latitude: float, longitude: float, report_date: str):
        return WeatherService._get_weather_days(latitude, longitude, [report_date], today())[report_date]

    @staticmethod
    def get_weather_range(latitude: float, longitude: float, report_dates: list[str], pool):
        current_date = today()
        archive = []
        forecast = []
        for report_date in report_dates:
            dates = archive if date.fromisoformat(report_date) < current_date else forecast
            dates.append(report_date)
        jobs = [
            pool.submit(WeatherService._get_weather_days, latitude, longitude, dates, current_date)
            for dates in (archive, forecast) if dates
        ]
        return {day: weather for job in jobs for day, weather in job.result().items()}

    @staticmethod
    def _get_weather_days(latitude: float, longitude: float, report_dates: list[str], current_date: date):
        target = max(map(date.fromisoformat, report_dates))
        archive = target < current_date
        params = {
            "latitude": latitude,
            "longitude": longitude,
            "daily": [
                field for name, field in WEATHER_KEYS.items()
                if not archive or name != "rain_probability"
            ],
            "timezone": INDIA.key,
        }
        if archive:
            params.update(start_date=min(report_dates), end_date=max(report_dates))
        else:
            params["forecast_days"] = (target - current_date).days + 1

        response = None
        try:
            response = requests.get(
                WeatherService.ARCHIVE_URL if archive else WeatherService.FORECAST_URL,
                params=params, timeout=10,
            )
            response.raise_for_status()
            daily = response.json()["daily"]
            indices = {}
            for index, day in enumerate(daily["time"]):
                indices.setdefault(day, index)
        except (requests.RequestException, KeyError, TypeError, ValueError) as error:
            failure_response = getattr(error, "response", response)
            if failure_response is None:
                failure_response = response
            logger.warning("Weather data is unavailable (%s, status=%s)",
                           type(error).__name__, getattr(failure_response, "status_code", None))
            return {day: dict.fromkeys(WEATHER_KEYS) for day in report_dates}

        reports = {}
        for day in report_dates:
            index = indices.get(day)
            weather = {}
            for name, field in WEATHER_KEYS.items():
                values = daily.get(field)
                value = values[index] if index is not None and isinstance(values, list) and index < len(values) else None
                weather[name] = value if isinstance(value, (float, int)) and isfinite(value) else None
            if index is not None:
                weather["source"] = "observed" if archive else "forecast"
            reports[day] = weather
        return reports
