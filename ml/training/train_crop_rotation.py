"""Run tagged crop rotation training cells on the local synthetic datasets."""

import json
import os
from pathlib import Path

os.environ.setdefault("OMP_NUM_THREADS", "1")

import joblib
import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import ExtraTreesClassifier, HistGradientBoostingClassifier, RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.metrics import accuracy_score, classification_report, f1_score, precision_score, recall_score
from sklearn.model_selection import RandomizedSearchCV, StratifiedKFold, train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder


def main():
    ml_root = Path(__file__).resolve().parents[1]
    notebook_path = ml_root / "notebook" / "crop_rotation_model.ipynb"
    datasets = ml_root / "datasets"
    output_dir = ml_root / "outputs" / "crop_rotation"

    namespace = globals().copy()
    namespace.update({
        "dataset": pd.read_csv(datasets / "crop_rotation_3200.csv"),
        "nutrient_data": pd.read_csv(datasets / "Nutrient.csv", skiprows=2),
        "soil_changes": pd.read_csv(datasets / "soil_type_changes.csv"),
        "display": print,
        "output_dir": output_dir,
    })
    print("Training on synthetic crop rotation data. The prior 62.8% cross-validation accuracy is preliminary.", flush=True)
    notebook = json.loads(notebook_path.read_text(encoding="utf-8"))
    for index, cell in enumerate(notebook["cells"]):
        if cell["cell_type"] == "code" and "offline-training" in cell["metadata"].get("tags", []):
            print(f"Running notebook cell {index}", flush=True)
            exec(compile("".join(cell["source"]), f"{notebook_path}:cell-{index}", "exec"), namespace)

    print(f"Saved crop rotation model and comparison in {output_dir}")


if __name__ == "__main__":
    main()
