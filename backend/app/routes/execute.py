"""Execution, Preset Catalog, and live WebSocket streaming routes."""

from __future__ import annotations

import asyncio
import json

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import ValidationError

from contracts.schemas import (
    ExecuteRequest,
    ExecutionTraceResponse,
    Preset,
    WsErrorMessage,
)
from app.presets import get_preset, list_presets
from app.sandbox.runner import execute_code, stream_execute_code

router = APIRouter(tags=["execute"])


@router.get("/api/presets", response_model=list[Preset])
def api_list_presets() -> list[Preset]:
    """Return all six built-in Phase-1 presets with default_inputs & input_schema."""
    return list_presets()


@router.get("/api/presets/{preset_id}", response_model=Preset)
def api_get_preset(preset_id: str) -> Preset:
    """Return a single built-in preset by ID."""
    preset = get_preset(preset_id)
    if preset is None:
        raise HTTPException(status_code=404, detail=f"Preset '{preset_id}' not found")
    return preset


@router.post("/api/execute", response_model=ExecutionTraceResponse)
async def api_execute(request: ExecuteRequest) -> ExecutionTraceResponse:
    """Execute Python (Docker/local_isolated) or C (virtual Heap/CPU VM) safely."""
    return await asyncio.to_thread(execute_code, request)


@router.websocket("/api/ws/execute")
async def ws_execute(websocket: WebSocket) -> None:
    """Stream TraceSteps live over WebSocket for real-time execution playback."""
    await websocket.accept()
    try:
        raw_text = await websocket.receive_text()
        try:
            payload = json.loads(raw_text)
        except json.JSONDecodeError as exc:
            await websocket.send_json(
                WsErrorMessage(
                    message="Invalid JSON payload",
                    code="invalid_json",
                    detail=str(exc),
                ).model_dump()
            )
            await websocket.close(code=1003)
            return

        if not isinstance(payload, dict):
            await websocket.send_json(
                WsErrorMessage(
                    message="WebSocket payload must be a JSON object",
                    code="validation_error",
                ).model_dump()
            )
            await websocket.close(code=1003)
            return

        # Support direct ExecuteRequest JSON or {"type": "execute", "payload": {...}} wrapper.
        inner = payload.get("payload") if isinstance(payload.get("payload"), dict) else payload
        stream_delay_ms = float(payload.get("stream_delay_ms", 0.0) or 0.0)

        try:
            exec_req = ExecuteRequest.model_validate(inner)
        except ValidationError as exc:
            await websocket.send_json(
                WsErrorMessage(
                    message="ExecuteRequest validation failed",
                    code="validation_error",
                    detail=exc.json(),
                ).model_dump()
            )
            await websocket.close(code=1003)
            return

        async for msg in stream_execute_code(exec_req, step_delay_ms=stream_delay_ms):
            await websocket.send_json(msg)

        await websocket.close(code=1000)
    except WebSocketDisconnect:
        return
    except Exception as exc:
        try:
            await websocket.send_json(
                WsErrorMessage(
                    message=f"Execution stream failed: {exc}",
                    code="execution_error",
                ).model_dump()
            )
            await websocket.close(code=1011)
        except Exception:
            return
