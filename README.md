# Vector — Interactive Code, Memory & CPU Workbench

**CODERED'26 · UNISYS PS-02 · Built by Team AURA**  
*Punith P Gowda (Team Lead) · Jeevan M · Shashank P · Eshan Pereira*

---

## What Is Vector? (In Simple Words)

Think about how students and developers usually try to understand code today:
- **Videos** explain concepts nicely, but you cannot click around or test your own inputs.
- **Static flowcharts** (Mermaid, GitDiagram) draw boxes and arrows, but nothing moves and nothing shows what happens inside RAM or the CPU.
- **Heavy AI code graphs** often dump cluttered spiderwebs of nodes, and sometimes guess links that do not exist in the real code.

**Vector** solves that by combining a **real, deterministic code engine** with an **interactive, game-like workbench**:
1. Pick a built-in project (or paste your own source code).
2. Vector parses the real syntax tree and dependency graph — **zero fake edges or guessing**.
3. Tweak live inputs (array numbers, search keys, `malloc`/`realloc`/`free` steps) or edit code directly.
4. Press **Run Sandbox** and watch execution pulses flow node-by-node across the Skill Tree while synchronized panels show **what the Stack, Virtual Heap (`0x1000+`), 5-stage CPU Pipeline, and Monaco Editor are doing at that exact step**.
5. Ask the grounded AI Assistant plain-English questions, spot slow lines/leaks, or download self-contained reports (`SVG`, `PNG`, `Interactive HTML`, `JSON`).

---

## The Story So Far: What Has Happened Till Now

All four Phase-1 tracks have been built, merged onto `main`, debugged end-to-end, and verified with automated tests and a live headless Chromium browser walkthrough.

Here is the plain timeline of how Vector came together:

1. **Foundation & Shared Contracts (`Punith` — Phase-1 Backbone)**
   - Locked shared data schemas (`contracts/schemas.py`, `contracts/types.ts`, `contracts/sample_fixtures.py`) so every teammate's backend and frontend modules speak the exact same JSON format without merge surprises.
   - Built the FastAPI gateway, 6 interactive demo presets, WebSocket execution streaming, single-file Interactive HTML & JSON export routes, Python isolated tracer (`tracemalloc` + `sys.settrace`), deterministic 4096-byte C Virtual Heap/CPU VM, and `scripts/verify_phase1.py`.

2. **Interactive Workbench, Skill Tree & Input Lab (`Jeevan` — Phase 1 to Phase 7)**
   - Built the React 18 + TypeScript + Vite workbench, Zustand state store, runtime API validator, Dagre-laid-out `@xyflow/react` progressive Skill Tree (starts clean and expands branch-by-branch instead of dumping every node at once), animated `FlowingEdge` pulses, schema-driven Input Lab (`InputTweakerPanel`), Playback Bar, `SourceImport` (*Analyze source* paste dialog), Crisp `viewportSvg` SVG/PNG exporter, and release readiness suite.

3. **Bidirectional Monaco Editor & Smart AI (`Shashank`)**
   - Integrated Monaco (`CodeEditorPanel`) with true two-way sync: clicking a graph node jumps/highlights its exact lines in code, clicking lines selects the narrowest matching node, and playback moves an amber execution cursor across files.
   - Built the Before/After Diff & runtime-delta modal (`CodeDiffModal`), compact anti-hallucination Context Packer (`context_packer.py`), Gemini + deterministic offline fallback AI services (`chat`, `group`, `bottlenecks`, `explain-diff`), and clickable citation pills that jump straight into the editor and graph.

4. **Multi-Language Exact Analyzer & Live Hardware Visualizers (`Eshan`)**
   - Replaced the fallback analyzer with the full pluggable `BaseLanguageAdapter` registry supporting **Python, C, Java, FORTRAN, and COBOL**, plus the NetworkX upstream/downstream `impact_map` engine.
   - Built `HardwareVizPanel` (`RamVisualizer`, `CpuPipelineVisualizer`, and clickable `MemoryTimelineChart`) wired to the exact same `currentStepIndex` as the graph and Monaco editor.

