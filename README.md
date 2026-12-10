# Vector (Integrated `main` · Phase-1)

**CODERED'26 · UNISYS PS-02**

**Vector** is an interactive Code, Memory & CPU Visualization Platform built around a **deterministic Exact Engine** (Python AST / Tree-sitter + NetworkX + isolated `tracemalloc`/`sys.settrace` sandbox + C Virtual Heap/CPU VM) paired with a **game-like Progressive Skill-Tree Workbench** (React 18 + `@xyflow/react` + Dagre + Zustand).

Unlike static flowchart generators (Mermaid / GitDiagram), passive videos, or tangled AI node webs, Vector lets learners and engineers pick or inspect codebases, adjust live inputs, step forward/backward through real execution traces, watch glowing execution pulses travel along control/call edges, inspect stack frames, `0x1000+` heap allocations/fragmentation/leaks, CPU pipeline stages/flags (`ZF`, `LT`, `GT`), and export self-contained interactive HTML/SVG/PNG/JSON reports.

---

## 1. Local Multi-Branch Integration (`Punith` + `Jeevan` + `Shashank`)

### Merged Contributions
- **`Punith`** — Frozen shared contracts (`contracts/`), FastAPI gateway (`backend/app/main.py`), 6 interactive presets (`presets.py`), fail-closed Python Docker & trusted preset `local_isolated` sandbox, Tree-sitter C 4096-byte virtual heap & CPU VM, bottleneck profiler, live WebSocket execution stream (`WS /api/ws/execute`), interactive HTML/JSON export (`POST /api/export`), and `scripts/verify_phase1.py`.
- **`Jeevan` (`1eccab5`)** — React 18 + Vite + TypeScript + Tailwind workbench (`frontend/`), hardened Zustand workspace store, `@xyflow/react` + Dagre progressive Skill-Tree canvas (`SkillTreeCanvas`, `CanvasToolbar`, `SkillNode`), glowing animated `FlowingEdge`, schema-driven Input Lab (`InputTweakerPanel`, `SchemaField`, `inputValidation`), synchronized playback controls & timeline (`PlaybackBar`, `ExecutionDetails`, `playbackClock`), WebSocket/REST execution streaming, and 79 Vitest canvas/store/lab/playback tests.
- **`Shashank` (`4f6002f`)** — Bidirectional Monaco editor (`CodeEditorPanel`, `FileTabBar`, `CodeDiffModal`), pending-edit flush & debounce coordination (`pendingEdits.ts`, `workspaceBridge.ts`), anti-hallucination context packer & Gemini Smart AI services (`backend/app/ai/*`, `backend/app/routes/ai.py`), `AIChatPanel`, `BottleneckPanel`, `ImpactSummaryCard`, 22 AI backend tests, and 30 frontend editor/AI tests.

### Fail-Closed Sandbox & Integration Guarantees
- **Fail-Closed Docker Sandbox (`backend/app/sandbox/docker_executor.py`, `runner.py`, `python_tracer.py`, `presets.py`)**:
  - `mode: "docker"` **never** falls back to host subprocess execution (`execute_python_isolated`); unavailable Docker, startup errors, non-zero container exit, timeouts, or output-limit violations return structured `ExecutionTraceResponse(status="error"|"timeout", sandbox_mode="docker")` errors over both REST and WebSocket.
  - **Untrusted or edited Python source** (`not is_trusted_preset_source(...)`) never executes in `local_isolated` mode (rejected under `mode: "local"`, routed strictly to fail-closed Docker under `mode: "auto"`). Unmodified built-in Python presets can run locally via `mode: "auto"` when Docker is absent, while edited Python requires Docker.
  - Docker container runs enforce `--network=none`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, non-root `--user 1001:1001`, `--read-only`, `--tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m`, `--memory=128m --memory-swap=128m`, `--cpus=0.5`, `--pids-limit=64`, `--ulimit nofile=64:64`, `--ulimit fsize=1048576:1048576`, execution timeout with container cleanup, and stdout/stderr size limits.
