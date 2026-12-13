"""Unit and integration tests for Punith's Phase-1 sandbox, contracts, and API routes."""

from __future__ import annotations

import json
import re
import subprocess
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
_BACKEND_ROOT = Path(__file__).resolve().parents[1]
for p in (str(_PROJECT_ROOT), str(_BACKEND_ROOT)):
    if p not in sys.path:
        sys.path.insert(0, p)

from app.main import app  # noqa: E402
from app.sandbox import docker_executor, python_tracer, runner  # noqa: E402
from contracts.sample_fixtures import (  # noqa: E402
    SAMPLE_BINARY_SEARCH_GRAPH,
    SAMPLE_BINARY_SEARCH_TRACE,
    SAMPLE_C_HEAP_TRACE,
    SAMPLE_ORDER_APP_GRAPH,
    get_sample_fixtures,
)
from contracts.schemas import (  # noqa: E402
    CodeFile,
    ExecutionTraceResponse,
    HealthResponse,
    ImpactEntry,
    Preset,
)


@pytest.fixture(autouse=True)
def _reset_docker_probe_caches():
    """Docker availability results are cached briefly; isolate every test from that cache."""
    docker_executor._clear_startup_cache()
    yield
    docker_executor._clear_startup_cache()

client = TestClient(app)


def test_health_and_cors() -> None:
    resp = client.get("/api/health", headers={"Origin": "http://localhost:5173"})
    assert resp.status_code == 200
    assert resp.headers.get("access-control-allow-origin") == "http://localhost:5173"
    health = HealthResponse.model_validate(resp.json())
    assert health.status == "ok"
    assert health.routes["execute"] is True
    assert health.routes["export"] is True
    assert "local_isolated" in health.sandbox_modes
    assert "c_vm" in health.sandbox_modes


def test_presets_catalog_and_schemas() -> None:
    resp = client.get("/api/presets")
    assert resp.status_code == 200
    raw = resp.json()
    assert len(raw) == 7
    presets = [Preset.model_validate(item) for item in raw]
    ids = [p.id for p in presets]
    assert ids == [
        "binary-search-lab",
        "stack-queue-sim",
        "c-dynamic-memory",
        "sorting-bottleneck",
        "order-transaction-app",
        "enterprise-multilang",
        "chess-engine",
    ]
    order_preset = next(p for p in presets if p.id == "order-transaction-app")
    assert [f.path for f in order_preset.files] == ["api.py", "auth.py", "pricing.py", "db.py"]
    enterprise_preset = next(p for p in presets if p.id == "enterprise-multilang")
    assert [f.path for f in enterprise_preset.files] == ["OrderService.java", "payroll.cob", "matrix.f90"]
    assert enterprise_preset.input_schema.executable is False


def test_binary_search_trace_acceptance() -> None:
    preset = Preset.model_validate(client.get("/api/presets/binary-search-lab").json())
    resp = client.post(
        "/api/execute",
        json={
            "language": "python",
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "inputs": {"arr": [2, 5, 8, 12, 16, 23], "key": 16},
            "max_steps": 400,
            "mode": "local",
        },
    )
    assert resp.status_code == 200
    trace = ExecutionTraceResponse.model_validate(resp.json())
    assert trace.status == "ok"
    assert trace.sandbox_mode == "local_isolated"
    assert len(trace.steps) >= 4
    assert "Found key=16 at index=4" in trace.stdout

    has_live_vars = False
    flags_seen = set()
    for st in trace.steps:
        for frame in st.ram.stack_frames:
            if {"low", "mid", "high"}.issubset(frame.variables.keys()):
                has_live_vars = True
        if st.cpu.flags.LT:
            flags_seen.add("LT")
        if st.cpu.flags.ZF:
            flags_seen.add("ZF")
    assert has_live_vars
    assert "LT" in flags_seen and "ZF" in flags_seen


def test_stack_and_queue_simulator() -> None:
    preset = Preset.model_validate(client.get("/api/presets/stack-queue-sim").json())
    resp = client.post(
        "/api/execute",
        json={
            "language": "python",
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "inputs": {"ops": ["push:10", "push:25", "pop", "enqueue:7"]},
            "mode": "local",
        },
    )
    assert resp.status_code == 200
    trace = ExecutionTraceResponse.model_validate(resp.json())
    assert trace.status == "ok"
    assert "Final stack=[10] queue=[7]" in trace.stdout
    assert any(st.ram.heap_blocks for st in trace.steps)


def test_c_malloc_realloc_free_acceptance() -> None:
    preset = Preset.model_validate(client.get("/api/presets/c-dynamic-memory").json())
    resp = client.post(
        "/api/execute",
        json={
            "language": "c",
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "inputs": preset.default_inputs,
        },
    )
    assert resp.status_code == 200
    trace = ExecutionTraceResponse.model_validate(resp.json())
    assert trace.status == "ok"
    assert trace.sandbox_mode == "c_vm"
    assert len(trace.steps) >= 6

    all_blocks = [blk for st in trace.steps for blk in st.ram.heap_blocks]
    assert all(int(blk.addr, 16) >= 0x1000 for blk in all_blocks)
    statuses = {blk.status for blk in all_blocks}
    assert {"allocated", "freed", "reallocated", "leaked"}.issubset(statuses)
    assert any(st.event == "free" and st.ram.fragmentation_pct > 0 for st in trace.steps)
    assert any(
        var.points_to and var.points_to.startswith("0x1")
        for st in trace.steps
        for fr in st.ram.stack_frames
        for var in fr.variables.values()
    )


def test_c_interactive_heap_ops_override() -> None:
    preset = Preset.model_validate(client.get("/api/presets/c-dynamic-memory").json())
    resp = client.post(
        "/api/execute",
        json={
            "language": "c",
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "inputs": {
                "heap_ops": [
                    {"op": "malloc", "id": "a", "bytes": 32},
                    {"op": "malloc", "id": "b", "bytes": 64},
                    {"op": "free", "id": "a"},
                    {"op": "malloc", "id": "c", "bytes": 16},
                    {"op": "free", "id": "b"},
                    {"op": "free", "id": "c"},
                ]
            },
        },
    )
    assert resp.status_code == 200
    trace = ExecutionTraceResponse.model_validate(resp.json())
    assert trace.status == "ok"
    final_step = trace.steps[-1]
    assert final_step.ram.current_bytes == 0
    assert all(b.status == "freed" for b in final_step.ram.heap_blocks)


