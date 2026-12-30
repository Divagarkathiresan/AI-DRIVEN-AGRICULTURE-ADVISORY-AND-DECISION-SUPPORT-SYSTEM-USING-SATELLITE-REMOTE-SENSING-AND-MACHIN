import logging
import os
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from io import BytesIO
from threading import BoundedSemaphore
from typing import Annotated, Optional

import pandas as pd
import requests
from bson import ObjectId
from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from PIL import Image, UnidentifiedImageError
from pydantic import FiniteFloat
from pymongo import UpdateOne
from pymongo.errors import PyMongoError
from sklearn.ensemble import RandomForestClassifier

from irrigation.irrigation_service import IMAGE_FILES, IrrigationService
from irrigation.recommendation import IrrigationRecommendation
from irrigation.weather import has_required_weather
from .auth import CurrentUser, require_farmer
from .carbon.carbon_service import generate_carbon_report
from .carbon_schema import CarbonCreditRequest
from .database import connection
from .database.models import (
    create_farm, get_carbon_reports_by_farm, get_farm_by_id, get_farms_by_user,
    get_irrigation_report_by_date, get_irrigation_reports_by_farm, get_irrigation_reports_by_range, get_market_price_history,
    save_carbon_report, save_irrigation_report, save_prediction,
)
from .farm_schema import Farm
from .india_date import INDIA, today
from .irrigation_images import report_with_image_links
from .irrigation_report_schema import IrrigationReport
from .market_features import build_features, daily_prices
from .model_loader import model, encoder, market_forecast, predict_price
from .schemas import CropInput, MarketPriceRequest


router = APIRouter()
report_slots = BoundedSemaphore(4)
logger = logging.getLogger(__name__)

# Crop lifecycle definitions used to determine the current crop stage from crop_day
CROP_LIFECYCLE = {
    "tomato": {
        "total_days": 120,
        "stages": [
            {"name": "Establishment", "start": 0, "end": 14},
            {"name": "Vegetative Growth", "start": 15, "end": 35},
            {"name": "Flowering", "start": 36, "end": 55},
            {"name": "Fruit Development", "start": 56, "end": 80},
            {"name": "Fruit Ripening", "start": 81, "end": 105},
            {"name": "Harvest", "start": 106, "end": 120}
        ]
    },
    "potato": {
        "total_days": 120,
        "stages": [
            {"name": "Sprouting / Emergence", "start": 0, "end": 20},
            {"name": "Vegetative Growth", "start": 21, "end": 40},
            {"name": "Tuber Initiation", "start": 41, "end": 60},
            {"name": "Tuber Bulking", "start": 61, "end": 90},
            {"name": "Maturation", "start": 91, "end": 110},
            {"name": "Harvest", "start": 111, "end": 120}
        ]
    },
    "pepper": {
        "total_days": 120,
        "stages": [
            {"name": "Establishment", "start": 0, "end": 15},
            {"name": "Vegetative Growth", "start": 16, "end": 40},
            {"name": "Flowering", "start": 41, "end": 60},
            {"name": "Fruit Development", "start": 61, "end": 85},
            {"name": "Fruit Maturation", "start": 86, "end": 110},
            {"name": "Harvest", "start": 111, "end": 120}
        ]
    }
}


def compute_crop_stage(crop_name: Optional[str], crop_day: Optional[int]) -> Optional[str]:
    """Return the stage name for a crop given its crop_day using CROP_LIFECYCLE.

    Returns None if no appropriate stage can be determined.
    """
    if crop_day is None or not crop_name:
        return None

    name_lower = crop_name.lower()
    for key, lifecycle in CROP_LIFECYCLE.items():
        if key in name_lower:
            stages = lifecycle.get("stages", [])
            for s in stages:
                if s.get("start") <= crop_day <= s.get("end"):
                    return s.get("name")
            # If beyond defined total_days
            if crop_day > lifecycle.get("total_days", 0):
                return "Post-harvest"
            return None
    return None


