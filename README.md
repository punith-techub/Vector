# Vector — AURA CodeViz (Phase-1)

**CODERED'26 · UNISYS PS-02 · Team AURA**

Interactive Code, Memory & CPU Visualization Platform combining deterministic AST/execution tracing with safe sandbox execution, virtual heap/CPU simulation, live WebSocket step streaming, and self-contained interactive exports.

> **Branch:** `Punith` (System Architect, Frozen Shared Contracts, Safe Sandbox, RAM/CPU Tracer, Export API & E2E Verification)

---

## What This Branch Implements

### 1. Frozen Shared Contracts (`contracts/`)
Shared across all four team tracks (`Punith`, `Jeevan`, `Shashank`, `Eshan`):
- **`contracts/schemas.py`** — Authoritative Pydantic v2 models (`CodeFile`, `AnalyzeRequest`, `GraphNode`, `GraphEdge`, `SemanticGroup`, `CodeGraphResponse`, `ExecuteRequest`, `StackFrame`, `HeapBlock`, `RamState`, `CpuState`, `TraceStep`, `BottleneckReport`, `ExecutionTraceResponse`, `AIChatRequest`, `AIChatResponse`), plus `Preset`, `PresetInputSchema`, `ExportRequest`, `HealthResponse`, WebSocket message schemas, and shared `make_node_id()` / `resolve_node_for_line()` helpers for deterministic node ID alignment between static analysis and execution.
- **`contracts/types.ts`** — 1-to-1 TypeScript mirror of `contracts/schemas.py`.
- **`contracts/sample_fixtures.py`** — Validated deterministic fixtures (`SAMPLE_BINARY_SEARCH_GRAPH/TRACE`, `SAMPLE_C_HEAP_GRAPH/TRACE`, `SAMPLE_ORDER_APP_GRAPH/TRACE`, `SAMPLE_AI_CHAT_RESPONSE`, and `get_sample_fixtures()`).

### 2. FastAPI Gateway & Auto-Wiring (`backend/app/main.py`)
- Enables CORS for `http://localhost:5173` and `http://127.0.0.1:5173`.
- Exposes `GET /api/health` reporting service health, Docker availability, active sandbox modes, and mounted router flags.
- Always mounts `execute.router` and `export.router`, with guarded `try/except ImportError` mounts for `app.routes.analyze` and `app.routes.ai` so the server boots cleanly standalone and auto-wires on branch merge.

### 3. Six Built-In Phase-1 Presets (`backend/app/presets.py` & `GET /api/presets`)
| Preset ID | Language | Entry / Files | Interactive Inputs |
| :--- | :--- | :--- | :--- |
| `binary-search-lab` | Python | `binary_search.py` | `arr` (number array), `key` (slider) |
| `stack-queue-sim` | Python | `stack_queue.py` | `ops` (`push:<val>`, `pop`, `enqueue:<val>`, `dequeue`) |
| `c-dynamic-memory` | C | `heap_lab.c` | `heap_ops` (`malloc`, `calloc`, `realloc`, `free`) |
| `sorting-bottleneck` | Python | `sorting_lab.py` | `arr`, `algorithm` (`both` / `bubble` / `quick`) |
| `order-transaction-app` | Python | `api.py`, `auth.py`, `pricing.py`, `db.py` | `user_token`, `item_id`, `qty`, `coupon` |
| `enterprise-multilang` | Java / COBOL / Fortran | `OrderService.java`, `payroll.cob`, `matrix.f90` | Analysis-only (`executable: false`) |

### 4. Safe Sandbox & RAM/CPU Execution Engines (`backend/app/sandbox/`)
- **Python Isolated & Docker Sandbox (`python_tracer.py`, `docker_executor.py`)**:
  - Static AST security guard rejecting blocked imports/builtins (`os`, `subprocess`, `socket`, `open`, `eval`, `exec`, etc.) before running.
  - Runs inside `aura-sandbox:phase1` Docker container (`--network=none --memory=128m --cpus=0.5`, 5s timeout) when Docker daemon and image are available; transparently falls back to `local_isolated` (`python -I` subprocess).
  - Captures `tracemalloc` snapshots, `sys.settrace` line/call/branch/return events, `time.perf_counter_ns` microsecond timings, live `StackFrame`s, AST-derived CPU instructions, live `ZF`/`LT`/`GT` flags, and enforces `max_steps` / timeout limits cleanly on infinite loops.
- **C Dynamic Memory & CPU Virtual Machine (`c_memory_sim.py`)**:
  - Parses C source via `tree-sitter-c` and simulates a contiguous 4096-byte virtual heap starting at `0x1000` (first-fit allocator, 8-byte alignment).
  - Tracks `malloc`, `calloc`, `realloc` (in-place grow or move + copy + mark old `reallocated`), `free` (live `fragmentation_pct`), exit `leaked` block flagging, pointer links (`ptr -> 0x1000`), and CPU ALU/branch cycles (`sandbox_mode: "c_vm"`).
