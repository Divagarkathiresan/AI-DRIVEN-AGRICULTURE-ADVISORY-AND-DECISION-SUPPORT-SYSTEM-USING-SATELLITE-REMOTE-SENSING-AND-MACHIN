from datetime import datetime, timedelta, timezone
from pathlib import Path

import jwt
from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from irrigation import irrigation_service
from .auth import JWT_ALGORITHM, _jwt_secret
from .database.models import get_irrigation_report_by_date


router = APIRouter()
IMAGE_TOKEN_AUDIENCE = "irrigation-images"


def local_image_path(value):
    if not isinstance(value, str) or not value.startswith("output/ndvi_images/"):
        return None
    root = irrigation_service.OUTPUT_DIR.resolve()
    try:
        path = (root / Path(value).relative_to("output")).resolve()
        if path.is_relative_to(root / "ndvi_images") and path.is_file():
            return path
    except (OSError, RuntimeError, ValueError):
        pass
    return None


def report_with_image_links(report):
    satellite = report.get("satellite")
    if satellite is None:
        return report
    now = datetime.now(timezone.utc)
    for field in irrigation_service.IMAGE_FILES:
        value = satellite.get(field)
        satellite[field] = None
        if local_image_path(value):
            token = jwt.encode(
                {
                    "aud": IMAGE_TOKEN_AUDIENCE, "purpose": IMAGE_TOKEN_AUDIENCE,
                    "farm_id": report["farm_id"], "report_date": report["report_date"],
                    "field": field, "iat": now, "exp": now + timedelta(hours=1),
                },
                _jwt_secret(), algorithm=JWT_ALGORITHM,
            )
            satellite[field] = f"/irrigation-images/{token}"
    return report


@router.get("/irrigation-images/{token}")
def irrigation_image(token: str):
    try:
        claims = jwt.decode(
            token, _jwt_secret(), algorithms=[JWT_ALGORITHM], audience=IMAGE_TOKEN_AUDIENCE,
            options={"require": ["aud", "exp", "purpose", "farm_id", "report_date", "field"]},
        )
    except jwt.PyJWTError as error:
        raise HTTPException(status_code=404, detail="Image not found") from error
    if (
        claims["purpose"] != IMAGE_TOKEN_AUDIENCE
        or not all(isinstance(claims[key], str) for key in ("farm_id", "report_date", "field"))
        or claims["field"] not in irrigation_service.IMAGE_FILES
    ):
        raise HTTPException(status_code=404, detail="Image not found")

    report = get_irrigation_report_by_date(claims["farm_id"], claims["report_date"])
    path = local_image_path(((report or {}).get("satellite") or {}).get(claims["field"]))
    if path is None:
        raise HTTPException(status_code=404, detail="Image not found")
    return FileResponse(path, media_type="image/png", headers={"Cache-Control": "private, no-store"})