def test_sorting_bottleneck_comparison() -> None:
    preset = Preset.model_validate(client.get("/api/presets/sorting-bottleneck").json())

    # Default preset ("both") completes within default max_steps=400 and flags high bottlenecks.
    both_resp = client.post(
        "/api/execute",
        json={
            "language": "python",
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "inputs": preset.default_inputs,
            "max_steps": 400,
            "mode": "local",
        },
    )
    both_trace = ExecutionTraceResponse.model_validate(both_resp.json())
    assert both_trace.status == "ok"
    assert any(b.severity == "high" for b in both_trace.bottlenecks)

    # On 16 reverse-sorted numbers, O(n^2) BubbleSort executes significantly more steps than QuickSort.
    arr = list(range(16, 0, -1))
    bubble_resp = client.post(
        "/api/execute",
        json={
            "language": "python",
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "inputs": {"arr": arr, "algorithm": "bubble"},
            "max_steps": 1200,
            "mode": "local",
        },
    )
    quick_resp = client.post(
        "/api/execute",
        json={
            "language": "python",
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "inputs": {"arr": arr, "algorithm": "quick"},
            "max_steps": 1200,
            "mode": "local",
        },
    )
    bubble_trace = ExecutionTraceResponse.model_validate(bubble_resp.json())
    quick_trace = ExecutionTraceResponse.model_validate(quick_resp.json())
    assert bubble_trace.status == "ok"
    assert quick_trace.status == "ok"
    assert len(bubble_trace.steps) > len(quick_trace.steps)
    assert any(b.severity == "high" for b in bubble_trace.bottlenecks)


def test_multifile_order_app_execution() -> None:
    preset = Preset.model_validate(client.get("/api/presets/order-transaction-app").json())
    resp = client.post(
        "/api/execute",
        json={
            "language": "python",
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "inputs": preset.default_inputs,
            "mode": "local",
        },
    )
    assert resp.status_code == 200
    trace = ExecutionTraceResponse.model_validate(resp.json())
    assert trace.status == "ok"
    assert "Order ORD-1003 saved" in trace.stdout
    seen_files = {st.file_path for st in trace.steps}
    assert {"api.py", "auth.py", "pricing.py", "db.py"}.issubset(seen_files)


def test_infinite_loop_safety_python_and_c() -> None:
    # Untrusted custom infinite loop cannot execute in local mode via API. Past max_steps the Python
    # harness stops recording but its wall-clock watchdog still stops the loop; the C VM enforces max_steps.
    t_start = time.perf_counter()
    py_trace = python_tracer.execute_python_isolated(
        files=[CodeFile(path="loop.py", content="while True:\n    pass\n")],
        entry_file="loop.py",
        inputs={},
        max_steps=30,
        node_spans=[],
        timeout_sec=2.0,
    )
    assert py_trace.status == "timeout"
    assert len(py_trace.steps) == 30
    assert "exceeding" in py_trace.stderr
    assert time.perf_counter() - t_start < 4.0

    c_resp = client.post(
        "/api/execute",
        json={
            "language": "c",
            "files": [{"path": "loop.c", "content": "int main() { while (1) { } return 0; }\n"}],
            "entry_file": "loop.c",
            "inputs": {},
            "max_steps": 25,
        },
    )
    assert c_resp.status_code == 200
    c_trace = ExecutionTraceResponse.model_validate(c_resp.json())
    assert c_trace.status == "timeout"
    assert len(c_trace.steps) == 25


def test_python_sandbox_blocks_dangerous_imports() -> None:
    evil_file = CodeFile(path="evil.py", content="import os\nprint(os.listdir('.'))\n")
    validation_err = python_tracer.validate_python_files([evil_file])
    assert validation_err is not None and "Blocked import" in validation_err

    docker_resp = client.post(
        "/api/execute",
        json={
            "language": "python",
            "files": [evil_file.model_dump()],
            "entry_file": "evil.py",
            "inputs": {},
            "mode": "docker",
        },
    )
    assert docker_resp.status_code == 200
    docker_trace = ExecutionTraceResponse.model_validate(docker_resp.json())
    assert docker_trace.status == "error"
    assert docker_trace.sandbox_mode == "docker"
    assert "Blocked import" in docker_trace.stderr


def test_websocket_execute_stream() -> None:
    preset = Preset.model_validate(client.get("/api/presets/binary-search-lab").json())
    frames = []
    with client.websocket_connect("/api/ws/execute") as ws:
        ws.send_json(
            {
                "language": "python",
                "files": [f.model_dump() for f in preset.files],
                "entry_file": preset.entry_file,
                "inputs": {"arr": [2, 5, 8, 12, 16, 23], "key": 16},
                "max_steps": 200,
                "mode": "local",
            }
        )
        while True:
            msg = ws.receive_json()
            frames.append(msg)
            if msg["type"] in ("complete", "error"):
                break

    assert frames[0]["type"] == "started"
    step_msgs = [f for f in frames if f["type"] == "trace_step"]
    assert len(step_msgs) >= 4
    assert frames[-1]["type"] == "complete"
    completed = ExecutionTraceResponse.model_validate(frames[-1]["trace"])
    assert completed.status == "ok"
    assert len(completed.steps) == len(step_msgs)


def test_export_html_and_json_acceptance() -> None:
    preset = Preset.model_validate(client.get("/api/presets/binary-search-lab").json())
    html_resp = client.post(
        "/api/export",
        json={
            "format": "html",
            "title": "Binary Search Audit",
            "graph": SAMPLE_BINARY_SEARCH_GRAPH.model_dump(),
            "trace": SAMPLE_BINARY_SEARCH_TRACE.model_dump(),
            "files": [f.model_dump() for f in preset.files],
        },
    )
    assert html_resp.status_code == 200
    assert "text/html" in html_resp.headers["content-type"]
    assert "attachment;" in html_resp.headers["content-disposition"]
    body = html_resp.text
    assert body.lstrip().startswith("<!DOCTYPE html>")
    assert "<svg" in body
    assert "code-drawer" in body
    assert "Found key=16 at index=4" in body

    json_resp = client.post(
        "/api/export",
        json={
            "format": "json",
            "title": "Binary Search Audit",
            "graph": SAMPLE_BINARY_SEARCH_GRAPH.model_dump(),
            "trace": SAMPLE_BINARY_SEARCH_TRACE.model_dump(),
            "files": [f.model_dump() for f in preset.files],
        },
    )
    assert json_resp.status_code == 200
    parsed = json.loads(json_resp.text)
    assert parsed["graph"]["root_node_id"] == SAMPLE_BINARY_SEARCH_GRAPH.root_node_id
    assert len(parsed["trace"]["steps"]) == len(SAMPLE_BINARY_SEARCH_TRACE.steps)


