FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /service
COPY requirements.txt .
RUN pip install --no-cache-dir "torch>=2.6,<3" "torchvision>=0.21,<1" --index-url https://download.pytorch.org/whl/cpu \
    && pip install --no-cache-dir -r requirements.txt
COPY main.py .
COPY src/ src/
COPY knowledge_base/disease_info.json knowledge_base/disease_info.json
COPY models/crop_disease_v3_model.pth models/crop_disease_v3_model.pth
EXPOSE 8001
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s \
    CMD python -c 'import json, urllib.request; response = urllib.request.urlopen("http://127.0.0.1:8001/health", timeout=4); assert json.load(response)["model_loaded"]'
CMD ["python", "-m", "uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8001"]
