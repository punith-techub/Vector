"""Standalone Interactive HTML & JSON export route (POST /api/export)."""

from __future__ import annotations

import html
import json
import re
from collections import defaultdict
from datetime import datetime, timezone

from fastapi import APIRouter, Response

from contracts.schemas import CodeGraphResponse, ExportRequest

router = APIRouter(tags=["export"])

_EDGE_COLORS = {
    "control_true": "#10B981",
    "control_false": "#F43F5E",
    "calls": "#38BDF8",
    "imports": "#94A3B8",
    "loop_back": "#F59E0B",
    "data_flow": "#818CF8",
    "uses_db": "#A855F7",
    "uses_api": "#EC4899",
}

_KIND_BADGES = {
    "module": "#38BDF8",
    "class": "#818CF8",
    "function": "#10B981",
    "branch": "#F59E0B",
    "loop": "#EC4899",
    "call": "#22D3EE",
    "statement": "#94A3B8",
    "external": "#A855F7",
}


def _safe_filename(title: str, ext: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", title.strip().lower()).strip("-") or "vector-report"
    return f"{slug[:60]}.{ext}"


def _json_for_script(obj: object) -> str:
    raw = json.dumps(obj, ensure_ascii=False)
    return (
        raw.replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("&", "\\u0026")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


def _render_fallback_svg(graph: CodeGraphResponse) -> str:
    """Generate a clean layered SVG skill-tree diagram when frontend svg_markup is omitted."""
    nodes = graph.nodes
    if not nodes:
        return '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="220"><text x="24" y="48" fill="#94A3B8" font-family="monospace">No graph nodes</text></svg>'

    children_map: dict[str, list[str]] = defaultdict(list)
    by_id = {n.id: n for n in nodes}
    roots = []
    for n in nodes:
        if n.parent_id and n.parent_id in by_id and n.parent_id != n.id:
            children_map[n.parent_id].append(n.id)
        else:
            roots.append(n.id)
    if not roots:
        roots = [nodes[0].id]

    depths: dict[str, int] = {}
    queue = [(rid, 0) for rid in roots]
    while queue:
        nid, depth = queue.pop(0)
        if nid in depths:
            continue
        depths[nid] = depth
        for cid in children_map.get(nid, []):
            queue.append((cid, depth + 1))
    for n in nodes:
        depths.setdefault(n.id, 0)

    by_depth: dict[int, list] = defaultdict(list)
    for n in nodes:
        by_depth[depths[n.id]].append(n)

    card_w, card_h = 210, 62
    h_gap, v_gap = 36, 48
    max_cols = max((len(v) for v in by_depth.values()), default=1)
    width = max(860, max_cols * (card_w + h_gap) + 80)
    height = max(320, (max(by_depth.keys(), default=0) + 1) * (card_h + v_gap) + 80)

    positions: dict[str, tuple[int, int]] = {}
    for d, row in sorted(by_depth.items()):
        row_w = len(row) * card_w + max(0, len(row) - 1) * h_gap
        start_x = (width - row_w) // 2
        y = 36 + d * (card_h + v_gap)
        for idx, n in enumerate(row):
            x = start_x + idx * (card_w + h_gap)
            positions[n.id] = (x, y)

    edge_lines = []
    for e in graph.edges:
        if e.source not in positions or e.target not in positions:
            continue
        sx, sy = positions[e.source]
        tx, ty = positions[e.target]
        x1, y1 = sx + card_w // 2, sy + card_h
        x2, y2 = tx + card_w // 2, ty
        cy1 = y1 + (y2 - y1) * 0.45
        cy2 = y2 - (y2 - y1) * 0.45
        color = _EDGE_COLORS.get(e.kind, "#64748B")
        edge_lines.append(
            f'<path d="M {x1} {y1} C {x1} {cy1}, {x2} {cy2}, {x2} {y2}" '
            f'fill="none" stroke="{color}" stroke-width="2" stroke-opacity="0.75" marker-end="url(#arrow)" />'
        )

    node_cards = []
    for n in nodes:
        x, y = positions[n.id]
        accent = _KIND_BADGES.get(n.kind, "#38BDF8")
        safe_id = html.escape(n.id, quote=True)
        safe_label = html.escape(n.label[:26])
        safe_sub = html.escape(f"{n.kind} · {n.file_path}:{n.start_line}")
        node_cards.append(
            f'<g class="vector-svg-node" data-node-id="{safe_id}" style="cursor:pointer">'
            f'<rect x="{x}" y="{y}" width="{card_w}" height="{card_h}" rx="10" '
            f'fill="#131822" stroke="{accent}" stroke-width="1.6" />'
            f'<circle cx="{x + 16}" cy="{y + 22}" r="5" fill="{accent}" />'
            f'<text x="{x + 28}" y="{y + 26}" fill="#F8FAFC" font-size="13" font-weight="600" font-family="ui-monospace,monospace">{safe_label}</text>'
            f'<text x="{x + 14}" y="{y + 46}" fill="#94A3B8" font-size="11" font-family="ui-monospace,monospace">{safe_sub}</text>'
            f"</g>"
        )

    return (
        f'<svg id="vector-graph-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" '
        f'width="100%" height="{min(height, 560)}" style="background:#0B0E14;border-radius:12px;">'
        f"<defs><marker id=\"arrow\" viewBox=\"0 0 10 10\" refX=\"9\" refY=\"5\" markerWidth=\"6\" markerHeight=\"6\" orient=\"auto-start-reverse\">"
        f"<path d=\"M 0 1 L 10 5 L 0 9 z\" fill=\"#94A3B8\" /></marker></defs>"
        f"{''.join(edge_lines)}{''.join(node_cards)}</svg>"
    )


def build_interactive_html(req: ExportRequest) -> str:
    """Build a zero-dependency self-contained single-file Interactive HTML report."""
    generated_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    title_escaped = html.escape(req.title)
    # Always render the graph SVG server-side so untrusted caller-supplied svg_markup cannot
    # inject active scripts, event handlers, foreignObject HTML, or external URIs.
    svg_block = _render_fallback_svg(req.graph)

    payload_json = _json_for_script(
        {
            "title": req.title,
            "generated_at": generated_at,
            "graph": req.graph.model_dump(),
            "trace": req.trace.model_dump() if req.trace else None,
            "files": [f.model_dump() for f in req.files],
        }
    )

    trace_status = req.trace.status if req.trace else "not executed"
    step_count = len(req.trace.steps) if req.trace else 0
    peak_ram = max((s.ram.peak_bytes for s in req.trace.steps), default=0) if req.trace else 0
    dur_ms = req.trace.duration_ms if req.trace else 0.0

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{title_escaped} — Vector Report</title>
  <style>
    :root {{
      --bg: #0B0E14;
      --panel: #131822;
      --border: #232B3B;
      --text: #E2E8F0;
      --muted: #94A3B8;
      --cyan: #38BDF8;
      --emerald: #10B981;
      --amber: #F59E0B;
      --rose: #F43F5E;
      --violet: #A855F7;
    }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }}
    code, pre, .mono {{ font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }}
    header {{
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center;
      padding: 16px 24px; border-bottom: 1px solid var(--border); background: var(--panel);
    }}
    .brand {{ font-weight: 700; font-size: 18px; color: var(--cyan); }}
    .meta {{ font-size: 12px; color: var(--muted); }}
    .metrics {{
      display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
      gap: 12px; padding: 16px 24px;
    }}
    .card {{
      background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px;
    }}
    .card-label {{ font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }}
    .card-val {{ font-size: 20px; font-weight: 700; margin-top: 4px; }}
    .workspace {{
      display: grid; grid-template-columns: minmax(0, 1.65fr) minmax(320px, 1fr);
      gap: 16px; padding: 0 24px 24px;
    }}
    @media (max-width: 960px) {{ .workspace {{ grid-template-columns: 1fr; }} }}
    .panel {{
      background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 16px;
    }}
    .panel h2 {{ margin: 0 0 12px; font-size: 14px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--cyan); }}
    .node-pills {{ display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }}
    .pill {{
      background: #1A2232; border: 1px solid var(--border); color: var(--text);
      padding: 4px 10px; border-radius: 999px; font-size: 12px; cursor: pointer;
    }}
    .pill.active, .pill:hover {{ border-color: var(--cyan); color: var(--cyan); }}
    pre.code-box {{
      background: #080B10; border: 1px solid var(--border); border-radius: 8px;
      padding: 12px; overflow-x: auto; font-size: 12px; max-height: 280px; margin: 8px 0;
    }}
    .line-hl {{ background: rgba(56, 189, 248, 0.16); display: block; }}
    .badge {{
      display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600;
    }}
    .sev-high {{ background: rgba(244,63,94,0.2); color: #FDA4AF; }}
    .sev-medium {{ background: rgba(245,158,11,0.2); color: #FCD34D; }}
    .sev-low {{ background: rgba(16,185,129,0.2); color: #6EE7B7; }}
    .heap-allocated {{ border-color: var(--emerald); color: #6EE7B7; }}
    .heap-reallocated {{ border-color: var(--amber); color: #FCD34D; }}
    .heap-freed {{ border-style: dashed; border-color: #64748B; color: #94A3B8; }}
    .heap-leaked {{ border-color: var(--rose); color: #FDA4AF; }}
    .heap-grid {{ display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }}
    .heap-blk {{ border: 1.5px solid var(--border); border-radius: 8px; padding: 6px 10px; font-size: 11px; background: #0B0E14; }}
    .scrubber {{ display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }}
    input[type="range"] {{ flex: 1; accent-color: var(--cyan); }}
    button.btn {{
      background: #1B2434; color: var(--text); border: 1px solid var(--border);
      border-radius: 6px; padding: 5px 10px; cursor: pointer; font-size: 12px;
    }}
    button.btn:hover {{ border-color: var(--cyan); }}
    table {{ width: 100%; border-collapse: collapse; font-size: 12px; }}
    th, td {{ text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--border); }}
    th {{ color: var(--muted); font-weight: 600; }}
  </style>
</head>
<body>
  <header>
    <div>
      <div class="brand">Vector — {title_escaped}</div>
      <div class="meta">Language: <span class="mono">{html.escape(req.graph.language)}</span> · Nodes: {len(req.graph.nodes)} · Edges: {len(req.graph.edges)} · Generated: {generated_at}</div>
    </div>
    <div class="meta">Vector Interactive Architecture &amp; Sandbox Report · Team AURA</div>
  </header>

  <section class="metrics">
    <div class="card"><div class="card-label">Execution Status</div><div class="card-val mono">{html.escape(trace_status)}</div></div>
    <div class="card"><div class="card-label">Trace Steps</div><div class="card-val mono">{step_count}</div></div>
    <div class="card"><div class="card-label">Peak RAM</div><div class="card-val mono">{peak_ram} B</div></div>
    <div class="card"><div class="card-label">Duration</div><div class="card-val mono">{dur_ms} ms</div></div>
  </section>

  <main class="workspace">
    <div style="display:flex;flex-direction:column;gap:16px;">
      <section class="panel">
        <h2>Interactive Skill-Tree &amp; Architecture Map (Click Any Node)</h2>
        <div id="node-pills" class="node-pills"></div>
        <div id="svg-host">{svg_block}</div>
      </section>

      <section class="panel" id="trace-panel">
        <h2>Execution Trace &amp; RAM / CPU Inspector</h2>
        <div id="trace-body"></div>
      </section>

      <section class="panel">
        <h2>Detected Bottlenecks</h2>
        <div id="bottlenecks-body"></div>
      </section>
    </div>

    <aside class="panel" id="code-drawer">
      <h2>Node-Click Source Code &amp; Impact Drawer</h2>
      <div id="drawer-content" class="meta">Click any node in the graph or pill bar above to inspect source lines and dependencies.</div>
    </aside>
  </main>

  <footer class="meta" style="padding:12px 24px 24px;border-top:1px solid var(--border);margin-top:8px;">
    Vector · Interactive Code, Memory &amp; CPU Workbench · Built by Team AURA
  </footer>

  <script>
    const REPORT = {payload_json};
    const nodesById = new Map((REPORT.graph.nodes || []).map(n => [n.id, n]));
    const filesByPath = new Map((REPORT.files || []).map(f => [f.path, f.content]));

    function esc(s) {{
      return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
    }}

    function renderImpactList(host, ids, prefix) {{
      if (!host) return;
      if (!ids || !ids.length) {{
        const empty = document.createElement('span');
        empty.className = 'meta';
        empty.textContent = 'None';
        host.appendChild(empty);
        return;
      }}
      ids.forEach(rawId => {{
        const targetId = String(rawId ?? '');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pill mono';
        btn.textContent = `${{prefix}} ${{targetId}}`;
        btn.addEventListener('click', () => selectNode(targetId));
        host.appendChild(btn);
      }});
    }}

    function selectNode(nodeId) {{
      const node = nodesById.get(nodeId);
      if (!node) return;
      document.querySelectorAll('.pill').forEach(el => {{
        el.classList.toggle('active', el.dataset.nodeId === nodeId);
      }});
      const impactMap = REPORT.graph.impact_map || {{}};
      const impact = Object.hasOwn(impactMap, nodeId) ? impactMap[nodeId] : {{ upstream: [], downstream: [] }};
      const fullContent = filesByPath.get(node.file_path);
      let codeHtml = '';
      if (fullContent) {{
        const lines = fullContent.split(/\\r?\\n/);
        codeHtml = lines.map((line, i) => {{
          const ln = i + 1;
          const cls = (ln >= node.start_line && ln <= node.end_line) ? 'line-hl' : '';
          return `<span class="${{cls}}">${{String(ln).padStart(3,' ')}} | ${{esc(line)}}</span>`;
        }}).join('');
      }} else {{
        codeHtml = esc(node.code_snippet || '(no source snippet)');
      }}
      const drawer = document.getElementById('drawer-content');
      drawer.innerHTML = `
        <div style="margin-bottom:8px;">
          <strong style="font-size:15px;">${{esc(node.label)}}</strong>
          <span class="badge sev-low mono" style="margin-left:6px;">${{esc(node.kind)}}</span>
        </div>
        <div class="meta mono">${{esc(node.file_path)}} : L${{node.start_line}}-L${{node.end_line}} · complexity ${{node.complexity}}</div>
        <p style="font-size:13px;">${{esc(node.summary || '')}}</p>
        <div class="card-label">Source Code</div>
        <pre class="code-box mono">${{codeHtml}}</pre>
        <div class="card-label" style="margin-top:10px;">Upstream Impact</div>
        <div id="drawer-upstream" class="node-pills" style="margin-top:6px;"></div>
        <div class="card-label">Downstream Impact</div>
        <div id="drawer-downstream" class="node-pills" style="margin-top:6px;"></div>
      `;
      renderImpactList(document.getElementById('drawer-upstream'), impact.upstream || [], '↑');
      renderImpactList(document.getElementById('drawer-downstream'), impact.downstream || [], '↓');
    }}

    const pillsHost = document.getElementById('node-pills');
    (REPORT.graph.nodes || []).forEach(n => {{
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill mono';
      btn.dataset.nodeId = n.id;
      btn.textContent = n.label;
      btn.addEventListener('click', () => selectNode(n.id));
      pillsHost.appendChild(btn);
    }});

    document.querySelectorAll('[data-node-id]').forEach(el => {{
      el.addEventListener('click', () => selectNode(el.dataset.nodeId));
    }});

    if (REPORT.graph.root_node_id && nodesById.has(REPORT.graph.root_node_id)) {{
      selectNode(REPORT.graph.root_node_id);
    }} else if (REPORT.graph.nodes && REPORT.graph.nodes.length) {{
      selectNode(REPORT.graph.nodes[0].id);
    }}

    const trace = REPORT.trace;
    const traceBody = document.getElementById('trace-body');
    const bBody = document.getElementById('bottlenecks-body');
    if (!trace || !trace.steps || !trace.steps.length) {{
      traceBody.innerHTML = '<div class="meta">No execution trace attached to this export.</div>';
      bBody.innerHTML = '<div class="meta">No bottlenecks recorded.</div>';
    }} else {{
      let stepIdx = 0;
      function renderStep(idx) {{
        stepIdx = Math.max(0, Math.min(trace.steps.length - 1, idx));
        const st = trace.steps[stepIdx];
        if (st.node_id && nodesById.has(st.node_id)) selectNode(st.node_id);
        const heapHtml = (st.ram.heap_blocks || []).map(b => `
          <div class="heap-blk heap-${{esc(b.status)}} mono">
            <div><strong>${{esc(b.addr)}}</strong> · ${{b.size_bytes}} B</div>
            <div>${{esc(b.label)}} [${{esc(b.status)}}]</div>
          </div>
        `).join('') || '<span class="meta">No heap blocks</span>';
        const stackHtml = (st.ram.stack_frames || []).map(f => {{
          const vars = Object.entries(f.variables || {{}}).map(([k, v]) =>
            `${{esc(k)}}=${{esc(JSON.stringify(v.value))}}${{v.points_to ? ' -> ' + esc(v.points_to) : ''}}`
          ).join(', ');
          return `<div class="mono" style="font-size:12px;margin-bottom:4px;"><strong>${{esc(f.fn_name)}}</strong>: ${{vars || '(empty)'}}</div>`;
        }}).join('');
        traceBody.innerHTML = `
          <div class="scrubber">
            <button type="button" class="btn" data-step-nav="prev">Prev</button>
            <input type="range" min="0" max="${{trace.steps.length - 1}}" value="${{stepIdx}}" data-step-range="1" />
            <button type="button" class="btn" data-step-nav="next">Next</button>
            <span class="mono" style="font-size:12px;">Step ${{stepIdx + 1}} / ${{trace.steps.length}}</span>
          </div>
          <div class="mono" style="font-size:13px;margin-bottom:8px;">
            <strong>${{esc(st.operation_label)}}</strong> (${{esc(st.file_path)}}:${{st.line}})
          </div>
          <div class="mono meta" style="margin-bottom:8px;">
            CPU: ${{esc(st.cpu.stage)}} | PC=${{st.cpu.pc_line}} | Cycles=${{st.cpu.cycle_count}} | Flags ZF=${{st.cpu.flags.ZF}} LT=${{st.cpu.flags.LT}} GT=${{st.cpu.flags.GT}} | ${{esc(st.cpu.instruction)}}
          </div>
          <div class="card-label">Stack Frames</div>
          <div style="margin:6px 0 10px;">${{stackHtml}}</div>
          <div class="card-label">Heap Blocks (Current: ${{st.ram.current_bytes}} B · Peak: ${{st.ram.peak_bytes}} B · Frag: ${{st.ram.fragmentation_pct}}%)</div>
          <div class="heap-grid">${{heapHtml}}</div>
          <div class="card-label" style="margin-top:12px;">Stdout</div>
          <pre class="code-box mono">${{esc(trace.stdout || '(empty)')}}</pre>
        `;
        const prevBtn = traceBody.querySelector('[data-step-nav="prev"]');
        const nextBtn = traceBody.querySelector('[data-step-nav="next"]');
        const rangeEl = traceBody.querySelector('[data-step-range]');
        if (prevBtn) prevBtn.addEventListener('click', () => renderStep(stepIdx - 1));
        if (nextBtn) nextBtn.addEventListener('click', () => renderStep(stepIdx + 1));
        if (rangeEl) rangeEl.addEventListener('input', (e) => renderStep(Number(e.target.value)));
      }}
      renderStep(0);

      const bRows = (trace.bottlenecks || []).map(b => `
        <tr>
          <td class="mono">${{esc(b.file_path)}}:${{b.line}}</td>
          <td><span class="badge sev-${{esc(b.severity)}}">${{esc(b.severity)}}</span></td>
          <td class="mono">${{b.avg_time_us}} us</td>
          <td class="mono">${{b.peak_alloc_bytes}} B</td>
          <td>${{esc(b.reason)}}</td>
        </tr>
      `).join('');
      bBody.innerHTML = bRows
        ? `<table><thead><tr><th>Location</th><th>Severity</th><th>Avg Time</th><th>Peak Alloc</th><th>Reason</th></tr></thead><tbody>${{bRows}}</tbody></table>`
        : '<div class="meta">No bottlenecks detected.</div>';
    }}
  </script>
</body>
</html>
"""


@router.post("/api/export")
def api_export(request: ExportRequest) -> Response:
    """Export interactive single-file HTML report or structured JSON bundle."""
    if request.format == "json":
        filename = _safe_filename(request.title, "json")
        bundle = {
            "product": "Vector",
            "attribution": "Team AURA",
            "title": request.title,
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "graph": request.graph.model_dump(),
            "trace": request.trace.model_dump() if request.trace else None,
            "files": [f.model_dump() for f in request.files],
        }
        return Response(
            content=json.dumps(bundle, indent=2),
            media_type="application/json",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )

    filename = _safe_filename(request.title, "html")
    html_doc = build_interactive_html(request)
    return Response(
        content=html_doc,
        media_type="text/html; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