def test_sample_fixtures_integrity() -> None:
    fixtures = get_sample_fixtures()
    assert set(fixtures.keys()) == {
        "binary_search_graph",
        "binary_search_trace",
        "c_heap_graph",
        "c_heap_trace",
        "order_app_graph",
        "order_app_trace",
        "ai_chat_response",
    }
    assert "api.py" in SAMPLE_ORDER_APP_GRAPH.impact_map["db.save_order"].upstream
    assert any(
        b.status == "reallocated"
        for st in SAMPLE_C_HEAP_TRACE.steps
        for b in st.ram.heap_blocks
    )


def test_stable_node_ids_and_line_bounds() -> None:
    preset = Preset.model_validate(client.get("/api/presets/binary-search-lab").json())
    sample_node_ids = {n.id for n in SAMPLE_BINARY_SEARCH_GRAPH.nodes}

    # Execution without graph_nodes uses canonical AST IDs matching SAMPLE_BINARY_SEARCH_GRAPH.
    resp_default = client.post(
        "/api/execute",
        json={
            "language": "python",
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "inputs": {"arr": [2, 5, 8, 12, 16, 23], "key": 16},
            "mode": "local",
        },
    )
    t_default = ExecutionTraceResponse.model_validate(resp_default.json())
    assert all(st.line >= 1 and st.cpu.pc_line >= 1 for st in t_default.steps)
    assert any(st.node_id in sample_node_ids for st in t_default.steps)

    # Execution with explicit graph_nodes guarantees 100% node_id alignment.
    resp_locked = client.post(
        "/api/execute",
        json={
            "language": "python",
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "inputs": {"arr": [2, 5, 8, 12, 16, 23], "key": 16},
            "mode": "local",
            "graph_nodes": [n.model_dump() for n in SAMPLE_BINARY_SEARCH_GRAPH.nodes],
        },
    )
    t_locked = ExecutionTraceResponse.model_validate(resp_locked.json())
    assert all(st.node_id in sample_node_ids for st in t_locked.steps)


def test_websocket_invalid_payload_returns_error() -> None:
    with client.websocket_connect("/api/ws/execute") as ws:
        ws.send_text("{not-valid-json")
        msg = ws.receive_json()
        assert msg["type"] == "error"
        assert msg["code"] == "invalid_json"


def test_analyze_multifile_and_all_languages() -> None:
    # 1. Multi-file Python Order App (cross-file imports, calls, DB sink, impact_map)
    order_preset = Preset.model_validate(client.get("/api/presets/order-transaction-app").json())
    ord_resp = client.post(
        "/api/analyze",
        json={
            "files": [f.model_dump() for f in order_preset.files],
            "entry_file": order_preset.entry_file,
            "language": "auto",
            "abstraction_level": 2,
        },
    )
    assert ord_resp.status_code == 200
    ord_graph = ord_resp.json()
    assert ord_graph["root_node_id"] == "api.py"
    edge_kinds = {e["kind"] for e in ord_graph["edges"]}
    assert {"imports", "calls", "uses_db"}.issubset(edge_kinds)
    assert "api.py" in ord_graph["impact_map"]["db.save_order"]["upstream"]

    # 2. Impact endpoint for db.save_order
    imp_resp = client.post(
        "/api/analyze/impact",
        json={
            "node_id": "db.save_order",
            "files": [f.model_dump() for f in order_preset.files],
            "entry_file": order_preset.entry_file,
        },
    )
    assert imp_resp.status_code == 200
    assert "api.py" in imp_resp.json()["upstream"]

    # 3. Enterprise Multi-Lang (Java, COBOL, FORTRAN) + C Heap + Abstraction levels 1/2/3
    ent_preset = Preset.model_validate(client.get("/api/presets/enterprise-multilang").json())
    ent_resp = client.post(
        "/api/analyze",
        json={
            "files": [f.model_dump() for f in ent_preset.files],
            "entry_file": ent_preset.entry_file,
            "language": "auto",
            "abstraction_level": 3,
        },
    )
    assert ent_resp.status_code == 200
    ent_graph = ent_resp.json()
    parsed_files = {n["file_path"] for n in ent_graph["nodes"]}
    assert {"OrderService.java", "payroll.cob", "matrix.f90"}.issubset(parsed_files)
    assert len(ent_graph["nodes"]) >= 9
    for lvl in (1, 2, 3):
        lvl_graph = client.post(
            "/api/analyze",
            json={
                "files": [f.model_dump() for f in ent_preset.files],
                "entry_file": ent_preset.entry_file,
                "language": "auto",
                "abstraction_level": lvl,
            },
        ).json()
        assert len({n["id"] for n in lvl_graph["nodes"]}) == len(lvl_graph["nodes"])
        assert len({e["id"] for e in lvl_graph["edges"]}) == len(lvl_graph["edges"])

    c_preset = Preset.model_validate(client.get("/api/presets/c-dynamic-memory").json())
    c_l1 = client.post(
        "/api/analyze",
        json={
            "files": [f.model_dump() for f in c_preset.files],
            "entry_file": c_preset.entry_file,
            "abstraction_level": 1,
        },
    ).json()
    c_l2 = client.post(
        "/api/analyze",
        json={
            "files": [f.model_dump() for f in c_preset.files],
            "entry_file": c_preset.entry_file,
            "abstraction_level": 2,
        },
    ).json()
    assert len(c_l2["nodes"]) > len(c_l1["nodes"])


