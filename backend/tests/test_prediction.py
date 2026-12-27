from datetime import date, timedelta
from importlib.metadata import version

import pandas as pd
import pytest

from app import routes
from app.database import connection


CROP_INPUT = {
    "N": 90, "P": 42, "K": 43, "temperature": 24, "humidity": 80, "ph": 6.5, "rainfall": 200,
}


def test_model_label_and_confidence_are_returned_and_stored(api, account):
    uid, farmer = account()
    assert version("scikit-learn") == "1.7.2"
    sample = pd.DataFrame([CROP_INPUT])
    prediction = routes.model.predict(sample)
    expected = str(routes.encoder.inverse_transform(prediction)[0])
    assert expected == "rice"
    class_index = list(routes.model.classes_).index(prediction[0])
    confidence = float(routes.model.predict_proba(sample)[0][class_index])
    response = api.post("/predict", headers=farmer, json=CROP_INPUT)
    assert response.status_code == 200, response.text
    assert response.json() == {"recommended_crop": expected, "confidence": confidence}
    saved = connection.predictions_collection.find_one({"user_id": uid})
    assert saved["recommended_crop"] == expected
    assert saved["confidence"] == confidence
    assert saved["phone"] is None


@pytest.mark.parametrize(("field", "invalid"), [
    ("N", -1), ("P", 501), ("K", -1), ("temperature", 61), ("humidity", 101), ("ph", 15), ("rainfall", 5001),
])
def test_crop_prediction_validates_physical_ranges(api, account, field, invalid):
    _, farmer = account()
    assert api.post("/predict", headers=farmer, json={**CROP_INPUT, field: invalid}).status_code == 422
    assert connection.predictions_collection.count_documents({}) == 0


def test_market_request_metadata_and_exact_market_filter(api, account, monkeypatch):
    _, farmer = account()
    start = date(2026, 1, 1)
    rows = [
        {"crop": "Tomato", "grade": "Local", "market": market, "variety": "Hybrid",
         "date": (start + timedelta(days=day)).isoformat(), "modal_price": price, "min_price": 100, "max_price": 500}
        for market, price in (("Coimbatore", 200), ("Mettupalayam", 400))
        for day in range(30)
    ]
    connection.market_prices_collection.insert_many(rows)
    monkeypatch.setattr(routes, "predict_price", lambda **kw: 315.55)
    request = {"crop": "Tomato", "variety": "Hybrid", "market": "Coimbatore"}
    response = api.post("/market/predict", headers=farmer, json=request)
    assert response.status_code == 200, response.text
    assert response.json() == {
        **request, "current_price": 200, "predicted_price": 315.55,
        "data_as_of": "2026-01-30", "prediction_date": "2026-01-31", "is_stale": True,
    }
    for invalid in (
        {"market": "coimbatore"}, {"crop": "unknown"}, {"variety": "unknown"}, {"location": "Coimbatore"},
    ):
        result = api.post("/market/predict", headers=farmer, json={**request, **invalid})
        assert result.status_code == 422, result.text
        assert result.json()["detail"]
