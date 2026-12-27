"""Backtest a district-level one-day forecast on a common 12-month holdout."""

import json
import sys
from pathlib import Path

import pandas as pd
from sklearn.metrics import mean_absolute_error, mean_absolute_percentage_error
from xgboost import XGBRegressor

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

from app.market_features import build_features, daily_prices

SAVED = ROOT / "backend" / "saved_models"


def scores(actual, predicted):
    return {
        "mape": 100 * mean_absolute_percentage_error(actual, predicted),
        "mae": mean_absolute_error(actual, predicted),
    }


def main():
    data = pd.read_csv(ROOT / "ml" / "datasets" / "coimbatore_market_prices.csv")
    last_day = pd.to_datetime(data["date"]).max()
    holdout = last_day + pd.Timedelta(days=1) - pd.DateOffset(years=1)
    validation = holdout - pd.DateOffset(months=6)
    comparisons = {}
    models = {}

    print(f"Holdout: {holdout.date()} through {last_day.date()}")
    print(f"{'Crop':<8} {'Method':<17} {'MAPE (%)':>10} {'MAE (INR/quintal)':>19}")
    for crop, records in data.groupby("crop"):
        prices = daily_prices(records[["date", "modal_price"]].to_dict("records"))
        features = build_features(prices, last_day)
        samples = features.join(prices.rename("target")).dropna(subset=["target"])
        features, target = samples.drop(columns="target"), samples["target"]
        fit = samples.index < validation
        tune = (samples.index >= validation) & (samples.index < holdout)
        train = samples.index < holdout
        test = ~train

        candidates = [
            XGBRegressor(max_depth=depth, n_estimators=count, learning_rate=0.05, n_jobs=1, random_state=42)
            for depth in (2, 4)
            for count in (100, 300)
        ]
        for candidate in candidates:
            candidate.fit(features.loc[fit], target.loc[fit])
        model = min(candidates, key=lambda candidate: mean_absolute_percentage_error(
            target.loc[tune], candidate.predict(features.loc[tune])
        ))
        model.fit(features.loc[train], target.loc[train])
        models[crop] = model
        comparisons[crop] = {
            "Last value": scores(target.loc[test], features.loc[test, "lag_1"]),
            "7-day mean": scores(target.loc[test], features.loc[test, "mean_7"]),
            "XGBoost": scores(target.loc[test], model.predict(features.loc[test])),
        }
        for method, metrics in comparisons[crop].items():
            print(f"{crop:<8} {method:<17} {metrics['mape']:>10.2f} {metrics['mae']:>19.2f}")

    winner = "XGBoost" if all(
        all(results["XGBoost"][metric] < results["7-day mean"][metric] for metric in ("mape", "mae"))
        for results in comparisons.values()
    ) else "7-day mean"

    artifact = {
        "method": winner,
        "holdout_start": holdout.date().isoformat(),
        "holdout_end": last_day.date().isoformat(),
        "typical_error_percent": {
            crop: round(results[winner]["mape"], 2) for crop, results in comparisons.items()
        },
    }
    model_path = SAVED / "market_price_model.joblib"
    if winner == "XGBoost":
        import joblib
        joblib.dump(models, model_path)
    else:
        model_path.unlink(missing_ok=True)
    for name in ("encoders.joblib", "features.joblib"):
        (SAVED / name).unlink(missing_ok=True)
    (SAVED / "market_forecast.json").write_text(json.dumps(artifact, indent=2) + "\n")
    print(f"Selected forecast: {winner}")


if __name__ == "__main__":
    main()
