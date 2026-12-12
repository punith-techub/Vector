"""FastAPI gateway for Vector Phase-1 (auto-wires all 4 team routers)."""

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

from typing import Optional

from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from contracts.schemas import (
    AnalyzeRequest,
    CodeFile,
    CodeGraphResponse,
    HealthResponse,
    ImpactEntry,
)
from app.routes import execute, export
from app.sandbox.docker_executor import check_docker_availability
from app.sandbox.fallback_analyzer import build_fallback_code_graph

logger = logging.getLogger("vector.gateway")

_default_origins = "http://localhost:5173,http://127.0.0.1:5173"
_allowed_origins = [
    o.strip()
    for o in os.getenv("ALLOWED_ORIGINS", _default_origins).split(",")
    if o.strip()
]

app = FastAPI(
    title="Vector API",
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

# Guarded import for Eshan's analyzer router (with deterministic fallback until merged)
try:
    from app.routes import analyze  # type: ignore

    app.include_router(analyze.router)
    _mounted_routes["analyze"] = True
except ImportError as exc:
    logger.info("Optional router app.routes.analyze not present yet (%s); mounting Tree-sitter/NetworkX fallback analyzer", exc)

    class _FallbackImpactRequest(BaseModel):
        node_id: str
        files: list[CodeFile] = []
        entry_file: Optional[str] = None
        language: str = "auto"
        graph: Optional[CodeGraphResponse] = None

    _fallback_analyze_router = APIRouter(tags=["analyze-fallback"])

    @_fallback_analyze_router.post("/api/analyze", response_model=CodeGraphResponse)
    def api_analyze_fallback(request: AnalyzeRequest) -> CodeGraphResponse:
        return build_fallback_code_graph(request)

    @_fallback_analyze_router.post("/api/analyze/impact", response_model=ImpactEntry)
    def api_analyze_impact_fallback(request: _FallbackImpactRequest) -> ImpactEntry:
        graph = request.graph or build_fallback_code_graph(
            AnalyzeRequest(
                files=request.files,
                entry_file=request.entry_file,
                language=request.language,
                abstraction_level=3,
            )
        )
        entry = graph.impact_map.get(request.node_id)
        if entry is None:
            raise HTTPException(status_code=404, detail=f"Node '{request.node_id}' not found")
        return entry

    app.include_router(_fallback_analyze_router)
    _mounted_routes["analyze"] = True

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
    docker_ok, docker_reason = check_docker_availability(verify_startup=True)
    modes = ["local_isolated", "c_vm"]
    if docker_ok:
        modes.insert(0, "docker")
    return HealthResponse(
        status="ok",
        service="vector-backend",
        version="0.1.0",
        sandbox_modes=modes,
        docker_available=docker_ok,
        sandbox_startup_verified=docker_ok,
        docker_reason=None if docker_ok else docker_reason,
        routes=dict(_mounted_routes),
    )