5. **Integration Fixes & Security Hardening Done Together on `main`**
   Once all four branches were combined, real integration testing caught subtle issues that we fixed right away:
   - **Fail-Closed Python Docker Sandbox (`docker_executor.py`, `runner.py`, `presets.py`)**: Removed silent host-subprocess fallback when `mode="docker"` is requested. Docker failures/timeouts now return structured error codes cleanly; container runs enforce `--network=none`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--user 1001:1001`, read-only rootfs + bounded `/tmp`, CPU/memory/PID/ulimit caps, container cleanup (`docker rm -f`), and bounded stdout (`32,768` chars). Edited/untrusted Python is blocked from host `local_isolated` mode and requires Docker, while unmodified built-in Python presets can run locally (`mode="auto"`) when Docker is absent.
   - **HTML Export XSS Hardening & Vector Branding (`export.py`)**: Caller-supplied `svg_markup` is ignored so arbitrary `<svg onload>`/`<script>`/`<foreignObject>`/`javascript:` payloads can never enter exported reports (server-side SVG renders safely every time). Replaced inline `onclick`/`oninput` attribute string interpolation around impact IDs with safe DOM event listeners (`renderImpactList`) + CSP compatibility, and updated user-facing export branding to **Vector · Team AURA**.
   - **Editor ↔ Workspace Debounce & Safety Gate Sync (`CodeEditorPanel.tsx`, `useWorkspaceStore.ts`, `App.tsx`)**: Shortened editor debounce to `150 ms`, added `flushPendingEdits()` before Run/Export/Preset switches, discarded stale drafts from old presets, eliminated editor↔graph selection echo loops, and wired `canRunSandbox` / `runDisabledReason` so `"Test Edit in Sandbox"` obeys the same workspace Docker safety gate as the top bar.
   - **AI Cancellation & Workspace Revision Scoping (`aiSessionStore.ts`, `AIChatPanel.tsx`, `BottleneckPanel.tsx`, `CodeDiffModal.tsx`)**: Added `AbortController` cancellation + `revision` scoping tied to `clearChat()` and workspace preset changes so slow AI replies from an old preset can never leak into a newly opened workspace.
   - **Multi-Language Graph & Edge Deduplication Fixes (`graph_builder.py`, `base_adapter.py`, `python_adapter.py`, `cobol_adapter.py`, `qa_service.py`)**:
     - Fixed duplicate projected edge IDs (`e-matrix-3`) in `_filter_by_abstraction()` that broke `enterprise-multilang` Level-2 topology validation in the browser.
     - Prevented false `DB Sink` nodes on `api.py:save_order`, connected `db.save_order` `uses_db` edges and COBOL `CALL "AUDITLOG"` external nodes cleanly, restored C Level 1 < Level 2 < Level 3 progression, and refined AI stop-words/sorting for COBOL dependency questions.

---

## Languages & Tech Stack Used

### Languages in the Repo & Supported by Vector
| Language | Where / How It Is Used |
| :--- | :--- |
| **Python 3.11+ (verified 3.14)** | FastAPI backend, API routes, Tree-sitter + NetworkX analyzers, sandbox tracer, C virtual machine, AI services, and 4 built-in Python labs. |
| **TypeScript (~5.9) & TSX** | Strictly typed React 18 UI, `@xyflow/react` skill tree, Zustand stores, runtime contract validation, Monaco wrapper, and Vitest suite. |
| **HTML5 & CSS3 (Tailwind + custom CSS)** | Dark workbench layout (`#0B0E14` / `#131822` / `#22D3EE`), standalone exported HTML reports, SVG edge animations. |
| **C** | Analyzed via `tree-sitter-c` AND executed inside Vector's custom deterministic 4096-byte virtual heap & CPU VM (`c-dynamic-memory`). |
| **Java, FORTRAN, COBOL** | Parsed into multi-language AST/CFG/dependency & SQL/CALL graphs (`OrderService.java`, `matrix.f90`, `payroll.cob`) via `tree-sitter-java`, `tree-sitter-fortran`, and our deterministic COBOL parser. |

