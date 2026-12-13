"""Bottleneck advisor (POST /api/ai/bottlenecks).

Deterministic rules run over the verified graph + profiler/tracer output:
  * measured hotspots (Punith's BottleneckReport[]) with context-aware fixes
  * nested loops (quadratic risk) detected structurally from the graph
  * realloc copy/move churn, heap fragmentation and leaked blocks from the RAM trace
  * runtime exceptions
Gemini (when configured) only rewrites the explanation/suggestion text of the findings
produced here -- it cannot add findings or locations.
"""

from __future__ import annotations

import json
import logging
from typing import Optional

from contracts.schemas import (
    BottleneckReport,
    Citation,
    CodeGraphResponse,
    ExecutionTraceResponse,
    GraphNode,
    SeverityLevel,
)

from app.ai import gemini_client
from app.ai.context_packer import (
    GROUNDING_RULE,
    clip,
    node_index,
    pack_context,
    serialize_context,
    validate_citations,
)
from app.ai.models import BottleneckAdvice, BottleneckAdviceRequest, BottleneckAdviceResponse

logger = logging.getLogger("vector.ai.bottlenecks")

_SEVERITY_RANK: dict[str, int] = {"high": 0, "medium": 1, "low": 2}
_MAX_ITEMS = 8
_FRAGMENTATION_ALERT_PCT = 30.0


def _ancestors(node: GraphNode, index: dict[str, GraphNode]) -> list[GraphNode]:
    chain: list[GraphNode] = []
    seen: set[str] = set()
    current = node
    while current.parent_id and current.parent_id in index and current.parent_id not in seen:
        seen.add(current.parent_id)
        current = index[current.parent_id]
        chain.append(current)
    return chain


def _loop_depth(node: GraphNode, index: dict[str, GraphNode]) -> int:
    depth = 1 if node.kind == "loop" else 0
    return depth + sum(1 for a in _ancestors(node, index) if a.kind == "loop")


def _enclosing_function(node: GraphNode, index: dict[str, GraphNode]) -> Optional[GraphNode]:
    if node.kind in ("function", "class"):
        return node
    return next((a for a in _ancestors(node, index) if a.kind in ("function", "class")), None)


def _hits_from_reason(reason: str) -> int:
    for token in reason.replace(",", " ").split():
        if token.isdigit():
            return int(token)
    return 1


def _advice_for_report(
    report: BottleneckReport, graph: Optional[CodeGraphResponse]
) -> BottleneckAdvice:
    index = node_index(graph) if graph else {}
    node = index.get(report.node_id)
    where = f"{report.file_path}:{report.line}"
    fn = _enclosing_function(node, index) if node else None
    in_fn = f" inside {fn.label}()" if fn and fn is not node else ""
    hits = _hits_from_reason(report.reason)
    depth = _loop_depth(node, index) if node else 0
    reason_lower = report.reason.lower()

    if "realloc" in reason_lower:
        title = "Repeated realloc copy/move"
        suggestion = (
            "Grow the buffer geometrically (e.g. double the capacity) or reserve the final size "
            "up front, so realloc copies happen O(log n) times instead of on every append."
        )
    elif depth >= 2:
        title = "Quadratic nested loop"
        suggestion = (
            "The inner loop re-scans data for every outer iteration (O(n²)). Replace the inner "
            "scan with a dict/set lookup, or sort once and binary-search, or use an O(n log n) "
            "algorithm such as QuickSort/MergeSort."
        )
    elif report.peak_alloc_bytes >= 2048:
        title = "High memory allocation"
        suggestion = (
            "Avoid building large temporary lists/strings here: stream with generators, reuse "
            "buffers, or process items in place."
        )
    elif hits >= 10 or depth >= 1:
        title = "Hot loop line"
        suggestion = (
            "This line runs on every iteration. Hoist loop-invariant work (lookups, len(), "
            "conversions) out of the loop and cache repeated results."
        )
    elif report.avg_time_us >= 1000:
        title = "Slow single operation"
        suggestion = (
            "One call dominates the runtime (often I/O such as a DB connection or file access). "
            "Reuse the connection/handle, batch the work, or move it off the hot path."
        )
    else:
        title = "Measured hotspot"
        suggestion = "Profile this line with larger inputs; it ranks among the slowest lines in this run."

    explanation = (
        f"{where}{in_fn} — {report.reason}. Average {report.avg_time_us:g} µs per execution"
        + (f", peak +{report.peak_alloc_bytes} B heap delta." if report.peak_alloc_bytes else ".")
    )
    return BottleneckAdvice(
        node_id=report.node_id,
        file_path=report.file_path,
        line=report.line,
        severity=report.severity,
        title=title,
        explanation=explanation,
        suggestion=suggestion,
    )