def owned_farm(farm_id: str, user: CurrentUser) -> dict:
    farm = get_farm_by_id(farm_id)
    if not farm:
        raise HTTPException(status_code=404, detail="Farm not found")
    if str(farm.get("user_id")) not in user.farm_owner_ids:
        raise HTTPException(status_code=403, detail="You do not have access to this farm")
    return farm


def validate_report_date(report_date: date):
    if report_date > today() + timedelta(days=15):
        raise HTTPException(status_code=422, detail="Report date must be within the next 15 days")


def add_crop_stage(report: dict, farm: dict, report_date: date):
    planting = farm.get("planting_date")
    if isinstance(planting, str):
        try:
            planting = datetime.fromisoformat(planting)
        except ValueError:
            return
    if isinstance(planting, datetime):
        planting = (planting if planting.tzinfo else planting.replace(tzinfo=timezone.utc)).astimezone(INDIA)
        crop_day = (report_date - planting.date()).days + 1
        if crop_day < 1:
            report.update(crop_day=None, crop_stage=None)
            return
        report["crop_day"] = crop_day
        report["crop_stage"] = compute_crop_stage(farm.get("crop_name"), crop_day)


def _report_creation_day(report: dict):
    created = report.get("created_at")
    if isinstance(created, str):
        try:
            created = datetime.fromisoformat(created)
        except ValueError:
            return None
    if not isinstance(created, datetime):
        return None
    if created.tzinfo is None:
        created = created.replace(tzinfo=timezone.utc)
    return created.astimezone(INDIA).date()


def _uses_forecast(report: dict, report_date: date):
    created = _report_creation_day(report)
    return (report.get("weather") or {}).get("source") == "forecast" or (
        created is not None and created <= report_date
    )


def report_needs_refresh(report: dict, report_date: date, current_date: date):
    if report_date < current_date and _uses_forecast(report, report_date):
        return report.get("_archive_checked_on") != current_date.isoformat()
    if (
        not has_required_weather(report.get("weather"))
        or (report.get("recommendation") or {}).get("irrigation_status") == "Unavailable"
        or (report.get("satellite") or {}).get("average_ndvi") is None
    ):
        return True
    created = _report_creation_day(report)
    return report_date >= current_date and (created is None or created < current_date)


@contextmanager
def _report_slot():
    if not report_slots.acquire(blocking=False):
        raise HTTPException(503, "Irrigation report generation is busy. Try again shortly.", headers={"Retry-After": "5"})
    try:
        yield
    finally:
        report_slots.release()


def _save_generated_report(data: dict, farm: dict, report_date: date):
    add_crop_stage(data, farm, report_date)
    report = IrrigationReport(**data).model_dump()
    if report["recommendation"]["irrigation_status"] != "Unavailable":
        save_irrigation_report(report)
    return report


def _present_saved_report(report: dict, farm: dict, report_date: date, *, include_id=False):
    if not include_id:
        report.pop("_id", None)
    report.pop("_archive_checked_on", None)
    water = report.get("water_requirement") or {}
    if _uses_forecast(report, report_date):
        weather = report.get("weather") or {}
        if weather.get("source") != "forecast":
            weather["source"] = "forecast"
            report["weather"] = weather
            satellite = report.get("satellite") or {}
            if (
                has_required_weather(weather) and satellite.get("average_ndvi") is not None
                and "water_requirement_mm_per_day" in water and "water_required_liters" in water
            ):
                advice = IrrigationService.build_advice(weather, satellite, water)
                generated_at = (report.get("recommendation") or {}).get("generated_at")
                if generated_at:
                    advice["recommendation"]["generated_at"] = generated_at
                report.update(advice)
    recommendation = report.get("recommendation")
    daily_liters = water.get("water_required_liters")
    if recommendation and isinstance(daily_liters, (float, int)):
        recommendation.update(IrrigationRecommendation.water_application(
            recommendation.get("irrigation_status"), daily_liters,
        ))
    add_crop_stage(report, farm, report_date)
    return report_with_image_links(report)


