"""Natural-language Q&A (POST /api/ai/chat) and code-diff explanation (POST /api/ai/explain-diff).

Both services build a fully grounded deterministic answer from the verified graph,
impact map and execution trace first. When Gemini is configured, it receives only the
packed context (context_packer) and its answer is accepted only if it carries at least
one citation that validates against the graph; otherwise the deterministic answer wins.
"""

from __future__ import annotations

import difflib
import json
import logging
import re
from collections import deque
from typing import Optional

from contracts.schemas import (
    AIChatRequest,
    AIChatResponse,
    Citation,
    CodeGraphResponse,
    ExecutionTraceResponse,
    GraphNode,
    resolve_node_for_line,
)

from app.ai import gemini_client
from app.ai.bottleneck_advisor import detect_findings
from app.ai.context_packer import (
    GROUNDING_RULE,
    citation_for_node,
    clip,
    language_scope,
    match_question_nodes,
    node_index,
    normalize_path,
    pack_context,
    serialize_context,
    trace_peak_bytes,
    validate_citations,
)
from app.ai.models import (
    ExplainDiffRequest,
    ExplainDiffResponse,
    FileDiffSummary,
    LineRange,
    RuntimeDelta,
)

logger = logging.getLogger("vector.ai.qa")

_MAX_ANSWER_CHARS = 6000
_WORKFLOW_EDGE_KINDS = ("calls", "uses_db", "uses_api", "data_flow", "imports")
_NARRATIVE_KINDS = ("function", "class", "external")

_IMPACT_RE = re.compile(r"\b(break|breaks|impact|affect|affects|depend|depends|dependent|dependency|dependencies|relies|rely|upstream|downstream|who calls|callers?|edit|modify|change|changing|ripple)\b")
_PERF_RE = re.compile(r"\b(slow|slower|bottleneck|hotspot|hot|ram|memory|heap|leak|leaks|fast|faster|perf|performance|time|optimi[sz]e|cpu|alloc|malloc|realloc|fragment)\w*")
_FLOW_RE = re.compile(r"\b(flow|workflow|walk|path|transaction|request|pipeline|happens|sequence|steps?|order of|end[- ]to[- ]end|how does)\b")
_OVERVIEW_RE = re.compile(r"\b(overview|summar\w*|architecture|structure|what is this|what does this|project)\b")


def _loc(node: GraphNode) -> str:
    if node.end_line > node.start_line:
        return f"[{node.file_path}:{node.start_line}] (lines {node.start_line}-{node.end_line})"
    return f"[{node.file_path}:{node.start_line}]"


def _name(node: GraphNode) -> str:
    return f"`{node.label}`"


def _detect_intent(question: str) -> str:
    q = question.lower()
    if _IMPACT_RE.search(q) and not re.search(r"\bwhy\b.*\bslow\b", q):
        return "impact"
    if _PERF_RE.search(q):
        return "performance"
    if _FLOW_RE.search(q):
        return "workflow"
    if _OVERVIEW_RE.search(q):
        return "overview"
    return "explain"


def _target_node(
    graph: CodeGraphResponse, question: str, selected_node_id: Optional[str]
) -> tuple[Optional[GraphNode], str]:
    """Return (node, how) where how is 'referential', 'question', 'selected' or 'none'."""
    index = node_index(graph)
    prefer_modules = bool(re.search(r"\bmodules?\b|\bfiles?\b", question.lower()))
    matched = match_question_nodes(graph, question, prefer_modules=prefer_modules)
    referential = re.search(r"\b(this|selected|current|here)\b", question.lower())
    if referential and selected_node_id in index:
        return index[selected_node_id], "referential"  # "this function" means the selection
    if matched:
        return matched[0], "question"
    scope = language_scope(graph, question)
    if scope:  # "the COBOL program" with no name in it -> that language's module
        in_scope = [n for n in graph.nodes if normalize_path(n.file_path) in scope]
        modules = [n for n in in_scope if n.kind == "module"] or in_scope
        return modules[0], "question"
    if selected_node_id in index:
        return index[selected_node_id], "selected"
    return None, "none"


