from pydantic import BaseModel

class CropInput(BaseModel):
    phone: str
    N: float
    P: float
    K: float
    temperature: float
    humidity: float
    ph: float
    rainfall: float

class MarketPriceRequest(BaseModel): 
    crop: str
    location: str = "Coimbatore, Tamil Nadu, India"
    variety: str
