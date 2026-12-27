from io import BytesIO
from types import SimpleNamespace

import pytest
import requests
from PIL import Image

from app import routes


def picture(size=(2, 2)):
    image = BytesIO()
    Image.new("1", size).save(image, format="PNG")
    return image.getvalue()


def predict(api, farmer, contents, **data):
    return api.post("/disease/predict", headers=farmer, files={"file": ("leaf.png", contents, "image/png")}, data=data)


def test_disease_proxy_enforces_size_before_contacting_service(api, account):
    _, farmer = account()
    assert predict(api, farmer, b"x" * (10 * 1024 * 1024 + 1)).status_code == 413
    assert predict(api, farmer, b"x" * (11 * 1024 * 1024)).status_code == 413
    assert predict(api, farmer, picture((10_000, 4001))).status_code == 422
    assert predict(api, farmer, b"not an image").status_code == 422


def test_disease_proxy_uses_configured_url_and_suppresses_unable_advice(api, account, monkeypatch):
    _, farmer = account()
    monkeypatch.setenv("DISEASE_API_URL", "http://127.0.0.1:4321/")
    source = picture()

    def post(url, **kwargs):
        assert url == "http://127.0.0.1:4321/predict"
        assert kwargs["files"]["file"][1] == source
        assert kwargs["data"] == {"include_explanation": "false", "weather_rainfall": "0.0"}
        return SimpleNamespace(status_code=200, raise_for_status=lambda: None, json=lambda: {
            "status": "unable_to_assess", "message": "Try a closer photo", "risk_level": "high",
            "disease_info": {"solutions": ["pretend treatment"]}, "risk_assessment": {"advice": "pretend treatment"},
            "reliability_notice": "Confirm with an expert",
        })

    monkeypatch.setattr(routes.requests, "post", post)
    response = predict(api, farmer, source, include_explanation="false", weather_rainfall="0")
    assert response.status_code == 200, response.text
    assert response.json() == {
        "status": "unable_to_assess", "message": "Try a closer photo", "risk_level": None, "disease_info": {},
        "reliability_notice": "Confirm with an expert",
    }


@pytest.mark.parametrize(("error_code", "expected"), [(500, 502), (503, 503), (422, 422)])
def test_disease_proxy_does_not_leak_upstream_error(api, account, monkeypatch, error_code, expected):
    _, farmer = account()

    def raise_error():
        raise requests.HTTPError("Private exception with /internal/file")

    def post(url, **kwargs):
        assert url == "http://localhost:8001/predict"
        return SimpleNamespace(status_code=error_code, raise_for_status=raise_error)

    monkeypatch.delenv("DISEASE_API_URL", raising=False)
    monkeypatch.setattr(routes.requests, "post", post)
    response = predict(api, farmer, picture())
    assert response.status_code == expected and "internal" not in response.text


def test_disease_proxy_requires_an_assessment_status(api, account, monkeypatch):
    _, farmer = account()
    payload = {"risk_level": "low", "disease_info": {}}
    monkeypatch.setattr(routes.requests, "post", lambda *a, **kw: SimpleNamespace(
        status_code=200, raise_for_status=lambda: None, json=lambda: payload,
    ))
    assert predict(api, farmer, picture()).status_code == 503
    payload.update(status="ok", explanation={"error": "Private", "save_path": "/private"})
    response = predict(api, farmer, picture())
    assert response.status_code == 200
    assert response.json()["explanation"] == {"error": "Could not generate visual explanation"}


@pytest.mark.parametrize("form", [
    {"weather_humidity": "NaN"}, {"weather_temperature": "Infinity"},
    {"weather_rainfall": "-Infinity"}, {"growth_stage": "seed\0ling"},
])
def test_disease_proxy_rejects_invalid_form_values(api, account, form):
    _, farmer = account()
    assert predict(api, farmer, picture(), **form).status_code == 422


def test_disease_proxy_passes_busy_retry_header(api, account, monkeypatch):
    _, farmer = account()
    monkeypatch.setattr(routes.requests, "post", lambda *a, **kw: SimpleNamespace(
        status_code=503, headers={"Retry-After": "1"},
    ))
    response = predict(api, farmer, picture())
    assert response.status_code == 503 and response.headers["Retry-After"] == "1"
    assert "busy" in response.json()["detail"]