def _out_edges(graph: CodeGraphResponse) -> dict[str, list[tuple[str, str]]]:
    adjacency: dict[str, list[tuple[str, str]]] = {}
    for edge in graph.edges:
        adjacency.setdefault(edge.source, []).append((edge.kind, edge.target))
    return adjacency


def _in_edges(graph: CodeGraphResponse) -> dict[str, list[tuple[str, str]]]:
    adjacency: dict[str, list[tuple[str, str]]] = {}
    for edge in graph.edges:
        adjacency.setdefault(edge.target, []).append((edge.kind, edge.source))
    return adjacency


# ---------------------------------------------------------------------------
# Deterministic answers
# ---------------------------------------------------------------------------


def _workflow_answer(graph: CodeGraphResponse, target: Optional[GraphNode]) -> tuple[str, list[Citation]]:
    index = node_index(graph)
    out = _out_edges(graph)
    starts: list[str] = []
    if target and target.kind in ("function", "class", "module"):
        starts.append(target.id)
    if graph.root_node_id in index and graph.root_node_id not in starts:
        starts.append(graph.root_node_id)

    visited: set[str] = set()
    sequence: list[GraphNode] = []
    queue: deque[str] = deque(starts)
    while queue and len(sequence) < 10:
        current = queue.popleft()
        if current in visited or current not in index:
            continue
        visited.add(current)
        node = index[current]
        if node.kind in _NARRATIVE_KINDS:
            sequence.append(node)
        # Follow call/DB/API edges first so the narrative mirrors execution order.
        for kind in _WORKFLOW_EDGE_KINDS:
            for edge_kind, nxt in out.get(current, []):
                if edge_kind == kind and nxt not in visited:
                    queue.append(nxt)

    if not sequence:
        sequence = sorted(
            (n for n in graph.nodes if n.kind in ("function", "class")),
            key=lambda n: (normalize_path(n.file_path), n.start_line),
        )[:8]
    if not sequence:
        root = index.get(graph.root_node_id)
        if not root:
            return "The graph has no nodes to describe yet.", []
        return f"The project starts at {_name(root)} {_loc(root)}; no functions were detected.", [citation_for_node(root)]

    lines: list[str] = []
    citations: list[Citation] = []
    for step, node in enumerate(sequence, start=1):
        sinks = {k for k, _ in out.get(node.id, []) if k in ("uses_db", "uses_api")}
        callees = [index[t].label for k, t in out.get(node.id, []) if k == "calls" and t in index]
        detail = clip(node.summary, 90)
        extra = []
        if callees:
            extra.append("calls " + ", ".join(f"`{c}`" for c in callees[:4]))
        if "uses_db" in sinks:
            extra.append("reads/writes the database")
        if "uses_api" in sinks:
            extra.append("calls an external API")
        if node.kind == "external":
            extra.append("external resource")
        suffix = f" — {'; '.join(extra)}" if extra else ""
        lines.append(f"{step}. {_name(node)} {_loc(node)}{(': ' + detail) if detail else ''}{suffix}")
        citations.append(citation_for_node(node))

    start = sequence[0]
    header = f"Workflow traced from the verified call graph, starting at {_name(start)}:"
    return header + "\n" + "\n".join(lines), citations


