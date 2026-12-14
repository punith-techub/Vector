"""Real Docker container isolation & end-to-end execution tests (no subprocess mocks)."""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
_BACKEND_ROOT = Path(__file__).resolve().parents[1]
for p in (str(_PROJECT_ROOT), str(_BACKEND_ROOT)):
    if p not in sys.path:
        sys.path.insert(0, p)

from app.main import app  # noqa: E402
from app.sandbox import docker_executor  # noqa: E402
from app.sandbox.docker_executor import (  # noqa: E402
    DEFAULT_SANDBOX_IMAGE,
    MAX_DOCKER_INPUT_BYTES,
    check_docker_availability,
    execute_python_docker,
)
from contracts.schemas import CodeFile, ExecutionTraceResponse, HealthResponse, Preset  # noqa: E402


@pytest.fixture(autouse=True)
def _reset_docker_probe_caches():
    """Docker availability results are cached briefly; isolate every test from that cache."""
    docker_executor._clear_startup_cache()
    yield
    docker_executor._clear_startup_cache()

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
        stdin=subprocess.DEVNULL,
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

    with tempfile.TemporaryDirectory(prefix="vector_ro_probe_") as ro_dir:
        ro_file = Path(ro_dir) / "probe.txt"
        ro_file.write_text("readonly-ok", encoding="utf-8")
        try:
            os.chmod(ro_dir, 0o755)
            os.chmod(ro_file, 0o644)
        except OSError:
            pass

        probe_script = (
            "import os, pathlib, resource, socket, subprocess\n"
            "assert os.getuid() == 1001 and os.getgid() == 1001, (os.getuid(), os.getgid())\n"
            "assert not os.path.exists('/var/run/docker.sock')\n"
            "status = pathlib.Path('/proc/self/status').read_text()\n"
            "assert 'NoNewPrivs:\\t1' in status, status\n"
            "assert 'CapEff:\\t0000000000000000' in status, status\n"
            "assert resource.getrlimit(resource.RLIMIT_NOFILE) == (64, 64)\n"
            "assert resource.getrlimit(resource.RLIMIT_FSIZE) == (1048576, 1048576)\n"
            "net_blocked = False\n"
            "try:\n"
            "    s = socket.create_connection(('1.1.1.1', 53), timeout=1.0)\n"
            "    s.close()\n"
            "except OSError:\n"
            "    net_blocked = True\n"
            "assert net_blocked, 'network must be disabled (--network=none)'\n"
            "ro_root = False\n"
            "try:\n"
            "    pathlib.Path('/root_write_test').write_text('x')\n"
            "except OSError:\n"
            "    ro_root = True\n"
            "assert ro_root, 'rootfs must be read-only'\n"
            "assert pathlib.Path('/workspace/probe.txt').read_text() == 'readonly-ok'\n"
            "ro_ws = False\n"
            "try:\n"
            "    pathlib.Path('/workspace/hack.txt').write_text('x')\n"
            "except OSError:\n"
            "    ro_ws = True\n"
            "assert ro_ws, '/workspace mount must be read-only'\n"
            "tmp_sh = pathlib.Path('/tmp/probe.sh')\n"
            "tmp_sh.write_text('#!/bin/sh\\necho bad\\n')\n"
            "tmp_sh.chmod(0o755)\n"
            "noexec_tmp = False\n"
            "try:\n"
            "    subprocess.run([str(tmp_sh)], check=True)\n"
            "except PermissionError:\n"
            "    noexec_tmp = True\n"
            "assert noexec_tmp, '/tmp must enforce noexec'\n"
            "print('ISOLATION_OK')\n"
        )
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
                "--ulimit",
                "nofile=64:64",
                "--ulimit",
                "fsize=1048576:1048576",
                "--read-only",
                "--tmpfs",
                "/tmp:rw,noexec,nosuid,nodev,size=16m",
                "-v",
                f"{ro_dir}:/workspace:ro",
                DEFAULT_SANDBOX_IMAGE,
                "-I",
                "-c",
                probe_script,
            ],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=15.0,
        )
        assert probe.returncode == 0, probe.stderr
        assert "ISOLATION_OK" in probe.stdout
    assert _list_vector_containers() == []


