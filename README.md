## Vector 2.0 prototype

[Open the live demo](https://vector-codered-26.vercel.app) or see the [source and setup](vector-2.0/README.md) and [judge walkthrough](vector-2.0/AURA-Demo.md). Run npm ci and npm run dev from the vector-2.0 directory. The original workbench is documented below.

---

# Vector — Interactive Code Intelligence

**Built by Team AURA** · CODERED'26 · UNISYS Problem Statement PS-02
*Punith P Gowda (Team Lead) · Jeevan M · Eshan Pereira · Shashank P*

---

## 1. Project Overview

**Vector** is an interactive code intelligence, architecture mapping, sandboxed execution, and virtual hardware-visualization workbench. It transforms multi-file source code into a progressively explorable Skill Tree, lets users edit source or tweak structured inputs in real time, animates execution step-by-step alongside synchronized Stack/Virtual Heap/CPU pipeline panels, provides grounded natural-language Q&A with clickable source citations, and exports standalone SVG, PNG, Interactive HTML, and JSON reports.

## 2. Official PS-02 Problem Statement Summary

UNISYS PS-02 challenges teams to move beyond static text editors and opaque code generators by building a visual code-understanding platform covering nine core capabilities:
1. Automatic visualization directly from source code.
2. Interactive progressive drill-down across abstraction levels.
3. Cross-file code dependency & impact mapping.
4. Dynamic workflow & runtime visualization.
5. Natural-language code understanding grounded in the codebase.
6. Bidirectional synchronization between code and visual nodes.
7. Intelligent simplification and semantic grouping.
8. Pluggable multi-language extensibility.
9. Portable exports for technical documentation and reviews.

## 3. Problem Being Solved

Developers and students inspecting unfamiliar codebases face fragmented tooling:
- **Static diagram tools** generate dead boxes without showing how data, call stacks, or memory evolve during execution.
- **Unbounded LLM graph generators** hallucinate symbols, lines, and relationships that do not exist in the AST.
- **Dumping an entire AST/call graph at once** overwhelms users with unreadable node hairballs.
- **Executing untrusted or edited code naively** creates severe host-security risks unless sandboxed fail-closed.

## 4. Proposed Solution

Vector unifies **deterministic Tree-sitter + NetworkX static analysis**, **isolated sandbox execution (Docker for Python, deterministic Virtual Heap/CPU VM for C)**, **progressive Dagre-laid-out Skill Tree visualization**, **two-way Monaco editor synchronization**, **strictly grounded Gemini + offline fallback AI**, and **hardened exports** inside a graphite-and-muted-teal single-page workbench backed by canonical shared Pydantic/TypeScript contracts.

## 5. Main Features

- **Automatic multi-language AST & CFG extraction** (`Python`, `C`, `Java`, `COBOL`, `FORTRAN`).
- **Progressive Skill Tree (`@xyflow/react` + `dagre`)** across three abstraction levels: **Architecture** (Level 1), **Functions** (Level 2), and **Statements** (Level 3), with root pagination, branch expansion, Symbols explorer, semantic Group directory, contextual search, and minimap.
- **Transitive Upstream & Downstream Impact Analysis** powered by `NetworkX` (`nx.ancestors` / `nx.descendants`).
- **Schema-Driven Input Lab** supporting 9 widget types (`number_array`, `number_slider`, `stack_queue_ops`, `heap_ops`, `select`, `number`, `string`, `boolean`, `json`) plus Interactive and Advanced JSON editing.
- **Pasted-Source Static Analysis** (`Analyze source`) across all 5 languages (`executable: false` for safety).
- **Bidirectional Monaco Editor & Code Diff Modal** with 150 ms edit debounce, centralized draft flushing before Run/Export/Preset switch, Node↔Code highlighting, and Before/After optimization comparison.
- **Execution Playback & Animation** over both **HTTP REST** and **WebSocket** (`WS /api/ws/execute`) with play/pause, timeline scrubbing, speed control (`0.25×`–`4×`), Follow Execution, History, Output, and Compare drawers.
- **Synchronized Virtual RAM & Simulated CPU Visualizer** (`0x1000+` first-fit 8-byte aligned virtual heap, stack frames, leak/fragmentation metrics, 5-stage CPU pipeline, registers, `ZF/LT/GT` flags, clickable memory timeline).
- **Grounded Smart AI Assistant & Bottleneck Advisor** using `gemini-2.5-flash` when configured, with automatic deterministic fallback and strict citation filtering against real `GraphNode`s.
- **Hardened Multi-Format Exports**: native crisp `SVG`, `PNG`, zero-dependency standalone `Interactive HTML` (server-rendered SVG + `Map`/`Object.hasOwn` lookups + CSP), and structured `JSON`.

## 6. Actual Architecture

```mermaid
flowchart LR
    UI["React 18 + Vite Workbench (:5173)<br/>SkillTreeCanvas · InputLab · Monaco · HardwareViz · AI Panel"]
    Proxy["Vite Dev / Preview Proxy (/api -> :8000, /api/ws -> ws://:8000)"]
    API["FastAPI Gateway (:8000)<br/>main.py + CORS + Health Capability Probe"]

    Analyze["/api/analyze & /impact<br/>Tree-sitter Adapters + NetworkX"]
    Exec["/api/execute & WS /api/ws/execute<br/>Concurrency Semaphore (4) + Runner"]
    Docker["Docker Sandbox (vector-sandbox:phase1)<br/>--network=none · --cap-drop=ALL · --read-only<br/>UID 1001 · 128MiB · 0.5 CPU · 64 PIDs"]
    CVM["C Virtual Heap & CPU VM<br/>Tree-sitter C AST · 4096B Heap (0x1000+)"]
    AI["/api/ai/*<br/>ContextPacker + Citation Validator<br/>Gemini 2.5 Flash / Deterministic Fallback"]
    Export["/api/export<br/>Hardened HTML (Server SVG + Map) & JSON"]

    UI --> Proxy --> API
    API --> Analyze
    API --> Exec
    Exec -->|Python| Docker
    Exec -->|C| CVM
    API --> AI
    API --> Export
```

## 7. Technology Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 18.3, TypeScript ~5.9, Vite 6, Tailwind CSS 3.4, Zustand 5, `@xyflow/react` 12.8, `dagre` 0.8.5, `@monaco-editor/react` 4.7, `lucide-react` |
| **Client Export** | Native `viewportSvg.ts` SVG serializer + HTML5 `<canvas>` PNG rasterizer |
| **Backend API** | Python 3.11+, FastAPI >=0.115, Uvicorn >=0.32, Pydantic v2 >=2.9, WebSockets >=13, `python-dotenv` |
| **Static Analysis** | `tree-sitter` >=0.23, `tree-sitter-python`, `tree-sitter-c`, `tree-sitter-java`, `tree-sitter-fortran`, Python `ast`, `NetworkX` >=3.3 |
| **Sandbox & VM** | Docker Engine (`python:3.11-slim`), `python -I`, `sys.settrace`, `tracemalloc`, custom C VirtualHeap & CPU VM |
| **AI Services** | `google-genai` >=1.0 (`gemini-2.5-flash` default) + deterministic grounded fallback |
| **QA & CI** | `pytest`, `httpx`, `Vitest`, `jsdom`, `tsc --noEmit`, GitHub Actions (`ubuntu-latest` with Docker) |

## 8. Repository Structure

```text
VECTOR/
├── .github/workflows/ci.yml           # Backend unit, frontend, & real Docker CI pipeline
├── .gitignore
├── README.md
├── contracts/
│   ├── schemas.py                     # Canonical Pydantic v2 models, path/size validators & make_node_id()
│   ├── types.ts                       # TypeScript mirror of contracts/schemas.py
│   └── sample_fixtures.py             # Deterministic Graph, Trace & AI fixtures
├── docker/
│   └── Dockerfile.sandbox             # Non-root UID 1001 python:3.11-slim sandbox image
├── scripts/
│   ├── verify_phase1.py               # 14-check automated backend & contract smoke runner
│   ├── start_vector.ps1               # Windows reproducible startup script (docker | guarded)
│   └── start_vector.sh                # Linux/macOS reproducible startup script (docker | guarded)
├── backend/
│   ├── .env.example                   # Safe configuration template (no secrets)
│   ├── pytest.ini                     # Registers docker_integration pytest marker
│   ├── requirements.txt
│   ├── app/
│   │   ├── main.py                    # FastAPI gateway, CORS, /api/health capability & startup probe
│   │   ├── presets.py                 # 6 built-in presets & exact server-side trust verification
│   │   ├── routes/
│   │   │   ├── analyze.py             # POST /api/analyze, POST /api/analyze/impact
│   │   │   ├── execute.py             # /api/presets, POST /api/execute, WS /api/ws/execute
│   │   │   ├── ai.py                  # /api/ai/chat, /group, /bottlenecks, /explain-diff
│   │   │   └── export.py              # POST /api/export (hardened HTML & JSON)
│   │   ├── analyzer/                  # BaseLanguageAdapter, registry, 5 adapters, graph_builder, impact_engine
│   │   ├── sandbox/                   # runner, docker_executor, python_tracer, c_memory_sim, bottleneck_profiler
│   │   └── ai/                        # gemini_client, context_packer, grouping_service, qa_service, bottleneck_advisor
│   └── tests/
│       ├── test_ai_services.py
│       ├── test_analyzer_and_languages.py
│       ├── test_sandbox_and_api.py
│       └── test_docker_integration.py # Real container isolation & Python execution suite
└── frontend/
    ├── README.md
    ├── index.html                     # Graphite theme & Vector V favicon
    ├── package.json / package-lock.json
    ├── vite.config.ts                 # Dev & preview pinned on 127.0.0.1:5173 with /api proxy
    └── src/
        ├── App.tsx / index.css        # Graphite & muted teal workbench, collapsible Inspector, 54px topbar
        ├── api/                       # client.ts, contracts.ts, streamExecution.ts
        ├── store/useWorkspaceStore.ts # Central Zustand store, capability gate & playback
        ├── utils/                     # exportGraph.ts, viewportSvg.ts, workspaceCommands.ts
        └── components/
            ├── canvas/                # SkillTreeCanvas, SkillNode, FlowingEdge, CanvasToolbar, graphLayout, graphModel
            ├── controls/              # PresetSelector, SourceImport, InputTweakerPanel (+ inputs/), PlaybackBar, ExportMenu
            ├── editor/                # CodeEditorPanel, FileTabBar, CodeDiffModal, editorSync, pendingEdits, workspaceBridge
            ├── ai/                    # AIChatPanel, BottleneckPanel, ImpactSummaryCard, aiApi, aiSessionStore
            └── hardware/              # HardwareVizPanel, RamVisualizer, CpuPipelineVisualizer, MemoryTimelineChart
```

## 9. Multi-Language Analyzer Explanation

`backend/app/analyzer/registry.py` maps file extensions and explicit language overrides to pluggable `BaseLanguageAdapter` implementations:
- **Python (`python_adapter.py`)**: Uses Python `ast` / Tree-sitter to extract modules, classes, functions, branches, loops, calls, SQL/HTTP sinks, and cross-file imports.
- **C (`c_adapter.py`)**: Uses `tree-sitter-c` for functions, loops, conditionals, calls, and `malloc`/`calloc`/`realloc`/`free` structures.
- **Java (`java_adapter.py`)**: Uses `tree-sitter-java` for classes, methods, loops, branches, calls, JDBC/SQL calls, and SQL string declarations (`INSERT`/`SELECT`/`UPDATE`/`DELETE`/`CREATE TABLE`) linked via `uses_db`. *(Static analysis only — not executed natively.)*
- **FORTRAN (`fortran_adapter.py`)**: Uses `tree-sitter-fortran` (filtering unnamed keyword tokens) for `PROGRAM`, `SUBROUTINE`, `FUNCTION`, `DO` loops, `IF` branches, and `CALL`s. *(Static analysis only — not executed natively.)*
- **COBOL (`cobol_adapter.py`)**: Deterministic COBOL parser extracting `PROGRAM-ID`, `PROCEDURE DIVISION` paragraphs, `PERFORM`, `IF`, `EXEC SQL` (`uses_db`), and external `CALL` nodes (`ext:*`). *(Static analysis only — not executed natively.)*

`graph_builder.py` links cross-file imports/calls, computes transitive upstream/downstream dependencies via `NetworkX` (`impact_engine.py`), deduplicates projected edge IDs across abstraction levels 1–3, and preserves global node ID uniqueness.

## 10. Interactive Graph Engine

- **Progressive projection (`graphModel.ts`)**: Starts from root nodes and reveals children only when expanded (`Expand subtree`, node `+` toggle, search match reveal, or Follow Execution), capping initial roots (`12`) with `Show more roots` pagination.
- **Dagre auto-layout (`graphLayout.ts`)**: Recomputes top-to-bottom (`TB`) or left-to-right (`LR`) layouts using actual measured card dimensions.
- **Navigation tools**: Symbols explorer popover (`Escape` dismisses), Group directory, Legend, Minimap, Breadcrumb hierarchy, Upstream/Downstream/Both impact filter, and edge flow animations (`FlowingEdge.tsx`).

## 11. Sandbox Execution Architecture

Vector enforces **fail-closed** separation between static analysis, Python sandboxing, and C VM simulation:
1. **Frontend Execution Capability Gate (`useWorkspaceStore.ts`, `workspaceCommands.ts`)**: Both the topbar **Run Sandbox** button and Monaco's **Test Edit in Sandbox** share `executionRestriction()`. Python execution is enabled **only** when `/api/health` confirms `docker_available: true`, `sandbox_startup_verified: true`, and `"docker"` in `sandbox_modes`. Whenever Docker is unavailable, Python execution fails closed with a clear explanation while C VM, static analysis, AI, and exports stay available.
2. **Backend Docker Sandbox (`docker_executor.py`, `docker/Dockerfile.sandbox`)**:
   - `mode="docker"` and untrusted/edited Python **never** fall back to host execution.
   - `check_docker_availability(verify_startup=True)` verifies Docker CLI, running daemon (`docker info` with `stdin=DEVNULL` and `4.0s` probe timeout for Windows Docker Desktop compatibility), `vector-sandbox:phase1` image (`docker image inspect`), and an actual hardened `docker run --rm ...` startup probe.
   - Containers run with `--network=none`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--user 1001:1001`, `--memory=128m`, `--memory-swap=128m`, `--cpus=0.5`, `--pids-limit=64`, `--ulimit nofile=64:64`, `--ulimit fsize=1048576:1048576`, `--read-only`, `--tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m`, and `:ro` mounted harness.
   - Combined `stdout + stderr` output is bounded **during stream capture** via `_run_bounded_process` (`Popen` chunked readers with shared lock/byte counter): exceeding `MAX_DOCKER_OUTPUT_BYTES` (`4 MiB`) or `SANDBOX_TIMEOUT_SEC` (`5.0s`) kills the process and runs `docker rm -f <container>` immediately.
   - `HARNESS_SCRIPT` validates JSON input, rejects `..`/absolute paths via `os.path.commonpath`, enforces AST import/builtin allowlists (`_SAFE_STDLIB`), skips side-effecting calls during comparison flag inspection, caps user stdout/stderr at `32,768` chars, and cleans temporary directories via `shutil.rmtree` in `finally`.
3. **API Server Trusted Preset Mode**: `runner.py` allows `local_isolated` (`python -I`) **only** for exact byte-for-byte built-in preset matches verified by `is_trusted_preset_source()` when `SANDBOX_MODE=auto` and called directly over API/CLI tests (never for edited/custom Python, and completely disabled when `SANDBOX_MODE=docker` or from the frontend UI).

## 12. WebSocket Execution Flow

`WS /api/ws/execute` streams structured frames (`contracts/schemas.py`):
1. Client sends `ExecuteRequest` JSON (optionally wrapped with `stream_delay_ms`, clamped safely to `0..500 ms`).
2. Server validates payload (`1003` + `WsErrorMessage` on error) and acquires the execution concurrency slot (`MAX_CONCURRENT_EXECUTIONS=4`, returning `concurrency_limit` + `1013` if saturated).
3. Server yields `{"type": "started", "sandbox_mode": ..., "entry_file": ...}`.
4. Server yields `{"type": "trace_step", "step": ...}` incrementally as playback receives live steps (`streamExecution.ts`).
5. Server yields `{"type": "complete", "trace": ...}` and closes (`1000`), releasing the concurrency slot in `finally` even on disconnect.

## 13. Virtual RAM and Simulated CPU

- **C Virtual Heap & CPU VM (`c_memory_sim.py`)**: Interprets Tree-sitter C AST and interactive `heap_ops` over a contiguous **4,096-byte virtual heap (`0x1000`–`0x2000`)** with first-fit allocation and 8-byte alignment. Tracks `allocated`, `reallocated` (grow-in-place or move + retire old), `freed`, `leaked`, `fragmentation_pct`, `malloc(8192)` OOM errors, and catches **double-free** (`free(p); free(p)`) and realloc-after-free while allowing valid C `free(NULL)` no-ops.
- **Python Memory & CPU Tracing (`python_tracer.py`)**: Uses `sys.settrace` + `tracemalloc` (adjusting for tracer overhead) and AST instruction decoding to populate `RamState` and `CpuState`.
- **Important Clarification**: Displayed heap addresses (`0x1000+` in C VM, `0x2000+` in Python) and CPU pipeline stages (`FETCH` -> `DECODE` -> `EXECUTE` -> `MEMORY` -> `WRITEBACK`), registers, `ZF/LT/GT` flags, and `line_time_us` are **deterministic virtual/simulated visualizations**, not physical hardware counters or raw OS memory addresses.

## 14. Grounded AI Assistant

- `context_packer.py` serializes compact node IDs, impact summaries, capped code snippets (<=60 lines), and hotspots within strict prompt budgets.
- `gemini_client.py` calls Google `gemini-2.5-flash` (configured via `GEMINI_API_KEY`) using JSON-mode prompts and lazy SDK loading.
- `qa_service.py` enforces **language-scoped grounding** (e.g. COBOL questions rank and cite `payroll.cob`, dropping out-of-scope citations) and drops any citation referencing non-existent files/nodes.
- Whenever `GEMINI_API_KEY` is unset, invalid, offline, or times out, Vector falls back cleanly to **deterministic template synthesis** and truthfully displays the **`Offline fallback`** badge (`ai_mode="deterministic_fallback"`). Fallback output is never labeled as Gemini.

## 15. Export Functionality

- **SVG (`vector-viewport.svg`)** & **PNG (`vector-viewport.png`)**: Built client-side by `viewportSvg.ts` from measured visible graph cards and edge paths using the active theme `--canvas` background (`#15171A`), escaping text safely with zero `foreignObject` or external scripts.
- **Interactive HTML (`<title>.html`)**: Rendered server-side by `POST /api/export` (`export.py`) with zero external CDN dependencies. Caller-supplied `svg_markup` is always ignored; the server draws its own SVG, serializes `REPORT` JSON safely (`\u003c`, `\u003e`, `\u0026`), uses `new Map(...)` and `Object.hasOwn(...)` for prototype-safe node/file/impact lookup, attaches DOM event listeners instead of inline `onclick` attributes, and injects a strict CSP `<meta>` on download.
- **JSON (`<title>.json`)**: Full bundle containing `product: "Vector"`, `attribution: "Team AURA"`, `graph`, `trace`, and `files`.

## 16. Six Interactive Presets

| Preset ID | Language | Capabilities |
| :--- | :--- | :--- |
| `binary-search-lab` | Python | Array + target slider (`arr`, `key`); trace `low`/`mid`/`high`, CPU flags (`LT`/`GT`/`ZF`), REST & WebSocket |
| `stack-queue-sim` | Python | Ordered `push:<val>`, `pop`, `enqueue:<val>`, `dequeue` ops; LIFO/FIFO + underflow inspection |
| `c-dynamic-memory` | C (`c_vm`) | `malloc`, `calloc`, `realloc`, `free` ops; `0x1000+` virtual heap, fragmentation, leaks, double-free errors |
| `sorting-bottleneck` | Python | `bubble`, `quick`, or `both` on integer arrays; ranked hotspots & Before/After comparison |
| `order-transaction-app` | Python (4 files) | `api.py` -> `auth.py` -> `pricing.py` -> `db.py` (`sqlite3`); cross-file impact & AI workflow citations |
| `enterprise-multilang` | Java, COBOL, FORTRAN | Static multi-language AST/CFG, Java SQL `uses_db`, COBOL `EXEC SQL`/`CALL`, FORTRAN `DO`/`CALL` (`Analysis only`) |

## 17. Prerequisites

- **Python**: 3.11+ (verified on Python 3.11 in CI and Python 3.14.2 on Windows)
- **Node.js & npm**: Node 22.12+ or 24 LTS (verified on Node v24.11.1, npm 11.6.2)
- **Docker Engine** *(required for live Python sandbox execution)*:
  - Windows: WSL2 + Docker Desktop (Linux container backend)
  - Linux: Docker Engine / Docker Desktop with running daemon and user permission to access Docker

## 18. Windows Setup

```powershell
# 1. Install Python 3.11+, Node.js 24 LTS, and (for Python execution) WSL2 + Docker Desktop:
#    In Administrator PowerShell (reboot if prompted):
wsl --install
#    Then install Docker Desktop for Windows and start it.

# 2. Verify prerequisites
python --version
node --version
npm.cmd --version
docker version
docker info
```

*(Note: If running behind a local HTTPS proxy on Windows, configure `NO_PROXY=127.0.0.1,localhost` for loopback testing and `git -c http.sslBackend=openssl` if Windows `schannel` rejects the proxy root.)*

## 19. Linux Setup

```bash
python3 --version   # 3.11+
node --version      # 22+ or 24 LTS
docker version
docker info
```

## 20. Docker Image Build

From the repository root (`VECTOR/`):
```bash
docker build -t vector-sandbox:phase1 -f docker/Dockerfile.sandbox .
docker image inspect vector-sandbox:phase1
```

## 21. Backend Installation

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1   # Linux/macOS: source .venv/bin/activate
python -m pip install -r requirements.txt
```

## 22. Frontend Installation

```powershell
cd frontend
npm.cmd ci   # Linux/macOS: npm ci
```

## 23. Environment Variable Setup

Copy `backend/.env.example` to `backend/.env` (untracked in `.gitignore` — **never commit secrets**):

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | *(empty)* | Optional Gemini API key (backend-only; enables live `gemini-2.5-flash` responses) |
| `GEMINI_MODEL` | `gemini-2.5-flash` | Gemini model ID |
| `GEMINI_TIMEOUT_SEC` | `12.0` | Timeout (seconds, clamped 1..60) for Gemini API calls |
| `SANDBOX_MODE` | `auto` | Set `docker` to force strict Docker-only execution even on direct API preset calls |
| `SANDBOX_IMAGE` | `vector-sandbox:phase1` | Docker sandbox image tag |
| `SANDBOX_TIMEOUT_SEC` | `5.0` | Container/harness execution timeout (seconds) |
| `SANDBOX_MAX_INPUT_BYTES` | `524288` | Max serialized execution payload size (512 KiB) |
| `SANDBOX_MAX_OUTPUT_BYTES` | `4194304` | Max stdout/stderr bytes captured before killing container (4 MiB) |
| `MAX_CONCURRENT_EXECUTIONS` | `4` | Max simultaneous executions across REST and WebSocket |
| `ALLOWED_ORIGINS` | `http://127.0.0.1:5173,http://localhost:5173` | Allowed CORS origins |

## 24. Development Startup

### Option A — Startup Scripts
- **Windows (Docker-enabled full mode)**: `.\scripts\start_vector.ps1 -Mode docker`
- **Windows (Guarded C-VM & Analysis demo without Docker)**: `.\scripts\start_vector.ps1 -Mode guarded`
- **Linux/macOS**: `./scripts/start_vector.sh --mode=docker` (or `--mode=guarded`)

### Option B — Manual Terminals
Terminal 1 (Backend on `127.0.0.1:8000`):
```powershell
cd backend
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```
Terminal 2 (Frontend on `127.0.0.1:5173`):
```powershell
cd frontend
npm.cmd run dev
```
Verify backend readiness: open `http://127.0.0.1:8000/api/health` and confirm `status: "ok"` (and `docker_available: true` + `sandbox_startup_verified: true` when Docker is running).

## 25. Production Startup

```powershell
# 1. Build frontend production bundle
cd frontend
npm.cmd run build

# 2. Start backend without --reload
cd ..\backend
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# 3. Serve built frontend preview with /api & /api/ws proxy on 127.0.0.1:5173
cd ..\frontend
npm.cmd run preview
```

## 26. Test Commands

Run backend and frontend suites sequentially on low-memory Windows machines:

```powershell
# Backend unit, analyzer, AI & mocked sandbox tests (excludes real-Docker tests)
cd backend
python -m pytest tests/ -v -m "not docker_integration"

# Real Docker container integration tests (requires running Docker daemon + vector-sandbox:phase1)
$env:VECTOR_REQUIRE_REAL_DOCKER="1"
python -m pytest tests/test_docker_integration.py -v -m docker_integration

# 14-check Phase-1 API/WS/Export smoke test
cd ..
python scripts/verify_phase1.py

# Frontend strict checks
cd frontend
npm.cmd ci
npm.cmd run typecheck
npm.cmd test -- --run
npm.cmd run build
npm.cmd audit
```

## 27. API Endpoint Overview

| Method & Path | Description |
| :--- | :--- |
| `GET /api/health` | Service status, `docker_available`, `sandbox_startup_verified`, `docker_reason`, `sandbox_modes`, `routes` |
| `GET /api/presets` / `GET /api/presets/{id}` | Returns the 6 built-in presets with source files, default inputs, and Input Lab schema |
| `POST /api/analyze` | Tree-sitter + NetworkX graph generation at `abstraction_level` `1 \| 2 \| 3` |
| `POST /api/analyze/impact` | Upstream callers & downstream dependents (`ImpactEntry`) for a `node_id` |
| `POST /api/execute` | Fail-closed Python (`docker`) or C (`c_vm`) trace execution (429 when concurrency saturated) |
| `WS /api/ws/execute` | Streams `started` -> `trace_step` -> `complete` / `error` frames (`stream_delay_ms` clamped 0..500) |
| `POST /api/ai/chat`, `/group`, `/bottlenecks`, `/explain-diff` | Grounded Gemini or deterministic fallback analysis with validated citations |
| `POST /api/export` | Generates downloadable hardened `html` report or `json` bundle |

## 28. 5-Minute Hackathon Demo Procedure

> **Note**: If presenting on a host without Docker Desktop/daemon, run in **Guarded Analysis & C-VM Mode** (Step 4–6 Python sandbox execution remains fail-closed; demonstrate Step 7–16 live).

1. **Introduce Vector**: Open `http://127.0.0.1:5173`, highlight the graphite-and-teal workbench, Vector logo, Backend status, and collapsible Inspector.
2. **Binary Search Lab**: Select `Binary Search Lab`, inspect the Skill Tree (`binary_search.py`), open Input Lab.
3. **Modify Target Input**: Change Target Key from `16` to `99` (miss case) or `16` (hit case), click **Apply inputs**.
4. **Verified Python Execution** *(Docker-enabled)*: Click **Run Sandbox** (HTTP) or select **WebSocket** and run; note fail-closed gate if Docker is unavailable.
5. **Execution Animation**: Press **Play** on PlaybackBar to watch edge pulses and visited node badges.
6. **Source Navigation & Tracked Memory**: Click a node or step link to highlight lines in Monaco and inspect `low`/`mid`/`high` + tracked memory.
7. **C Dynamic Memory Lab**: Switch to `C Dynamic Memory Lab` (`Statements` level) and open the **Hardware** drawer.
8. **Allocation, Resize & Free**: Queue/edit `malloc`, `calloc`, `realloc`, `free` in Input Lab or run the published C program via `c_vm`.
9. **RAM & Simulated CPU Sync**: Scrub the timeline and inspect `0x1000+` virtual heap blocks, `fragmentation_pct`, leak markers, and the 5-stage simulated CPU pipeline.
10. **Customer Order Mini-App**: Load `Customer Order Transaction Mini-App` (`api.py` -> `auth.py` -> `pricing.py` -> `db.py`).
11. **Dependencies & Impact**: Select `db.save_order`, enable **Upstream** / **Both directions** impact filter, and inspect transitive dependents.
12. **Grounded AI Assistant**: Open **Assistant**, ask *"Explain the complete customer transaction workflow"*, observe citations (`api.py`, `pricing.py`, `db.py`) and truthful mode badge (`Gemini` or `Offline fallback`).
13. **Open Citation in Monaco**: Click a `pricing.py` citation pill to jump directly to `pricing.py` lines in Monaco.
14. **Legacy Multi-Language Analysis**: Load `Enterprise Multi-Lang Samples`, inspect `OrderService.java` (with SQL DB sink), `payroll.cob` (`EXEC SQL`, `CALL "AUDITLOG"`), and `matrix.f90`; ask AI about COBOL dependencies and confirm it cites `payroll.cob`.
15. **Paste Custom Source**: Click **Analyze source**, paste a snippet, verify static graph generation (`Analysis only`).
16. **Export Reports**: Export **Download SVG**, **Download PNG**, **Interactive HTML**, and **Download JSON**; open the standalone HTML report offline and click nodes to inspect source/impact.

## 29. Troubleshooting

- **Docker daemon unavailable**: Start Docker Desktop / `dockerd`. Verify `docker info` succeeds; Vector intentionally disables Python execution until daemon + image + startup probe pass.
- **Missing sandbox image**: Run `docker build -t vector-sandbox:phase1 -f docker/Dockerfile.sandbox .`.
- **Port conflicts (`8000` / `5173`)**: Check active processes on `127.0.0.1:8000` or `5173` and stop conflicting services (`vite.config.ts` uses `strictPort: true`).
- **Backend offline**: Ensure `uvicorn app.main:app --host 127.0.0.1 --port 8000` is running and click **Retry connection** in Vector. Set `NO_PROXY=127.0.0.1,localhost` if a local HTTP proxy intercepts loopback traffic.
- **Missing Gemini credentials**: Without `GEMINI_API_KEY` in `backend/.env`, Vector runs cleanly in deterministic `Offline fallback` mode.
- **WebSocket failure**: Verify `/api/ws` proxy upgrade (`vite.config.ts`) and switch the transport selector to **HTTP** if a proxy blocks WebSockets.
- **Export failure**: Fit graph nodes inside the viewport before exporting SVG/PNG; ensure pending Input Lab drafts are applied/discarded before HTML/JSON export.

## 30. Security Boundaries & Auto-Run Decision

- **Fail-Closed Sandbox**: Docker mode never falls back to host execution. Untrusted or edited Python is rejected (`[LOCAL_EXECUTION_DENIED]` / `[DOCKER_UNAVAILABLE]`) whenever Docker is absent. Frontend UI requires verified Docker startup readiness (`docker_available && sandbox_startup_verified`) for all Python execution.
- **Path Traversal & Input Caps**: Pydantic validators (`contracts/schemas.py`) reject `..`, absolute paths, Windows drive prefixes, null bytes, >32 files, >200k char files, and >256 KiB inputs. `HARNESS_SCRIPT` enforces `os.path.commonpath` containment and cleans temp dirs.
- **Bounded Output & Concurrency**: `_run_bounded_process` kills containers/subprocesses immediately on `4 MiB` output overflow or timeout; `execute.py` enforces `MAX_CONCURRENT_EXECUTIONS=4` and clamps `stream_delay_ms` (`0..500 ms`).
- **Export XSS Defense**: Server ignores caller `svg_markup`, renders server-side SVG, escapes JSON script tags, uses `Map`/`Object.hasOwn` instead of prototype-prone plain object indexing, and adds CSP meta headers.
- **Auto-Run Safety Decision**: `Auto-run` in `InputTweakerPanel.tsx` (`autoRunVerified()`) **remains intentionally disabled** (manual **Run Sandbox** is the default). Reason: backend execution cannot guarantee deterministic worker cancellation mid-step on client abort/disconnect, and rapid slider changes must not spawn uncancelled background container jobs.

## 31. Known Limitations

- **Docker Host Requirement for Python Execution**: Live Python execution requires a running Docker daemon (verified locally on Windows 11 + Docker Desktop WSL2 and in GitHub Actions `ubuntu-latest` CI). If Docker is absent or stopped, Vector intentionally fails closed (`Python execution disabled`), while C VM, static analysis, AI, and exports stay available.
- **Static-Only Enterprise Languages**: Java, COBOL, and FORTRAN are analyzed statically into AST/CFG/dependency graphs and are not natively compiled or executed.
- **Simulated Hardware Telemetry**: C VM heap addresses (`0x1000+`), Python tracked allocations, CPU pipeline stages, registers, flags, and `line_time_us` are deterministic simulation/tracer models rather than physical CPU hardware counters.
- **Offline AI Fallback**: When `GEMINI_API_KEY` is not set, AI endpoints provide deterministic AST/profiler synthesis (`Offline fallback`) rather than generative LLM responses.
- **Live Gemini Verification Pending Credentials**: Interactive multi-resolution Playwright Chromium verification (`1920x1080`, `1440x900`, `1366x768`, `1280x720`, `1024x768`), all 6 presets, Docker HTTP/WebSocket runs, Monaco edited-source execution, and all 4 export downloads passed against the live production preview stack with 0 console/page errors; only live Gemini API generation remains unverified on hosts without `GEMINI_API_KEY` configured.

## 32. Team Contributions & PS-02 Traceability Matrix

### Team AURA Contributions
- **Punith P Gowda (Team Lead)**: Shared contracts (`contracts/`), FastAPI gateway, fail-closed Docker executor, Python tracer, C Virtual Heap/CPU VM, concurrency & API hardening, presets, hardened HTML/JSON exports, CI & final integration.
- **Jeevan M**: React/TypeScript workbench, graphite-and-teal UI redesign, Vector branding, progressive Skill Tree canvas & layout, Input Lab (9 widgets), playback transport, `SourceImport`, native `viewportSvg` SVG/PNG exports.
- **Eshan Pereira**: Multi-language analyzer (`Python`, `C`, `Java`, `COBOL`, `FORTRAN`), `NetworkX` impact engine, RAM/CPU/MemoryTimeline hardware visualizer panels with incremental WebSocket streaming.
- **Shashank P**: Bidirectional Monaco code editor, Code Diff modal, Context Packer, grounded Gemini + deterministic fallback AI services (`chat`, `group`, `bottlenecks`, `explain-diff`), citation verification & workspace-scoped cancellation.

### UNISYS PS-02 Requirement Traceability Matrix

| # | PS-02 Requirement | Implementation | Verification | Status | Scope & Limitations |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | Automatic visualization from source | `analyzer/*`, `graph_builder.py`, `SkillTreeCanvas.tsx` | Automated pytest + Vitest + live browser | **PASS** | Python, C, Java, COBOL, FORTRAN |
| 2 | Interactive drill-down | `graphModel.ts`, `CanvasToolbar.tsx`, levels 1–3 | `progressive_graph.test.ts`, `test_analyzer_and_languages.py` | **PASS** | Root pagination + subtree expand cap for scale |
| 3 | Code dependency mapping | `graph_builder.py`, `impact_engine.py`, `ImpactSummaryCard.tsx` | `test_multifile_python_order_app_and_impact`, Java/COBOL tests | **PASS** | Cross-file imports/calls/DB sinks; static reflection not executed |
| 4 | Dynamic workflow visualization | `docker_executor.py`, `python_tracer.py`, `c_memory_sim.py`, `PlaybackBar.tsx` | Full pytest (`test_docker_integration.py` real Docker + `c_vm`) + `verify_phase1.py` + Vitest | **PASS** | Python uses Docker; C uses `c_vm`; Java/COBOL/FORTRAN static-only |
| 5 | Natural-language code understanding | `qa_service.py`, `context_packer.py`, `gemini_client.py`, `AIChatPanel.tsx` | `test_ai_services.py` (35 tests), `editor_and_ai.test.tsx` | **PASS (Fallback)** / **UNVERIFIED (Live Gemini)** | Live Gemini requires `GEMINI_API_KEY`; fallback active otherwise |
| 6 | Bidirectional code navigation | `CodeEditorPanel.tsx`, `editorSync.ts`, `resolve_node_for_line` | `editor_and_ai.test.tsx` (41 tests) | **PASS** | Line-range narrowest-node mapping & playback cursor sync |
| 7 | Intelligent simplification | `grouping_service.py`, `bottleneck_profiler.py`, `CodeDiffModal.tsx` | `test_ai_services.py`, `BottleneckPanel` tests | **PASS** | Deterministic grouping & hotspot ranking + diff comparison |
| 8 | Language extensibility | `BaseLanguageAdapter`, `registry.py` | `test_supported_languages_and_extension_detection` | **PASS** | Pluggable adapters for 5 languages |
| 9 | Export for documentation & reviews | `viewportSvg.ts`, `exportGraph.ts`, `export.py` | `test_export_html_*`, `release_readiness.test.ts` | **PASS** | Native SVG/PNG, standalone HTML (CSP/Map), JSON |
