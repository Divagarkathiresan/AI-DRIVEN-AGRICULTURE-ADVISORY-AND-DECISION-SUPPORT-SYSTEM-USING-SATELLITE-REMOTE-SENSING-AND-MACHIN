"""Load the Coimbatore market price CSV into an empty market_prices collection."""

import csv
from pathlib import Path

from pymongo import MongoClient

from app.database.connection import DATABASE_NAME, MONGODB_URI

CSV_PATH = Path(__file__).resolve().parents[1] / "ml" / "datasets" / "coimbatore_market_prices.csv"
TEXT_FIELDS = ("date", "crop", "market", "variety", "grade", "price_unit", "location")
PRICE_FIELDS = ("min_price", "max_price", "modal_price")


def read_prices(path=CSV_PATH):
    with open(path, newline="", encoding="utf-8") as file:
        return [
            {field: row[field] for field in TEXT_FIELDS} | {field: float(row[field]) for field in PRICE_FIELDS}
            for row in csv.DictReader(file)
        ]


def main():
    if not MONGODB_URI or not DATABASE_NAME:
        raise SystemExit("Set MONGODB_URI and DATABASE_NAME first")
    with MongoClient(MONGODB_URI, serverSelectionTimeoutMS=5000) as client:
        collection = client[DATABASE_NAME]["market_prices"]
        if collection.find_one():
            raise SystemExit("market_prices already has data. Nothing was changed.")
        inserted = collection.insert_many(read_prices()).inserted_ids
    print(f"Imported {len(inserted)} prices")


if __name__ == "__main__":
    main()
