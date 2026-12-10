# Vector workbench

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
errors. The workbench supports client SVG/PNG downloads and backend Interactive HTML
and JSON report downloads.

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
absent locally; edited Python source requires Docker (`mode: "docker"`). Trusted and
edited C presets run inside the deterministic Tree-sitter virtual heap/CPU VM (`c_vm`).

HTTP is the default execution transport, with WebSocket (`WS /api/ws/execute`)
streaming `started`, `trace_step`, `complete`, and `error` frames.

## Skill-tree exploration & recorded playback

Run the deterministic 25, 100, 500 and 1,000 node graph benchmarks with
`npm.cmd test -- --run src/__tests__/progressive_graph.test.ts --disableConsoleIntercept`.

Run the deterministic playback clock benchmark with
`npm.cmd test -- --run src/__tests__/playback_clock.test.ts --disableConsoleIntercept`.
