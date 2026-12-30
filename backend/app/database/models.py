from datetime import datetime, timezone

from bson import ObjectId
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from . import connection


def save_prediction(data):
    return connection.predictions_collection.insert_one(data)


def create_farm(data: dict, idempotency_key: str | None = None) -> ObjectId:
    if idempotency_key is None:
        return connection.farms_collection.insert_one(data).inserted_id

    key = {"user_id": data["user_id"], "idempotency_key": idempotency_key}
    farms = connection.farms_collection
    try:
        farm = farms.find_one_and_update(
            key, {"$setOnInsert": {**data, **key}}, upsert=True,
            projection={"_id": 1}, return_document=ReturnDocument.AFTER,
        )
    except DuplicateKeyError:
        farm = farms.find_one(key, {"_id": 1})
        if farm is None:
            raise
    return farm["_id"]


def get_farm_by_id(farm_id: str):
    if not ObjectId.is_valid(farm_id):
        return None
    return connection.farms_collection.find_one({"_id": ObjectId(farm_id)})


def get_farms_by_user(owner_ids: tuple[str, ...]):
    owners = [*owner_ids, ObjectId(owner_ids[0])]
    farms = connection.farms_collection.find({"user_id": {"$in": owners}}, {"idempotency_key": 0})
    result = []
    for farm in farms:
        farm["_id"] = str(farm["_id"])
        farm["user_id"] = str(farm["user_id"])
        area = farm.get("area")
        if isinstance(area, dict) and isinstance(area.get("unit"), str):
            # Older farms can say "Acres". The app only knows "acre" and "hectare".
            area["unit"] = area["unit"].strip().lower().removesuffix("s")
        result.append(farm)
    return result


IRRIGATION_ORDER = [("current", -1), ("created_at", -1), ("_id", -1)]


def save_irrigation_report(data: dict, *, replace: bool = True) -> ObjectId:
    key = {"farm_id": data["farm_id"], "report_date": data["report_date"]}
    reports = connection.irrigation_reports_collection
    update = {"$set" if replace else "$setOnInsert": {**data, "current": True}}
    options = {
        "sort": IRRIGATION_ORDER, "projection": {"_id": 1}, "return_document": ReturnDocument.AFTER,
    }
    try:
        report = reports.find_one_and_update(key, update, upsert=True, **options)
    except DuplicateKeyError:
        report = reports.find_one_and_update(key, update, **options)
        if report is None:
            raise
    return report["_id"]


def get_irrigation_reports_by_farm(farm_id: str):
    reports = {}
    cursor = connection.irrigation_reports_collection.find({"farm_id": farm_id}).sort(IRRIGATION_ORDER)
    for report in cursor:
        report["_id"] = str(report["_id"])
        report.pop("current", None)
        reports.setdefault(report["report_date"], report)
    return sorted(reports.values(), key=lambda report: (report.get("crop_day") is None, report.get("crop_day") or 0))


def get_irrigation_report_by_date(farm_id: str, date: str):
    report = connection.irrigation_reports_collection.find_one(
        {"farm_id": farm_id, "report_date": date}, sort=IRRIGATION_ORDER,
    )
    if report:
        report["_id"] = str(report["_id"])
        report.pop("current", None)
    return report


def get_market_price_history(crop: str):
    return list(connection.market_prices_collection.find(
        {"crop": crop}, {"_id": 0, "date": 1, "modal_price": 1},
    ))


def save_carbon_report(report: dict):
    key = {"farm_id": report["farm_id"]}
    document = {**report, "created_at": datetime.now(timezone.utc)}
    reports = connection.carbon_reports_collection
    try:
        return reports.find_one_and_replace(key, document, upsert=True, sort=[("created_at", -1)])
    except DuplicateKeyError:
        return reports.find_one_and_replace(key, document, sort=[("created_at", -1)])


def get_carbon_reports_by_farm(farm_id: str):
    return list(connection.carbon_reports_collection.find({"farm_id": farm_id}, {"_id": 0}).sort("created_at", -1).limit(1))


def get_irrigation_reports_by_range(farm_id: str, start_date: str, end_date: str):
    reports = {}
    cursor = connection.irrigation_reports_collection.find(
        {"farm_id": farm_id, "report_date": {"$gte": start_date, "$lte": end_date}},
        {"current": 0},
    ).sort(IRRIGATION_ORDER)
    for report in cursor:
        reports.setdefault(report["report_date"], report)
    return reports
