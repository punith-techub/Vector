# Vector

Interactive Code Intelligence. Built by Team AURA.

Use Node 24 LTS, or a version in the range declared in `package.json`.
From this directory, run `npm.cmd ci` and `npm.cmd run dev`. Open http://127.0.0.1:5173.
An independently started FastAPI service listens on http://127.0.0.1:8000.
Vite forwards HTTP and WebSocket API paths in development and preview. Production
hosting needs equivalent same-origin routing. Run `npm.cmd run typecheck`,
`npm.cmd test -- --run`, and `npm.cmd run build` to verify standalone changes.

## Contract boundary

`src/api/contracts.ts` re-exports the canonical shared types from
`contracts/types.ts` (aligned with nullable JSON fields in `contracts/schemas.py`)
alongside runtime validation arrays. The API client validates responses and retains
the complete graph, RAM, CPU and performance payloads.

A graph must resolve its node, edge, group and impact references. The backend's
empty-graph sentinel is allowed. A trace may refer to source lines outside the
displayed abstraction or carry an empty node ID. Such steps are preserved for
playback and source navigation without inventing graph transitions.

The HTTP client supports health, presets, analyze, impact, execution, and HTML/JSON
attachment exports, with typed cancellation, timeout, validation, status, and decode
errors. SVG and PNG capture the current graph viewport via `viewportSvg.ts`, while
Interactive HTML and JSON bundles use the hardened backend report renderer.

## Execution lifecycle and isolation

Inputs and source edits invalidate the previous trace immediately. Source edits
debounce editor drafts (150 ms) and analysis (350 ms) and retain the initial
preset files. Pending editor drafts flush on blur, unmount, Diff/Test actions,
export, and before Run Sandbox so execution never runs stale source. Playback uses
an execution cursor independent of inspection. Follow Execution synchronizes the
editor to the playback cursor.

A run snapshots the current files, inputs, entry, step limit and requested mode.
Code-performance baselines require successful runs with different source content,
equivalent input values, the same preset and known runtime settings, and the
same actual sandbox mode.

The backend Python sandbox fails closed: `mode: "docker"` never falls back to a host
subprocess, container/daemon failures return structured errors, and untrusted or
edited Python source never runs in local mode. Unmodified built-in Python presets run
in Docker when available or `local_isolated` under `mode: "auto"` when Docker is
absent locally; edited Python source requires Docker (`mode: "docker"`). Published
and edited C presets use the deterministic Tree-sitter C VM (`c_vm`), while CPU
stages, registers, and flags are simulated.

HTTP is the default execution transport, with WebSocket (`WS /api/ws/execute`)
streaming `started`, `trace_step`, `complete`, and `error` frames.

## Skill-tree exploration & recorded playback

Run the deterministic 25, 100, 500 and 1,000 node graph benchmarks with
`npm.cmd test -- --run src/__tests__/progressive_graph.test.ts --disableConsoleIntercept`.

Run the deterministic playback clock benchmark with
`npm.cmd test -- --run src/__tests__/playback_clock.test.ts --disableConsoleIntercept`.
It measures clock and cursor bookkeeping with a virtual timer, excluding paint.

## Evaluation walkthrough

1. Open **Binary Search Lab**, inspect the graph, and change a target in Input Lab.
   Python execution requires the team's fail-closed sandbox fix.
2. Open **C Dynamic Memory Lab**, choose **Statements**, run the published sample,
   and seek in Hardware. Addresses refer to the virtual heap. Its CPU stages,
   registers, and flags are simulated.
3. Open **Customer Order Transaction Mini-App**. Expand the graph, open the
   pricing module in Source, and inspect upstream and downstream relationships.
   Ask the Assistant to explain the transaction workflow and follow its citations.
4. Open **Enterprise Multi-Lang Samples** for Java, COBOL, and FORTRAN analysis.
   Use **Analyze source** to paste a separate source sample. Pasted workspaces
   support analysis and export.
5. Save `vector-viewport.svg`, `vector-viewport.png`, and the Interactive HTML
   report. Zoom and pan before taking a viewport snapshot, or open the HTML to
   explore the analyzed graph and source independently.

### Local troubleshooting

- **Backend offline** — Start the combined verification gateway on port 8000
  and use **Retry presets**. The frontend defaults to port 5173.
- **Docker unavailable** — Use static analysis or the published C VM demo.
  Keep Python, edited-source execution, and Auto-run gated.
- **Gemini key absent** — The loopback demo uses deterministic, source-linked
  AI answers. `GEMINI_API_KEY` is a backend-only optional setting.
- **Parser unavailable** — Install the combined backend's
  `backend/requirements.txt` into its Python environment, restart, and check
  the analyzer route and graph warnings.
- **WebSocket unavailable** — Check the same-origin `/api/ws` proxy upgrade.
  Choose HTTP before starting a separate run of the published C preset.
- **Monaco unavailable** — Check the editor asset request in the browser and
  retry with the editor asset host reachable. The graph and static report
  remain available independently of Monaco.
- **Export unavailable** — For SVG or PNG, fit the graph and retry. For HTML,
  apply pending inputs, ensure analysis succeeded, and check the local export route.
>>>>>>> origin/Jeevan