def _impact_answer(
    graph: CodeGraphResponse, target: Optional[GraphNode], question: str
) -> tuple[str, list[Citation]]:
    index = node_index(graph)
    if target is None:
        return (
            "Select a node in the Skill Tree (or name a function/module in your question) and I will "
            "list exactly what depends on it, using the NetworkX impact map.",
            [],
        )
    entry = graph.impact_map.get(target.id)
    upstream = [index[i] for i in (entry.upstream if entry else []) if i in index]
    downstream = [index[i] for i in (entry.downstream if entry else []) if i in index]
    if entry is None:
        incoming = _in_edges(graph).get(target.id, [])
        upstream = [index[s] for _, s in incoming if s in index]
        downstream = [index[t] for _, t in _out_edges(graph).get(target.id, []) if t in index]

    def describe(nodes: list[GraphNode]) -> str:
        priority = {"external": 0, "module": 1, "function": 2, "class": 3}
        key = [n for n in nodes if n.kind in priority] or nodes
        key = sorted(key, key=lambda n: (priority.get(n.kind, 9), n.start_line, n.id))
        shown = ", ".join(f"{_name(n)} [{n.file_path}:{n.start_line}]" for n in key[:6])
        more = f" (+{len(nodes) - min(len(key), 6)} more)" if len(nodes) > min(len(key), 6) else ""
        return shown + more

    upstream_files: list[str] = []
    for node in upstream:
        if node.file_path != target.file_path and node.file_path not in upstream_files:
            upstream_files.append(node.file_path)

    parts = [f"Impact of editing {_name(target)} {_loc(target)} (from the NetworkX dependency graph):"]
    if upstream:
        parts.append(f"• Upstream — {len(upstream)} node(s) depend on it and may break: {describe(upstream)}.")
    else:
        parts.append("• Upstream — nothing in the analyzed code depends on it; edits are locally contained.")
    if downstream:
        parts.append(f"• Downstream — it relies on {len(downstream)} node(s): {describe(downstream)}.")
    else:
        parts.append("• Downstream — it does not call into other analyzed code.")
    if upstream_files:
        parts.append("• Other files/modules that depend on it: " + ", ".join(upstream_files) + ".")
    if re.search(r"\bmodules?\b|\bfiles?\b", question.lower()) and not upstream_files:
        parts.append("• No other module depends on it.")
    parts.append("Re-run the sandbox after editing to confirm these paths still behave the same.")

    citations = [citation_for_node(target)]
    citations += [citation_for_node(n) for n in upstream if n.kind in ("function", "class", "module")][:6]
    citations += [citation_for_node(n) for n in downstream if n.kind in ("function", "class", "external")][:3]
    return "\n".join(parts), citations


def _performance_answer(
    graph: CodeGraphResponse, trace: Optional[ExecutionTraceResponse], target: Optional[GraphNode]
) -> tuple[str, list[Citation]]:
    findings = detect_findings(graph, trace)
    if target is not None:
        focused = [f for f in findings if f.node_id == target.id or (
            normalize_path(f.file_path) == normalize_path(target.file_path)
            and target.start_line <= f.line <= target.end_line)]
        if focused:
            findings = focused + [f for f in findings if f not in focused]

    if not findings:
        if not trace or not trace.steps:
            return (
                "There is no execution trace yet, so I cannot measure speed or RAM. Click Run Sandbox, "
                "then ask again — I will rank lines by measured microseconds and heap allocation.",
                [citation_for_node(target)] if target else [],
            )
        return (
            f"The run completed in {trace.duration_ms:.1f} ms over {len(trace.steps)} steps "
            f"(peak {trace_peak_bytes(trace)} B) with no notable hotspots.",
            [],
        )

    lines = []
    for item in findings[:4]:
        lines.append(
            f"• [{item.file_path}:{item.line}] {item.severity.upper()} — {item.title}: "
            f"{clip(item.explanation, 160)} Fix: {item.suggestion}"
        )
    header = "Performance diagnosis from the profiler and RAM trace:"
    if trace and trace.steps:
        header += f" {len(trace.steps)} steps, {trace.duration_ms:.1f} ms, peak {trace_peak_bytes(trace)} B."
    raw = [{"file_path": f.file_path, "line": f.line, "node_id": f.node_id} for f in findings[:4]]
    return header + "\n" + "\n".join(lines), validate_citations(raw, graph)