def test_docker_mode_never_falls_back_when_unavailable(monkeypatch: pytest.MonkeyPatch) -> None:
    preset = Preset.model_validate(client.get("/api/presets/binary-search-lab").json())

    def forbid_host_execution(*args, **kwargs):  # type: ignore[no-untyped-def]
        raise AssertionError("Host execution must never be invoked when Docker mode fails")

    monkeypatch.setattr(docker_executor, "check_docker_availability", lambda *a, **kw: (False, "Docker daemon stopped"))
    monkeypatch.setattr(runner, "is_docker_available", lambda *a, **kw: False)
    monkeypatch.setattr(runner, "execute_python_isolated", forbid_host_execution)

    resp = client.post(
        "/api/execute",
        json={
            "language": "python",
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "inputs": {"arr": [2, 5, 8, 12, 16, 23], "key": 16},
            "mode": "docker",
        },
    )
    assert resp.status_code == 200
    trace = ExecutionTraceResponse.model_validate(resp.json())
    assert trace.status == "error"
    assert trace.sandbox_mode == "docker"
    assert "[DOCKER_UNAVAILABLE]" in trace.stderr
    assert trace.steps == []

    ws_frames = []
    with client.websocket_connect("/api/ws/execute") as ws:
        ws.send_json(
            {
                "language": "python",
                "files": [f.model_dump() for f in preset.files],
                "entry_file": preset.entry_file,
                "inputs": {"arr": [2, 5, 8, 12, 16, 23], "key": 16},
                "mode": "docker",
            }
        )
        while True:
            msg = ws.receive_json()
            ws_frames.append(msg)
            if msg["type"] in ("complete", "error"):
                break
    assert ws_frames[0]["type"] == "started"
    assert ws_frames[0]["sandbox_mode"] == "docker"
    assert ws_frames[-1]["type"] == "complete"
    ws_trace = ExecutionTraceResponse.model_validate(ws_frames[-1]["trace"])
    assert ws_trace.status == "error"
    assert ws_trace.sandbox_mode == "docker"
    assert "[DOCKER_UNAVAILABLE]" in ws_trace.stderr


def test_docker_startup_and_container_failures_never_trigger_host(monkeypatch: pytest.MonkeyPatch) -> None:
    preset = Preset.model_validate(client.get("/api/presets/binary-search-lab").json())

    def forbid_host_execution(*args, **kwargs):  # type: ignore[no-untyped-def]
        raise AssertionError("Host execution must never run on Docker startup/container failure")

    monkeypatch.setattr(docker_executor, "check_docker_availability", lambda *a, **kw: (True, ""))
    monkeypatch.setattr(runner, "is_docker_available", lambda *a, **kw: True)
    monkeypatch.setattr(runner, "execute_python_isolated", forbid_host_execution)

    # 1. Container startup raises OSError
    def raise_startup(*args, **kwargs):  # type: ignore[no-untyped-def]
        raise OSError("Cannot connect to Docker daemon socket")

    monkeypatch.setattr(docker_executor.subprocess, "run", raise_startup)
    resp_err = client.post(
        "/api/execute",
        json={
            "language": "python",
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "inputs": preset.default_inputs,
            "mode": "docker",
        },
    )
    t_err = ExecutionTraceResponse.model_validate(resp_err.json())
    assert t_err.status == "error"
    assert t_err.sandbox_mode == "docker"
    assert "[DOCKER_STARTUP_FAILED]" in t_err.stderr

    # 2. Container exits with code 125 (daemon error)
    def exit_125(cmd, **kwargs):  # type: ignore[no-untyped-def]
        return subprocess.CompletedProcess(cmd, 125, stdout="", stderr="docker: Error response from daemon")

    monkeypatch.setattr(docker_executor.subprocess, "run", exit_125)
    t_125 = ExecutionTraceResponse.model_validate(
        client.post(
            "/api/execute",
            json={
                "language": "python",
                "files": [f.model_dump() for f in preset.files],
                "entry_file": preset.entry_file,
                "inputs": preset.default_inputs,
                "mode": "docker",
            },
        ).json()
    )
    assert t_125.status == "error"
    assert t_125.sandbox_mode == "docker"
    assert "[DOCKER_CONTAINER_ERROR]" in t_125.stderr

    # 3. Container returns malformed JSON
    def bad_json(cmd, **kwargs):  # type: ignore[no-untyped-def]
        return subprocess.CompletedProcess(cmd, 0, stdout="{not-json", stderr="")

    monkeypatch.setattr(docker_executor.subprocess, "run", bad_json)
    t_json = ExecutionTraceResponse.model_validate(
        client.post(
            "/api/execute",
            json={
                "language": "python",
                "files": [f.model_dump() for f in preset.files],
                "entry_file": preset.entry_file,
                "inputs": preset.default_inputs,
                "mode": "docker",
            },
        ).json()
    )
    assert t_json.status == "error"
    assert t_json.sandbox_mode == "docker"
    assert "[DOCKER_INVALID_OUTPUT]" in t_json.stderr