### Libraries & Tools (One Tool Per Job)
| Layer | Stack & Packages | Purpose |
| :--- | :--- | :--- |
| **Frontend UI & Graph** | **React 18.3**, **Vite 6**, **Tailwind CSS 3.4**, **`@xyflow/react` 12.8**, **`dagre` 0.8**, **`lucide-react`**, **`zustand` 5**, **`@monaco-editor/react` 4.7** | Interactive workbench, DAG layout, glowing animated edges, state management, bidirectional Monaco code editor & diff view. |
| **Client Export** | Custom **`viewportSvg.ts`** + HTML5 `<canvas>` | Captures only visible graph cards & edges cleanly into sharp `vector-viewport.svg` and `vector-viewport.png` without external DOM scraper fragility. |
| **Backend API** | **FastAPI >=0.115**, **Uvicorn >=0.32**, **Pydantic v2 >=2.9**, **WebSockets >=13**, **python-dotenv**, **python-multipart** | REST + live `WS /api/ws/execute` streaming, CORS, strict request/response models, health & export endpoints. |
| **Code Parsing & Graphs** | **`tree-sitter` >=0.23**, **`tree-sitter-python`**, **`tree-sitter-c`**, **`tree-sitter-java`**, **`tree-sitter-fortran`**, Python **`ast`**, **`NetworkX` >=3.3** | Exact AST/CFG extraction, cross-file calls/imports/DB sinks, `nx.ancestors` / `nx.descendants` upstream & downstream impact analysis. |
| **Sandbox & Profiling** | **Docker Engine** (`python:3.11-slim` in `docker/Dockerfile.sandbox`), `python -I`, `sys.settrace`, `tracemalloc`, `time.perf_counter_ns`, custom C Heap/CPU VM | Fail-closed container execution for custom/edited Python, trusted preset fallback, per-line stack/heap/CPU capture, bottleneck ranking. |
| **Smart AI** | **`google-genai` >=1.0** (`gemini-2.5-flash` default) + deterministic offline template fallback | Context-packed grouping, workflow Q&A with clickable citations, bottleneck advice, and diff explanation even without an API key. |
| **Testing & Verification** | **`pytest` >=8.3**, **`httpx`**, **`Vitest`**, **`jsdom`**, **`tsc --noEmit`**, **`Playwright`** | Automated backend unit/API/WS checks (`62`), Phase-1 smoke script (`14`), frontend typecheck + unit/integration tests (`138`), and headless Chrome E2E. |

---

## Team Ownership & Quick Guide for Coding Agents

If a teammate or coding agent jumps into this repo, read these ground rules first:

1. **Frozen Contracts (`contracts/`)** — `contracts/schemas.py` (Python Pydantic v2) and `contracts/types.ts` (TypeScript mirror) are the single source of truth. `frontend/src/api/contracts.ts` re-exports from `contracts/types.ts`. Never change field names casually without updating both and running all backend + frontend suites.
2. **Module Boundaries by Owner**:
   - **Punith (Lead / Core Backend)**: `contracts/`, `docker/`, `scripts/`, `backend/app/{main.py,presets.py}`, `backend/app/routes/{execute.py,export.py}`, `backend/app/sandbox/`, `backend/tests/test_sandbox_and_api.py`.
   - **Jeevan (Workbench / Canvas / Controls)**: `frontend/src/{App.tsx,index.css}`, `frontend/src/api/`, `frontend/src/store/useWorkspaceStore.ts`, `frontend/src/components/{canvas,controls}/`, `frontend/src/components/teammatePanels.ts`, `frontend/src/utils/`, workbench/integration tests.
   - **Shashank (Editor & Smart AI)**: `backend/app/ai/`, `backend/app/routes/ai.py`, `backend/tests/test_ai_services.py`, `frontend/src/components/{editor,ai}/`, `frontend/src/__tests__/editor_and_ai.test.tsx`.
   - **Eshan (Analyzers & Hardware Viz)**: `backend/app/analyzer/`, `backend/app/routes/analyze.py`, `backend/tests/test_analyzer_and_languages.py`, `frontend/src/components/hardware/`, `frontend/src/__tests__/hardware_viz.test.tsx`.