def _explain_answer(
    graph: CodeGraphResponse, target: Optional[GraphNode], trace: Optional[ExecutionTraceResponse]
) -> tuple[str, list[Citation]]:
    if target is None:
        return _overview_answer(graph)
    index = node_index(graph)
    out = _out_edges(graph).get(target.id, [])
    incoming = _in_edges(graph).get(target.id, [])
    children = [n for n in graph.nodes if n.parent_id == target.id]
    callers = [index[s] for k, s in incoming if k == "calls" and s in index]
    callees = [index[t] for k, t in out if k == "calls" and t in index]

    parts = [f"{_name(target)} is a {target.kind} {_loc(target)}."]
    if target.summary:
        parts.append(clip(target.summary, 200))
    parent = index.get(target.parent_id) if target.parent_id else None
    if parent:
        parts.append(f"It belongs to {_name(parent)} [{parent.file_path}:{parent.start_line}].")
    if children:
        kinds: dict[str, int] = {}
        for child in children:
            kinds[child.kind] = kinds.get(child.kind, 0) + 1
        parts.append("It contains " + ", ".join(f"{v} {k}(s)" for k, v in kinds.items()) + ".")
    if callers:
        parts.append("Called by " + ", ".join(f"{_name(c)} [{c.file_path}:{c.start_line}]" for c in callers[:5]) + ".")
    if callees:
        parts.append("Calls " + ", ".join(f"{_name(c)} [{c.file_path}:{c.start_line}]" for c in callees[:5]) + ".")
    if {k for k, _ in out} & {"uses_db"}:
        parts.append("It touches the database.")
    if target.complexity > 1:
        parts.append(f"Cyclomatic complexity: {target.complexity}.")
    if trace and trace.steps:
        hits = sum(1 for s in trace.steps if s.node_id == target.id or (
            normalize_path(s.file_path) == normalize_path(target.file_path)
            and target.start_line <= s.line <= target.end_line))
        parts.append(f"In the last run, execution passed through it {hits} time(s).")
    citations = [citation_for_node(target)] + [citation_for_node(n) for n in (callers + callees)[:5]]
    return " ".join(parts), citations


def _overview_answer(graph: CodeGraphResponse) -> tuple[str, list[Citation]]:
    index = node_index(graph)
    counts: dict[str, int] = {}
    for node in graph.nodes:
        counts[node.kind] = counts.get(node.kind, 0) + 1
    modules = [n for n in graph.nodes if n.kind == "module"]
    functions = [n for n in graph.nodes if n.kind in ("function", "class")]
    root = index.get(graph.root_node_id)
    parts = [
        f"This {graph.language} project has {len(graph.nodes)} analyzed nodes "
        + "(" + ", ".join(f"{v} {k}" for k, v in sorted(counts.items())) + ")"
        + f" and {len(graph.edges)} verified edges."
    ]
    if root:
        parts.append(f"Entry point: {_name(root)} {_loc(root)}.")
    if modules:
        parts.append("Modules: " + ", ".join(m.label for m in modules[:8]) + ".")
    if functions:
        parts.append("Key functions: " + ", ".join(f"{_name(f)} [{f.file_path}:{f.start_line}]" for f in functions[:6]) + ".")
    parts.append("Ask about a workflow, the impact of editing a node, or why a line is slow.")
    citations = ([citation_for_node(root)] if root else []) + [citation_for_node(f) for f in functions[:5]]
    return " ".join(parts), citations


def fallback_answer(request: AIChatRequest) -> AIChatResponse:
    graph = request.graph
    question = (request.question or "").strip()
    if not graph.nodes:
        return AIChatResponse(
            answer="No code graph is loaded yet. Pick a preset or paste code so I can analyze it.",
            citations=[],
            ai_mode="deterministic_fallback",
        )
    target, how = _target_node(graph, question, request.selected_node_id)
    intent = _detect_intent(question) if question else "overview"
    if intent == "workflow":
        # A flow question starts at the entry point unless it names a node or says "this ...";
        # an incidental Skill-Tree selection must not reorder the whole workflow.
        answer, citations = _workflow_answer(graph, target if how in ("question", "referential") else None)
    elif intent == "impact":
        answer, citations = _impact_answer(graph, target, question)
    elif intent == "performance":
        answer, citations = _performance_answer(graph, request.trace, target)
    elif intent == "overview":
        answer, citations = _overview_answer(graph)
    else:
        answer, citations = _explain_answer(graph, target, request.trace)
    return AIChatResponse(
        answer=clip_answer(answer),
        citations=validate_citations(citations, graph),
        ai_mode="deterministic_fallback",
    )