- **Editor ↔ Workspace Synchronization (`frontend/src/App.tsx`, `useWorkspaceStore.ts`)**:
  - `App.tsx` and `useWorkspaceStore.ts` invoke `flushPendingEdits()` before `Run Sandbox`, `analyze()`, and `Interactive HTML`/`JSON` exports, and resolve pending analysis debounces synchronously inside `run()` so edits are never stale or silently dropped.
  - `CodeEditorPanel` receives `graph`, `trace`, `baselineTrace`, and `originalFiles` directly alongside `workspaceBridge.ts`.
- **Canonical Contracts & Exports (`contracts/types.ts`, `frontend/src/api/contracts.ts`, `utils/exportGraph.ts`)**:
  - `frontend/src/api/contracts.ts` re-exports canonical types from `contracts/types.ts` aligned with nullable JSON fields from `contracts/schemas.py`.
  - All 4 exports (`SVG`, `PNG`, `Interactive HTML`, `JSON`) and all Inspector tabs (`Source`, `Assistant`, `Bottlenecks`) are live and wired.

---

## 2. What It Does (Capabilities & Built-In Presets)

Vector automatically parses source code into a navigable Skill Tree, computes upstream/downstream dependency impacts, safely runs Python and C code step-by-step in an isolated sandbox, and lets users scrub execution and export artifacts:

| Preset ID | Language | Entry / Files | Interactive Inputs & Visualization Focus |
| :--- | :--- | :--- | :--- |
| `binary-search-lab` | Python | `binary_search.py` | Editable sorted `arr` chips + target `key` slider; traces `low`/`mid`/`high` stack frames and live CPU `ZF`/`LT`/`GT` flags. |
| `stack-queue-sim` | Python | `stack_queue.py` | One-click `push:<val>`, `pop`, `enqueue:<val>`, `dequeue` builder; inspects live LIFO/FIFO heap allocations. |
| `c-dynamic-memory` | C | `heap_lab.c` | Interactive `malloc`, `calloc`, `realloc`, `free` builder; deterministic 4096-byte virtual heap (`0x1000+`, 8B aligned), move-on-realloc, `fragmentation_pct`, and exit leak detection (`c_vm`). |
| `sorting-bottleneck` | Python | `sorting_lab.py` | Editable `arr` + algorithm selector (`both` / `bubble` / `quick`); compares $O(n^2)$ BubbleSort vs $O(n \log n)$ QuickSort hotspots and Before/After step/RAM deltas. |
| `order-transaction-app` | Python (4 files) | `api.py`, `auth.py`, `pricing.py`, `db.py` | Multi-file workflow showing cross-file `imports`, `calls`, and SQLite `uses_db` edges plus upstream/downstream impact highlighting. |
| `enterprise-multilang` | Java / COBOL / FORTRAN | `OrderService.java`, `payroll.cob`, `matrix.f90` | Multi-language AST/paragraph/subroutine/SQL sink analysis proving extensible language architecture (`executable: false`). |

### Guarded Auto-Wiring for Remaining Team Tracks
`backend/app/main.py` and `frontend/src/App.tsx` preserve clean auto-wiring boundaries:
- **`Eshan` (Static Analyzer & Hardware UI)**: Drop `backend/app/routes/analyze.py` + `backend/app/analyzer/` to replace the fallback analyzer automatically; drop `frontend/src/components/hardware/HardwareVizPanel.tsx` to replace the `"Hardware unavailable"` drawer card via Vite `import.meta.glob`.
- **`Shashank` (Integrated)**: `backend/app/routes/ai.py` + `backend/app/ai/` and `frontend/src/components/{editor,ai}/` are merged and wired on `main`.

---

## 3. Tech Stack, Languages & Tools Used

