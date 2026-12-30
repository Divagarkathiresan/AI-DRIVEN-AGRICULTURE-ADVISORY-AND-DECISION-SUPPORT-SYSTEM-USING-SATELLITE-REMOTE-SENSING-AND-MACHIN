class WaterRequirementCalculator:

    # Daily crop water requirement (mm/day)
    CROP_WATER_REQUIREMENT = {
        "rice": 8,
        "wheat": 5,
        "maize": 5,
        "cotton": 6,
        "sugarcane": 10,
        "banana": 7, 
        "coconut": 6,
        "groundnut": 5,
        "turmeric": 6,
        "onion": 4,
        "tomato": 5,
        "potato": 5,
        "pepper": 5,
    }

    @staticmethod
    def calculate(crop_name: str, area: float, unit: str = "acre"):

        crop = crop_name.lower()

        # Default if crop not found
        water_mm = WaterRequirementCalculator.CROP_WATER_REQUIREMENT.get(crop, 5)

        area_m2 = WaterRequirementCalculator.area_in_square_metres(area, unit)

        # 1 mm water over 1 m² = 1 liter
        total_water = water_mm * area_m2

        return {
            "crop": crop_name.title(),
            "farm_area": area,
            "unit": unit,
            "water_requirement_mm_per_day": water_mm,
            "water_required_liters": round(total_water, 2),
            "is_estimate": crop not in WaterRequirementCalculator.CROP_WATER_REQUIREMENT,
        }

    @staticmethod
    def area_in_square_metres(area: float, unit: str):
        unit = unit.lower().removesuffix("s")
        if unit == "acre":
            return area * 4046.86
        if unit == "hectare":
            return area * 10000
        raise ValueError("Area unit must be 'acre' or 'hectare'.")
