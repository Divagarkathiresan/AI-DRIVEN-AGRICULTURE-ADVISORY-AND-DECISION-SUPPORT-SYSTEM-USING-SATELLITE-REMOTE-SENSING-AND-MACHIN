"""Build a Grad-CAM overlay for the ResNet50 classifier in memory."""

from base64 import b64encode
from io import BytesIO

import torch
from PIL import Image
from torch import nn
from torch.nn import functional as F


def explain_prediction(model, input_tensor, image, class_index):
    resnet = model.resnet
    with torch.no_grad():
        features = nn.Sequential(*list(resnet.children())[:-2])(input_tensor)
    features.requires_grad_(True)
    scores = resnet.fc(resnet.avgpool(features).flatten(1))
    gradient, = torch.autograd.grad(scores[0, class_index], features)
    heatmap = (features * gradient.mean(dim=(2, 3), keepdim=True)).sum(dim=1, keepdim=True).relu()
    heatmap = F.interpolate(heatmap, (224, 224), mode="bilinear", align_corners=False).detach()
    heatmap = heatmap / heatmap.amax().clamp_min(1e-12)

    mask = Image.fromarray((heatmap[0, 0] * 150).byte().cpu().numpy())
    resized = image.resize(mask.size)
    overlay = Image.composite(Image.new("RGB", mask.size, "red"), resized, mask)
    buffer = BytesIO()
    overlay.save(buffer, format="JPEG")
    return b64encode(buffer.getvalue()).decode("ascii")
