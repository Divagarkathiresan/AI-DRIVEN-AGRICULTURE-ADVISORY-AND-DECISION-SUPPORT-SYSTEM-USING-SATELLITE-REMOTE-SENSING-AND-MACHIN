from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator


class Location(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)

    @model_validator(mode="after")
    def reject_null_island(self):
        if (self.latitude, self.longitude) == (0, 0):
            raise ValueError("Select a farm location")
        return self


class Area(BaseModel):
    value: float = Field(gt=0, allow_inf_nan=False)
    unit: Literal["acre", "hectare"] = "acre"

    @field_validator("unit", mode="before")
    @classmethod
    def normalize_unit(cls, unit):
        return unit.lower() if isinstance(unit, str) else unit


def edges_intersect(a, b, c, d):
    def cross(p, q, r):
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])

    return (
        all(max(a[i], b[i]) >= min(c[i], d[i]) and max(c[i], d[i]) >= min(a[i], b[i]) for i in (0, 1))
        and cross(a, b, c) * cross(a, b, d) <= 0
        and cross(c, d, a) * cross(c, d, b) <= 0
    )


class Farm(BaseModel):
    user_id: str | None = None
    farm_name: str = Field(max_length=100)
    crop_name: str = Field(max_length=100)
    area: Area
    location: Location
    boundary: list[tuple[float, float]] | None = Field(default=None, max_length=200)
    soil_type: str | None = Field(default=None, max_length=100)
    irrigation_type: str | None = Field(default=None, max_length=100)
    planting_date: datetime | None = None
    description: str | None = Field(default=None, max_length=2000)
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

    @field_validator("boundary")
    @classmethod
    def validate_boundary(cls, boundary):
        if boundary is None:
            return None
        points = boundary[:-1] if boundary and boundary[0] == boundary[-1] else boundary
        if len(points) < 3 or len(set(points)) != len(points):
            raise ValueError("Boundary requires at least three distinct vertices")
        if any(not (-180 <= lon <= 180 and -90 <= lat <= 90) for lon, lat in points):
            raise ValueError("Boundary coordinates must be valid longitude and latitude")
        edges = list(zip(points, points[1:] + points[:1]))
        lon, lat = points[0]
        if not sum((a[0] - lon) * (b[1] - lat) - (a[1] - lat) * (b[0] - lon) for a, b in edges):
            raise ValueError("Boundary must enclose an area")
        for i, (a, b) in enumerate(edges):
            for c, d in edges[i + 2:-1 if i == 0 else None]:
                if edges_intersect(a, b, c, d):
                    raise ValueError("Boundary edges must not intersect")
        return boundary
