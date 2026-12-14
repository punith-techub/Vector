"""Unified sandbox execution orchestrator (Python isolated/Docker + C VirtualHeap VM)."""

from __future__ import annotations

import asyncio
import os
from typing import Any, AsyncIterator, Sequence

from contracts.schemas import (
    AnalyzeRequest,
    CodeFile,
    ExecuteRequest,
    ExecutionTraceResponse,
    GraphNode,
    SandboxMode,
    WsCompleteMessage,
    WsStartedMessage,
    WsTraceStepMessage,
)
from app.analyzer.graph_builder import build_code_graph
from app.sandbox.c_memory_sim import simulate_c_program
from app.sandbox.docker_executor import execute_python_docker, is_docker_available
from app.sandbox.python_tracer import execute_python_isolated

DEFAULT_TIMEOUT_SEC = float(os.getenv("SANDBOX_TIMEOUT_SEC", "5.0"))


def resolve_graph_nodes(request: ExecuteRequest) -> list[GraphNode]:
    """Return GraphNodes matching analysis phase for stable node_id trace mapping."""
    if request.graph_nodes:
        return list(request.graph_nodes)
    graph = build_code_graph(
        AnalyzeRequest(
            files=request.files,
            entry_file=request.entry_file or None,
            language=request.language,
            abstraction_level=3,
        )
    )
    return graph.nodes


def _is_trusted_preset(files: Sequence[CodeFile], entry_file: str, language: str) -> bool:
    from app.presets import is_trusted_preset_source

    return is_trusted_preset_source(files, entry_file, language)


def _strict_docker_policy() -> bool:
    return os.getenv("SANDBOX_MODE", "auto").strip().lower() == "docker"


def resolve_sandbox_mode(request: ExecuteRequest) -> SandboxMode:
    """Predict which sandbox mode will execute this request (fail-closed for Docker and untrusted source)."""
    if request.language == "c":
        return "c_vm"
    if request.mode == "docker" or _strict_docker_policy():
        return "docker"
    entry_file = request.entry_file or (request.files[0].path if request.files else "")
    trusted = _is_trusted_preset(request.files, entry_file, request.language)
    if request.mode == "local":
        return "local_isolated"
    if not trusted:
        return "docker"
    if is_docker_available():
        return "docker"
    return "local_isolated"


def execute_code(request: ExecuteRequest) -> ExecutionTraceResponse:
    """Synchronously execute Python or C code inside the appropriate fail-closed sandbox."""
    if not request.files:
        fallback_mode: SandboxMode = (
            "c_vm"
            if request.language == "c"
            else ("docker" if request.mode == "docker" else "local_isolated")
        )
        return ExecutionTraceResponse(
            status="error",
            stdout="",
            stderr="No source files supplied for execution",
            duration_ms=0.0,
            sandbox_mode=fallback_mode,
            steps=[],
            bottlenecks=[],
        )

    entry_file = request.entry_file or request.files[0].path
    nodes = resolve_graph_nodes(request)

    if request.language == "c":
        return simulate_c_program(
            files=request.files,
            entry_file=entry_file,
            inputs=request.inputs,
            max_steps=request.max_steps,
            nodes=nodes,
        )

    node_spans = [
        {
            "id": n.id,
            "file_path": n.file_path,
            "start_line": n.start_line,
            "end_line": n.end_line,
            "kind": n.kind,
        }
        for n in nodes
    ]

    trusted = _is_trusted_preset(request.files, entry_file, request.language)

    if request.mode == "docker" or _strict_docker_policy() or (request.mode != "local" and not trusted):
        return execute_python_docker(
            files=request.files,
            entry_file=entry_file,
            inputs=request.inputs,
            max_steps=request.max_steps,
            node_spans=node_spans,
            timeout_sec=DEFAULT_TIMEOUT_SEC,
        )

    if request.mode == "local":
        if not trusted:
            return ExecutionTraceResponse(
                status="error",
                stdout="",
                stderr=(
                    "[LOCAL_EXECUTION_DENIED] Untrusted or edited Python source cannot execute "
                    "through local mode; Docker isolation is required."
                ),
                duration_ms=0.0,
                sandbox_mode="local_isolated",
                steps=[],
                bottlenecks=[],
            )
        return execute_python_isolated(
            files=request.files,
            entry_file=entry_file,
            inputs=request.inputs,
            max_steps=request.max_steps,
            node_spans=node_spans,
            timeout_sec=DEFAULT_TIMEOUT_SEC,
        )

    # Trusted built-in Python preset under mode="auto": use Docker when available, else local_isolated.
    if is_docker_available():
        return execute_python_docker(
            files=request.files,
            entry_file=entry_file,
            inputs=request.inputs,
            max_steps=request.max_steps,
            node_spans=node_spans,
            timeout_sec=DEFAULT_TIMEOUT_SEC,
        )

    return execute_python_isolated(
        files=request.files,
        entry_file=entry_file,
        inputs=request.inputs,
        max_steps=request.max_steps,
        node_spans=node_spans,
        timeout_sec=DEFAULT_TIMEOUT_SEC,
    )


async def stream_execute_code(
    request: ExecuteRequest,
    step_delay_ms: float = 0.0,
) -> AsyncIterator[dict[str, Any]]:
    """Async generator yielding started -> trace_step* -> complete WS envelopes."""
    entry_file = request.entry_file or (request.files[0].path if request.files else "")
    predicted_mode = resolve_sandbox_mode(request)
    yield WsStartedMessage(sandbox_mode=predicted_mode, entry_file=entry_file).model_dump()

    trace = await asyncio.to_thread(execute_code, request)
    for step in trace.steps:
        yield WsTraceStepMessage(step=step).model_dump()
        if step_delay_ms > 0:
            await asyncio.sleep(step_delay_ms / 1000.0)

    yield WsCompleteMessage(trace=trace).model_dump()
