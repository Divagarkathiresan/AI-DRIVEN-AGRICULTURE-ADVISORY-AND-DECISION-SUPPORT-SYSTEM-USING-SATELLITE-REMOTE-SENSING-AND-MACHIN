from base64 import b64decode
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from threading import Barrier, Event

import pytest
import torch
from fastapi.testclient import TestClient
from PIL import Image

import main


class FakeModel(torch.nn.Module):
    def __init__(self, scores):
        super().__init__()
        self.register_buffer("scores", torch.tensor([scores], dtype=torch.float32))

    def forward(self, inputs):
        return self.scores


def leaf_image(size=(32, 32)):
    buffer = BytesIO()
    Image.new("RGB", size, "green").save(buffer, "PNG")
    return buffer.getvalue()


def post_image(client, content=None, **form):
    return client.post(
        "/predict",
        files={"file": ("leaf.png", leaf_image() if content is None else content, "image/png")},
        data={"include_explanation": "false", **form},
    )


@pytest.fixture
def fake_service(monkeypatch):
    risk = main.RiskLevelCalculator()

    def serve(class_names=None, scores=None):
        names = class_names or list(risk.disease_info)
        model = FakeModel(scores if scores is not None else [12] + [0] * (len(names) - 1))
        monkeypatch.setattr(main, "load_service", lambda _: (model, names, risk, torch.device("cpu")))
        return TestClient(main.app)

    return serve


@pytest.mark.parametrize(("class_name", "expected"), [
    ("Pepper__bell___Bacterial_spot", "High"),
    ("Pepper__bell___healthy", "Low"),
    ("Potato___Early_blight", "High"),
    ("Potato___Late_blight", "High"),
    ("Potato___healthy", "Low"),
    ("Tomato__Target_Spot", "Medium"),
    ("Tomato__Tomato_mosaic_virus", "High"),
    ("Tomato__Tomato_YellowLeaf__Curl_Virus", "High"),
    ("Tomato_Bacterial_spot", "High"),
    ("Tomato_Early_blight", "Medium"),
    ("Tomato_healthy", "Low"),
    ("Tomato_Late_blight", "High"),
    ("Tomato_Leaf_Mold", "Medium"),
    ("Tomato_Septoria_leaf_spot", "Medium"),
    ("Tomato_Spider_mites_Two_spotted_spider_mite", "High"),
])
def test_prediction_risk_for_each_class(fake_service, class_name, expected):
    with fake_service([class_name]) as client:
        response = post_image(client)
    assert response.status_code == 200
    answer = response.json()
    assert answer["status"] == "ok"
    assert answer["predicted_class"] == class_name
    assert answer["risk_level"] == expected
    assert answer["risk_assessment"]["base_risk"] == expected
    assert answer["disease_info"]["description"]
    assert answer["reliability_notice"] == main.RELIABILITY_NOTICE
    assert "explanation" not in answer


@pytest.mark.parametrize(("probability", "expected"), [(0.69, "unable_to_assess"), (0.70, "ok"), (0.71, "ok")])
def test_confidence_threshold(fake_service, probability, expected):
    names = ["Tomato_healthy", "Tomato_Late_blight"]
    scores = torch.tensor([probability, 1 - probability]).log().tolist()
    with fake_service(names, scores) as client:
        answer = post_image(client).json()
    assert answer["status"] == expected
    assert answer["reliability_notice"] == main.RELIABILITY_NOTICE
    if expected == "unable_to_assess":
        assert answer["message"]
        assert answer["risk_level"] is None
        assert answer["disease_info"] == {}
        assert "explanation" not in answer
        assert "risk_assessment" not in answer


def test_zero_weather_is_preserved(fake_service):
    with fake_service(["Tomato_Late_blight"]) as client:
        response = post_image(client, weather_humidity="96", weather_temperature="0", weather_rainfall="0")
    assert response.status_code == 200
    assessment = response.json()["risk_assessment"]
    assert assessment["risk_level"] == "High"
    assert assessment["risk_factors"] == ["High humidity and cool temperature favor late blight"]


@pytest.mark.parametrize("class_name", ["Tomato_Late_blight", "Tomato_Leaf_Mold"])
def test_risk_advice_calls_for_confirmation_before_treatment(fake_service, class_name):
    with fake_service([class_name]) as client:
        recommendations = post_image(client).json()["risk_assessment"]["recommendations"]
    confirmation = "Confirm the diagnosis with a local agriculture officer before treating"
    assert confirmation in recommendations
    if class_name == "Tomato_Late_blight":
        assert recommendations[0] == confirmation
    assert not any("immediate" in item.lower() or "emergency harvest" in item.lower()
                   or item.lower().startswith("apply") for item in recommendations)