- **Bottleneck Profiler (`bottleneck_profiler.py`)**:
  - Aggregates per-line execution counts, average/total microseconds, and peak heap byte deltas into sorted `BottleneckReport[]` (`high` / `medium` / `low`).

### 5. WebSocket Streaming & Standalone Export (`backend/app/routes/`)
- `WS /api/ws/execute` streams `started` → `trace_step` (per step) → `complete` (or `error`) JSON envelopes.
- `POST /api/export` generates either a self-contained single-file `<!DOCTYPE html>` interactive report (embedded SVG graph, clickable node-to-code/impact drawer, execution scrubber, RAM/CPU inspector, and bottlenecks table) or a JSON bundle.

---

## Repository Layout (`Punith` Branch)

```text
VECTOR/
|-- .gitignore
|-- README.md
|-- contracts/
|   |-- schemas.py                  # Frozen Pydantic v2 data contracts + node ID helpers
|   |-- types.ts                    # TypeScript mirror of schemas.py
|   `-- sample_fixtures.py          # Deterministic mock CodeGraph + ExecutionTrace fixtures
|-- docker/
|   `-- Dockerfile.sandbox          # Isolated Python 3.11 sandbox image definition
|-- scripts/
|   `-- verify_phase1.py            # End-to-end Phase-1 verification smoke runner
`-- backend/
    |-- requirements.txt
    |-- .env.example
    |-- app/
    |   |-- main.py                 # FastAPI gateway, CORS, /api/health, guarded router mounts
    |   |-- presets.py              # 6 built-in Phase-1 presets + input schemas
    |   |-- routes/
    |   |   |-- execute.py          # GET /api/presets, POST /api/execute, WS /api/ws/execute
    |   |   `-- export.py           # POST /api/export (Interactive HTML & JSON)
    |   `-- sandbox/
    |       |-- __init__.py
    |       |-- runner.py           # Execution orchestrator + stable node ID resolution
    |       |-- docker_executor.py  # Isolated Docker runner + transparent local fallback
    |       |-- python_tracer.py    # AST guard + tracemalloc + sys.settrace + CPU synthesis
    |       |-- c_memory_sim.py     # Tree-sitter C interpreter + 4096B virtual heap (0x1000+)
    |       `-- bottleneck_profiler.py
    `-- tests/
        `-- test_sandbox_and_api.py # 15 automated unit & API integration tests
```

---

## How to Setup & Test Cleanly (Windows PowerShell)

### 1. Environment Setup
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```
*(Optional)* Copy `backend\.env.example` to `backend\.env` if customizing `SANDBOX_MODE`, `SANDBOX_IMAGE`, or `ALLOWED_ORIGINS`.

### 2. Run the Automated Test Suite (`pytest`)
From `backend/`:
```powershell
python -m pytest tests/ -v
```
This runs 15 tests covering:
- `GET /api/health` and CORS headers
- All 6 presets and `input_schema` definitions (`GET /api/presets`)
- Binary Search execution trace (`arr=[2,5,8,12,16,23], key=16`), live `low`/`mid`/`high` stack frames, and `LT`/`ZF` CPU flags
- Stack & Queue operations (`push`, `pop`, `enqueue`, `dequeue`)
- C virtual heap (`0x1000+` allocations, `realloc`, `freed` holes with `fragmentation_pct > 0`, exit `leaked` blocks, and interactive `heap_ops`)
- Sorting bottleneck detection (`BubbleSort` vs `QuickSort`)
- 4-file Customer Order Transaction execution (`api.py`, `auth.py`, `pricing.py`, `db.py`)
- Infinite-loop safety (`max_steps` cutoff in both Python and C) and blocked unsafe Python imports
- Live WebSocket streaming (`WS /api/ws/execute`) and invalid payload handling
- Interactive HTML (`<!DOCTYPE html>`) and JSON exports (`POST /api/export`)
- `contracts/sample_fixtures.py` validation and stable `node_id` resolution

### 3. Run the End-to-End Smoke Verification Script
From the repository root (`VECTOR/`):
```powershell
python scripts/verify_phase1.py
```
To test against a live running server instead of in-process ASGI `TestClient`:
```powershell
python scripts/verify_phase1.py --url http://127.0.0.1:8000
```

### 4. Start the Backend API Server
From `backend/`:
```powershell
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```
Quick PowerShell smoke check against the live server:
```powershell
Invoke-RestMethod http://127.0.0.1:8000/api/health
Invoke-RestMethod http://127.0.0.1:8000/api/presets | Select-Object id, language, entry_file
```

### 5. Optional: Build the Isolated Docker Sandbox Image
If Docker Desktop / Docker Engine is running:
```powershell
docker build -t aura-sandbox:phase1 -f docker/Dockerfile.sandbox .
```
If Docker is not running, Python execution transparently falls back to `local_isolated` without failing.
