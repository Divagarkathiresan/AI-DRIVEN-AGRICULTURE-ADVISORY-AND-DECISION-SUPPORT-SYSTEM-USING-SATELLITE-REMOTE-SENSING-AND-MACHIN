# Crop disease detection

This private FastAPI service classifies individual bell pepper, potato and tomato leaves across 15 classes, including healthy leaves. The project backend forwards uploads to this service.

## Run locally

From the repository root:

```sh
git lfs pull --include="diseases_detection_ai/models/crop_disease_v3_model.pth"
cd diseases_detection_ai
python -m pip install -r requirements.txt
python main.py
```

The service listens on `127.0.0.1:8001`. `GET /health` reports whether the trained checkpoint loaded. Set `DISEASE_CHECKPOINT` to use a different local weights file. The checkpoint must contain a unique `class_names` list covered by the knowledge base and a matching state dict. Missing or invalid weights leave the service unready and prediction returns HTTP 503.

```sh
curl http://127.0.0.1:8001/health
curl -F 'file=@leaf.jpg' -F include_explanation=false http://127.0.0.1:8001/predict
```

`POST /predict` accepts JPEG, PNG and WebP uploads up to 10 MB (10 MiB) and 40 megapixels. Files over the byte limit return HTTP 413. Invalid images and dimensions over the pixel limit return HTTP 422. The multipart form accepts optional `weather_humidity`, `weather_temperature`, `weather_rainfall` and `growth_stage`. With `include_explanation=true`, the service returns a base64 JPEG overlay assembled in memory.

Answers carry `status` and `reliability_notice`. Confidence below 0.70 returns `unable_to_assess` with a message, null risk and empty disease information. Accepted predictions return `ok`, class probabilities and a risk assessment. Risk levels come from the matched knowledge base record. `None` maps to Low, `Medium` maps to Medium, and `Medium to High`, `High` and `Very High` map to High. Weather and growth stage supply additional risk factors.

## Measured reliability

The shipped v3 checkpoint scored **90.09%** on 3,109 project test photos and **25.5%** on 102 PlantDoc field photos of supported crops. Applying the 0.70 confidence threshold gave these results.

| Dataset | Photos | Share answered | Accuracy among answers |
| --- | ---: | ---: | ---: |
| Project test | 3,109 | 76.9% | 96.5% |
| PlantDoc field photos | 102 | 29.4% | 23.3% |
| Imagenette non-leaf photos | 1,000 | 15.7% | — |

> This model was trained on photos of single leaves on a plain background. In our check on 102 field photos it was right about 1 time in 4. Confirm with a local agriculture officer before treating your crop.

See the [historical training report](docs/TRAINING_REPORT.md) for the original split and training metrics.

## Data, training and tests

- `data/raw/<class>/` holds source photos. `data/processed/{train,val,test}/<class>/` holds the splits.
- `models/` holds checkpoints. `knowledge_base/disease_info.json` holds severity, symptoms and treatment information by class.
- `src/` holds the model, inference helpers, training and evaluation. `scripts/` holds the splitter, duplicate scanner and retrainer.

Run these commands from `diseases_detection_ai/`.

```sh
python scripts/preprocess_raw_data.py --input data/raw --output data/processed
python scripts/dedupe_splits.py --data-dir data/processed
python -m src.train --data-dir data/processed --epochs 20 --batch-size 32 --lr 0.0001 --checkpoint models/crop_disease_resnet50.pth
python scripts/retrain_model.py --data-dir data/processed --epochs 50 --batch-size 16 --lr 0.001 --output-dir outputs/retraining
python -m src.evaluate --data-dir data/processed --checkpoint models/crop_disease_v3_model.pth --batch-size 16 --output-dir outputs
```

The splitter verifies source images, removes exact duplicates by SHA-256, and uses seed 42 for the 70/15/15 split. It replaces the destination only after preparing the new split. The duplicate scanner reports matches across existing splits and prefers the test copy. Pass `--remove` to delete the other copies. Training aborts on unreadable photos, and evaluation aborts if weights cannot load. Training with pretrained weights requires the torchvision ImageNet weights in the local cache or access to download them.

```sh
python -m pip install -r requirements-dev.txt
python -m pytest -m 'not real_checkpoint'
DISEASE_CHECKPOINT=models/crop_disease_v3_model.pth python -m pytest -m real_checkpoint
```

## Docker

Build from `diseases_detection_ai/` after fetching the checkpoint with Git LFS. The Python 3.12 image listens on port 8001 inside the container and checks model readiness through `/health`.

```sh
docker build -t crop-disease-detection .
docker run --rm --name crop-disease-detection crop-disease-detection
```

The container leaves the port private by default. To reach it from a backend on the Docker host, add `-p 127.0.0.1:8001:8001` to the run command. For containers on a shared private network, use `DISEASE_API_URL=http://crop-disease-detection:8001` in the backend.
