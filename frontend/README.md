# AURA CodeViz workbench

Use Node 24 LTS, or a version in the range declared in `package.json`.
From this directory, run `npm.cmd ci` and `npm.cmd run dev`. Open http://127.0.0.1:5173.
An independently started FastAPI service listens on http://127.0.0.1:8000.
Vite forwards HTTP and WebSocket API paths in development and preview. Production
hosting needs equivalent same-origin routing. Run `npm.cmd run typecheck`,
`npm.cmd test -- --run`, and `npm.cmd run build` to verify standalone changes.

## Contract boundary

`src/api/contracts.ts` holds the frontend compatibility types for the published
`contracts/types.ts` and the nullable JSON representations in `contracts/schemas.py`.
They were checked against Punith's `8055f87` and main's `3e1583a`. Those canonical
files are absent on Jeevan. Replace the compatibility types with canonical
imports when the team integrates the branches and reconcile nullable Pydantic
fields with the TypeScript mirror. The API client validates responses and retains
the complete graph, RAM, CPU and performance payloads.

A graph must resolve its node, edge, group and impact references. The backend's
empty-graph sentinel is allowed. A trace may refer to source lines outside the
displayed abstraction or carry an empty node ID. Such steps are preserved for
playback and source navigation without inventing graph transitions.

The HTTP client supports health, presets, analyze and execute, with typed
cancellation, timeout, validation, status and decode errors. It also prepares
typed calls for the published fallback impact route and attachment export.
The workbench keeps its existing client SVG and PNG downloads. The live backend
report download still needs integration verification.

## Execution lifecycle and isolation

Inputs and source edits invalidate the previous trace immediately. Source edits
also debounce analysis and retain the initial preset files. Playback uses an
execution cursor independent of inspection. Follow Execution synchronizes the
editor to the playback cursor. Scrubbing or selecting a hardware timeline step
opens that source location intentionally. Source, AI and hardware panels use
the frozen prop names and load from the guarded Vite glob.

A run snapshots the current files, inputs, entry, step limit and requested mode.
Code-performance baselines require successful runs with different source content,
equivalent input values, the same preset and known runtime settings, and the
same actual sandbox mode. Input changes invalidate the displayed comparison.
Failed or timed-out runs cannot replace a successful baseline.

The current runner may fall back to a host subprocess even when a request specifies
`mode: "docker"`. Edited source stays disabled until the backend guarantees
Docker-only execution and fails closed. Trusted Python presets require Docker to
be advertised by the health endpoint. Trusted C presets use the C VM. CPU state
is simulated.

HTTP is the default execution transport. The WebSocket option uses the published
direct ExecuteRequest and `started`, `trace_step`, `complete`, and `error`
messages. The server buffers execution before sending trace steps. The client
exposes steps as they arrive and supplies the final trace to teammate panels on
completion. Cancellation closes the connection or aborts the HTTP request.
The published server provides no guarantee that disconnecting stops work
already running in its worker thread. There is no automatic execution fallback
or retry. Protocol and race fixtures live only in the test suite.

## Skill-tree exploration

The published fallback analyzer returns complete graphs at every abstraction
level. The canvas sends the selected level to analysis and uses node kinds to
limit the visible detail. Group labels, descriptions, and membership come from
the analyzer. Search and Follow Execution can temporarily reveal a source
ancestor path without changing which branches are saved as expanded.

Dagre uses measured card dimensions and source containment to place visible
nodes. Dashed lines represent containment. Solid arrows represent published
relationships. Only an unambiguous directed relationship can carry a trace
pulse. A transitive impact view highlights nodes and their real relationships.

Run the deterministic 25, 100, 500 and 1,000 node benchmarks with
`npm.cmd test -- --run src/__tests__/progressive_graph.test.ts --disableConsoleIntercept`.
The benchmark reports projection, search and Dagre time without browser paint.