| Layer | Technologies, Languages & Versions | Role |
| :--- | :--- | :--- |
| **Core Languages** | **Python 3.11+ / 3.14**, **TypeScript ~5.9**, **HTML5 / CSS3**, **C**, **Java**, **FORTRAN**, **COBOL** | Backend API & sandbox, strict-typed frontend, and analyzed/simulated target languages |
| **Frontend UI & Graph** | **React 18.3**, **Vite 6**, **Tailwind CSS 3.4**, **PostCSS 8.5**, **`@xyflow/react` 12.8**, **`dagre` 0.8**, **`zustand` 5**, **`lucide-react`**, **`html-to-image`**, **`@monaco-editor/react`** | Dark engineering workbench, progressive Skill-Tree DAG layout, glowing edge animations, state store, SVG/PNG export |
| **Backend API & Real-Time** | **FastAPI >=0.115**, **Uvicorn >=0.32**, **Pydantic v2 >=2.9**, **WebSockets >=13**, **python-dotenv**, **python-multipart** | REST API, schema validation, CORS gateway, live `WS /api/ws/execute` streaming |
| **Code Parsing & Dependency Graphs** | **`tree-sitter` >=0.23**, **`tree-sitter-python`**, **`tree-sitter-c`**, **`tree-sitter-java`**, **`tree-sitter-fortran`**, Python **`ast`**, **`NetworkX` >=3.3** | Exact multi-language AST/CFG parsing and `nx.ancestors`/`nx.descendants` impact analysis |
| **Safe Sandbox & Tracing** | **Docker Engine** (`python:3.11-slim`, `--network=none --memory=128m --cpus=0.5`), Python **`subprocess` (`python -I`)**, **`tracemalloc`**, **`sys.settrace`**, **`time.perf_counter_ns`**, Custom C Virtual Heap & CPU VM | Isolated execution, static AST security guard, real memory/time profiling, 4096B C heap simulation |
| **Testing & Verification** | **`pytest` >=8.3**, **`httpx` >=0.27**, **`Vitest` 3.2**, **`jsdom` 26.1**, **`tsc --noEmit`**, **`Playwright`** (live headless Chrome E2E verification) | Backend unit/API/WS tests, frontend DOM/store tests, TypeScript check, E2E smoke verification |
| **AI SDK Ready** | **`google-genai` >=1.0** (declared in `backend/requirements.txt` & `.env.example`) | Ready for Shashank's Gemini smart-grouping & Q&A track |

---

## 4. Repository Contents