3. **Important Integration Invariants (Agent Gotchas)**:
   - **Do NOT re-introduce host fallback inside Docker mode**: `runner.py` and `docker_executor.py` enforce fail-closed behavior (`mode="docker"` never falls back to `local_isolated`, and edited Python requires Docker).
   - **Keep `SourcePanel`, `HardwarePanel` & Workspace-Scoped AI Hooks Wired**: `App.tsx` passes `canRunSandbox={canRun}`, `runDisabledReason`, and `editDebounceMs={150}` to `SourcePanel` and `steps={hardwareSteps}` to `HardwarePanel`; `useWorkspaceStore` calls `flushPendingEdits()` before analysis/execution/export; AI panels scope requests via `workspaceBridge.ts` (`workspaceKey` + `sourceRevision`) so Run/Restart/playback never wipes chat while preset/source switches abort stale replies cleanly.
   - **Keep Graph Node & Edge IDs Globally Unique**: Any new adapter or abstraction filter rule in `graph_builder.py` must ensure unique `GraphEdge.id` values across projected edges; `validGraphTopology()` on the frontend rejects duplicate IDs.
   - **Keep HTML Export Free of Inline JS Handlers & Caller SVG**: Never interpolate dynamic node/impact IDs into `onclick="..."` or embed caller-supplied `svg_markup` inside `backend/app/routes/export.py`.
   - **Vitest / Node Environment Note**: Running `npm test -- --run` and heavy parallel processes simultaneously on low-pagefile Windows machines can trigger V8 zone OOM errors; run frontend and backend suites sequentially when local RAM/pagefile is tight.

---

## Built-In Labs & Core Features

| Preset / Feature | Language | What You Can Try Inside Vector |
| :--- | :--- | :--- |
| **`binary-search-lab`** | Python | Edit sorted `arr` chips + target `key`; watch `low`/`mid`/`high` stack variables and simulated `ZF`/`LT`/`GT` CPU flags update per step (HTTP & WebSocket). |
| **`stack-queue-sim`** | Python | Build interactive sequences (`push:10`, `pop`, `enqueue:7`, `dequeue`) and inspect LIFO/FIFO allocations step-by-step. |
| **`c-dynamic-memory`** | C | Queue `malloc`, `calloc`, `realloc`, and `free` actions; inspect contiguous `0x1000+` virtual heap blocks, move-on-realloc, `fragmentation_pct`, leak alerts at exit, and the 5-stage CPU pipeline (`FETCH` -> `WRITEBACK`). |
| **`sorting-bottleneck`** | Python | Switch between BubbleSort, QuickSort, or both; inspect ranked red/amber bottleneck lines, hot nodes, and Before/After optimization deltas. |
| **`order-transaction-app`** | Python (4 files) | Explore `api.py`, `auth.py`, `pricing.py`, and `db.py` cross-file `imports`, `calls`, and `uses_db` links; highlight upstream/downstream impact; ask AI questions and follow `[file:line]` citations. |
| **`enterprise-multilang`** | Java, COBOL, FORTRAN | Static multi-language AST/paragraph/subroutine + SQL/CALL dependency visualization (`Analysis only`). |
| **Paste Any Code (`Analyze source`)** | Python, C, Java, COBOL, FORTRAN | Paste custom code directly from the top bar to generate an interactive Skill Tree and HTML/JSON/SVG/PNG exports safely (`executable: false`). |

---

## Repository Layout

