import base64
from datetime import datetime, timedelta, timezone

from bson import ObjectId
from fastapi import APIRouter, Response

from .database import connection as db
from .signed_images import PRIVATE_IMAGE_HEADERS, image_not_found, sign_image, verify_image

router = APIRouter()
MEDIA_AUDIENCE = "media"


def media_url(kind, document_id, index=0):
    hour = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    token = sign_image(
        MEDIA_AUDIENCE, hour, hour + timedelta(hours=2), kind=kind, document_id=str(document_id), index=index,
    )
    return f"/media/{token}"


@router.get("/media/{token}")
def get_media(token: str):
    claims = verify_image(token, MEDIA_AUDIENCE, "kind", "document_id", "index")
    identifier, index = claims["document_id"], claims["index"]
    if not isinstance(identifier, str) or not ObjectId.is_valid(identifier) or type(index) is not int or index < 0:
        raise image_not_found()
    query = {"_id": ObjectId(identifier)}
    if claims["kind"] == "equipment":
        record = db.equipment_listings.find_one(query, {"images": {"$slice": [index, 1]}})
        images = (record or {}).get("images")
        if images:
            return Response(images[0], media_type="image/jpeg", headers=PRIVATE_IMAGE_HEADERS)
    elif claims["kind"] == "chat" and index == 0:
        record = db.chat_messages.find_one(query, {"media": 1})
        media = (record or {}).get("media")
        if media and media.get("mime_type") in {"image/jpeg", "image/png", "image/webp"} and media.get("data"):
            try:
                image = base64.b64decode(media["data"], validate=True)
            except ValueError as error:
                raise image_not_found() from error
            return Response(image, media_type=media["mime_type"], headers=PRIVATE_IMAGE_HEADERS)
    raise image_not_found()
