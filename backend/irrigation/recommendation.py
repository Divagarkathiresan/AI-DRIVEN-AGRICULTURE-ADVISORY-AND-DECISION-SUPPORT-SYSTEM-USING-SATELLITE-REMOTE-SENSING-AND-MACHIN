from datetime import datetime, timezone


class IrrigationRecommendation:

    @staticmethod
    def water_application(status: str | None, daily_liters: float):
        fraction = {
            "No Irrigation Needed": 0,
            "Postpone Irrigation": 0,
            "Light Irrigation": 0.70,
            "Immediate Irrigation": 1,
        }.get(status)
        if fraction is None:
            return {}
        required = round(daily_liters * fraction, 2)
        amounts = {
            "estimated_water_required_liters": required,
            "estimated_water_saved_liters": round(daily_liters - required, 2),
        }
        if fraction == 0:
            amounts["best_irrigation_time"] = None
        return amounts

    @staticmethod
    def generate(
        soil_moisture_level: str,
        soil_moisture_score: int | None,
        rain_probability: float | None,
        rainfall: float | None,
        temperature: float | None,
        water_required_liters: float,
        *,
        water_requirement_mm_per_day: float,
        forecast: bool,
    ):

        if any(value is None for value in (rainfall, temperature, soil_moisture_score)):
            return {
                "irrigation_status": "Unavailable", "recommendation": None,
                "best_irrigation_time": None, "soil_moisture_level": "Unavailable",
                "soil_moisture_score": None, "estimated_water_required_liters": None,
                "estimated_water_saved_liters": None, "generated_at": datetime.now(timezone.utc),
            }

        enough_rain = rainfall >= max(5, water_requirement_mm_per_day)
        if forecast and rain_probability is not None and rain_probability >= 70:
            status = "Postpone Irrigation"
            recommendation = "Rain is likely. Delay irrigation and reassess the crop's needs if rain falls."
        elif not forecast and enough_rain:
            status = "No Irrigation Needed"
            recommendation = "Observed rainfall met the crop's daily water need. Skip irrigation."
        elif soil_moisture_level == "High":
            status = "No Irrigation Needed"
            recommendation = (
                "If soil moisture stays high, skip irrigation to avoid overwatering." if forecast
                else "Soil moisture is already high. Avoid over-irrigation."
            )
        elif soil_moisture_level == "Moderate":
            status = "Light Irrigation"
            recommendation = (
                "If soil moisture stays moderate, apply a moderate amount of water." if forecast
                else "Apply a moderate amount of water to maintain soil moisture."
            )
        else:
            status = "Immediate Irrigation"
            recommendation = (
                "If soil moisture stays low, irrigate as soon as possible." if forecast
                else "Soil moisture is low. Irrigate the field as soon as possible."
            )

        if forecast and enough_rain and status in {"Light Irrigation", "Immediate Irrigation"}:
            recommendation += " If the forecast rainfall meets the crop's daily water need, skip irrigation."

        if temperature >= 35:
            best_time = "06:00 AM - 08:00 AM"
        elif temperature >= 30:
            best_time = "06:00 AM - 09:00 AM"
        else:
            best_time = "05:00 PM - 07:00 PM"

        return {
            "irrigation_status": status,
            "recommendation": recommendation,
            "best_irrigation_time": best_time,
            "soil_moisture_level": soil_moisture_level,
            "soil_moisture_score": soil_moisture_score,
            "generated_at": datetime.now(timezone.utc).isoformat(),
            **IrrigationRecommendation.water_application(status, water_required_liters),
        }