def test_docker_timeout_cleans_container_and_enforces_security_limits(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    preset = Preset.model_validate(client.get("/api/presets/binary-search-lab").json())
    observed_cmds: list[list[str]] = []

    def forbid_host_execution(*args, **kwargs):  # type: ignore[no-untyped-def]
        raise AssertionError("Host execution must never run on Docker timeout")

    monkeypatch.setattr(docker_executor, "check_docker_availability", lambda *a, **kw: (True, ""))
    monkeypatch.setattr(runner, "is_docker_available", lambda *a, **kw: True)
    monkeypatch.setattr(runner, "execute_python_isolated", forbid_host_execution)

    def timeout_then_rm(cmd, **kwargs):  # type: ignore[no-untyped-def]
        observed_cmds.append(list(cmd))
        if cmd[:2] == ["docker", "run"]:
            raise subprocess.TimeoutExpired(cmd=cmd, timeout=5.0)
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    monkeypatch.setattr(docker_executor.subprocess, "run", timeout_then_rm)
    t_out = ExecutionTraceResponse.model_validate(
        client.post(
            "/api/execute",
            json={
                "language": "python",
                "files": [f.model_dump() for f in preset.files],
                "entry_file": preset.entry_file,
                "inputs": preset.default_inputs,
                "mode": "docker",
            },
        ).json()
    )
    assert t_out.status == "timeout"
    assert t_out.sandbox_mode == "docker"
    assert "[DOCKER_TIMEOUT]" in t_out.stderr

    run_cmd = observed_cmds[0]
    assert "--network=none" in run_cmd
    assert "--cap-drop=ALL" in run_cmd
    assert "--security-opt=no-new-privileges:true" in run_cmd
    assert "--memory=128m" in run_cmd
    assert "--memory-swap=128m" in run_cmd
    assert "--cpus=0.5" in run_cmd
    assert "--pids-limit=64" in run_cmd
    assert "--read-only" in run_cmd
    assert "/tmp:rw,noexec,nosuid,nodev,size=16m" in run_cmd
    assert "nofile=64:64" in run_cmd
    assert "fsize=1048576:1048576" in run_cmd
    assert observed_cmds[1][:3] == ["docker", "rm", "-f"]

    # Output byte limit enforcement
    def huge_output(cmd, **kwargs):  # type: ignore[no-untyped-def]
        return subprocess.CompletedProcess(
            cmd,
            0,
            stdout="x" * (docker_executor.MAX_DOCKER_OUTPUT_BYTES + 10),
            stderr="",
        )

    monkeypatch.setattr(docker_executor.subprocess, "run", huge_output)
    t_huge = ExecutionTraceResponse.model_validate(
        client.post(
            "/api/execute",
            json={
                "language": "python",
                "files": [f.model_dump() for f in preset.files],
                "entry_file": preset.entry_file,
                "inputs": preset.default_inputs,
                "mode": "docker",
            },
        ).json()
    )
    assert t_huge.status == "error"
    assert t_huge.sandbox_mode == "docker"
    assert "[DOCKER_OUTPUT_LIMIT]" in t_huge.stderr


def test_untrusted_and_edited_source_never_executes_in_local_mode(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    preset = Preset.model_validate(client.get("/api/presets/binary-search-lab").json())
    edited_file = {
        "path": preset.entry_file,
        "content": preset.files[0].content + "\n# user edit\n",
        "language": "python",
    }
    custom_file = {"path": "custom.py", "content": "x = 1 + 2\nprint(x)\n", "language": "python"}

    def forbid_host_execution(*args, **kwargs):  # type: ignore[no-untyped-def]
        raise AssertionError("Untrusted or edited source must never execute in local mode")

    monkeypatch.setattr(docker_executor, "check_docker_availability", lambda *a, **kw: (False, "No Docker daemon"))
    monkeypatch.setattr(runner, "is_docker_available", lambda *a, **kw: False)
    monkeypatch.setattr(runner, "execute_python_isolated", forbid_host_execution)

    for source_files, entry in (([edited_file], preset.entry_file), ([custom_file], "custom.py")):
        for requested_mode in ("local", "auto"):
            resp = client.post(
                "/api/execute",
                json={
                    "language": "python",
                    "files": source_files,
                    "entry_file": entry,
                    "inputs": {},
                    "mode": requested_mode,
                },
            )
            assert resp.status_code == 200
            trace = ExecutionTraceResponse.model_validate(resp.json())
            assert trace.status == "error"
            if requested_mode == "local":
                assert "[LOCAL_EXECUTION_DENIED]" in trace.stderr
            else:
                assert trace.sandbox_mode == "docker"
                assert "[DOCKER_UNAVAILABLE]" in trace.stderr


def test_docker_binary_search_rest_and_websocket_with_container_runner(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify full Binary Search REST + WebSocket execution under sandbox_mode='docker'."""
    preset = Preset.model_validate(client.get("/api/presets/binary-search-lab").json())

    monkeypatch.setattr(docker_executor, "check_docker_availability", lambda *a, **kw: (True, ""))
    monkeypatch.setattr(runner, "is_docker_available", lambda *a, **kw: True)

    real_run = subprocess.run

    def simulated_container_run(cmd, **kwargs):  # type: ignore[no-untyped-def]
        # Execute the exact workspace harness mounted by docker_executor in python -I,
        # returning container-emitted JSON under sandbox_mode='docker'.
        assert cmd[:4] == ["docker", "run", "--rm", "-i"]
        mount_arg = cmd[cmd.index("-v") + 1]
        host_dir = mount_arg.split(":/workspace:ro")[0]
        harness = str(Path(host_dir) / "_vector_harness.py")
        return real_run(
            [sys.executable, "-I", harness],
            input=kwargs.get("input"),
            text=True,
            capture_output=True,
            timeout=kwargs.get("timeout", 5.0),
            cwd=host_dir,
        )

    monkeypatch.setattr(docker_executor.subprocess, "run", simulated_container_run)

    req_body = {
        "language": "python",
        "files": [f.model_dump() for f in preset.files],
        "entry_file": preset.entry_file,
        "inputs": {"arr": [2, 5, 8, 12, 16, 23], "key": 16},
        "max_steps": 400,
        "mode": "docker",
    }
    rest_resp = client.post("/api/execute", json=req_body)
    assert rest_resp.status_code == 200
    rest_trace = ExecutionTraceResponse.model_validate(rest_resp.json())
    assert rest_trace.status == "ok"
    assert rest_trace.sandbox_mode == "docker"
    assert "Found key=16 at index=4" in rest_trace.stdout

    ws_frames = []
    with client.websocket_connect("/api/ws/execute") as ws:
        ws.send_json(req_body)
        while True:
            msg = ws.receive_json()
            ws_frames.append(msg)
            if msg["type"] in ("complete", "error"):
                break
    assert ws_frames[0]["type"] == "started"
    assert ws_frames[0]["sandbox_mode"] == "docker"
    assert ws_frames[-1]["type"] == "complete"
    ws_trace = ExecutionTraceResponse.model_validate(ws_frames[-1]["trace"])
    assert ws_trace.status == "ok"
    assert ws_trace.sandbox_mode == "docker"
    assert "Found key=16 at index=4" in ws_trace.stdout
    assert len(ws_trace.steps) == len([f for f in ws_frames if f["type"] == "trace_step"])


def test_python_tracer_bounds_huge_stdout() -> None:
    trace = python_tracer.execute_python_isolated(
        files=[CodeFile(path="spam.py", content="for i in range(50):\n    print('A' * 2000)\n")],
        entry_file="spam.py",
        inputs={},
        max_steps=400,
        node_spans=[],
    )
    assert trace.status == "ok"
    assert "[output truncated at 32768 chars]" in trace.stdout
    assert len(trace.stdout) <= 33000


def test_export_hardens_unsafe_svg_and_inline_impact_ids_and_preserves_branding() -> None:
    preset = Preset.model_validate(client.get("/api/presets/binary-search-lab").json())
    crafted_graph = SAMPLE_BINARY_SEARCH_GRAPH.model_copy(deep=True)
    evil_id = "n');alert('xss');//"
    crafted_node = crafted_graph.nodes[0].model_copy(update={"id": evil_id, "label": "<b>evil</b>"})
    crafted_graph.nodes.append(crafted_node)
    crafted_graph.impact_map[crafted_graph.root_node_id] = ImpactEntry(
        upstream=[evil_id],
        downstream=['<img src=x onerror="alert(9)">'],
    )

    malicious_svg = (
        '<svg onload="alert(1)" onmouseover="alert(9)"><script>alert(2)</script>'
        '<foreignObject><iframe src="javascript:alert(3)"></iframe></foreignObject></svg>'
    )
    html_resp = client.post(
        "/api/export",
        json={
            "format": "html",
            "title": "Binary Search Security Audit",
            "svg_markup": malicious_svg,
            "graph": crafted_graph.model_dump(),
            "trace": SAMPLE_BINARY_SEARCH_TRACE.model_dump(),
            "files": [f.model_dump() for f in preset.files],
        },
    )
    assert html_resp.status_code == 200
    body = html_resp.text

    # Caller-supplied unsafe SVG is never embedded; server-generated SVG graph renders instead.
    assert 'id="vector-graph-svg"' in body
    assert 'onload="alert(1)"' not in body
    assert 'onmouseover="alert(9)"' not in body
    assert "alert(2)" not in body
    assert "<foreignObject" not in body
    assert "javascript:alert(3)" not in body

    # Inline event handler attributes never appear anywhere in exported HTML or template markup,
    # and JSON payload string literals escape angle brackets cleanly.
    body_without_payload = re.sub(r"const REPORT = .*;\r?\n", "", body, count=1)
    assert re.search(r"\bon[a-z]+\s*=", body_without_payload, re.IGNORECASE) is None
    assert "<img src=x" not in body
    assert "\\u003cimg src=x" in body
    assert "renderImpactList" in body

    # Final product branding is Vector while preserving Team AURA attribution.
    assert "Vector — Binary Search Security Audit" in body
    assert "Team AURA" in body

    json_resp = client.post(
        "/api/export",
        json={
            "format": "json",
            "title": "Binary Search Security Audit",
            "graph": crafted_graph.model_dump(),
            "files": [f.model_dump() for f in preset.files],
        },
    )
    assert json_resp.status_code == 200
    bundle = json.loads(json_resp.text)
    assert bundle["product"] == "Vector"
    assert bundle["attribution"] == "Team AURA"


def test_request_validation_rejects_traversal_and_oversized_inputs() -> None:
    for bad_path in ("../escape.py", "sub/../../escape.py", "/etc/passwd", "C:\\temp\\evil.py", "a\x00b.py", ".", ""):
        resp = client.post(
            "/api/analyze",
            json={"files": [{"path": bad_path, "content": "x = 1\n"}], "language": "python"},
        )
        assert resp.status_code == 422, f"Expected 422 for path {bad_path!r}"

    # Too many files (>32)
    many_files = [{"path": f"f{i}.py", "content": "x = 1\n"} for i in range(33)]
    assert client.post("/api/analyze", json={"files": many_files, "language": "python"}).status_code == 422

    # Oversized file content (>200_000 chars)
    assert (
        client.post(
            "/api/analyze",
            json={"files": [{"path": "big.py", "content": "x" * 200_001}], "language": "python"},
        ).status_code
        == 422
    )

    # Oversized execution inputs (>256 KiB)
    assert (
        client.post(
            "/api/execute",
            json={
                "language": "c",
                "files": [{"path": "main.c", "content": "int main() { return 0; }\n"}],
                "entry_file": "main.c",
                "inputs": {"blob": "A" * (270 * 1024)},
            },
        ).status_code
        == 422
    )


def test_docker_availability_requires_daemon_image_and_startup_probe(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    docker_executor._clear_startup_cache()

    # 1. Missing CLI
    monkeypatch.setattr(docker_executor.shutil, "which", lambda _name: None)
    ok, reason = docker_executor.check_docker_availability(verify_startup=True)
    assert not ok and "Docker CLI" in reason

    # 2. Daemon down
    monkeypatch.setattr(docker_executor.shutil, "which", lambda _name: "/usr/bin/docker")
    monkeypatch.setattr(
        docker_executor.subprocess,
        "run",
        lambda cmd, **kw: subprocess.CompletedProcess(cmd, 1, stdout="", stderr="Cannot connect to daemon"),
    )
    ok, reason = docker_executor.check_docker_availability(verify_startup=True)
    assert not ok and "daemon" in reason.lower()

    # 3. Daemon up, image missing
    def run_no_image(cmd, **kw):  # type: ignore[no-untyped-def]
        if cmd[:2] == ["docker", "info"]:
            return subprocess.CompletedProcess(cmd, 0, stdout="27.0.0\n", stderr="")
        return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="No such image")

    monkeypatch.setattr(docker_executor.subprocess, "run", run_no_image)
    ok, reason = docker_executor.check_docker_availability(verify_startup=True)
    assert not ok and "image" in reason.lower()

    # 4. Daemon + image present, startup probe fails
    def run_bad_probe(cmd, **kw):  # type: ignore[no-untyped-def]
        if cmd[:2] == ["docker", "info"]:
            return subprocess.CompletedProcess(cmd, 0, stdout="27.0.0\n", stderr="")
        if cmd[:3] == ["docker", "image", "inspect"]:
            return subprocess.CompletedProcess(cmd, 0, stdout="[{}]", stderr="")
        return subprocess.CompletedProcess(cmd, 125, stdout="", stderr="cgroups error")

    monkeypatch.setattr(docker_executor.subprocess, "run", run_bad_probe)
    ok, reason = docker_executor.check_docker_availability(verify_startup=True)
    assert not ok and "startup check failed" in reason.lower()

    # 5. All checks pass (startup probe succeeds)
    calls: list[list[str]] = []

    def run_all_ok(cmd, **kw):  # type: ignore[no-untyped-def]
        calls.append(list(cmd))
        if cmd[:2] == ["docker", "info"]:
            return subprocess.CompletedProcess(cmd, 0, stdout="27.0.0\n", stderr="")
        if cmd[:3] == ["docker", "image", "inspect"]:
            return subprocess.CompletedProcess(cmd, 0, stdout="[{}]", stderr="")
        assert "--network=none" in cmd
        assert "--read-only" in cmd
        assert "--user" in cmd and "1001:1001" in cmd
        return subprocess.CompletedProcess(cmd, 0, stdout="vector-ready", stderr="")

    monkeypatch.setattr(docker_executor.subprocess, "run", run_all_ok)
    ok, reason = docker_executor.check_docker_availability(verify_startup=True)
    assert ok and reason == ""
    assert any(c[:2] == ["docker", "run"] for c in calls)
    docker_executor._clear_startup_cache()


def test_docker_bounded_streaming_kills_excess_output_immediately() -> None:
    aborted = []
    outcome, out, err, _rc = docker_executor._run_bounded_process(
        [sys.executable, "-I", "-c", "import sys\nwhile True:\n sys.stdout.write('A'*16384)\n sys.stdout.flush()"],
        "",
        timeout_sec=5.0,
        max_output_bytes=32 * 1024,
        on_abort=lambda: aborted.append(True),
    )
    assert outcome == "output_limit"
    assert aborted == [True]
    assert out == "" and err == ""


def test_python_tracer_harness_rejects_invalid_json_and_path_traversal() -> None:
    proc_json = subprocess.run(
        [sys.executable, "-I", "-c", python_tracer.HARNESS_SCRIPT],
        input="{not-json",
        text=True,
        capture_output=True,
        timeout=5.0,
    )
    assert proc_json.returncode == 0
    parsed = json.loads(proc_json.stdout)
    assert parsed["status"] == "error"
    assert "SANDBOX_INVALID_INPUT" in parsed["stderr"]

    proc_path = subprocess.run(
        [sys.executable, "-I", "-c", python_tracer.HARNESS_SCRIPT],
        input=json.dumps(
            {
                "files": [{"path": "../outside.py", "content": "print(1)"}],
                "entry_file": "../outside.py",
                "inputs": {},
            }
        ),
        text=True,
        capture_output=True,
        timeout=5.0,
    )
    assert proc_path.returncode == 0
    parsed_path = json.loads(proc_path.stdout)
    assert parsed_path["status"] == "error"
    assert "Unsafe file path" in parsed_path["stderr"]


def test_ws_delay_validation_and_execution_concurrency_limits(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.routes import execute as execute_route

    # Invalid stream_delay_ms rejected cleanly
    with client.websocket_connect("/api/ws/execute") as ws:
        ws.send_json({"stream_delay_ms": "not-a-number"})
        msg = ws.receive_json()
        assert msg["type"] == "error"
        assert msg["code"] == "validation_error"

    # Concurrency saturation returns 429 on REST and concurrency_limit on WS
    monkeypatch.setattr(execute_route, "_acquire_exec_slot", lambda: False)
    resp = client.post(
        "/api/execute",
        json={
            "language": "c",
            "files": [{"path": "main.c", "content": "int main() { return 0; }\n"}],
            "entry_file": "main.c",
            "inputs": {},
        },
    )
    assert resp.status_code == 429

    with client.websocket_connect("/api/ws/execute") as ws:
        ws.send_json(
            {
                "language": "c",
                "files": [{"path": "main.c", "content": "int main() { return 0; }\n"}],
                "entry_file": "main.c",
                "inputs": {},
            }
        )
        msg = ws.receive_json()
        assert msg["type"] == "error"
        assert msg["code"] == "concurrency_limit"


def test_c_vm_detects_double_free_oom_and_allows_null_free() -> None:
    # 1. Double free in C source must return error
    double_free = client.post(
        "/api/execute",
        json={
            "language": "c",
            "files": [
                {
                    "path": "df.c",
                    "content": "#include <stdlib.h>\nint main() { int *p = (int*)malloc(32); free(p); free(p); return 0; }\n",
                }
            ],
            "entry_file": "df.c",
            "inputs": {},
        },
    )
    df_trace = ExecutionTraceResponse.model_validate(double_free.json())
    assert df_trace.status == "error"
    assert "Double free" in df_trace.stderr

    # 2. Double free in interactive heap_ops must return error
    preset = Preset.model_validate(client.get("/api/presets/c-dynamic-memory").json())
    df_ops = client.post(
        "/api/execute",
        json={
            "language": "c",
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "inputs": {"heap_ops": [{"op": "malloc", "id": "p1", "bytes": 32}, {"op": "free", "id": "p1"}, {"op": "free", "id": "p1"}]},
        },
    )
    assert df_ops.json()["status"] == "error"
    assert "Double free" in df_ops.json()["stderr"]

    # 3. Oversized malloc triggers OOM error
    oom = client.post(
        "/api/execute",
        json={
            "language": "c",
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "inputs": {"heap_ops": [{"op": "malloc", "id": "big", "bytes": 8192}]},
        },
    )
    assert oom.json()["status"] == "error"
    assert "OOM" in oom.json()["stderr"]

    # 4. free(NULL) remains valid C no-op
    null_free = client.post(
        "/api/execute",
        json={
            "language": "c",
            "files": [{"path": "nf.c", "content": "#include <stdlib.h>\nint main() { int *p = NULL; free(p); return 0; }\n"}],
            "entry_file": "nf.c",
            "inputs": {},
        },
    )
    assert null_free.json()["status"] == "ok"


def test_binary_search_stack_sorting_and_order_edge_cases() -> None:
    # Binary search miss, empty array, negative numbers, duplicates
    bs = Preset.model_validate(client.get("/api/presets/binary-search-lab").json())
    for inputs, expected_sub in (
        ({"arr": [2, 5, 8, 12, 16, 23], "key": 99}, "index=-1"),
        ({"arr": [], "key": 5}, "index=-1"),
        ({"arr": [-10, -5, 0, 7], "key": -5}, "index=1"),
        ({"arr": [2, 5, 5, 5, 16], "key": 5}, "Found key=5 at index="),
    ):
        res = client.post(
            "/api/execute",
            json={"language": "python", "files": [f.model_dump() for f in bs.files], "entry_file": bs.entry_file, "inputs": inputs, "mode": "local"},
        ).json()
        assert res["status"] == "ok"
        assert expected_sub in res["stdout"]

    # Stack & Queue underflow + strings
    sq = Preset.model_validate(client.get("/api/presets/stack-queue-sim").json())
    sq_res = client.post(
        "/api/execute",
        json={
            "language": "python",
            "files": [f.model_dump() for f in sq.files],
            "entry_file": sq.entry_file,
            "inputs": {"ops": ["pop", "dequeue", "push:alpha", "enqueue:beta"]},
            "mode": "local",
        },
    ).json()
    assert sq_res["status"] == "ok"
    assert "Final stack=['alpha'] queue=['beta']" in sq_res["stdout"]

    # Order app custom customer / SKU / qty / coupon
    ord_p = Preset.model_validate(client.get("/api/presets/order-transaction-app").json())
    ord_res = client.post(
        "/api/execute",
        json={
            "language": "python",
            "files": [f.model_dump() for f in ord_p.files],
            "entry_file": ord_p.entry_file,
            "inputs": {"user_token": "tok_bob_std", "item_id": "SKU-999", "qty": 2, "coupon": ""},
            "mode": "local",
        },
    ).json()
    assert ord_res["status"] == "ok"
    assert "Order ORD-1002 saved total=2242.0" in ord_res["stdout"]


def test_export_html_prototype_keys_and_regression_strings() -> None:
    crafted_graph = SAMPLE_BINARY_SEARCH_GRAPH.model_copy(deep=True)
    crafted_graph.nodes[0] = crafted_graph.nodes[0].model_copy(
        update={
            "id": "constructor",
            "file_path": "toString",
            "label": 'quoted "id" & <script>alert(1)</script>',
        }
    )
    crafted_graph.root_node_id = "constructor"
    crafted_graph.impact_map["constructor"] = ImpactEntry(upstream=[], downstream=[])
    html_resp = client.post(
        "/api/export",
        json={
            "format": "html",
            "title": 'Audit <img src=x onerror="alert(1)"> & "Quote"',
            "graph": crafted_graph.model_dump(),
            "files": [{"path": "toString", "content": "</script><b onclick='evil()'>hi</b>", "language": "python"}],
        },
    )
    assert html_resp.status_code == 200
    body = html_resp.text
    assert "new Map(" in body
    assert "Object.hasOwn(" in body
    assert "\\u003c/script\\u003e" in body
    assert "<img src=x" not in body


def test_combined_output_limit_and_pure_tracer_comparison_eval(monkeypatch: pytest.MonkeyPatch) -> None:
    # Combined stdout + stderr across both streams cannot exceed max_output_bytes.
    aborted = []
    outcome, out_s, err_s, _rc = docker_executor._run_bounded_process(
        [
            sys.executable,
            "-I",
            "-c",
            (
                "import sys\n"
                "for _ in range(10):\n"
                "    sys.stdout.write('A'*4096); sys.stdout.flush()\n"
                "    sys.stderr.write('B'*4096); sys.stderr.flush()\n"
            ),
        ],
        "",
        timeout_sec=5.0,
        max_output_bytes=24 * 1024,
        on_abort=lambda: aborted.append(True),
    )
    assert outcome == "output_limit"
    assert aborted == [True]
    assert out_s == "" and err_s == ""

    # Side-effecting call inside `if pop_once() == 1:` must run exactly once during sys.settrace.
    trace = python_tracer.execute_python_isolated(
        files=[
            CodeFile(
                path=".hidden.py",
                content=(
                    "items = [1]\n"
                    "def pop_once():\n"
                    "    return items.pop()\n"
                    "if pop_once() == 1:\n"
                    "    print('POPPED_ONCE', len(items))\n"
                ),
            )
        ],
        entry_file=".hidden.py",
        inputs={},
        max_steps=100,
        node_spans=[],
    )
    assert trace.status == "ok"
    assert "POPPED_ONCE 0" in trace.stdout
    assert all(st.file_path == ".hidden.py" for st in trace.steps)



def test_docker_availability_success_is_cached_but_failures_are_not(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[list[str]] = []
    daemon_up = {"value": True}

    def fake_run(cmd, **_kwargs):
        calls.append(list(cmd))
        if cmd[:2] == ["docker", "info"]:
            ok = daemon_up["value"]
            return subprocess.CompletedProcess(cmd, 0 if ok else 1, stdout="27.0.0" if ok else "", stderr="" if ok else "down")
        return subprocess.CompletedProcess(cmd, 0, stdout="[]", stderr="")

    monkeypatch.setattr(docker_executor.shutil, "which", lambda _name: "/usr/bin/docker")
    monkeypatch.setattr(docker_executor.subprocess, "run", fake_run)

    assert docker_executor.check_docker_availability("img:test") == (True, "")
    first = len(calls)
    assert first == 2  # docker info + docker image inspect
    assert docker_executor.check_docker_availability("img:test") == (True, "")
    assert len(calls) == first  # served from the short positive cache

    # Once the cache is dropped, a dead daemon is detected and never cached as success.
    docker_executor._clear_startup_cache("img:test")
    daemon_up["value"] = False
    ok, reason = docker_executor.check_docker_availability("img:test")
    assert ok is False and "unavailable" in reason
    ok, _ = docker_executor.check_docker_availability("img:test")
    assert ok is False
    assert len(calls) == first + 2


def test_python_heap_blocks_do_not_reuse_addresses_of_collected_objects() -> None:
    # Each iteration frees two lists before allocating new ones, so CPython recycles their id()s.
    code = "for i in range(20):\n    tmp = [i, i, i]\n    del tmp\n    other = [i]\n    del other\n"
    trace = python_tracer.execute_python_isolated(
        files=[CodeFile(path="heap_reuse.py", content=code)],
        entry_file="heap_reuse.py",
        inputs={},
        max_steps=400,
        node_spans=[],
        timeout_sec=5.0,
    )
    assert trace.status == "ok", trace.stderr
    blocks = {(blk.addr, blk.alloc_step) for step in trace.steps for blk in step.ram.heap_blocks}
    addrs = {addr for addr, _ in blocks}
    # 40 distinct short-lived lists -> 40 distinct virtual addresses (no address is handed to a new object).
    assert len(addrs) == 40
    assert len(blocks) == len(addrs)
    for step in trace.steps:
        for blk in step.ram.heap_blocks:
            assert set(blk.model_dump()) == {"addr", "size_bytes", "label", "status", "alloc_step"}


def test_python_trace_truncates_at_max_steps_but_program_runs_to_completion() -> None:
    program = (
        "total = 0\n"
        "for i in range(20000):\n"
        "    total += i\n"
        "def finish(value):\n"
        "    return value * 2\n"
        "print('done', finish(total))\n"
    )
    trace = python_tracer.execute_python_isolated(
        files=[CodeFile(path="long_run.py", content=program)],
        entry_file="long_run.py",
        inputs={},
        max_steps=50,
        node_spans=[],
        timeout_sec=5.0,
    )
    assert trace.status == "ok"
    assert "done " + str(sum(range(20000)) * 2) in trace.stdout
    assert len(trace.steps) == 50
    assert "[TRACE_TRUNCATED]" in trace.stderr


def test_python_untruncated_run_has_no_truncation_notice() -> None:
    trace = python_tracer.execute_python_isolated(
        files=[CodeFile(path="short.py", content="x = 1\nprint(x + 1)\n")],
        entry_file="short.py",
        inputs={},
        max_steps=400,
        node_spans=[],
    )
    assert trace.status == "ok"
    assert "[TRACE_TRUNCATED]" not in trace.stderr
