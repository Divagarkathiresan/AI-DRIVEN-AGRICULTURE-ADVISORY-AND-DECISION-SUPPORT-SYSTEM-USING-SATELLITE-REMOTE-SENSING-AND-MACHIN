from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import APIRouter
from fastapi.responses import FileResponse

from irrigation import irrigation_service
from .database.models import get_irrigation_report_by_date
from .signed_images import PRIVATE_IMAGE_HEADERS, image_not_found, sign_image, verify_image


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
            token = sign_image(
                IMAGE_TOKEN_AUDIENCE, now, now + timedelta(hours=1), farm_id=report["farm_id"],
                report_date=report["report_date"], field=field,
            )
            satellite[field] = f"/irrigation-images/{token}"
    return report


@router.get("/irrigation-images/{token}")
def irrigation_image(token: str):
    claims = verify_image(token, IMAGE_TOKEN_AUDIENCE, "farm_id", "report_date", "field")
    if (
        not all(isinstance(claims[key], str) for key in ("farm_id", "report_date", "field"))
        or claims["field"] not in irrigation_service.IMAGE_FILES
    ):
        raise image_not_found()

    report = get_irrigation_report_by_date(claims["farm_id"], claims["report_date"])
    path = local_image_path(((report or {}).get("satellite") or {}).get(claims["field"]))
    if path is None:
        raise image_not_found()
    return FileResponse(path, media_type="image/png", headers=PRIVATE_IMAGE_HEADERS)
