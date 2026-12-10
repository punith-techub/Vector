"""Isolated Docker sandbox executor with transparent local fallback."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any, Optional, Sequence

from contracts.schemas import CodeFile, ExecutionTraceResponse
from app.sandbox.python_tracer import (
    HARNESS_SCRIPT,
    build_trace_response,
    execute_python_isolated,
    validate_python_files,
)

DEFAULT_SANDBOX_IMAGE = os.getenv("SANDBOX_IMAGE", "vector-sandbox:phase1")


def is_docker_available(image: Optional[str] = None, timeout_sec: float = 1.5) -> bool:
    """Return True only if docker CLI, running daemon, and sandbox image all respond."""
    if shutil.which("docker") is None:
        return False
    target_image = image or DEFAULT_SANDBOX_IMAGE
    try:
        info = subprocess.run(
            ["docker", "info", "--format", "{{.ServerVersion}}"],
            capture_output=True,
            text=True,
            timeout=timeout_sec,
        )
        if info.returncode != 0:
            return False
        inspect = subprocess.run(
            ["docker", "image", "inspect", target_image],
            capture_output=True,
            text=True,
            timeout=timeout_sec,
        )
        return inspect.returncode == 0
    except Exception:
        return False


def execute_python_docker(
    files: Sequence[CodeFile],
    entry_file: str,
    inputs: dict[str, Any],
    max_steps: int,
    node_spans: list[dict[str, Any]],
    timeout_sec: float = 5.0,
    image: Optional[str] = None,
) -> ExecutionTraceResponse:
    """Run Python trace inside isolated Docker container (--network=none --memory=128m --cpus=0.5)."""
    t0 = time.perf_counter()
    validation_err = validate_python_files(files)
    if validation_err:
        return ExecutionTraceResponse(
            status="error",
            stdout="",
            stderr=validation_err,
            duration_ms=round((time.perf_counter() - t0) * 1000.0, 3),
            sandbox_mode="docker",
            steps=[],
            bottlenecks=[],
        )

    target_image = image or DEFAULT_SANDBOX_IMAGE
    if not is_docker_available(target_image):
        return execute_python_isolated(
            files=files,
            entry_file=entry_file,
            inputs=inputs,
            max_steps=max_steps,
            node_spans=node_spans,
            timeout_sec=timeout_sec,
        )

    payload = json.dumps(
        {
            "files": [{"path": f.path, "content": f.content} for f in files],
            "entry_file": entry_file,
            "inputs": inputs,
            "max_steps": max_steps,
            "node_spans": node_spans,
        }
    )

    with tempfile.TemporaryDirectory(prefix="vector_docker_") as tmpdir:
        harness_path = Path(tmpdir) / "_vector_harness.py"
        harness_path.write_text(HARNESS_SCRIPT, encoding="utf-8")

        cmd = [
            "docker",
            "run",
            "--rm",
            "-i",
            "--network=none",
            "--memory=128m",
            "--cpus=0.5",
            "--pids-limit=64",
            "--read-only",
            "--tmpfs",
            "/tmp:rw,noexec,nosuid,size=16m",
            "-v",
            f"{tmpdir}:/workspace:ro",
            target_image,
            "/workspace/_vector_harness.py",
        ]

        try:
            proc = subprocess.run(
                cmd,
                input=payload,
                text=True,
                capture_output=True,
                timeout=timeout_sec,
            )
        except subprocess.TimeoutExpired:
            return ExecutionTraceResponse(
                status="timeout",
                stdout="",
                stderr=f"Docker execution timed out cleanly after {timeout_sec}s",
                duration_ms=round((time.perf_counter() - t0) * 1000.0, 3),
                sandbox_mode="docker",
                steps=[],
                bottlenecks=[],
            )
        except Exception:
            return execute_python_isolated(
                files=files,
                entry_file=entry_file,
                inputs=inputs,
                max_steps=max_steps,
                node_spans=node_spans,
                timeout_sec=timeout_sec,
            )

        if proc.returncode != 0 or not proc.stdout.strip():
            # Fall back to local_isolated if Docker failed before starting Python.
            return execute_python_isolated(
                files=files,
                entry_file=entry_file,
                inputs=inputs,
                max_steps=max_steps,
                node_spans=node_spans,
                timeout_sec=timeout_sec,
            )

        raw = json.loads(proc.stdout)
        return build_trace_response(raw, sandbox_mode="docker")
