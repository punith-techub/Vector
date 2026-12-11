"""Fail-closed isolated Docker sandbox executor (never falls back to host execution)."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any, Optional, Sequence

from contracts.schemas import CodeFile, ExecutionTraceResponse
from app.sandbox.python_tracer import (
    HARNESS_SCRIPT,
    build_trace_response,
    validate_python_files,
)

DEFAULT_SANDBOX_IMAGE = os.getenv("SANDBOX_IMAGE", "vector-sandbox:phase1")
MAX_DOCKER_INPUT_BYTES = int(os.getenv("SANDBOX_MAX_INPUT_BYTES", str(512 * 1024)))
MAX_DOCKER_OUTPUT_BYTES = int(os.getenv("SANDBOX_MAX_OUTPUT_BYTES", str(4 * 1024 * 1024)))
MAX_TIMEOUT_SEC = 15.0
MIN_TIMEOUT_SEC = 0.5


def _elapsed_ms(t0: float) -> float:
    return round((time.perf_counter() - t0) * 1000.0, 3)


def _docker_error(
    code: str,
    message: str,
    t0: float,
    status: str = "error",
) -> ExecutionTraceResponse:
    return ExecutionTraceResponse(
        status=status,  # type: ignore[arg-type]
        stdout="",
        stderr=f"[{code}] {message}",
        duration_ms=_elapsed_ms(t0),
        sandbox_mode="docker",
        steps=[],
        bottlenecks=[],
    )


def check_docker_availability(
    image: Optional[str] = None,
    timeout_sec: float = 1.5,
) -> tuple[bool, str]:
    """Verify Docker CLI, running daemon, and sandbox image; return (ok, reason)."""
    if shutil.which("docker") is None:
        return False, "Docker CLI is not installed or unavailable on PATH."

    target_image = image or DEFAULT_SANDBOX_IMAGE
    try:
        info = subprocess.run(
            ["docker", "info", "--format", "{{.ServerVersion}}"],
            capture_output=True,
            text=True,
            timeout=timeout_sec,
        )
    except Exception as exc:
        return False, f"Docker daemon probe failed: {exc}"

    if info.returncode != 0:
        detail = info.stderr.strip() or info.stdout.strip() or f"exit code {info.returncode}"
        return False, f"Docker daemon is unavailable: {detail[:300]}"

    try:
        inspect = subprocess.run(
            ["docker", "image", "inspect", target_image],
            capture_output=True,
            text=True,
            timeout=timeout_sec,
        )
    except Exception as exc:
        return False, f"Docker image inspection failed for '{target_image}': {exc}"

    if inspect.returncode != 0:
        detail = inspect.stderr.strip() or f"image '{target_image}' not found"
        return False, f"Docker sandbox image '{target_image}' is unavailable: {detail[:300]}"

    return True, ""


def is_docker_available(image: Optional[str] = None, timeout_sec: float = 1.5) -> bool:
    """Return True only if docker CLI, running daemon, and sandbox image all respond."""
    ok, _ = check_docker_availability(image=image, timeout_sec=timeout_sec)
    return ok


def build_docker_run_command(
    container_name: str,
    workspace_dir: str,
    target_image: str,
) -> list[str]:
    """Construct hardened, network-disabled, unprivileged docker run command."""
    return [
        "docker",
        "run",
        "--rm",
        "-i",
        "--name",
        container_name,
        "--network=none",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges:true",
        "--user",
        "1001:1001",
        "--memory=128m",
        "--memory-swap=128m",
        "--cpus=0.5",
        "--pids-limit=64",
        "--ulimit",
        "nofile=64:64",
        "--ulimit",
        "fsize=1048576:1048576",
        "--read-only",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,nodev,size=16m",
        "-v",
        f"{workspace_dir}:/workspace:ro",
        target_image,
        "-I",
        "/workspace/_vector_harness.py",
    ]


def _cleanup_container(container_name: str) -> None:
    try:
        subprocess.run(
            ["docker", "rm", "-f", container_name],
            capture_output=True,
            text=True,
            timeout=2.0,
        )
    except Exception:
        pass


def execute_python_docker(
    files: Sequence[CodeFile],
    entry_file: str,
    inputs: dict[str, Any],
    max_steps: int,
    node_spans: list[dict[str, Any]],
    timeout_sec: float = 5.0,
    image: Optional[str] = None,
) -> ExecutionTraceResponse:
    """Run Python trace inside isolated Docker container. Always fails closed (never runs on host)."""
    t0 = time.perf_counter()
    validation_err = validate_python_files(files)
    if validation_err:
        return _docker_error("SANDBOX_VALIDATION_ERROR", validation_err, t0)

    bounded_timeout = min(max(float(timeout_sec), MIN_TIMEOUT_SEC), MAX_TIMEOUT_SEC)
    payload = json.dumps(
        {
            "files": [{"path": f.path, "content": f.content} for f in files],
            "entry_file": entry_file,
            "inputs": inputs,
            "max_steps": max_steps,
            "max_wall_sec": max(0.4, bounded_timeout - 0.5),
            "node_spans": node_spans,
        }
    )
    if len(payload.encode("utf-8")) > MAX_DOCKER_INPUT_BYTES:
        return _docker_error(
            "DOCKER_INPUT_LIMIT",
            f"Execution payload exceeds {MAX_DOCKER_INPUT_BYTES} bytes limit.",
            t0,
        )

    target_image = image or DEFAULT_SANDBOX_IMAGE
    docker_ok, docker_reason = check_docker_availability(target_image)
    if not docker_ok:
        return _docker_error("DOCKER_UNAVAILABLE", docker_reason, t0)

    container_name = f"vector-sbx-{uuid.uuid4().hex[:12]}"
    with tempfile.TemporaryDirectory(prefix="vector_docker_") as tmpdir:
        harness_path = Path(tmpdir) / "_vector_harness.py"
        harness_path.write_text(HARNESS_SCRIPT, encoding="utf-8")
        # Ensure non-root container user (1001:1001) can traverse and read /workspace:ro on POSIX hosts.
        try:
            os.chmod(tmpdir, 0o755)
            os.chmod(harness_path, 0o644)
        except OSError:
            pass

        cmd = build_docker_run_command(container_name, tmpdir, target_image)
        try:
            proc = subprocess.run(
                cmd,
                input=payload,
                text=True,
                capture_output=True,
                timeout=bounded_timeout,
            )
        except subprocess.TimeoutExpired:
            _cleanup_container(container_name)
            return _docker_error(
                "DOCKER_TIMEOUT",
                f"Docker execution timed out cleanly after {bounded_timeout}s",
                t0,
                status="timeout",
            )
        except Exception as exc:
            _cleanup_container(container_name)
            return _docker_error(
                "DOCKER_STARTUP_FAILED",
                f"Failed to start Docker sandbox container: {exc}",
                t0,
            )

        stdout_bytes = len(proc.stdout.encode("utf-8", errors="replace"))
        stderr_bytes = len(proc.stderr.encode("utf-8", errors="replace"))
        if stdout_bytes > MAX_DOCKER_OUTPUT_BYTES or stderr_bytes > MAX_DOCKER_OUTPUT_BYTES:
            return _docker_error(
                "DOCKER_OUTPUT_LIMIT",
                f"Docker container output exceeded {MAX_DOCKER_OUTPUT_BYTES} bytes limit.",
                t0,
            )

        if proc.returncode != 0 or not proc.stdout.strip():
            err_detail = proc.stderr.strip()[:2000] or f"Container exited with code {proc.returncode}"
            return _docker_error(
                "DOCKER_CONTAINER_ERROR",
                f"Docker container failed (exit {proc.returncode}): {err_detail}",
                t0,
            )

        try:
            raw = json.loads(proc.stdout)
            return build_trace_response(raw, sandbox_mode="docker")
        except Exception as exc:
            return _docker_error(
                "DOCKER_INVALID_OUTPUT",
                f"Docker container returned invalid trace payload: {exc}",
                t0,
            )
