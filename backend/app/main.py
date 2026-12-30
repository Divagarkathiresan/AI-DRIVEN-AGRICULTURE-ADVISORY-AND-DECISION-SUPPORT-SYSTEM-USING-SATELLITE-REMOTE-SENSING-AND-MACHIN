import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

from .auth import _jwt_secret
from .routes import disease_router, router
from .irrigation_images import router as irrigation_images_router
from .media import router as media_router
from .auth_routes import router as auth_router
from .supply_chain import router as supply_chain_router
from .conversations import router as conversations_router
from .farmer_recommendations import router as farmer_recommendations_router
from .request_body import RequestBodyLimit
from .database import connection as db


@asynccontextmanager
async def lifespan(app: FastAPI):
    _jwt_secret()
    db.connect()
    try:
        yield
    finally:
        db.client.close()


app = FastAPI(
    title="Smart Agriculture Advisory API",
    version="1.0.0",
    lifespan=lifespan,
)

default_origins = ",".join(
    f"http://{host}:{port}" for host in ("localhost", "127.0.0.1") for port in (8081, 19006, 3000)
)
app.add_middleware(RequestBodyLimit)
app.add_middleware(GZipMiddleware, minimum_size=1000, compresslevel=5)

app.include_router(router)
app.include_router(disease_router)
app.include_router(irrigation_images_router)
app.include_router(media_router)
app.include_router(auth_router)
app.include_router(supply_chain_router)
app.include_router(conversations_router)
app.include_router(farmer_recommendations_router)


@app.get("/")
def home():
    return {"message": "Smart Agriculture Advisory API is Running"}


app = CORSMiddleware(
    app,
    allow_origins=[
        origin.strip() for origin in os.getenv("CORS_ALLOWED_ORIGINS", default_origins).split(",")
        if origin.strip()
    ],
    allow_methods=["*"],
    allow_headers=["Authorization", "Content-Type", "Idempotency-Key"],
    expose_headers=["Retry-After"],
)