def _record_archive_checks(checks: list[UpdateOne]):
    if checks:
        try:
            connection.irrigation_reports_collection.bulk_write(checks, ordered=False)
        except PyMongoError:
            logger.exception("Could not record irrigation archive checks")


def _refresh_report(farm: dict, report_date: date, current_date: date, previous: dict | None, checks: list[UpdateOne], inputs=None):
    farm_id = str(farm["_id"])
    day = report_date.isoformat()
    if previous is not None and report_date < current_date and _uses_forecast(previous, report_date):
        if inputs is None:
            inputs = IrrigationService.get_report_inputs(farm_id, farm, [day])[day]
        weather, satellite = inputs
        if satellite is None and (previous.get("satellite") or {}).get("average_ndvi") is not None:
            satellite = previous["satellite"].copy()
            inputs = weather, satellite
        if not has_required_weather(weather) or satellite is None:
            # Avoid replacing a report that another request has already refreshed.
            checks.append(UpdateOne(
                {"_id": ObjectId(previous["_id"]), "created_at": previous.get("created_at")},
                {"$max": {"_archive_checked_on": current_date.isoformat()}},
            ))
            return _present_saved_report(previous, farm, report_date)

    data = IrrigationService.generate_irrigation_plan(farm_id, farm, day, inputs)
    return report_with_image_links(_save_generated_report(data, farm, report_date))


def _generate_plan_for_date(farm: dict, report_date: date, report: dict | None = None):
    farm_id = str(farm["_id"])
    if report is None:
        report = get_irrigation_report_by_date(farm_id, report_date.isoformat())
    current_date = today()
    if report is None or report_needs_refresh(report, report_date, current_date):
        with _report_slot():
            checks = []
            refreshed = _refresh_report(farm, report_date, current_date, report, checks)
            _record_archive_checks(checks)
            return refreshed
    return _present_saved_report(report, farm, report_date)


@router.get("/farm/{farm_id}/irrigation/report", response_model=IrrigationReport)
def get_irrigation_report(
    farm_id: str,
    report_date: date = Query(default_factory=today),
    current_user: CurrentUser = Depends(require_farmer),
):
    farm = owned_farm(farm_id, current_user)
    validate_report_date(report_date)
    report = get_irrigation_report_by_date(str(farm["_id"]), report_date.isoformat())
    if not report:
        raise HTTPException(status_code=404, detail=f"No irrigation report found for date {report_date}")
    return _generate_plan_for_date(farm, report_date, report)


@router.get("/farm/{farm_id}/irrigation", response_model=IrrigationReport)
def get_irrigation_plan(
    farm_id: str,
    report_date: date = Query(default_factory=today),
    current_user: CurrentUser = Depends(require_farmer),
):
    farm = owned_farm(farm_id, current_user)
    validate_report_date(report_date)
    return _generate_plan_for_date(farm, report_date)


