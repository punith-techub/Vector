"""End-to-end Phase-1 verification smoke runner for Vector."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

_PROJECT_ROOT = Path(__file__).resolve().parents[1]
_BACKEND_ROOT = _PROJECT_ROOT / "backend"
for p in (str(_PROJECT_ROOT), str(_BACKEND_ROOT)):
    if p not in sys.path:
        sys.path.insert(0, p)

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from contracts.sample_fixtures import (  # noqa: E402
    SAMPLE_BINARY_SEARCH_GRAPH,
    SAMPLE_BINARY_SEARCH_TRACE,
    get_sample_fixtures,
)
from contracts.schemas import ExecutionTraceResponse, HealthResponse, Preset  # noqa: E402


def run_smoke_checks(base_url: str | None = None) -> int:
    results: list[tuple[str, str, str]] = []

    def record(name: str, ok: bool, detail: str) -> None:
        results.append((name, "PASS" if ok else "FAIL", detail))

    def skip(name: str, detail: str) -> None:
        results.append((name, "SKIP", detail))

    if base_url:
        import httpx

        http = httpx.Client(base_url=base_url, timeout=15.0)
        get_fn = http.get
        post_fn = http.post
        tc = None
    else:
        tc = TestClient(app)
        get_fn = tc.get
        post_fn = tc.post

    # 1. Sample fixtures validation
    fixtures = get_sample_fixtures()
    record("Contracts & Sample Fixtures", len(fixtures) == 7, f"{len(fixtures)} fixtures validated")

    # 2. Health endpoint
    r_health = get_fn("/api/health")
    health = HealthResponse.model_validate(r_health.json())
    record(
        "GET /api/health",
        r_health.status_code == 200 and health.status == "ok",
        f"modes={health.sandbox_modes}, routes={health.routes}",
    )

    # 3. Presets catalog
    r_presets = get_fn("/api/presets")
    presets = [Preset.model_validate(p) for p in r_presets.json()]
    presets_by_id = {p.id: p for p in presets}
    record("GET /api/presets", len(presets) == 6, f"ids={[p.id for p in presets]}")

    # 4. Binary Search Trace
    bs = presets_by_id["binary-search-lab"]
    r_bs = post_fn(
        "/api/execute",
        json={
            "language": "python",
            "files": [f.model_dump() for f in bs.files],
            "entry_file": bs.entry_file,
            "inputs": {"arr": [2, 5, 8, 12, 16, 23], "key": 16},
            "mode": "auto",
        },
    )
    bs_trace = ExecutionTraceResponse.model_validate(r_bs.json())
    record(
        "Binary Search Trace",
        bs_trace.status == "ok" and len(bs_trace.steps) >= 4 and "index=4" in bs_trace.stdout,
        f"steps={len(bs_trace.steps)}, mode={bs_trace.sandbox_mode}, duration={bs_trace.duration_ms}ms",
    )

    # 5. Stack & Queue Simulator
    sq = presets_by_id["stack-queue-sim"]
    r_sq = post_fn(
        "/api/execute",
        json={
            "language": "python",
            "files": [f.model_dump() for f in sq.files],
            "entry_file": sq.entry_file,
            "inputs": {"ops": ["push:10", "push:25", "pop", "enqueue:7"]},
        },
    )
    sq_trace = ExecutionTraceResponse.model_validate(r_sq.json())
    record(
        "Stack & Queue Ops",
        sq_trace.status == "ok" and "Final stack=[10] queue=[7]" in sq_trace.stdout,
        f"steps={len(sq_trace.steps)}",
    )

    # 6. C Dynamic Memory VM
    cmem = presets_by_id["c-dynamic-memory"]
    r_c = post_fn(
        "/api/execute",
        json={
            "language": "c",
            "files": [f.model_dump() for f in cmem.files],
            "entry_file": cmem.entry_file,
            "inputs": cmem.default_inputs,
        },
    )
    c_trace = ExecutionTraceResponse.model_validate(r_c.json())
    statuses = {b.status for st in c_trace.steps for b in st.ram.heap_blocks}
    has_frag = any(st.ram.fragmentation_pct > 0 for st in c_trace.steps)
    record(
        "C Heap VM (0x1000+)",
        c_trace.status == "ok" and {"allocated", "freed", "reallocated", "leaked"}.issubset(statuses) and has_frag,
        f"steps={len(c_trace.steps)}, statuses={sorted(statuses)}",
    )

    # 7. Sorting Bottleneck Lab
    sort_p = presets_by_id["sorting-bottleneck"]
    r_sort = post_fn(
        "/api/execute",
        json={
            "language": "python",
            "files": [f.model_dump() for f in sort_p.files],
            "entry_file": sort_p.entry_file,
            "inputs": sort_p.default_inputs,
        },
    )
    sort_trace = ExecutionTraceResponse.model_validate(r_sort.json())
    record(
        "Sorting Bottleneck Lab",
        sort_trace.status == "ok" and any(b.severity == "high" for b in sort_trace.bottlenecks),
        f"steps={len(sort_trace.steps)}, bottlenecks={len(sort_trace.bottlenecks)}",
    )

    # 8. Multi-File Order Transaction App
    ord_p = presets_by_id["order-transaction-app"]
    r_ord = post_fn(
        "/api/execute",
        json={
            "language": "python",
            "files": [f.model_dump() for f in ord_p.files],
            "entry_file": ord_p.entry_file,
            "inputs": ord_p.default_inputs,
        },
    )
    ord_trace = ExecutionTraceResponse.model_validate(r_ord.json())
    files_traced = {st.file_path for st in ord_trace.steps}
    record(
        "4-File Order App Trace",
        ord_trace.status == "ok" and {"api.py", "auth.py", "pricing.py", "db.py"}.issubset(files_traced),
        f"files_traced={sorted(files_traced)}",
    )

    # 9. Infinite Loop Safety (C VM hits max_steps; untrusted Python fails closed without Docker)
    r_inf_c = post_fn(
        "/api/execute",
        json={
            "language": "c",
            "files": [{"path": "inf.c", "content": "int main() { while (1) { } return 0; }\n"}],
            "entry_file": "inf.c",
            "inputs": {},
            "max_steps": 25,
        },
    )
    inf_c_trace = ExecutionTraceResponse.model_validate(r_inf_c.json())
    record(
        "Infinite Loop Safety (C VM)",
        inf_c_trace.status == "timeout" and len(inf_c_trace.steps) == 25,
        f"status={inf_c_trace.status}, steps={len(inf_c_trace.steps)}",
    )

    r_inf_py = post_fn(
        "/api/execute",
        json={
            "language": "python",
            "files": [{"path": "inf.py", "content": "while True:\n    pass\n"}],
            "entry_file": "inf.py",
            "inputs": {},
            "max_steps": 25,
        },
    )
    inf_py_trace = ExecutionTraceResponse.model_validate(r_inf_py.json())
    if health.docker_available:
        record(
            "Infinite Loop Safety (Docker)",
            inf_py_trace.status == "timeout"
            and inf_py_trace.sandbox_mode == "docker"
            and len(inf_py_trace.steps) == 25,
            f"status={inf_py_trace.status}, mode={inf_py_trace.sandbox_mode}",
        )
    else:
        record(
            "Fail-Closed Untrusted Python",
            inf_py_trace.status == "error"
            and inf_py_trace.sandbox_mode == "docker"
            and "[DOCKER_UNAVAILABLE]" in inf_py_trace.stderr,
            f"status={inf_py_trace.status}, mode={inf_py_trace.sandbox_mode}",
        )

    # 10. WebSocket streaming check (via TestClient when local)
    if tc is not None:
        ws_frames = []
        with tc.websocket_connect("/api/ws/execute") as ws:
            ws.send_json(
                {
                    "language": "python",
                    "files": [f.model_dump() for f in bs.files],
                    "entry_file": bs.entry_file,
                    "inputs": {"arr": [2, 5, 8, 12, 16, 23], "key": 16},
                }
            )
            while True:
                msg = ws.receive_json()
                ws_frames.append(msg)
                if msg["type"] in ("complete", "error"):
                    break
        record(
            "WS /api/ws/execute",
            ws_frames[0]["type"] == "started" and ws_frames[-1]["type"] == "complete",
            f"frames={len(ws_frames)}",
        )
    else:
        skip("WS /api/ws/execute", "Skipped in HTTP-only URL mode")

    # 11. Interactive HTML Export
    r_exp = post_fn(
        "/api/export",
        json={
            "format": "html",
            "title": "Phase-1 Smoke Report",
            "graph": SAMPLE_BINARY_SEARCH_GRAPH.model_dump(),
            "trace": SAMPLE_BINARY_SEARCH_TRACE.model_dump(),
            "files": [f.model_dump() for f in bs.files],
        },
    )
    record(
        "POST /api/export (HTML)",
        r_exp.status_code == 200 and r_exp.text.lstrip().startswith("<!DOCTYPE html>"),
        f"bytes={len(r_exp.text)}",
    )

    # 12. Guarded teammate routes check
    if health.routes.get("analyze"):
        r_an = post_fn(
            "/api/analyze",
            json={"files": [f.model_dump() for f in ord_p.files], "entry_file": ord_p.entry_file, "language": "python"},
        )
        record("POST /api/analyze (Eshan)", r_an.status_code == 200, f"status={r_an.status_code}")
    else:
        skip("POST /api/analyze (Eshan)", "Eshan's analyze router not merged yet")

    if health.routes.get("ai"):
        r_ai = post_fn(
            "/api/ai/chat",
            json={"question": "Explain this workflow", "graph": SAMPLE_BINARY_SEARCH_GRAPH.model_dump()},
        )
        record("POST /api/ai/chat (Shashank)", r_ai.status_code == 200, f"status={r_ai.status_code}")
    else:
        skip("POST /api/ai/chat (Shashank)", "Shashank's ai router not merged yet")

    print("\n=== Vector Phase-1 E2E Verification ===")
    failed = 0
    for name, status, detail in results:
        print(f"[{status:4}] {name:28} | {detail}")
        if status == "FAIL":
            failed += 1
    print(f"Summary: {len(results) - failed}/{len(results)} non-failing ({failed} failed)\n")
    return 1 if failed else 0


def main() -> None:
    parser = argparse.ArgumentParser(description="Verify Vector Phase-1 backend & contracts")
    parser.add_argument("--url", default=None, help="Optional running backend base URL (e.g. http://127.0.0.1:8000)")
    args = parser.parse_args()
    raise SystemExit(run_smoke_checks(args.url))


if __name__ == "__main__":
    main()