```text
VECTOR/
|-- .gitignore                                   # Python, venv, env, Node, Vite dist, IDE ignores
|-- README.md                                    # Full project, merge, architecture & runbook guide
|-- contracts/                                   # Frozen shared Phase-1 data contracts & fixtures
|   |-- schemas.py                               # Pydantic v2 models + canonical make_node_id() / resolve_node_for_line()
|   |-- types.ts                                 # 1-to-1 TypeScript mirror of schemas.py
|   `-- sample_fixtures.py                       # Validated deterministic Graph, Trace & AI fixtures
|-- docker/
|   `-- Dockerfile.sandbox                       # Isolated Python 3.11 non-root sandbox image
|-- scripts/
|   `-- verify_phase1.py                         # Automated 13-check Phase-1 E2E smoke runner
|-- backend/
|   |-- requirements.txt                         # FastAPI, Uvicorn, Pydantic, NetworkX, Tree-sitter, pytest, httpx, google-genai
|   |-- .env.example                             # GEMINI_API_KEY, GEMINI_MODEL, SANDBOX_MODE, SANDBOX_IMAGE, ALLOWED_ORIGINS
|   |-- app/
|   |   |-- main.py                              # FastAPI app, CORS, GET /api/health, guarded router mounts + analyze fallback
|   |   |-- presets.py                           # 6 built-in Phase-1 presets & interactive input schemas
|   |   |-- routes/
|   |   |   |-- execute.py                       # GET /api/presets, GET /api/presets/{id}, POST /api/execute, WS /api/ws/execute
|   |   |   `-- export.py                        # POST /api/export (self-contained Interactive HTML & JSON bundle)
|   |   `-- sandbox/
|   |       |-- __init__.py
|   |       |-- runner.py                        # Execution orchestrator, mode selection & stable node ID resolution
|   |       |-- fallback_analyzer.py             # Multi-language Tree-sitter/AST + NetworkX graph & impact analyzer
|   |       |-- docker_executor.py               # Hardened Docker runner with transparent local_isolated fallback
|   |       |-- python_tracer.py                 # AST import/builtin security guard + tracemalloc + sys.settrace + CPU flags
|   |       |-- c_memory_sim.py                  # Tree-sitter C VM + 4096B first-fit virtual heap (0x1000+)
|   |       `-- bottleneck_profiler.py           # Per-line timing & peak-alloc hotspot ranking (high/medium/low)
|   `-- tests/
|       `-- test_sandbox_and_api.py              # 16 pytest unit & API/WebSocket integration tests
`-- frontend/
    |-- .gitignore
    |-- README.md
    |-- index.html                               # App shell + inline SVG favicon
    |-- package.json & package-lock.json         # React 18, @xyflow/react, dagre, zustand, html-to-image, Vite, Vitest
    |-- tsconfig.json & vite.config.ts           # Strict TS config + /api & /api/ws proxy to :8000 + ../ fs allow
    |-- tailwind.config.ts & postcss.config.cjs
    `-- src/
        |-- main.tsx & index.css                 # Dark engineering workbench styling (#0B0E14 / #131822 / #22D3EE)
        |-- App.tsx                              # 3-pane workbench shell, preset bar, export menu, guarded teammate slots
        |-- api/client.ts                        # Canonical contracts/types.ts client, runtime validators & exportReport()
        |-- store/useWorkspaceStore.ts           # Unified Zustand store, race-safe requests & auto-expanding step playback
        |-- utils/exportGraph.ts                 # SVG, PNG (html-to-image), Interactive HTML & JSON downloads
        |-- components/
        |   |-- canvas/
        |   |   |-- SkillTreeCanvas.tsx          # Progressive Skill-Tree DAG layout (dagre), search, impact dimming, active step glow
        |   |   |-- SkillNode.tsx                # RPG-style skill card with kind icon, complexity badge & +N expand/collapse
        |   |   `-- FlowingEdge.tsx              # Color-coded edge with animated <animateMotion> traveling pulse bead
        |   `-- controls/
        |       |-- InputTweakerPanel.tsx        # Schema-driven interactive controls + synchronized Raw JSON editor
        |       `-- PlaybackBar.tsx              # Play/Pause/Step/Speed controls, scrubber, telemetry & Before/After delta pills
        `-- __tests__/
            `-- canvas_and_controls.test.tsx     # 7 Vitest DOM, store, playback & export integration tests
```

---

## 5. Backend API & WebSocket Reference

Base URL: `http://127.0.0.1:8000` (proxied automatically from `http://127.0.0.1:5173/api` in Vite dev & preview).

| Method & Path | Description |
| :--- | :--- |
| `GET /api/health` | Service status, active sandbox modes (`docker`, `local_isolated`, `c_vm`), Docker availability, and mounted route flags. |
| `GET /api/presets` | Returns all 6 built-in Phase-1 presets with source files, `default_inputs`, and `input_schema`. |
| `GET /api/presets/{preset_id}` | Returns a single preset by ID (`404` if not found). |
| `POST /api/analyze` | Analyzes `files` (`python`, `c`, `java`, `fortran`, `cobol`, or `auto`) at `abstraction_level` `1 \| 2 \| 3` and returns `CodeGraphResponse`. |
| `POST /api/analyze/impact` | Returns upstream/downstream `ImpactEntry` for a given `node_id`. |
| `POST /api/execute` | Safely executes Python (`docker` or `local_isolated`) or C (`c_vm`) and returns `ExecutionTraceResponse` (`steps[]`, `bottlenecks[]`, `stdout`, `stderr`, `duration_ms`). |
| `WS /api/ws/execute` | Streams `started` -> `trace_step` (per step) -> `complete` (or `error`) JSON messages in real time. |
| `POST /api/export` | Generates a downloadable single-file `<!DOCTYPE html>` interactive report (`format: "html"`) or JSON bundle (`format: "json"`). |