@router.get("/farm/{farm_id}/irrigation/bulk")
def get_irrigation_plan_bulk(
    farm_id: str,
    start_date: date,
    end_date: date,
    current_user: CurrentUser = Depends(require_farmer),
):
    farm = owned_farm(farm_id, current_user)
    if end_date < start_date:
        raise HTTPException(status_code=400, detail="end_date must be >= start_date")
    if (end_date - start_date).days >= 31:
        raise HTTPException(status_code=422, detail="Report range may contain at most 31 days")
    validate_report_date(end_date)

    current_date = today()
    farm_id = str(farm["_id"])
    targets = [start_date + timedelta(days=offset) for offset in range((end_date - start_date).days + 1)]
    dates = {target.isoformat(): target for target in targets}
    reports = {}
    pending = []
    try:
        saved = get_irrigation_reports_by_range(farm_id, start_date.isoformat(), end_date.isoformat())
    except HTTPException:
        raise
    except Exception:
        logger.exception("Could not load saved irrigation reports")
    else:
        for day, target in dates.items():
            try:
                report = saved.get(day)
                if report is None or report_needs_refresh(report, target, current_date):
                    pending.append(day)
                else:
                    reports[day] = _present_saved_report(report, farm, target)
            except HTTPException:
                raise
            except Exception:
                logger.exception("Could not read saved irrigation report for %s", day)

    if pending:
        with _report_slot():
            try:
                inputs = IrrigationService.get_report_inputs(farm_id, farm, pending)
            except HTTPException:
                raise
            except Exception:
                logger.exception("Could not load irrigation report inputs")
            else:
                checks = []
                for day in pending:
                    try:
                        reports[day] = _refresh_report(farm, dates[day], current_date, saved.get(day), checks, inputs[day])
                    except HTTPException:
                        raise
                    except Exception:
                        logger.exception("Could not generate an irrigation report for %s", day)
                _record_archive_checks(checks)

    results = [
        {"date": day, "status": "success", "report": reports[day]} if day in reports
        else {"date": day, "status": "error", "detail": "Could not generate report"}
        for day in dates
    ]
    return {
        "farm_id": farm_id, "start_date": start_date.isoformat(), "end_date": end_date.isoformat(),
        "total": len(results), "results": results,
    }


@router.post("/farm/{farm_id}/irrigation/report", status_code=201)
def create_irrigation_report(
    farm_id: str,
    report: IrrigationReport,
    current_user: CurrentUser = Depends(require_farmer),
):
    farm = owned_farm(farm_id, current_user)
    if report.farm_id != farm_id:
        raise HTTPException(status_code=400, detail="The farm_id in the request body must match the URL farm_id.")
    try:
        report_date = date.fromisoformat(report.report_date)
    except ValueError as error:
        raise HTTPException(status_code=422, detail="Report date must use YYYY-MM-DD") from error
    validate_report_date(report_date)
    data = report.model_dump()
    if (
        not has_required_weather(data["weather"])
        or data["satellite"]["average_ndvi"] is None
        or data["recommendation"]["irrigation_status"] == "Unavailable"
    ):
        raise HTTPException(status_code=422, detail="Reports require weather and satellite data")
    data["farm_id"] = str(farm["_id"])
    data["report_date"] = report_date.isoformat()
    existing = get_irrigation_report_by_date(data["farm_id"], data["report_date"])
    if existing:
        return {"message": "Irrigation report already exists for this date", "report_id": existing["_id"]}
    add_crop_stage(data, farm, report_date)
    for field in IMAGE_FILES:
        data["satellite"][field] = None
    data["created_at"] = datetime.now(timezone.utc)
    if data["created_at"].astimezone(INDIA).date() <= report_date:
        data["weather"]["source"] = "forecast"
    report_id = save_irrigation_report(data, replace=False)
    return {
        "message": "Irrigation report created successfully", "report_id": str(report_id),
        "crop_day": data.get("crop_day"), "crop_stage": data.get("crop_stage"),
    }


@router.post("/predict")
def predict_crop(data: CropInput, current_user: CurrentUser = Depends(require_farmer)):
    sample = pd.DataFrame([data.model_dump(exclude={"phone"})])
    probabilities = model.predict_proba(sample)[0]
    if type(model) is RandomForestClassifier and model.n_outputs_ == 1:
        # RandomForestClassifier.predict uses the first maximum in classes_ order.
        class_index = int(probabilities.argmax())
        prediction = model.classes_[[class_index]]
    else:
        prediction = model.predict(sample)
        class_index = list(model.classes_).index(prediction[0])
    recommended_crop = str(encoder.inverse_transform(prediction)[0])
    confidence = float(probabilities[class_index])

    save_prediction({
        **data.model_dump(), "user_id": current_user.user_id, "recommended_crop": recommended_crop,
        "confidence": confidence,
    })
    return {"recommended_crop": recommended_crop, "confidence": confidence}


