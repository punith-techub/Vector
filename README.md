# Vector — AURA CodeViz (Integrated `main` · Phase-1)

**CODERED'26 · UNISYS PS-02 · Team AURA**

**AURA CodeViz** is an interactive Code, Memory & CPU Visualization Platform built around a **deterministic Exact Engine** (Python AST / Tree-sitter + NetworkX + isolated `tracemalloc`/`sys.settrace` sandbox + C Virtual Heap/CPU VM) paired with a **game-like Progressive Skill-Tree Workbench** (React 18 + `@xyflow/react` + Dagre + Zustand).

Unlike static flowchart generators (Mermaid / GitDiagram), passive videos, or tangled AI node webs, AURA CodeViz lets learners and engineers pick or inspect codebases, adjust live inputs, step forward/backward through real execution traces, watch glowing execution pulses travel along control/call edges, inspect stack frames, 0x1000+ heap allocations/fragmentation/leaks, CPU pipeline stages/flags (`ZF`, `LT`, `GT`), and export self-contained interactive HTML/SVG/PNG/JSON reports.

---

## 1. What This Merge & Integration Commit Does (and Why)

### Why This Was Done
Development in `VECTOR` was split across zero-overlap team branches per the Phase-1 blueprint (`Roles_Phase-1.pdf`):
- **`Punith` (`8055f87`)** — Frozen shared contracts (`contracts/`), FastAPI gateway (`backend/app/main.py`), 6 interactive presets (`presets.py`), safe Python Docker/local isolated tracer, Tree-sitter C 4096-byte virtual heap & CPU VM, bottleneck profiler, live WebSocket execution stream (`WS /api/ws/execute`), interactive HTML/JSON export (`POST /api/export`), and `scripts/verify_phase1.py`.
- **`Jeevan` (`316889f`)** — React 18 + Vite + TypeScript + Tailwind dark workbench (`frontend/`), Zustand state store, `@xyflow/react` + Dagre progressive Skill-Tree canvas (`SkillTreeCanvas`, `SkillNode`), glowing animated `FlowingEdge`, `InputTweakerPanel`, `PlaybackBar`, SVG/PNG export utilities, and Vitest suite.

Both branches passed their isolated unit tests independently, **but integrating them cleanly on `main` and running a live full-stack smoke test exposed critical integration gaps** (especially because `Eshan` and `Shashank` tracks have not merged yet):

1. **`POST /api/analyze` returned `404 Not Found` on every preset selection**: `frontend` calls `POST /api/analyze` whenever a user picks a preset or changes abstraction levels (`1=Modules`, `2=Functions`, `3=Statements`). Because `backend/app/routes/analyze.py` (Eshan's track) is not merged yet, selecting any preset failed in the live browser with `"Analysis could not be loaded."`
2. **Provisional frontend types & hardcoded `mode: 'docker'`**: `frontend/src/api/client.ts` used provisional duplicate types instead of `contracts/types.ts`, hardcoded `mode: 'docker'` on `/api/execute`, and did not forward `graph_nodes` to lock trace step `node_id`s to the rendered Skill Tree.
3. **Interactive HTML & JSON exports were disabled in the UI**: `App.tsx` still had `<button disabled>Interactive HTML</button>` even though `POST /api/export` was already implemented in `backend/app/routes/export.py`.
4. **Collapsed nested nodes hidden during Playback**: Stepping through execution traces into nested loops/branches (`while`, `if`, `malloc`) did not auto-expand collapsed parent nodes, hiding the active node and `FlowingEdge` animation.
5. **Input Lab was raw JSON only**: `InputTweakerPanel.tsx` did not yet render interactive per-preset schema widgets (`number_array`, `number_slider`, `stack_queue_ops`, `heap_ops`, `select`, `number`, `string`) declared in `preset.input_schema`.
6. **Missing favicon caused a browser console `404` on `/favicon.ico`**, and Vite needed `server.fs.allow: ['..']` to import canonical types directly from `../contracts/types.ts`.

### How Every Issue Was Resolved (Zero-Conflict Integration)
- **Guarded Multi-Language Fallback Analyzer (`backend/app/sandbox/fallback_analyzer.py` + `backend/app/main.py`)**:
  - Added a deterministic AST / Tree-sitter + NetworkX analyzer under Punith's `backend/app/sandbox/` namespace (leaving `backend/app/analyzer/` and `backend/app/routes/analyze.py` completely untouched so Eshan's branch will merge with zero Git conflicts and auto-override via `try/except ImportError` in `main.py`).
  - Supports **all 5 languages** (Python `ast`, C `tree-sitter-c`, Java `tree-sitter-java`, FORTRAN `tree-sitter-fortran`, and COBOL deterministic parser), abstraction levels `1` / `2` / `3`, cross-file `imports`/`calls`/`uses_db`/`uses_api` edges, `SemanticGroup` clusters, and NetworkX `impact_map` (`ancestors` / `descendants`).
  - Wired `runner.py` (`resolve_graph_nodes`) to use the same canonical `make_node_id()` graph nodes so `/api/analyze` and `/api/execute` stay 100% ID-aligned.
- **Canonical Contract Alignment (`frontend/src/api/client.ts`, `frontend/vite.config.ts`)**:
  - Replaced provisional types in `client.ts` with canonical imports from `../../../contracts/types.ts` (allowing `../` in `vite.config.ts`).
  - Updated `api.execute` to use `mode: 'auto'` (Docker when available, transparent `local_isolated` / `c_vm` fallback otherwise) and pass `graph_nodes` for strict node-ID locking.
  - Added `api.exportReport` calling `POST /api/export`.
