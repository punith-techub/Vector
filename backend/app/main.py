"""FastAPI gateway for AURA CodeViz Phase-1 (auto-wires all 4 team routers)."""

from __future__ import annotations

import logging
import os
import sys
from pathlib import Path

# Ensure workspace root (containing contracts/) is importable whether launched from VECTOR/ or VECTOR/backend/.
_PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))

try:
    from dotenv import load_dotenv

    load_dotenv(_PROJECT_ROOT / "backend" / ".env")
except ImportError:
    pass

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from contracts.schemas import HealthResponse
from app.routes import execute, export
from app.sandbox.docker_executor import is_docker_available

logger = logging.getLogger("aura.gateway")

_default_origins = "http://localhost:5173,http://127.0.0.1:5173"
_allowed_origins = [
    o.strip()
    for o in os.getenv("ALLOWED_ORIGINS", _default_origins).split(",")
    if o.strip()
]

app = FastAPI(
    title="AURA CodeViz API",
    version="0.1.0",
    description="Next-Gen Interactive Code, Memory & CPU Visualization Platform (Phase-1)",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Punith's core routers (always mounted)
app.include_router(execute.router)
app.include_router(export.router)

_mounted_routes: dict[str, bool] = {
    "analyze": False,
    "execute": True,
    "ai": False,
    "export": True,
}

# Guarded import for Eshan's analyzer router
try:
    from app.routes import analyze  # type: ignore

    app.include_router(analyze.router)
    _mounted_routes["analyze"] = True
except ImportError as exc:
    logger.info("Optional router app.routes.analyze not present yet: %s", exc)

# Guarded import for Shashank's Gemini Smart AI router
try:
    from app.routes import ai  # type: ignore

    app.include_router(ai.router)
    _mounted_routes["ai"] = True
except ImportError as exc:
    logger.info("Optional router app.routes.ai not present yet: %s", exc)


@app.get("/api/health", response_model=HealthResponse, tags=["health"])
def api_health() -> HealthResponse:
    """Return service health, available sandbox modes, and mounted router flags."""
    docker_ok = is_docker_available()
    modes = ["local_isolated", "c_vm"]
    if docker_ok:
        modes.insert(0, "docker")
    return HealthResponse(
        status="ok",
        service="aura-codeviz-backend",
        version="0.1.0",
        sandbox_modes=modes,
        docker_available=docker_ok,
        routes=dict(_mounted_routes),
    )
