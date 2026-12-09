# AURA CodeViz workbench

From this directory, run `npm ci` and `npm run dev`. Open http://127.0.0.1:5173.
The FastAPI service, when available, runs independently at http://127.0.0.1:8000.
The workbench checks the connection on startup and can retry from the canvas.

`npm run typecheck`, `npm test -- --run`, and `npm run build` verify the frontend.
Vite forwards HTTP and WebSocket API paths in development and preview. Production
hosting needs equivalent same-origin API routing.

## Contract integration

`src/api/client.ts` is the provisional API boundary. Replace its CodeFile,
AbstractionLevel, Preset, graph, and trace declarations with the matching canonical
types once Punith's `contracts/types.ts` is available. The current graph and trace
types describe only the fields consumed locally. The parser preserves remaining
response fields for integrated panels.

The client accepts a preset list directly or under `presets`. Confirm the official
response shape, input schema, and export payload with the backend owners. SVG and PNG
export the visible canvas. Interactive HTML is disabled pending the export contract.
Playback consumes complete HTTP traces. Live WebSocket playback needs the stream protocol.

The inspector and hardware drawer look up the frozen teammate module paths with
Vite's eager glob. They display an unavailable state for missing files and report
component render errors independently. The role PDF names the panel props, while
callback signatures and the editor's node lookup source still require coordination.

The Run action sends only backend-provided Python and C preset source for execution.
Edited source stays ineligible until the sandbox isolation and edit/re-run contract
are agreed. CPU state supplied by the sandbox is simulated. Test fixtures are scoped
to the test suite.