def clip_answer(text: str) -> str:
    text = text.strip()
    return text if len(text) <= _MAX_ANSWER_CHARS else text[: _MAX_ANSWER_CHARS - 1].rstrip() + "…"


# ---------------------------------------------------------------------------
# Gemini path
# ---------------------------------------------------------------------------

_CHAT_SYSTEM = (
    "You are Vector's code tutor. Answer the student's question about the codebase using ONLY "
    "the verified graph context provided (nodes, edges, impact map, bottlenecks, snippets). "
    + GROUNDING_RULE
    + " Reference code inline as [file:line]. If the context is insufficient, say so plainly. "
    "When suggesting a code change, include it in one fenced code block that replaces the "
    "selected node's lines. Keep answers under 350 words. Reply with JSON: "
    '{"answer":"...","citations":[{"file_path":"...","line":1,"node_id":"..."}]}'
)


def answer(request: AIChatRequest) -> AIChatResponse:
    fallback = fallback_answer(request)
    if not request.graph.nodes or not gemini_client.is_configured():
        return fallback
    context = pack_context(request.graph, request.trace, request.selected_node_id, request.question)
    prompt = (
        f"QUESTION: {request.question.strip()}\n"
        f"DETERMINISTIC_ANALYSIS (verified facts you may rephrase): {clip(fallback.answer, 1200)}\n"
        f"CONTEXT(JSON): {serialize_context(context)}"
    )
    try:
        data = gemini_client.generate_json(_CHAT_SYSTEM, prompt)
    except gemini_client.GeminiUnavailable as exc:
        logger.info("Chat fallback: %s", exc)
        return fallback
    text = data.get("answer")
    citations = validate_citations(data.get("citations"), request.graph)
    scope = language_scope(request.graph, request.question)
    if scope:  # the question named a language: citations must come from that language's files
        citations = [c for c in citations if normalize_path(c.file_path) in scope]
    if not isinstance(text, str) or not text.strip() or not citations:
        logger.info("Chat fallback: Gemini answer missing or ungrounded")
        return fallback
    return AIChatResponse(answer=clip_answer(text), citations=citations, ai_mode="gemini")


# ---------------------------------------------------------------------------
# Diff explanation
# ---------------------------------------------------------------------------


def _diff_file(original: str, modified: str) -> tuple[int, int, list[LineRange], list[str]]:
    a, b = original.splitlines(), modified.splitlines()
    added = removed = 0
    ranges: list[LineRange] = []
    hunks: list[str] = []
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if tag == "equal":
            continue
        removed += i2 - i1
        added += j2 - j1
        start = j1 + 1
        end = max(start, j2) if j2 > j1 else start
        end = min(end, max(1, len(b)))
        start = min(start, end)
        ranges.append(LineRange(start=start, end=end))
        for line in a[i1:i2][:6]:
            hunks.append(f"-{start}: {line}")
        for offset, line in enumerate(b[j1:j2][:6]):
            hunks.append(f"+{j1 + 1 + offset}: {line}")
    return added, removed, ranges, hunks


def _nodes_for_ranges(graph: Optional[CodeGraphResponse], file_path: str, ranges: list[LineRange]) -> list[str]:
    if not graph:
        return []
    index = node_index(graph)
    found: list[str] = []
    for rng in ranges:
        for line in range(rng.start, min(rng.end, rng.start + 200) + 1):
            resolved = resolve_node_for_line(graph.nodes, file_path, line)
            node = index.get(resolved)
            if not node:
                continue
            # Report the enclosing function/class too: it is what students recognise.
            chain = [node]
            current = node
            while current.parent_id and current.parent_id in index and current.kind not in ("function", "class"):
                current = index[current.parent_id]
                chain.append(current)
            for candidate in chain:
                if candidate.kind in ("function", "class") or candidate is node:
                    if candidate.id not in found:
                        found.append(candidate.id)
    return found[:10]


