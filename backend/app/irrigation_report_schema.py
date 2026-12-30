"""MongoDB document schema for consolidated irrigation reports."""

from datetime import datetime, timezone
from typing import Literal, Optional

from pydantic import BaseModel, FiniteFloat, Field


class Weather(BaseModel):
    source: Literal["forecast", "observed"] | None = None
    temperature: Optional[FiniteFloat] = None
    humidity: Optional[FiniteFloat] = None
    rainfall: Optional[FiniteFloat] = None
    wind_speed: Optional[FiniteFloat] = None
    rain_probability: Optional[FiniteFloat] = None


class Satellite(BaseModel):
    average_ndvi: Optional[FiniteFloat] = None
    health_score: Optional[int] = None
    healthy_area: Optional[FiniteFloat] = None
    status: str
    satellite_image_url: Optional[str] = None
    ndvi_image_url: Optional[str] = None
    recommendation: Optional[str] = None


class SoilMoisture(BaseModel):
    soil_moisture_score: Optional[int] = None
    soil_moisture_level: str


class WaterRequirement(BaseModel):
    crop: str
    farm_area: FiniteFloat
    unit: str
    water_requirement_mm_per_day: FiniteFloat
    water_required_liters: FiniteFloat
    is_estimate: bool | None = None


class Recommendation(BaseModel):
    irrigation_status: str
    recommendation: Optional[str] = None
    best_irrigation_time: Optional[str] = None
    soil_moisture_level: str
    soil_moisture_score: Optional[int] = None
    estimated_water_required_liters: Optional[FiniteFloat] = None
    estimated_water_saved_liters: Optional[FiniteFloat] = None
    generated_at: datetime


class IrrigationReport(BaseModel):
    """Document stored in MongoDB's irrigation_reports collection."""

    farm_id: str
    report_date: str
    crop_name: str
    location: dict
    weather: Weather
    satellite: Satellite
    soil_moisture: SoilMoisture
    water_requirement: WaterRequirement
    recommendation: Recommendation
    crop_day: Optional[int] = None
    crop_stage: Optional[str] = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