def _structural_loop_findings(graph: CodeGraphResponse, measured: set[str]) -> list[BottleneckAdvice]:
    index = node_index(graph)
    findings: list[BottleneckAdvice] = []
    for node in graph.nodes:
        if node.kind != "loop" or node.id in measured:
            continue
        if _loop_depth(node, index) < 2:
            continue
        fn = _enclosing_function(node, index)
        findings.append(
            BottleneckAdvice(
                node_id=node.id,
                file_path=node.file_path,
                line=node.start_line,
                severity="medium",
                title="Quadratic nested loop",
                explanation=(
                    f"{node.file_path}:{node.start_line} is a loop nested inside another loop"
                    + (f" in {fn.label}()" if fn else "")
                    + ", so its body runs n×m times for n×m inputs."
                ),
                suggestion=(
                    "Replace the inner scan with a hash lookup (dict/set), pre-sort and "
                    "binary-search, or switch to an O(n log n) algorithm."
                ),
            )
        )
    return findings


def _memory_findings(trace: ExecutionTraceResponse) -> list[BottleneckAdvice]:
    findings: list[BottleneckAdvice] = []
    if not trace.steps:
        return findings
    by_index = {step.step_index: step for step in trace.steps}
    last = trace.steps[-1]

    for block in last.ram.heap_blocks:
        if block.status != "leaked":
            continue
        origin = by_index.get(block.alloc_step) or last
        findings.append(
            BottleneckAdvice(
                node_id=origin.node_id,
                file_path=origin.file_path,
                line=origin.line,
                severity="high",
                title="Memory leak",
                explanation=(
                    f"Heap block '{block.label}' at {block.addr} ({block.size_bytes} B) was allocated at "
                    f"step {block.alloc_step} and never freed before the program exited."
                ),
                suggestion="Call free() on this pointer on every exit path (or wrap ownership in one cleanup block).",
            )
        )

    worst = max(trace.steps, key=lambda s: s.ram.fragmentation_pct)
    if worst.ram.fragmentation_pct >= _FRAGMENTATION_ALERT_PCT:
        findings.append(
            BottleneckAdvice(
                node_id=worst.node_id,
                file_path=worst.file_path,
                line=worst.line,
                severity="medium",
                title="Heap fragmentation",
                explanation=(
                    f"Fragmentation peaks at {worst.ram.fragmentation_pct:.1f}% after step {worst.step_index}: "
                    "free holes sit between live blocks, so large requests may not fit."
                ),
                suggestion=(
                    "Free blocks in reverse allocation order, group same-size allocations (pooling), "
                    "or allocate long-lived blocks first."
                ),
            )
        )

    for step in trace.steps:
        if step.event == "exception":
            findings.append(
                BottleneckAdvice(
                    node_id=step.node_id,
                    file_path=step.file_path,
                    line=step.line,
                    severity="high",
                    title="Runtime exception",
                    explanation=f"Execution raised an exception at {step.file_path}:{step.line} ({clip(step.operation_label, 80)}).",
                    suggestion="Guard the failing operation (validate inputs/indices) or handle the exception explicitly.",
                )
            )
            break
    return findings


def detect_findings(
    graph: Optional[CodeGraphResponse], trace: Optional[ExecutionTraceResponse]
) -> list[BottleneckAdvice]:
    items: list[BottleneckAdvice] = []
    measured: set[str] = set()
    if trace:
        for report in trace.bottlenecks[:5]:
            items.append(_advice_for_report(report, graph))
            measured.add(report.node_id)
        items.extend(_memory_findings(trace))
    if graph:
        items.extend(_structural_loop_findings(graph, measured))

    unique: list[BottleneckAdvice] = []
    seen: set[tuple[str, int, str]] = set()
    for item in items:
        key = (item.file_path, item.line, item.title)
        if key not in seen:
            seen.add(key)
            unique.append(item)
    unique.sort(key=lambda i: _SEVERITY_RANK.get(i.severity, 3))  # stable: keeps profiler ranking
    return unique[:_MAX_ITEMS]