```text
VECTOR/
|-- .gitignore
|-- README.md                                   # You are here
|-- contracts/                                  # Frozen shared Python <-> TypeScript contracts & fixtures
|   |-- schemas.py                              # Pydantic v2 models + deterministic make_node_id()
|   |-- types.ts                                # Exact TypeScript mirror
|   `-- sample_fixtures.py                      # Deterministic Graph, Trace & AI test fixtures
|-- docker/
|   `-- Dockerfile.sandbox                      # Isolated non-root Python 3.11 Docker image
|-- scripts/
|   `-- verify_phase1.py                        # 14-check automated backend & contract smoke runner
|-- backend/                                    # FastAPI service (:8000)
|   |-- requirements.txt
|   |-- .env.example
|   |-- app/
|   |   |-- main.py                             # Gateway, CORS, GET /api/health, router wiring + fallback analyze
|   |   |-- presets.py                          # 6 built-in presets + trusted-preset source verifier
|   |   |-- routes/
|   |   |   |-- analyze.py                      # [Eshan] POST /api/analyze, POST /api/analyze/impact
|   |   |   |-- execute.py                      # [Punith] /api/presets, POST /api/execute, WS /api/ws/execute
|   |   |   |-- ai.py                           # [Shashank] /api/ai/chat, /group, /bottlenecks, /explain-diff
|   |   |   `-- export.py                       # [Punith] POST /api/export (hardened HTML & JSON reports)
|   |   |-- analyzer/                           # [Eshan] base_adapter, registry, 5 adapters, graph_builder, impact_engine
|   |   |-- sandbox/                            # [Punith] runner, docker_executor, python_tracer, c_memory_sim, bottleneck_profiler, fallback_analyzer
|   |   `-- ai/                                 # [Shashank] gemini_client, context_packer, grouping_service, qa_service, bottleneck_advisor, models
|   `-- tests/
|       |-- test_ai_services.py                 # 35 AI & context-packer tests
|       |-- test_analyzer_and_languages.py      # 4 multi-language adapter & NetworkX impact tests
|       `-- test_sandbox_and_api.py             # 23 sandbox, Docker fail-closed, VM, export security & API/WS tests
`-- frontend/                                   # React 18 + Vite UI (:5173, proxies /api -> :8000)
    |-- README.md                               # Frontend architecture & evaluation walkthrough
    |-- index.html, package.json, package-lock.json, tailwind.config.ts, tsconfig.json, vite.config.ts
    `-- src/
        |-- App.tsx, main.tsx, index.css
        |-- api/                                # client.ts, contracts.ts, streamExecution.ts
        |-- store/useWorkspaceStore.ts          # Central Zustand store + execution gate + playback
        |-- utils/                              # exportGraph.ts, viewportSvg.ts, workspaceCommands.ts
        |-- components/
        |   |-- teammatePanels.ts               # Safe glob loader & assistant reset coordinator
        |   |-- canvas/                         # SkillTreeCanvas, SkillNode, FlowingEdge, CanvasToolbar, graphLayout, graphModel
        |   |-- controls/                       # PresetSelector, SourceImport, InputTweakerPanel (+ inputs/), PlaybackBar, ExecutionDetails, ExportMenu, playbackClock
        |   |-- editor/                         # CodeEditorPanel, FileTabBar, CodeDiffModal, editorSync, pendingEdits, workspaceBridge
        |   |-- ai/                             # AIChatPanel, BottleneckPanel, ImpactSummaryCard, aiApi, aiSessionStore
        |   `-- hardware/                       # HardwareVizPanel, RamVisualizer, CpuPipelineVisualizer, MemoryTimelineChart
        `-- __tests__/                          # 13 Vitest suites (138 tests covering every module)
```

---

## API & WebSocket Quick Reference

Base URL: `http://127.0.0.1:8000` (Vite dev & preview on `http://127.0.0.1:5173` proxy `/api/*` and `/api/ws/*` automatically).

| Method & Endpoint | What It Does |
| :--- | :--- |
| `GET /api/health` | Reports backend status, `docker_available`, enabled `sandbox_modes`, and mounted routes (`analyze`, `execute`, `ai`, `export`). |
| `GET /api/presets` & `GET /api/presets/{id}` | Lists the 6 built-in presets with source files, default inputs, and Input Lab schemas. |
| `POST /api/analyze` | Runs Eshan's AST/Tree-sitter + NetworkX analyzer at `abstraction_level` `1 \| 2 \| 3` and returns `CodeGraphResponse`. |
| `POST /api/analyze/impact` | Returns upstream callers & downstream dependents (`ImpactEntry`) for any node ID. |
| `POST /api/execute` | Runs Python (`docker` or unmodified preset `local_isolated`) or C (`c_vm`) and returns trace steps, stack/heap/CPU states, and bottleneck reports. |
| `WS /api/ws/execute` | Streams live JSON frames (`started` -> `trace_step` -> `complete` or `error`) during execution. |
| `POST /api/ai/chat`, `/group`, `/bottlenecks`, `/explain-diff` | Shashank's Gemini-backed (and deterministic offline fallback) AI insights with verified `[file:line]` citations. |
| `POST /api/export` | Generates a downloadable, CSP-friendly single-file **Vector** Interactive HTML report (`Team AURA`) or structured JSON bundle. |