- **Live Interactive HTML & JSON Export (`frontend/src/utils/exportGraph.ts`, `frontend/src/App.tsx`)**:
  - Enabled **Interactive HTML** (`aura-codeviz.html`) and **Download JSON** (`aura-codeviz.json`) alongside client-side **Download SVG** and **Download PNG**, closing the export dropdown automatically after selection.
- **Auto-Expanding Playback & Live Telemetry (`frontend/src/store/useWorkspaceStore.ts`, `SkillTreeCanvas.tsx`, `PlaybackBar.tsx`)**:
  - `selectStep()` now auto-expands collapsed ancestor nodes so active executing nodes and `FlowingEdge` traveling light beads remain visible as execution enters loops and branches.
  - Added live step telemetry pills (`L<line> · <CPU stage> · <RAM bytes> · <frag%>`) and Before/After delta badges (`Δ steps · Δ RAM`) in `PlaybackBar.tsx`, plus active-step node glow in `SkillTreeCanvas.tsx`.
- **Schema-Driven Input Lab (`frontend/src/components/controls/InputTweakerPanel.tsx`)**:
  - Added interactive controls for every preset widget (`number_array` chips, `number_slider`, `stack_queue_ops` Push/Pop/Enqueue/Dequeue buttons, `heap_ops` `malloc`/`realloc`/`free` controls, `select`, `number`, `string`) synchronized with the Raw JSON editor and Reset Defaults button.
- **Zero-Error Static Assets (`frontend/index.html`)**:
  - Added an inline SVG favicon so Chromium logs zero 404 console errors.

---

## 2. What It Does (Capabilities & Built-In Presets)

AURA CodeViz automatically parses source code into a navigable Skill Tree, computes upstream/downstream dependency impacts, safely runs Python and C code step-by-step in an isolated sandbox, and lets users scrub execution and export artifacts:

| Preset ID | Language | Entry / Files | Interactive Inputs & Visualization Focus |
| :--- | :--- | :--- | :--- |
| `binary-search-lab` | Python | `binary_search.py` | Editable sorted `arr` chips + target `key` slider; traces `low`/`mid`/`high` stack frames and live CPU `ZF`/`LT`/`GT` flags. |
| `stack-queue-sim` | Python | `stack_queue.py` | One-click `push:<val>`, `pop`, `enqueue:<val>`, `dequeue` builder; inspects live LIFO/FIFO heap allocations. |
| `c-dynamic-memory` | C | `heap_lab.c` | Interactive `malloc`, `calloc`, `realloc`, `free` builder; deterministic 4096-byte virtual heap (`0x1000+`, 8B aligned), move-on-realloc, `fragmentation_pct`, and exit leak detection (`c_vm`). |
| `sorting-bottleneck` | Python | `sorting_lab.py` | Editable `arr` + algorithm selector (`both` / `bubble` / `quick`); compares $O(n^2)$ BubbleSort vs $O(n \log n)$ QuickSort hotspots and Before/After step/RAM deltas. |
| `order-transaction-app` | Python (4 files) | `api.py`, `auth.py`, `pricing.py`, `db.py` | Multi-file workflow showing cross-file `imports`, `calls`, and SQLite `uses_db` edges plus upstream/downstream impact highlighting. |
| `enterprise-multilang` | Java / COBOL / FORTRAN | `OrderService.java`, `payroll.cob`, `matrix.f90` | Multi-language AST/paragraph/subroutine/SQL sink analysis proving extensible language architecture (`executable: false`). |

### Guarded Auto-Wiring for Upcoming Team Tracks
`backend/app/main.py` and `frontend/src/App.tsx` preserve clean auto-wiring boundaries so remaining Phase-1 tracks drop in without conflicts:
- **`Eshan` (Static Analyzer & Hardware UI)**: Drop `backend/app/routes/analyze.py` + `backend/app/analyzer/` to replace the fallback analyzer automatically; drop `frontend/src/components/hardware/HardwareVizPanel.tsx` to replace the `"Hardware unavailable"` drawer card via Vite `import.meta.glob`.
- **`Shashank` (Monaco Sync & Gemini AI)**: Drop `backend/app/routes/ai.py` + `backend/app/ai/` to auto-mount `/api/ai/*` routes; drop `frontend/src/components/editor/CodeEditorPanel.tsx` and `frontend/src/components/ai/{AIChatPanel,BottleneckPanel}.tsx` to light up the Inspector tabs automatically.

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
docker build -t aura-sandbox:phase1 -f docker/Dockerfile.sandbox .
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
Covers health/CORS, 6-preset catalog, Binary Search trace + CPU flags, Stack & Queue simulator, C virtual heap `0x1000+` (`malloc`/`realloc`/`free`/fragmentation/leaks), BubbleSort vs QuickSort bottleneck ranking, 4-file Order App execution, Python/C infinite-loop `max_steps` safety, blocked unsafe Python imports, WebSocket streaming + invalid payload handling, HTML/JSON export, sample fixtures, stable node IDs, and multi-language `/api/analyze` + `/api/analyze/impact`.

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

```text
*   (HEAD -> main) docs & integration: resolve merged issues, wire /api/analyze fallback & interactive HTML export
*   Merge branch 'Jeevan' into main: AURA CodeViz frontend workbench, Skill Tree canvas & playback controls
|\
| * 316889f (origin/Jeevan, Jeevan) feat(frontend): establish AURA CodeViz workbench foundation
* | Merge branch 'Punith' into main: contracts, FastAPI gateway, sandbox engines, export API & verification
|\ \
| |/
|/|
| * 8055f87 (origin/Punith, Punith) feat(phase1): add frozen contracts, safe sandbox, C heap VM, export API, and verification
|/
* 5f224ef (origin/main, origin/HEAD) Initial commit
```
