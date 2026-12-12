"""Real Docker container isolation & end-to-end execution tests (no subprocess mocks)."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
_BACKEND_ROOT = Path(__file__).resolve().parents[1]
for p in (str(_PROJECT_ROOT), str(_BACKEND_ROOT)):
    if p not in sys.path:
        sys.path.insert(0, p)

from app.main import app  # noqa: E402
from app.sandbox.docker_executor import DEFAULT_SANDBOX_IMAGE, check_docker_availability  # noqa: E402
from contracts.schemas import ExecutionTraceResponse, HealthResponse, Preset  # noqa: E402

pytestmark = pytest.mark.docker_integration
client = TestClient(app)


def _ensure_real_docker() -> None:
    ok, reason = check_docker_availability(verify_startup=True)
    if not ok:
        if os.getenv("VECTOR_REQUIRE_REAL_DOCKER", "").lower() in ("1", "true", "yes"):
            pytest.fail(f"Real Docker sandbox required but unavailable: {reason}")
        pytest.skip(f"Real Docker daemon/image unavailable on this host: {reason}")


def _list_vector_containers() -> list[str]:
    res = subprocess.run(
        ["docker", "ps", "-a", "--filter", "name=vector-sbx-", "--format", "{{.Names}}"],
        capture_output=True,
        text=True,
        timeout=5.0,
    )
    return [line.strip() for line in res.stdout.splitlines() if line.strip()]


def test_real_docker_health_and_container_isolation() -> None:
    _ensure_real_docker()
    health = HealthResponse.model_validate(client.get("/api/health").json())
    assert health.docker_available is True
    assert health.sandbox_startup_verified is True
    assert "docker" in health.sandbox_modes

    # Verify non-root UID/GID 1001, read-only rootfs, no network, dropped caps inside real container
    probe = subprocess.run(
        [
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
            DEFAULT_SANDBOX_IMAGE,
            "-I",
            "-c",
            (
                "import os, pathlib, socket; "
                "assert os.getuid() == 1001 and os.getgid() == 1001; "
                "assert not os.path.exists('/var/run/docker.sock'); "
                "ro = False\n"
                "try:\n pathlib.Path('/root_write_test').write_text('x')\n"
                "except OSError:\n ro = True\n"
                "assert ro, 'rootfs must be read-only'; "
                "pathlib.Path('/tmp/probe.txt').write_text('ok'); "
                "print('ISOLATION_OK')"
            ),
        ],
        capture_output=True,
        text=True,
        timeout=10.0,
    )
    assert probe.returncode == 0, probe.stderr
    assert "ISOLATION_OK" in probe.stdout


def test_real_docker_python_presets_rest_ws_and_edited_source() -> None:
    _ensure_real_docker()

    # 1. Binary Search hit & miss over REST + WebSocket
    bs = Preset.model_validate(client.get("/api/presets/binary-search-lab").json())
    hit = ExecutionTraceResponse.model_validate(
        client.post(
            "/api/execute",
            json={
                "language": "python",
                "files": [f.model_dump() for f in bs.files],
                "entry_file": bs.entry_file,
                "inputs": {"arr": [2, 5, 8, 12, 16, 23], "key": 16},
                "mode": "docker",
            },
        ).json()
    )
    assert hit.status == "ok" and hit.sandbox_mode == "docker"
    assert "Found key=16 at index=4" in hit.stdout

    ws_frames = []
    with client.websocket_connect("/api/ws/execute") as ws:
        ws.send_json(
            {
                "language": "python",
                "files": [f.model_dump() for f in bs.files],
                "entry_file": bs.entry_file,
                "inputs": {"arr": [2, 5, 8, 12, 16, 23], "key": 99},
                "mode": "docker",
            }
        )
        while True:
            msg = ws.receive_json()
            ws_frames.append(msg)
            if msg["type"] in ("complete", "error"):
                break
    assert ws_frames[0]["type"] == "started" and ws_frames[0]["sandbox_mode"] == "docker"
    ws_trace = ExecutionTraceResponse.model_validate(ws_frames[-1]["trace"])
    assert ws_trace.status == "ok" and "index=-1" in ws_trace.stdout

    # 2. Edited Python source runs inside real Docker container
    edited_code = bs.files[0].content.replace("Found key=", "Edited Docker key=")
    edited_trace = ExecutionTraceResponse.model_validate(
        client.post(
            "/api/execute",
            json={
                "language": "python",
                "files": [{"path": bs.entry_file, "content": edited_code, "language": "python"}],
                "entry_file": bs.entry_file,
                "inputs": {"arr": [2, 5, 8, 12, 16, 23], "key": 16},
                "mode": "docker",
            },
        ).json()
    )
    assert edited_trace.status == "ok" and edited_trace.sandbox_mode == "docker"
    assert "Edited Docker key=16 at index=4" in edited_trace.stdout

    # 3. 4-File Order App inside real Docker container
    ord_p = Preset.model_validate(client.get("/api/presets/order-transaction-app").json())
    ord_trace = ExecutionTraceResponse.model_validate(
        client.post(
            "/api/execute",
            json={
                "language": "python",
                "files": [f.model_dump() for f in ord_p.files],
                "entry_file": ord_p.entry_file,
                "inputs": ord_p.default_inputs,
                "mode": "docker",
            },
        ).json()
    )
    assert ord_trace.status == "ok" and ord_trace.sandbox_mode == "docker"
    assert {"api.py", "auth.py", "pricing.py", "db.py"}.issubset({s.file_path for s in ord_trace.steps})

    # 4. Infinite loop timeout + cleanup verification
    loop_trace = ExecutionTraceResponse.model_validate(
        client.post(
            "/api/execute",
            json={
                "language": "python",
                "files": [{"path": "loop.py", "content": "while True:\n    pass\n", "language": "python"}],
                "entry_file": "loop.py",
                "inputs": {},
                "max_steps": 40,
                "mode": "docker",
            },
        ).json()
    )
    assert loop_trace.status == "timeout" and loop_trace.sandbox_mode == "docker"
    assert _list_vector_containers() == []
