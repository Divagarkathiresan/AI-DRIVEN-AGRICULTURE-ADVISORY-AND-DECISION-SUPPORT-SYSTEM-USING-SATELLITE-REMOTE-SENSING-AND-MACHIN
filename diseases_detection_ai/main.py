"""Private HTTP service for crop disease inference."""

import logging
import os
from contextlib import asynccontextmanager
from io import BytesIO
from pathlib import Path

import torch
from fastapi import APIRouter, FastAPI, File, Form, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from PIL import Image, UnidentifiedImageError
from starlette.exceptions import HTTPException

from src.dataset import get_transforms
from src.explain import explain_prediction
from src.model import load_checkpoint
from src.risk_level import RiskLevelCalculator

logger = logging.getLogger(__name__)
ROOT = Path(__file__).resolve().parent
DEFAULT_CHECKPOINT = ROOT / "models" / "crop_disease_v3_model.pth"
MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_IMAGE_PIXELS = 40_000_000
IMAGE_FORMATS = ["JPEG", "PNG", "WEBP"]
MIN_CONFIDENCE = 0.70
RELIABILITY_NOTICE = (
    "This model was trained on photos of single leaves on a plain background. "
    "In our check on 102 field photos it was right about 1 time in 4. "
    "Confirm with a local agriculture officer before treating your crop."
)
TRANSFORM = get_transforms("test")


def load_service(checkpoint_path):
    try:
        risk = RiskLevelCalculator()
        device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        model, class_names = load_checkpoint(checkpoint_path, device, risk.disease_info)
    except Exception as error:
        logger.error("Cannot load trained checkpoint %s: %s. Run git lfs pull and verify the checkpoint.",
                     checkpoint_path, error)
        return None
    return model, class_names, risk, device


@asynccontextmanager
async def lifespan(app):
    app.state.service = load_service(os.environ.get("DISEASE_CHECKPOINT", DEFAULT_CHECKPOINT))
    yield


app = FastAPI(title="Crop Disease Detection API", lifespan=lifespan)


@app.exception_handler(HTTPException)
async def http_error(request, error):
    return JSONResponse(
        {"status": "error", "detail": error.detail, "reliability_notice": RELIABILITY_NOTICE},
        status_code=error.status_code,
        headers=error.headers,
    )


@app.exception_handler(RequestValidationError)
async def invalid_request(request, error):
    return JSONResponse(
        {"status": "error", "detail": "Provide an image and valid prediction options",
         "reliability_notice": RELIABILITY_NOTICE},
        status_code=422,
    )


@app.get("/")
def root():
    return {"status": "active", "message": app.title, "reliability_notice": RELIABILITY_NOTICE}


@app.get("/health")
def health(request: Request):
    service = request.app.state.service
    return {
        "status": "ok" if service else "not_ready",
        "model_loaded": service is not None,
        "classes": len(service[1]) if service else 0,
        "reliability_notice": RELIABILITY_NOTICE,
    }


class DiseaseUploadRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def bounded_upload(request):
            if request.app.state.service is None:
                raise HTTPException(503, "Disease detection model is unavailable")
            received = 0

            async def receive():
                nonlocal received
                message = await request.receive()
                received += len(message.get("body", b""))
                if received > MAX_IMAGE_BYTES + 64 * 1024:
                    raise HTTPException(413, "Image must be no larger than 10 MB")
                return message

            return await handler(Request(request.scope, receive=receive))

        return bounded_upload


router = APIRouter(route_class=DiseaseUploadRoute)


def read_image(file):
    buffer = BytesIO()
    while chunk := file.file.read(64 * 1024):
        if buffer.tell() + len(chunk) > MAX_IMAGE_BYTES:
            raise HTTPException(413, "Image must be no larger than 10 MB")
        buffer.write(chunk)
    try:
        with Image.open(buffer, formats=IMAGE_FORMATS) as image:
            if image.width * image.height > MAX_IMAGE_PIXELS:
                raise ValueError("Image dimensions exceed the limit")
            image.verify()
        buffer.seek(0)
        with Image.open(buffer, formats=IMAGE_FORMATS) as image:
            return image.convert("RGB")
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, Image.DecompressionBombError) as error:
        raise HTTPException(422, "Use a valid JPEG, PNG, or WebP image up to 40 megapixels") from error


@router.post("/predict")
def predict_disease(
    request: Request,
    file: UploadFile = File(...),
    include_explanation: bool = Form(True),
    weather_humidity: float | None = Form(None),
    weather_temperature: float | None = Form(None),
    weather_rainfall: float | None = Form(None),
    growth_stage: str | None = Form(None),
):
    model, class_names, risk, device = request.app.state.service
    image = read_image(file)
    try:
        input_tensor = TRANSFORM(image).unsqueeze(0).to(device)
        with torch.no_grad():
            probabilities = model(input_tensor).softmax(dim=1)[0]
        confidence, index = probabilities.max(dim=0)
        if not torch.isfinite(probabilities).all():
            raise ValueError("Model produced non-finite probabilities")

        if confidence < MIN_CONFIDENCE:
            return {
                "status": "unable_to_assess",
                "message": "Unable to assess this image with sufficient confidence.",
                "risk_level": None,
                "disease_info": {},
                "reliability_notice": RELIABILITY_NOTICE,
            }

        confidence = confidence.item()
        predicted_class = class_names[index.item()]
        disease = risk.disease_info[predicted_class]
        weather = {"humidity": weather_humidity, "temperature": weather_temperature, "rainfall": weather_rainfall}
        assessment = risk.calculate_enhanced_risk(predicted_class, confidence, weather, growth_stage)
        response = {
            "status": "ok",
            "predicted_class": predicted_class,
            "crop": disease["crop"],
            "disease": disease["disease"],
            "confidence": confidence,
            "risk_level": assessment["risk_level"],
            "class_probabilities": dict(zip(class_names, probabilities.tolist())),
            "risk_assessment": assessment,
            "disease_info": {key: disease[key] for key in ("description", "symptoms", "solutions", "prevention")},
            "prediction_timestamp": assessment["assessment_timestamp"],
            "reliability_notice": RELIABILITY_NOTICE,
        }

        if include_explanation:
            try:
                response["explanation"] = {
                    "explanation_image": explain_prediction(model, input_tensor, image, index.item()),
                    "predicted_class": predicted_class,
                    "confidence": confidence,
                }
            except Exception:
                logger.exception("Could not generate disease explanation")
                response["explanation"] = {"explanation_image": "", "error": "Could not generate visual explanation"}
        return response
    except Exception as error:
        logger.exception("Disease prediction failed")
        raise HTTPException(500, "Disease prediction failed") from error


app.include_router(router)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8001)