def _runtime_delta(
    baseline: Optional[ExecutionTraceResponse], current: Optional[ExecutionTraceResponse]
) -> Optional[RuntimeDelta]:
    if not baseline or not current:
        return None
    b_peak, c_peak = trace_peak_bytes(baseline), trace_peak_bytes(current)
    return RuntimeDelta(
        baseline_status=baseline.status,
        current_status=current.status,
        baseline_steps=len(baseline.steps),
        current_steps=len(current.steps),
        steps_delta=len(current.steps) - len(baseline.steps),
        baseline_peak_bytes=b_peak,
        current_peak_bytes=c_peak,
        peak_bytes_delta=c_peak - b_peak,
        baseline_duration_ms=round(baseline.duration_ms, 3),
        current_duration_ms=round(current.duration_ms, 3),
        duration_ms_delta=round(current.duration_ms - baseline.duration_ms, 3),
    )


def _verdict(delta: Optional[RuntimeDelta], current: Optional[ExecutionTraceResponse]) -> str:
    if delta is None:
        return "unknown"
    if delta.baseline_status == "ok" and delta.current_status != "ok":
        return "broke"
    if delta.baseline_status != "ok" and delta.current_status == "ok":
        return "fixed"
    better = (delta.steps_delta < 0) + (delta.peak_bytes_delta < 0)
    worse = (delta.steps_delta > 0) + (delta.peak_bytes_delta > 0)
    if better > worse:
        return "improved"
    if worse > better:
        return "regressed"
    return "neutral"


def _signed(value: float, unit: str) -> str:
    sign = "+" if value > 0 else ""
    return f"{sign}{value:g}{unit}"


def _fallback_diff_summary(
    changed: list[FileDiffSummary],
    delta: Optional[RuntimeDelta],
    verdict: str,
    graph: Optional[CodeGraphResponse],
    current: Optional[ExecutionTraceResponse],
) -> str:
    if not changed:
        return "No code changes detected between the original and modified files."
    index = node_index(graph) if graph else {}
    total_added = sum(c.added for c in changed)
    total_removed = sum(c.removed for c in changed)
    parts = [f"You changed {len(changed)} file(s): +{total_added} / -{total_removed} line(s)."]
    for item in changed[:4]:
        spans = ", ".join(f"{r.start}" if r.start == r.end else f"{r.start}-{r.end}" for r in item.changed_ranges[:4])
        fns = [index[i] for i in item.node_ids if i in index and index[i].kind in ("function", "class")]
        inside = (" inside " + ", ".join(f"`{f.label}` [{f.file_path}:{f.start_line}]" for f in fns[:3])) if fns else ""
        parts.append(f"{item.file_path} lines {spans}{inside}.")
    if graph:
        affected: list[str] = []
        for item in changed:
            for node_id in item.node_ids:
                entry = graph.impact_map.get(node_id)
                for upstream in (entry.upstream if entry else []):
                    if upstream in index and index[upstream].kind in ("function", "class", "module") and upstream not in affected:
                        affected.append(upstream)
        if affected:
            parts.append(
                "Code that depends on the edit and should be re-tested: "
                + ", ".join(f"`{index[a].label}`" for a in affected[:5]) + "."
            )
    if delta is None:
        parts.append("Run the sandbox on the edited code to measure the runtime and memory effect.")
    else:
        parts.append(
            f"Runtime: steps {delta.baseline_steps}→{delta.current_steps} ({_signed(delta.steps_delta, '')}), "
            f"peak RAM {delta.baseline_peak_bytes}→{delta.current_peak_bytes} B ({_signed(delta.peak_bytes_delta, ' B')}), "
            f"duration {delta.baseline_duration_ms:g}→{delta.current_duration_ms:g} ms."
        )
        verdict_text = {
            "broke": "The edit BROKE execution",
            "fixed": "The edit FIXED a failing run",
            "improved": "Overall the edit IMPROVED behaviour",
            "regressed": "Overall the edit made the run heavier (regressed)",
            "neutral": "The edit had no measurable effect on steps or memory",
        }.get(verdict, "")
        if verdict == "broke" and current and current.stderr.strip():
            verdict_text += f": {clip(current.stderr.strip().splitlines()[-1], 140)}"
        if verdict_text:
            parts.append(verdict_text + ".")
    return " ".join(parts)