def test_real_docker_fail_closed_error_conditions() -> None:
    _ensure_real_docker()

    # 1. Missing image fails closed with [DOCKER_UNAVAILABLE]
    missing_img = execute_python_docker(
        files=[CodeFile(path="main.py", content="print('ok')\n")],
        entry_file="main.py",
        inputs={},
        max_steps=50,
        node_spans=[],
        image="vector-sandbox:missing-tag-999",
    )
    assert missing_img.status == "error" and missing_img.sandbox_mode == "docker"
    assert "[DOCKER_UNAVAILABLE]" in missing_img.stderr

    # 2. Input payload cap fails closed with [DOCKER_INPUT_LIMIT]
    huge_files = [CodeFile(path=f"f{i}.py", content="x = '" + ("A" * 180_000) + "'\n") for i in range(3)]
    too_big = execute_python_docker(
        files=huge_files,
        entry_file="f0.py",
        inputs={},
        max_steps=50,
        node_spans=[],
    )
    assert too_big.status == "error" and too_big.sandbox_mode == "docker"
    assert "[DOCKER_INPUT_LIMIT]" in too_big.stderr
    assert len(too_big.stderr) > 0 and MAX_DOCKER_INPUT_BYTES > 0

    # 3. Real wall-clock timeout (time.sleep beyond timeout_sec) kills container & cleans up
    sleep_trace = execute_python_docker(
        files=[CodeFile(path="sleeper.py", content="import time\ntime.sleep(8)\n")],
        entry_file="sleeper.py",
        inputs={},
        max_steps=50,
        node_spans=[],
        timeout_sec=1.0,
    )
    assert sleep_trace.status == "timeout" and sleep_trace.sandbox_mode == "docker"
    assert "[DOCKER_TIMEOUT]" in sleep_trace.stderr
    assert _list_vector_containers() == []

    # 4. Real bounded streaming kills noisy container immediately on output limit + cleans up
    cname = f"vector-sbx-{uuid.uuid4().hex[:12]}"
    flood_cmd = [
        "docker",
        "run",
        "--rm",
        "-i",
        "--name",
        cname,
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
        DEFAULT_SANDBOX_IMAGE,
        "-I",
        "-c",
        "import sys\nfor _ in range(200):\n sys.stdout.write('A'*8192)\n sys.stdout.flush()",
    ]
    outcome, out_s, err_s, _rc = docker_executor._run_bounded_process(
        flood_cmd,
        "",
        timeout_sec=8.0,
        max_output_bytes=64 * 1024,
        on_abort=lambda: docker_executor._cleanup_container(cname),
    )
    assert outcome == "output_limit" and out_s == "" and err_s == ""
    assert _list_vector_containers() == []


