# AURA CodeViz workbench

From this directory, run `npm ci` and `npm run dev`. Open http://127.0.0.1:5173.
The FastAPI service, when available, runs independently at http://127.0.0.1:8000.
The workbench checks the connection on startup and can retry from the canvas.

`npm run typecheck`, `npm test -- --run`, and `npm run build` verify the frontend.
Vite forwards HTTP (`/api`) and WebSocket (`/api/ws`) paths in development and preview.
Production hosting needs equivalent same-origin API routing.

## Contract integration

`src/api/client.ts` consumes the canonical TypeScript contracts from `../contracts/types.ts`
and normalizes optional backend fields cleanly at runtime.

- **Preset Execution**: `api.execute` submits `mode: 'auto'` alongside `graph_nodes` so Docker
  or `local_isolated` / `c_vm` sandboxes keep `TraceStep.node_id` locked to the active Skill Tree.
- **Exports**: SVG and PNG export the visible Skill Tree canvas via `html-to-image`;
  Interactive HTML and JSON bundle exports call `POST /api/export` on the FastAPI backend.
- **Input Lab & Playback**: `InputTweakerPanel` renders interactive controls from `preset.input_schema`
  synced with Raw JSON, while `PlaybackBar` displays live step CPU/RAM telemetry and Before/After
  run deltas and auto-expands collapsed ancestors along the execution path.
- **Guarded Teammate Slots**: The inspector tabs (`editor`, `ai`) and hardware drawer (`hardware`)
  discover teammate modules via Vite's eager `import.meta.glob` and show clean fallback states
  until those branches merge.
