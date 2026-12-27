import json
from pathlib import Path

import joblib

_saved = Path(__file__).resolve().parent.parent / "saved_models"

model = joblib.load(_saved / "crop_model.pkl")
encoder = joblib.load(_saved / "label_encoder.pkl")

market_forecast = json.loads((_saved / "market_forecast.json").read_text())


def predict_price(features):
    return float(features["mean_7"].iloc[0])