def test_real_docker_python_presets_rest_ws_and_edited_source() -> None:
    _ensure_real_docker()

    # 1. Binary Search hit, miss (WebSocket), duplicates, empty, negative, boundaries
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
    assert any(
        {"low", "mid", "high"}.issubset(fr.variables.keys())
        for st in hit.steps
        for fr in st.ram.stack_frames
    )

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
    assert ws_trace.status == "ok" and ws_trace.sandbox_mode == "docker" and "index=-1" in ws_trace.stdout

    for bs_inputs, expected_sub in (
        ({"arr": [2, 5, 5, 5, 16], "key": 5}, "Found key=5 at index="),
        ({"arr": [], "key": 5}, "index=-1"),
        ({"arr": [-10, -5, 0, 7], "key": -5}, "index=1"),
        ({"arr": [2, 5, 8, 12, 16, 23], "key": 2}, "index=0"),
        ({"arr": [2, 5, 8, 12, 16, 23], "key": 23}, "index=5"),
    ):
        edge_trace = ExecutionTraceResponse.model_validate(
            client.post(
                "/api/execute",
                json={
                    "language": "python",
                    "files": [f.model_dump() for f in bs.files],
                    "entry_file": bs.entry_file,
                    "inputs": bs_inputs,
                    "mode": "docker",
                },
            ).json()
        )
        assert edge_trace.status == "ok" and edge_trace.sandbox_mode == "docker"
        assert expected_sub in edge_trace.stdout

    # 2. Edited Python source + before/after optimization comparison inside real Docker container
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

    # 3. Stack & Queue Simulator inside real Docker container
    sq = Preset.model_validate(client.get("/api/presets/stack-queue-sim").json())
    sq_trace = ExecutionTraceResponse.model_validate(
        client.post(
            "/api/execute",
            json={
                "language": "python",
                "files": [f.model_dump() for f in sq.files],
                "entry_file": sq.entry_file,
                "inputs": {"ops": ["pop", "dequeue", "push:alpha", "push:10", "pop", "enqueue:beta"]},
                "mode": "docker",
            },
        ).json()
    )
    assert sq_trace.status == "ok" and sq_trace.sandbox_mode == "docker"
    assert "Final stack=['alpha'] queue=['beta']" in sq_trace.stdout

    # 4. Sorting Bottleneck Lab (bubble vs quick, reverse-sorted, sorted, duplicates) in real Docker
    sort_p = Preset.model_validate(client.get("/api/presets/sorting-bottleneck").json())
    rev_arr = [12, 11, 10, 9, 8, 7, 6, 5, 5, 4, 3, 2, 1]
    bubble_trace = ExecutionTraceResponse.model_validate(
        client.post(
            "/api/execute",
            json={
                "language": "python",
                "files": [f.model_dump() for f in sort_p.files],
                "entry_file": sort_p.entry_file,
                "inputs": {"arr": rev_arr, "algorithm": "bubble"},
                "max_steps": 1200,
                "mode": "docker",
            },
        ).json()
    )
    quick_trace = ExecutionTraceResponse.model_validate(
        client.post(
            "/api/execute",
            json={
                "language": "python",
                "files": [f.model_dump() for f in sort_p.files],
                "entry_file": sort_p.entry_file,
                "inputs": {"arr": rev_arr, "algorithm": "quick"},
                "max_steps": 1200,
                "mode": "docker",
            },
        ).json()
    )
    assert bubble_trace.status == "ok" and bubble_trace.sandbox_mode == "docker"
    assert quick_trace.status == "ok" and quick_trace.sandbox_mode == "docker"
    assert "BubbleSort: [1, 2, 3, 4, 5, 5, 6, 7, 8, 9, 10, 11, 12]" in bubble_trace.stdout
    assert "QuickSort: [1, 2, 3, 4, 5, 5, 6, 7, 8, 9, 10, 11, 12]" in quick_trace.stdout
    assert len(bubble_trace.steps) > len(quick_trace.steps)
    assert any(b.severity == "high" for b in bubble_trace.bottlenecks)

    # 5. 4-File Order App (default & custom inputs) inside real Docker container
    ord_p = Preset.model_validate(client.get("/api/presets/order-transaction-app").json())
    ord_trace = ExecutionTraceResponse.model_validate(
        client.post(
            "/api/execute",
            json={
                "language": "python",
                "files": [f.model_dump() for f in ord_p.files],
                "entry_file": ord_p.entry_file,
                "inputs": {"user_token": "tok_bob_std", "item_id": "SKU-999", "qty": 2, "coupon": ""},
                "mode": "docker",
            },
        ).json()
    )
    assert ord_trace.status == "ok" and ord_trace.sandbox_mode == "docker"
    assert "Order ORD-1002 saved total=2242.0" in ord_trace.stdout
    assert {"api.py", "auth.py", "pricing.py", "db.py"}.issubset({s.file_path for s in ord_trace.steps})

    # 6. Infinite loop timeout + cleanup verification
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