@router.get("/farm/{farm_id}/irrigation/reports")
def get_farm_irrigation_reports(farm_id: str, current_user: CurrentUser = Depends(require_farmer)):
    farm = owned_farm(farm_id, current_user)
    reports = get_irrigation_reports_by_farm(str(farm["_id"]))
    result = []
    for report in reports:
        try:
            report_date = date.fromisoformat(report["report_date"])
        except (ValueError, TypeError):
            report.pop("_archive_checked_on", None)
            result.append(report_with_image_links(report))
            continue
        result.append(_present_saved_report(report, farm, report_date, include_id=True))
    return {"reports": result}


@router.get("/farms")
def get_user_farms(current_user: CurrentUser = Depends(require_farmer)):
    return {"farms": get_farms_by_user(current_user.farm_owner_ids)}


@router.post("/farm")
def add_farm(
    data: Farm,
    current_user: CurrentUser = Depends(require_farmer),
    idempotency_key: Annotated[str | None, Header(pattern=r"^[A-Za-z0-9_-]{16,80}$")] = None,
):
    farm = data.model_dump()
    farm["user_id"] = current_user.user_id
    farm_id = create_farm(farm, idempotency_key)
    return {"message": "Farm created successfully", "farm_id": str(farm_id)}


@router.post("/carbon-credit", status_code=201)
def calculate_carbon_credit(data: CarbonCreditRequest, current_user: CurrentUser = Depends(require_farmer)):
    farm = owned_farm(data.farm_id, current_user)
    try:
        report = generate_carbon_report(**data.model_dump(exclude={"farm_id"}))
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    report["farm_id"] = str(farm["_id"])
    save_carbon_report(report)
    return report


@router.get("/farm/{farm_id}/carbon-credit")
def get_carbon_reports(farm_id: str, current_user: CurrentUser = Depends(require_farmer)):
    farm = owned_farm(farm_id, current_user)
    farm_id = str(farm["_id"])
    return {"farm_id": farm_id, "reports": get_carbon_reports_by_farm(farm_id)}


MAX_DISEASE_IMAGE_BYTES = 10 * 1024 * 1024
MAX_DISEASE_IMAGE_PIXELS = 40_000_000


class DiseaseUploadRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def bounded_upload(request: Request):
            try:
                declared_length = int(request.headers.get("content-length", 0))
            except ValueError as error:
                raise HTTPException(400, "Invalid Content-Length") from error
            if declared_length > MAX_DISEASE_IMAGE_BYTES + 64 * 1024:
                raise HTTPException(status_code=413, detail="Image must be no larger than 10 MB")
            received = 0

            async def receive():
                nonlocal received
                message = await request.receive()
                received += len(message.get("body", b""))
                # Allow multipart boundaries and form fields in addition to the
                # exact file-size limit enforced once the form is parsed.
                if received > MAX_DISEASE_IMAGE_BYTES + 64 * 1024:
                    raise HTTPException(status_code=413, detail="Image must be no larger than 10 MB")
                return message

            return await handler(Request(request.scope, receive=receive))

        return bounded_upload


disease_router = APIRouter(route_class=DiseaseUploadRoute)