_DIFF_SYSTEM = (
    "You explain to a student how their code edit changed program behaviour. "
    + GROUNDING_RULE
    + " Use the diff hunks, the measured runtime delta and the graph context only. State clearly "
    "whether the edit improved or broke behaviour and why, in under 150 words. Reference code as "
    '[file:line]. Reply with JSON: {"summary":"...","citations":[{"file_path":"...","line":1,"node_id":"..."}]}'
)


def explain_diff(request: ExplainDiffRequest) -> ExplainDiffResponse:
    originals = {normalize_path(f.path): f for f in request.original_files}
    changed: list[FileDiffSummary] = []
    hunks_text: list[str] = []
    for modified in request.modified_files:
        original = originals.get(normalize_path(modified.path))
        before = original.content if original else ""
        if before == modified.content:
            continue
        added, removed, ranges, hunks = _diff_file(before, modified.content)
        if not ranges:
            continue
        changed.append(
            FileDiffSummary(
                file_path=modified.path,
                added=added,
                removed=removed,
                changed_ranges=ranges,
                node_ids=_nodes_for_ranges(request.graph, modified.path, ranges),
            )
        )
        hunks_text.append(f"### {modified.path}\n" + "\n".join(hunks[:40]))

    delta = _runtime_delta(request.baseline_trace, request.current_trace)
    verdict = _verdict(delta, request.current_trace)

    raw_citations = []
    for item in changed:
        for rng in item.changed_ranges[:3]:
            raw_citations.append({"file_path": item.file_path, "line": rng.start})
        raw_citations.extend({"node_id": node_id} for node_id in item.node_ids[:3])
    citations = validate_citations(raw_citations, request.graph) if request.graph else [
        Citation(file_path=c["file_path"], line=c["line"]) for c in raw_citations if "file_path" in c
    ]

    summary = _fallback_diff_summary(changed, delta, verdict, request.graph, request.current_trace)
    ai_mode = "deterministic_fallback"

    if changed and gemini_client.is_configured():
        selected = next((i for c in changed for i in c.node_ids), None)
        context = pack_context(request.graph, request.current_trace, selected, max_chars=12000) if request.graph else {}
        prompt = (
            "DIFF_HUNKS:\n" + "\n".join(hunks_text)[:2500] + "\n"
            + "RUNTIME_DELTA(JSON): " + (json.dumps(delta.model_dump()) if delta else "null") + "\n"
            + f"VERDICT: {verdict}\nDETERMINISTIC_SUMMARY: {summary}\n"
            + "GRAPH_CONTEXT(JSON): " + serialize_context(context)
        )
        try:
            data = gemini_client.generate_json(_DIFF_SYSTEM, prompt)
            text = data.get("summary")
            model_citations = validate_citations(data.get("citations"), request.graph) if request.graph else []
            if isinstance(text, str) and text.strip():
                summary = clip_answer(text)
                ai_mode = "gemini"
                if model_citations:
                    citations = model_citations
        except gemini_client.GeminiUnavailable as exc:
            logger.info("Diff fallback: %s", exc)

    return ExplainDiffResponse(
        summary=summary,
        verdict=verdict,
        changed_files=changed,
        runtime_delta=delta,
        citations=citations,
        ai_mode=ai_mode,  # type: ignore[arg-type]
    )
