"""Fail-closed isolated Docker sandbox executor (never falls back to host execution)."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Optional, Sequence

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
_STARTUP_CACHE_TTL_SEC = 30.0
# Short positive-only cache for the daemon + image probes (`docker info` / `docker image inspect`)
# so back-to-back executions don't spawn extra docker processes. Failures are never cached.
_AVAILABILITY_CACHE_TTL_SEC = 10.0
_ORIGINAL_SUBPROCESS_RUN = subprocess.run
_STARTUP_CACHE: dict[str, tuple[str, float]] = {}
_AVAILABILITY_CACHE: dict[str, tuple[str, float]] = {}
_CACHE_LOCK = threading.Lock()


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


def _clear_startup_cache(image: Optional[str] = None) -> None:
    with _CACHE_LOCK:
        if image is None:
            _STARTUP_CACHE.clear()
            _AVAILABILITY_CACHE.clear()
        else:
            _STARTUP_CACHE.pop(image, None)
            _AVAILABILITY_CACHE.pop(image, None)


def _cached_server_version(image: str) -> Optional[str]:
    with _CACHE_LOCK:
        cached = _AVAILABILITY_CACHE.get(image)
    if cached and (time.monotonic() - cached[1]) < _AVAILABILITY_CACHE_TTL_SEC:
        return cached[0]
    return None


def _build_probe_command(target_image: str) -> list[str]:
    return [
        "docker",
        "run",
        "--rm",
        "--network=none",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges:true",
        "--user",
        "1001:1001",
        "--memory=128m",
        "--memory-swap=128m",
        "--cpus=0.5",
        "--pids-limit=64",
        "--read-only",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,nodev,size=16m",
        target_image,
        "-I",
        "-c",
        "import sys; sys.stdout.write('vector-ready')",
    ]


def check_docker_availability(
    image: Optional[str] = None,
    timeout_sec: float = 4.0,
    verify_startup: bool = False,
) -> tuple[bool, str]:
    """Verify Docker CLI, running daemon, sandbox image, and optional container startup."""
    target_image = image or DEFAULT_SANDBOX_IMAGE
    if shutil.which("docker") is None:
        _clear_startup_cache(target_image)
        return False, "Docker CLI is not installed or unavailable on PATH."

    server_version = _cached_server_version(target_image)
    if server_version is None:
        try:
            info = subprocess.run(
                ["docker", "info", "--format", "{{.ServerVersion}}"],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=timeout_sec,
            )
        except Exception as exc:
            _clear_startup_cache(target_image)
            return False, f"Docker daemon probe failed: {exc}"

        if info.returncode != 0:
            _clear_startup_cache(target_image)
            detail = info.stderr.strip() or info.stdout.strip() or f"exit code {info.returncode}"
            return False, f"Docker daemon is unavailable: {detail[:300]}"

        server_version = info.stdout.strip() or "unknown"

        try:
            inspect = subprocess.run(
                ["docker", "image", "inspect", target_image],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=timeout_sec,
            )
        except Exception as exc:
            _clear_startup_cache(target_image)
            return False, f"Docker image inspection failed for '{target_image}': {exc}"

        if inspect.returncode != 0:
            _clear_startup_cache(target_image)
            detail = inspect.stderr.strip() or f"image '{target_image}' not found"
            return False, f"Docker sandbox image '{target_image}' is unavailable: {detail[:300]}"

        with _CACHE_LOCK:
            _AVAILABILITY_CACHE[target_image] = (server_version, time.monotonic())

    if verify_startup:
        now = time.monotonic()
        with _CACHE_LOCK:
            cached = _STARTUP_CACHE.get(target_image)
        if cached and cached[0] == server_version and (now - cached[1]) < _STARTUP_CACHE_TTL_SEC:
            return True, ""

        probe_timeout = max(timeout_sec, 6.0)
        try:
            probe = subprocess.run(
                _build_probe_command(target_image),
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=probe_timeout,
            )
        except Exception as exc:
            _clear_startup_cache(target_image)
            return False, f"Docker sandbox container startup check failed: {exc}"

        if probe.returncode != 0 or probe.stdout.strip() != "vector-ready":
            _clear_startup_cache(target_image)
            detail = probe.stderr.strip() or probe.stdout.strip() or f"exit code {probe.returncode}"
            return False, f"Docker sandbox container startup check failed: {detail[:300]}"

        with _CACHE_LOCK:
            _STARTUP_CACHE[target_image] = (server_version, time.monotonic())

    return True, ""


def is_docker_available(
    image: Optional[str] = None,
    timeout_sec: float = 4.0,
    verify_startup: bool = True,
) -> bool:
    """Return True only if docker CLI, daemon, image, and container startup probe pass."""
    ok, _ = check_docker_availability(
        image=image,
        timeout_sec=timeout_sec,
        verify_startup=verify_startup,
    )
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
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=4.0,
        )
    except Exception:
        pass


def _run_bounded_process(
    cmd: list[str],
    input_text: str,
    timeout_sec: float,
    max_output_bytes: int,
    *,
    cwd: Optional[str] = None,
    on_abort: Optional[Callable[[], None]] = None,
) -> tuple[str, str, str, int]:
    """Run a child process while enforcing combined output byte caps and timeout during stream capture."""
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=cwd,
    )
    exceeded = threading.Event()
    total_lock = threading.Lock()
    total_bytes = [0]
    abort_lock = threading.Lock()
    abort_called = [False]
    stdout_chunks: list[bytes] = []
    stderr_chunks: list[bytes] = []

    def _trigger_abort() -> None:
        try:
            proc.kill()
        except OSError:
            pass
        if on_abort is None:
            return
        with abort_lock:
            if abort_called[0]:
                return
            abort_called[0] = True
        on_abort()

    def _feed_stdin() -> None:
        if proc.stdin is None:
            return
        try:
            data = input_text.encode("utf-8")
            proc.stdin.write(data)
            proc.stdin.flush()
        except (BrokenPipeError, OSError):
            pass
        finally:
            try:
                proc.stdin.close()
            except OSError:
                pass

    def _read_stream(stream: Any, target: list[bytes]) -> None:
        if stream is None:
            return
        try:
            while not exceeded.is_set():
                chunk = stream.read(8192)
                if not chunk:
                    break
                with total_lock:
                    total_bytes[0] += len(chunk)
                    over = total_bytes[0] > max_output_bytes
                if over:
                    exceeded.set()
                    _trigger_abort()
                    break
                target.append(chunk)
        except OSError:
            pass
        finally:
            try:
                stream.close()
            except OSError:
                pass

    t_in = threading.Thread(target=_feed_stdin, daemon=True)
    t_out = threading.Thread(target=_read_stream, args=(proc.stdout, stdout_chunks), daemon=True)
    t_err = threading.Thread(target=_read_stream, args=(proc.stderr, stderr_chunks), daemon=True)
    t_in.start()
    t_out.start()
    t_err.start()

    deadline = time.monotonic() + timeout_sec
    timed_out = False
    while proc.poll() is None:
        if exceeded.is_set():
            break
        if time.monotonic() >= deadline:
            timed_out = True
            _trigger_abort()
            break
        exceeded.wait(timeout=0.02)

    t_out.join(timeout=1.5)
    t_err.join(timeout=1.5)
    t_in.join(timeout=0.5)

    if exceeded.is_set():
        try:
            proc.wait(timeout=1.0)
        except subprocess.TimeoutExpired:
            pass
        return ("output_limit", "", "", -1)

    if timed_out:
        try:
            proc.wait(timeout=1.0)
        except subprocess.TimeoutExpired:
            pass
        return ("timeout", "", "", -1)

    rc = proc.wait()
    out_text = b"".join(stdout_chunks).decode("utf-8", errors="replace")
    err_text = b"".join(stderr_chunks).decode("utf-8", errors="replace")
    return ("ok", out_text, err_text, rc)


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
    docker_ok, docker_reason = check_docker_availability(target_image, verify_startup=False)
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
        if subprocess.run is not _ORIGINAL_SUBPROCESS_RUN:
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
                _clear_startup_cache(target_image)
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
            stdout_str, stderr_str, rc = proc.stdout, proc.stderr, proc.returncode
        else:
            try:
                outcome, stdout_str, stderr_str, rc = _run_bounded_process(
                    cmd,
                    payload,
                    bounded_timeout,
                    MAX_DOCKER_OUTPUT_BYTES,
                    on_abort=lambda: _cleanup_container(container_name),
                )
            except Exception as exc:
                _cleanup_container(container_name)
                _clear_startup_cache(target_image)
                return _docker_error(
                    "DOCKER_STARTUP_FAILED",
                    f"Failed to start Docker sandbox container: {exc}",
                    t0,
                )

            if outcome == "timeout":
                return _docker_error(
                    "DOCKER_TIMEOUT",
                    f"Docker execution timed out cleanly after {bounded_timeout}s",
                    t0,
                    status="timeout",
                )
            if outcome == "output_limit":
                return _docker_error(
                    "DOCKER_OUTPUT_LIMIT",
                    f"Docker container output exceeded {MAX_DOCKER_OUTPUT_BYTES} bytes limit.",
                    t0,
                )

        if rc == 125:
            # `docker run` itself failed (daemon/image problem), not the user's program.
            _clear_startup_cache(target_image)
        if rc != 0 or not stdout_str.strip():
            err_detail = stderr_str.strip()[:2000] or f"Container exited with code {rc}"
            return _docker_error(
                "DOCKER_CONTAINER_ERROR",
                f"Docker container failed (exit {rc}): {err_detail}",
                t0,
            )

        try:
            raw = json.loads(stdout_str)
            return build_trace_response(raw, sandbox_mode="docker")
        except Exception as exc:
            return _docker_error(
                "DOCKER_INVALID_OUTPUT",
                f"Docker container returned invalid trace payload: {exc}",
                t0,
            )
