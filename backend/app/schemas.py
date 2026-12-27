from pydantic import BaseModel, ConfigDict, Field


class CropInput(BaseModel):
    phone: str | None = None
    N: float = Field(ge=0, le=500)
    P: float = Field(ge=0, le=500)
    K: float = Field(ge=0, le=500)
    temperature: float = Field(ge=-10, le=60)
    humidity: float = Field(ge=0, le=100)
    ph: float = Field(ge=0, le=14)
    rainfall: float = Field(ge=0, le=5000)


class MarketPriceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    crop: str
    variety: str | None = None
    market: str | None = None