@disease_router.post("/disease/predict")
def predict_disease(
    file: UploadFile = File(...),
    include_explanation: bool = Form(True),
    weather_humidity: Optional[FiniteFloat] = Form(None),
    weather_temperature: Optional[FiniteFloat] = Form(None),
    weather_rainfall: Optional[FiniteFloat] = Form(None),
    growth_stage: Optional[str] = Form(None),
    current_user: CurrentUser = Depends(require_farmer),
):
    if any("\0" in value for value in (growth_stage or "", file.filename or "")):
        raise HTTPException(422, "Null characters are not allowed")
    file_bytes = file.file.read(MAX_DISEASE_IMAGE_BYTES + 1)
    if len(file_bytes) > MAX_DISEASE_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image must be no larger than 10 MB")
    try:
        with Image.open(BytesIO(file_bytes), formats=["JPEG", "PNG", "WEBP"]) as image:
            if image.width * image.height > MAX_DISEASE_IMAGE_PIXELS:
                raise ValueError("Image dimensions exceed the limit")
            image.verify()
    except (UnidentifiedImageError, OSError, SyntaxError, ValueError, Image.DecompressionBombError) as error:
        raise HTTPException(status_code=422, detail="Use a valid JPEG, PNG, or WebP image up to 40 megapixels") from error

    fields = {
        "include_explanation": str(include_explanation).lower(), "weather_humidity": weather_humidity,
        "weather_temperature": weather_temperature, "weather_rainfall": weather_rainfall,
        "growth_stage": growth_stage,
    }
    base_url = os.getenv("DISEASE_API_URL", "http://localhost:8001").rstrip("/")
    try:
        response = requests.post(
            f"{base_url}/predict", files={"file": (file.filename, file_bytes, file.content_type)},
            data={key: str(value) for key, value in fields.items() if value is not None}, timeout=60,
        )
        if response.status_code == 503:
            if retry_after := getattr(response, "headers", {}).get("Retry-After"):
                raise HTTPException(503, "Disease detection is busy. Try again shortly.", headers={"Retry-After": retry_after})
            raise HTTPException(status_code=503, detail="Disease detection model is unavailable")
        if response.status_code in (400, 413, 422):
            raise HTTPException(status_code=response.status_code, detail="Disease detection could not process this image")
        response.raise_for_status()
        payload = response.json()
        if not isinstance(payload, dict):
            raise ValueError("Expected a disease assessment")
    except requests.exceptions.ConnectionError as error:
        raise HTTPException(status_code=503, detail="Disease detection service is unavailable") from error
    except requests.exceptions.Timeout as error:
        raise HTTPException(status_code=504, detail="Disease detection service timed out") from error
    except (requests.RequestException, ValueError) as error:
        raise HTTPException(status_code=502, detail="Disease detection service returned an error") from error

    if payload.get("status") == "unable_to_assess":
        return {
            "status": "unable_to_assess",
            "message": payload.get("message") or "Unable to assess this image",
            "risk_level": None, "disease_info": {},
            "reliability_notice": payload.get("reliability_notice"),
        }
    if payload.get("status") != "ok":
        raise HTTPException(status_code=503, detail="Disease detection model is unavailable")

    if isinstance(payload.get("explanation"), dict):
        payload["explanation"].pop("save_path", None)
        if payload["explanation"].get("error"):
            payload["explanation"]["error"] = "Could not generate visual explanation"
    return JSONResponse(content=payload)


@router.post("/market/predict")
def predict_market_price(
    data: MarketPriceRequest,
    current_user: CurrentUser = Depends(require_farmer),
):
    errors = market_forecast["typical_error_percent"]
    if data.crop not in errors:
        raise HTTPException(status_code=422, detail="Crop must be Tomato, Potato or Pepper")

    prices = daily_prices(get_market_price_history(data.crop))
    if prices.empty:
        raise HTTPException(status_code=422, detail="No price history for this crop")

    data_as_of = prices.index[-1].date()
    prediction_date = data_as_of + timedelta(days=1)
    features = build_features(prices, prediction_date).loc[prediction_date.isoformat():]
    if features.empty:
        raise HTTPException(status_code=422, detail="Too little recent price history for this crop")

    return {
        "crop": data.crop,
        "scope": "Coimbatore district, all varieties",
        "unit": "INR/quintal",
        "current_price": float(prices.iloc[-1]),
        "predicted_price": round(predict_price(features), 2),
        "prediction_date": prediction_date.isoformat(),
        "data_as_of": data_as_of.isoformat(),
        "is_stale": (today() - data_as_of).days > 7,
        "typical_error_percent": errors[data.crop],
    }