---

## How to Setup, Run & Test Locally (Windows PowerShell)

> *Linux / macOS note: use `python3`, `source .venv/bin/activate`, and `npm ci && npm run dev`.*

### 1. Start the Backend (`http://127.0.0.1:8000`)
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```
*(Optional: copy `backend\.env.example` to `backend\.env` and add `GEMINI_API_KEY=...` if you want live Gemini responses instead of deterministic offline fallback.)*

### 2. Start the Frontend (`http://127.0.0.1:5173`)
```powershell
cd frontend
npm ci
npm run dev
```
Open `http://127.0.0.1:5173` and wait for **Backend connected** in the top status bar.

### 3. Build Optional Docker Sandbox Image (On Docker-Installed Machines)
```powershell
docker build -t vector-sandbox:phase1 -f docker/Dockerfile.sandbox .
```

### 4. Run Full Verification Checks
```powershell
# Backend tests (62 tests across sandbox, multi-lang analyzer, and AI services)
cd backend
python -m pytest tests/ -v

# 14-check automated Phase-1 E2E API/WS/export smoke test
cd ..
python scripts/verify_phase1.py

# Frontend strict TypeScript check, Vitest (13 files / 138 tests), and Vite production build
cd frontend
npm run typecheck
npm test -- --run
npm run build
```

---

## What Work Still Remains to Finalize Phase-1 & Submit (By Whom)

All core code, unit tests, integration tests, and security fixes are complete on `main`. Here is the exact final checklist remaining before submitting Phase-1 cleanly:

| # | Remaining Task | Owner(s) | Why It Matters & How to Close It |
| :--- | :--- | :--- | :--- |
| **1** | **Verify Real Docker Container Execution on a Docker-Enabled Machine** | **Punith** | Docker Engine is not installed on the integration PC where tests were run (`docker_available: false`), so Docker fail-closed checks and Binary Search container runs were verified with mocked subprocess tests. On the demo/Docker machine: run `docker build -t vector-sandbox:phase1 -f docker/Dockerfile.sandbox .`, start the backend, confirm `/api/health` shows `"docker_available": true`, and execute an edited Python snippet live inside the container. |
| **2** | **Optional Live Gemini API Key Smoke Test** | **Shashank** | Deterministic offline fallback (`ai_mode="deterministic_fallback"`) passes 100%, and Gemini response handling is unit-tested cleanly. Add a real `GEMINI_API_KEY` to `backend/.env` (untracked — never commit keys!) and test one live `/api/ai/chat`, `/group`, and `/bottlenecks` run so the UI displays the `Gemini` badge during the demo if internet is available. |
| **3** | **Fresh-Machine Clean Install & E2E Hardware UI Sanity Pass** | **Eshan + Jeevan** | Pull latest `main` onto the exact laptop that will present to judges, do a clean `pip install -r backend/requirements.txt` and `npm ci` in `frontend/`, then walk through all 6 presets (`binary-search-lab` REST & WS, `stack-queue-sim`, `c-dynamic-memory` + Hardware RAM/CPU timeline scrubbing, `sorting-bottleneck`, `order-transaction-app` + AI/Diff, `enterprise-multilang` + `Analyze source`) and download all 4 exports (`SVG`, `PNG`, `HTML`, `JSON`). |
| **4** | **Git Branch Housekeeping & Clean Repo Check** | **Punith** | Verify `git status` is clean, no secret files (`backend/.env`), node artifacts, or local databases are committed, and confirm all teammate branches (`Punith`, `Jeevan`, `Shashank`, `Eshan`) match `main` cleanly if grading checks repo branches. |
| **5** | **Finalize Phase-1 Submission Assets (PPT, Screenshots & 5-Min Demo Script)** | **All Team AURA (`Punith`, `Jeevan`, `Shashank`, `Eshan`)** | Update hackathon slides/submission doc to reflect the final **Vector · Built by Team AURA** branding (replacing any leftover `AURA CodeViz` titles), capture crisp screenshots / screen recording of all 5 demo stages, and align on the 5-minute presentation script mapping every feature to the 9 UNISYS PS-02 constraints. |