---

## 6. How to Setup & Run Locally (Windows PowerShell)

### Prerequisites
- **Python 3.11+** (verified on Python 3.14.2)
- **Node.js 18+** & **npm** (verified on Node v24.11.1 / npm 11.6.2)
- *(Optional)* **Docker Engine / Docker Desktop** for containerized Python sandbox execution (automatically falls back to `local_isolated` `python -I` subprocess if Docker is absent)

### Step 1: Backend Setup & Launch (`http://127.0.0.1:8000`)
Open **Terminal 1** in `VECTOR/`:
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```
*(Note: If packages are already installed globally, you may run `uvicorn app.main:app --reload --host 127.0.0.1 --port 8000` directly. Optionally copy `backend\.env.example` to `backend\.env` to customize `SANDBOX_MODE`, `SANDBOX_IMAGE`, or `ALLOWED_ORIGINS`.)*

### Step 2: Frontend Setup & Launch (`http://127.0.0.1:5173`)
Open **Terminal 2** in `VECTOR/`:
```powershell
cd frontend
npm ci
npm run dev
```
Open **`http://127.0.0.1:5173`** in your browser. Wait for **`Backend connected`** in the top bar, choose any preset from the dropdown, tweak values in **Input Lab**, click **Run Sandbox**, scrub or **Play** steps, toggle **Abstraction level** / **Dependency impact**, and click **Export** (`SVG`, `PNG`, `Interactive HTML`, or `JSON`).

### Step 3: Optional Docker Sandbox Build
```powershell
docker build -t vector-sandbox:phase1 -f docker/Dockerfile.sandbox .
```

### Linux / macOS Equivalent
```bash
# Terminal 1 (Backend)
cd backend && python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000

# Terminal 2 (Frontend)
cd frontend && npm ci && npm run dev
```

---

## 7. Verification & Smoke Test Suite

Run all automated verification checks from `VECTOR/`:

### Backend Unit, API & WebSocket Tests (`pytest`)
```powershell
cd backend
python -m pytest tests/ -v
```
Covers health/CORS, 6-preset catalog, Binary Search trace + CPU flags, Stack & Queue simulator, C virtual heap `0x1000+` (`malloc`/`realloc`/`free`/fragmentation/leaks), BubbleSort vs QuickSort bottleneck ranking, 4-file Order App execution, fail-closed Docker sandbox & container security limits, untrusted/edited local-mode rejection, Binary Search Docker REST/WS flow, Python/C infinite-loop `max_steps` safety, blocked unsafe Python imports, WebSocket streaming, HTML/JSON export, sample fixtures, stable node IDs, multi-language `/api/analyze`, and Shashank's AI context packer / Gemini fallback / citation grounding / diff explainer tests.

### End-to-End Phase-1 Smoke Runner
```powershell
python scripts/verify_phase1.py
# Or against a running server:
python scripts/verify_phase1.py --url http://127.0.0.1:8000
```

### Frontend Typecheck, Vitest & Production Build
```powershell
cd frontend
npm run typecheck
npm test -- --run
npm run build
```

---

## 8. Git Branch Topology on `main`

- **`main`** — Local integration of `Punith` + `Shashank` (`4f6002f`) + `Eshan` (`e9c15c2`: multi-language AST/tree-sitter/regex analyzers, NetworkX graph/impact engine, `/api/analyze` routes, and RAM/CPU Pipeline/Memory Timeline hardware UI) + `Jeevan` (`810567a`: `SourceImport`, `viewportSvg.ts`, `ExportMenu` + CSP HTML report, `release_readiness.test.ts`, and Vector/Team AURA branding) + fail-closed Docker sandbox, HTML export SVG/impact-ID hardening, AI cancellation/revision-scoping, and editor Run-gate enforcement.
- **`origin/main`** — Untouched upstream base (`main` changes are strictly local for testing).