def _citations(items: list[BottleneckAdvice], graph: Optional[CodeGraphResponse]) -> list[Citation]:
    raw = [{"file_path": i.file_path, "line": i.line, "node_id": i.node_id} for i in items]
    if graph:
        return validate_citations(raw, graph)
    # Without a graph, locations come straight from the tracer (measured, not generated).
    return [Citation(**r) for r in raw]


def _fallback_summary(items: list[BottleneckAdvice], trace: Optional[ExecutionTraceResponse]) -> str:
    if not trace or not trace.steps:
        if items:
            return (
                f"No execution trace yet, but the graph shows {len(items)} structural risk(s). "
                "Run the sandbox to measure real per-line timings and memory."
            )
        return "No execution trace yet. Run the sandbox to measure per-line timings, allocations and hotspots."
    if not items:
        return f"The run finished ({len(trace.steps)} steps, {trace.duration_ms:.1f} ms) with no notable hotspots."
    counts: dict[SeverityLevel, int] = {"high": 0, "medium": 0, "low": 0}
    for item in items:
        counts[item.severity] += 1
    top = items[0]
    return (
        f"{len(items)} finding(s) — {counts['high']} high, {counts['medium']} medium, {counts['low']} low "
        f"across {len(trace.steps)} traced steps ({trace.duration_ms:.1f} ms). "
        f"Start with {top.title.lower()} at {top.file_path}:{top.line}: {top.suggestion}"
    )


_SYSTEM = (
    "You are a performance tutor explaining profiler findings to students. "
    + GROUNDING_RULE
    + " Only rewrite the findings you are given (refer to them by index); do not add new "
    "findings, files or lines. Keep each explanation and suggestion to 1-2 sentences and "
    "make suggestions concrete. Reply with JSON: "
    '{"summary":"...","items":[{"index":0,"explanation":"...","suggestion":"..."}]}'
)


def _gemini_refine(
    request: BottleneckAdviceRequest, items: list[BottleneckAdvice]
) -> Optional[tuple[str, list[BottleneckAdvice]]]:
    context = (
        pack_context(request.graph, request.trace, request.selected_node_id, max_chars=12000)
        if request.graph
        else {}
    )
    findings = [
        {"index": i, "location": f"{it.file_path}:{it.line}", "severity": it.severity,
         "title": it.title, "explanation": it.explanation, "suggestion": it.suggestion}
        for i, it in enumerate(items)
    ]
    prompt = (
        "FINDINGS(JSON):\n" + json.dumps(findings, separators=(",", ":"), ensure_ascii=False)
        + "\nGRAPH_CONTEXT(JSON):\n" + serialize_context(context)
    )
    try:
        data = gemini_client.generate_json(_SYSTEM, prompt)
    except gemini_client.GeminiUnavailable as exc:
        logger.info("Bottleneck fallback: %s", exc)
        return None

    summary = data.get("summary")
    if not isinstance(summary, str) or not summary.strip():
        return None
    refined = list(items)
    for entry in data.get("items") or []:
        if not isinstance(entry, dict):
            continue
        idx = entry.get("index")
        if not isinstance(idx, int) or not 0 <= idx < len(items):
            continue
        explanation, suggestion = entry.get("explanation"), entry.get("suggestion")
        update = {}
        if isinstance(explanation, str) and explanation.strip():
            update["explanation"] = clip(explanation, 400)
        if isinstance(suggestion, str) and suggestion.strip():
            update["suggestion"] = clip(suggestion, 400)
        if update:
            refined[idx] = items[idx].model_copy(update=update)
    return clip(summary, 800), refined


def advise(request: BottleneckAdviceRequest) -> BottleneckAdviceResponse:
    items = detect_findings(request.graph, request.trace)
    citations = _citations(items, request.graph)
    if items and gemini_client.is_configured():
        refined = _gemini_refine(request, items)
        if refined is not None:
            summary, refined_items = refined
            return BottleneckAdviceResponse(
                summary=summary, items=refined_items, citations=citations, ai_mode="gemini"
            )
    return BottleneckAdviceResponse(
        summary=_fallback_summary(items, request.trace),
        items=items,
        citations=citations,
        ai_mode="deterministic_fallback",
    )