@pytest.mark.parametrize("form", [
    {"weather_humidity": "NaN"}, {"weather_temperature": "Infinity"},
    {"weather_rainfall": "-Infinity"}, {"growth_stage": "seed\0ling"},
])
def test_prediction_rejects_invalid_form_values(fake_service, form):
    with fake_service() as client:
        assert post_image(client, **form).status_code == 422


def test_prediction_capacity_limits_decoding_and_frees_slots(fake_service, monkeypatch):
    entered = Barrier(3)
    release = Event()
    read_image = main.read_image

    def held_decode(file):
        entered.wait(timeout=10)
        assert release.wait(timeout=10)
        return read_image(file)

    with fake_service() as client:
        with monkeypatch.context() as patch, ThreadPoolExecutor(max_workers=2) as pool:
            patch.setattr(main, "read_image", held_decode)
            jobs = [pool.submit(post_image, client) for _ in range(2)]
            try:
                entered.wait(timeout=10)
                busy = post_image(client)
                assert busy.status_code == 503 and busy.headers["Retry-After"] == "1"
                assert "busy" in busy.json()["detail"]
            finally:
                release.set()
            assert all(job.result(timeout=10).status_code == 200 for job in jobs)
        for _ in range(3):
            assert post_image(client, b"damaged").status_code == 422
        assert post_image(client).status_code == 200


@pytest.mark.parametrize(("data", "status"), [
    (b"", 422),
    (b"not an image", 422),
    (leaf_image((8000, 5001)), 422),
    (b"x" * (main.MAX_IMAGE_BYTES + 1), 413),
    (b"x" * (main.MAX_IMAGE_BYTES + 128 * 1024), 413),
])
def test_invalid_and_oversized_uploads(fake_service, data, status):
    with fake_service() as client:
        response = post_image(client, data)
    assert response.status_code == status
    assert response.json()["status"] == "error"


def test_maximum_upload_size_passes_byte_limit(fake_service):
    data = leaf_image()
    data = data.ljust(main.MAX_IMAGE_BYTES, b"\0")
    with fake_service() as client:
        response = post_image(client, data)
    assert response.status_code == 200


@pytest.mark.parametrize("kind", ["missing", "pointer", "bad", "missing_names", "duplicate_names", "unknown_name"])
def test_invalid_checkpoint_reports_not_ready(monkeypatch, tmp_path, caplog, kind):
    checkpoint = tmp_path / "model.pth"
    if kind == "pointer":
        checkpoint.write_text("version https://git-lfs.github.com/spec/v1\n")
    elif kind == "bad":
        checkpoint.write_bytes(b"invalid")
    elif kind not in {"missing", "pointer", "bad"}:
        content = {"model_state_dict": {}}
        if kind == "duplicate_names":
            content["class_names"] = ["Tomato_healthy", "Tomato_healthy"]
        elif kind == "unknown_name":
            content["class_names"] = ["unknown"]
        torch.save(content, checkpoint)
    monkeypatch.setenv("DISEASE_CHECKPOINT", str(checkpoint))
    with TestClient(main.app) as client:
        health = client.get("/health").json()
        response = post_image(client)
    assert health["status"] == "not_ready"
    assert health["model_loaded"] is False
    assert response.status_code == 503
    assert response.json()["detail"] == "Disease detection model is unavailable"
    assert response.json()["status"] == "error"
    assert "git lfs pull" in caplog.text


def test_unexpected_prediction_error_is_generic(fake_service, monkeypatch):
    def fail(self, inputs):
        raise RuntimeError("private error text")

    monkeypatch.setattr(FakeModel, "forward", fail)
    with fake_service() as client:
        response = post_image(client)
    assert response.status_code == 500
    assert response.json()["detail"] == "Disease prediction failed"
    assert response.json()["status"] == "error"
    assert "private error text" not in response.text


@pytest.mark.real_checkpoint
def test_real_checkpoint():
    import os

    path = os.getenv("DISEASE_CHECKPOINT")
    if not path or not Path(path).is_file():
        pytest.skip("Set DISEASE_CHECKPOINT to a real weights file")
    with Path(path).open("rb") as file:
        if file.read(42).startswith(b"version https://git-lfs.github.com/spec/"):
            pytest.skip("DISEASE_CHECKPOINT points to a Git LFS pointer")

    with TestClient(main.app) as client:
        health = client.get("/health").json()
        assert health["status"] == "ok"
        assert health["classes"] == 15
        response = post_image(client, include_explanation="true")
        assert response.status_code == 200
        assert response.json()["reliability_notice"] == main.RELIABILITY_NOTICE

        # Test Grad-CAM with the real network even if the service abstains on the synthetic image.
        model, _, _, device = client.app.state.service
        img = Image.new("RGB", (32, 32), "green")
        overlay = main.explain_prediction(model, main.TRANSFORM(img).unsqueeze(0).to(device), img, 0)
        with Image.open(BytesIO(b64decode(overlay))) as decoded:
            assert decoded.size == (224, 224)
            assert decoded.format == "JPEG"
