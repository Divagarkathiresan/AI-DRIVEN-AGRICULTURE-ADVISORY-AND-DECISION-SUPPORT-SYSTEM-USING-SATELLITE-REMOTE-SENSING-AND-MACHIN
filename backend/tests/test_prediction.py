from datetime import date, datetime, time, timedelta, timezone
from importlib.metadata import version
import json
from pathlib import Path
import runpy
import sys
from types import SimpleNamespace

import pandas as pd
import pytest
import joblib

from app import routes
from app.database import connection
from app.india_date import today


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


def test_market_uses_district_average_and_ignores_legacy_fields(api, account):
    _, farmer = account()
    start = date(2026, 1, 1)
    rows = [
        {"crop": "Tomato", "variety": variety, "market": market,
         "date": encode_date(start + timedelta(days=day)), "modal_price": price + 10 * day}
        for variety, market, price, encode_date in (
            ("Hybrid", "Coimbatore", 200, date.isoformat),
            ("Local", "Mettupalayam", 400, lambda day: datetime.combine(day, time(12), timezone.utc)),
        )
        for day in (0, 1, 2, 4, 5, 6)
    ]
    connection.market_prices_collection.insert_many(rows)
    expected = {
        "crop": "Tomato", "scope": "Coimbatore district, all varieties", "unit": "INR/quintal",
        "current_price": 360, "predicted_price": 328.57,
        "data_as_of": "2026-01-07", "prediction_date": "2026-01-08", "is_stale": True,
        "typical_error_percent": 6.68,
    }
    for request in (
        {"crop": "Tomato"}, {"crop": "Tomato", "variety": "unknown", "market": "unknown"},
    ):
        response = api.post("/market/predict", headers=farmer, json=request)
        assert response.status_code == 200, response.text
        assert response.json() == expected

    for invalid in ({"crop": "unknown"}, {"crop": "Tomato", "location": "Coimbatore"}):
        result = api.post("/market/predict", headers=farmer, json=invalid)
        assert result.status_code == 422, result.text
        assert result.json()["detail"]


@pytest.mark.parametrize("days", [(), (0, 1, 2, 3, 4, 5), (0, 1, 2, 3, 7, 8, 9)])
def test_market_rejects_insufficient_or_gappy_history(api, account, days):
    _, farmer = account()
    start = date(2026, 1, 1)
    if days:
        connection.market_prices_collection.insert_many([
            {"crop": "Potato", "date": (start + timedelta(days=day)).isoformat(), "modal_price": 100}
            for day in days
        ])
    result = api.post("/market/predict", headers=farmer, json={"crop": "Potato"})
    assert result.status_code == 422, result.text
    assert "price history" in result.json()["detail"]


def test_market_staleness_boundary(api, account):
    _, farmer = account()
    data_as_of = today() - timedelta(days=7)
    connection.market_prices_collection.insert_many([
        {"crop": "Pepper", "date": (data_as_of - timedelta(days=day)).isoformat(), "modal_price": 100}
        for day in range(7)
    ])
    result = api.post("/market/predict", headers=farmer, json={"crop": "Pepper"})
    assert result.status_code == 200, result.text
    assert result.json()["is_stale"] is False


def test_imported_prices_feed_the_forecast(api, account):
    from import_market_prices import read_prices

    _, farmer = account()
    connection.market_prices_collection.insert_many(read_prices())
    for crop in ("Tomato", "Potato", "Pepper"):
        response = api.post("/market/predict", headers=farmer, json={"crop": crop})
        assert response.status_code == 200, response.text
        assert response.json()["data_as_of"] == "2026-06-23"
        assert response.json()["is_stale"] is True


def test_training_reports_an_xgboost_win_but_writes_only_the_mean(tmp_path, monkeypatch, capsys):
    class ExactRegressor:
        def __init__(self, **kwargs):
            pass

        def fit(self, features, target):
            return self

        def predict(self, features):
            return features["lag_1"] + 1

    monkeypatch.setitem(sys.modules, "xgboost", SimpleNamespace(XGBRegressor=ExactRegressor))
    monkeypatch.setattr(sys, "path", sys.path.copy())
    root = Path(__file__).resolve().parents[2]
    dataset = tmp_path / "ml" / "datasets"
    dataset.mkdir(parents=True)
    pd.DataFrame({
        "date": pd.date_range("2021-01-01", periods=950).strftime("%Y-%m-%d"),
        "crop": "Tomato", "modal_price": range(100, 1050),
    }).to_csv(dataset / "coimbatore_market_prices.csv", index=False)
    saved = tmp_path / "saved"
    saved.mkdir()
    script = runpy.run_path(root / "ml" / "training" / "train_market_price.py")
    train = script["main"]
    monkeypatch.setitem(train.__globals__, "ROOT", tmp_path)
    monkeypatch.setitem(train.__globals__, "SAVED", saved)
    train()
    assert "XGBoost beat the 7-day mean" in capsys.readouterr().out
    assert list(saved.iterdir()) == [saved / "market_forecast.json"]
    forecast = json.loads((saved / "market_forecast.json").read_text())
    assert forecast["method"] == "7-day mean" and forecast["typical_error_percent"]["Tomato"] > 0


def test_api_model_loader_uses_the_mean_even_with_legacy_method_metadata(monkeypatch):
    from app import model_loader

    loads = []
    read_text = Path.read_text

    def load(path):
        loads.append(path.name)
        assert path.suffix == ".pkl"
        return object()

    def legacy_metadata(path, *args, **kwargs):
        if path.name == "market_forecast.json":
            return '{"method": "XGBoost"}'
        return read_text(path, *args, **kwargs)

    monkeypatch.setattr(joblib, "load", load)
    monkeypatch.setattr(Path, "read_text", legacy_metadata)
    loader = runpy.run_path(model_loader.__file__)
    assert loads == ["crop_model.pkl", "label_encoder.pkl"]
    assert loader["predict_price"](pd.DataFrame({"mean_7": [123]})) == 123
