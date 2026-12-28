from typing import Literal

from pydantic import BaseModel, Field


class CarbonCreditRequest(BaseModel):
    """Farm-practice inputs used to estimate carbon-credit potential."""

    farm_id: str = Field(min_length=1)
    crop: str
    farm_area: float = Field(gt=0, allow_inf_nan=False)
    area_unit: Literal["acre", "hectare"] = "acre"

    irrigation_method: Literal["Flood", "Sprinkler", "Drip"]
    fertilizer_type: Literal["Chemical", "Organic", "Organic + Chemical"]
    tillage_practice: Literal["Conventional", "Reduced", "Zero"]
    residue_management: Literal["Burned", "Removed", "Retained"]

    fertilizer_quantity_kg: float = Field(default=0, ge=0, allow_inf_nan=False)
    water_usage_liters_per_day: float = Field(default=0, ge=0, allow_inf_nan=False)
