"""Run the crop rotation notebook's training cells with local project datasets.

The notebook's Colab upload, Earth Engine authentication and interactive
prediction cells are intentionally excluded from offline model training.
"""
import json
import os
from pathlib import Path

os.environ.setdefault("MPLBACKEND", "Agg")
os.environ.setdefault("MPLCONFIGDIR", "/tmp/smart-agriculture-matplotlib")
os.environ.setdefault("OMP_NUM_THREADS", "1")

import joblib
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import ExtraTreesClassifier, HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.metrics import (ConfusionMatrixDisplay, accuracy_score, classification_report,
                             f1_score, precision_score, recall_score)
from sklearn.model_selection import RandomizedSearchCV, StratifiedKFold, train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder


def main():
    root = Path(__file__).resolve().parents[2]
    notebook_path = root / "ml/notebook/crop_rotation_model.ipynb"
    datasets = root / "ml/datasets"
    output_dir = root / "backend/saved_models"
    output_dir.mkdir(parents=True, exist_ok=True)
    output_path = output_dir / "crop_rotation_model.pkl"
    comparison_path = output_dir / "model_comparison_results.csv"
    if output_path.exists() or comparison_path.exists():
        raise FileExistsError("Crop rotation output already exists; move it aside before retraining.")

    namespace = globals().copy()
    namespace.update({
        "dataset": pd.read_csv(datasets / "crop_rotation_3200.csv"),
        "nutrient_data": pd.read_csv(datasets / "Nutrient.csv", skiprows=2),
        "soil_changes": pd.read_csv(datasets / "soil_type_changes.csv"),
        "display": print,
    })
    print("Dataset shapes:", *(namespace[name].shape for name in ("dataset", "nutrient_data", "soil_changes")), flush=True)
    notebook = json.loads(notebook_path.read_text(encoding="utf-8"))
    plt.show = lambda: plt.close("all")
    # Run the notebook's cleaning, split, search and evaluation unchanged.
    for index in (3, 5, 7, 9):
        print(f"\nRunning notebook cell {index}", flush=True)
        exec(compile("".join(notebook["cells"][index]["source"]), f"{notebook_path}:cell-{index}", "exec"), namespace)

    # The original save cell writes relative paths. Run it in the saved-models
    # directory so its bundle format and comparison report remain unchanged.
    os.chdir(output_dir)
    exec(compile("".join(notebook["cells"][11]["source"]), f"{notebook_path}:cell-11", "exec"), namespace)
    print(f"Model saved: {output_path}", flush=True)
    print(f"Comparison saved: {comparison_path}", flush=True)


if __name__ == "__main__":
    main()
