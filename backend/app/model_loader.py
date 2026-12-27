import json
from pathlib import Path

import joblib

_saved = Path(__file__).resolve().parent.parent / "saved_models"

model = joblib.load(_saved / "crop_model.pkl")
encoder = joblib.load(_saved / "label_encoder.pkl")

market_forecast = json.loads((_saved / "market_forecast.json").read_text())
_market_models = (
    joblib.load(_saved / "market_price_model.joblib")
    if market_forecast["method"] == "XGBoost" else None
)


def predict_price(crop, features):
    if _market_models is not None:
        return float(_market_models[crop].predict(features)[0])
    return float(features["mean_7"].iloc[0])
