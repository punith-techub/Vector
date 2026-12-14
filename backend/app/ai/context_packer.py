"""Anti-hallucination context packer for Gemini (meeting decision: never dump raw files).

Input side  -- pack_context() emits ONLY compact structured JSON built from the verified
               Tree-sitter/NetworkX graph: the root node, a prioritized node list (labels,
               summaries, line ranges), edges among those nodes, impact_map neighbours of the
               selected node, the top 5 BottleneckReports, and code snippets capped at 60 lines.
               The payload is shrunk progressively until it fits a character budget.
Output side -- validate_citations() keeps only citations that resolve to real node IDs /
               real file+line ranges in the same graph, so the UI never links to invented code.
"""

from __future__ import annotations

import json
import re
from typing import Any, Iterable, Optional, Sequence

from contracts.schemas import (
    Citation,
    CodeGraphResponse,
    ExecutionTraceResponse,
    GraphNode,
    resolve_node_for_line,
)

GROUNDING_RULE = (
    "Cite only real files, lines, and node IDs present in this verified Tree-sitter graph; "
    "never invent links."
)
MAX_SNIPPET_LINES = 60
DEFAULT_MAX_CHARS = 24000
TOP_BOTTLENECKS = 5
MAX_CITATIONS = 12

_KIND_PRIORITY = {
    "function": 0,
    "class": 1,
    "module": 2,
    "external": 3,
    "loop": 4,
    "branch": 5,
    "call": 6,
    "statement": 7,
}
_LINK_EDGE_PRIORITY = {
    "calls": 0,
    "imports": 1,
    "uses_db": 2,
    "uses_api": 3,
    "control_true": 4,
    "control_false": 5,
    "loop_back": 6,
    "data_flow": 7,
}
_STOP_WORDS = {
    "the", "and", "for", "this", "that", "what", "which", "when", "where", "why", "how",
    "does", "did", "with", "from", "into", "are", "was", "were", "will", "can", "could",
    "should", "would", "about", "explain", "show", "tell", "line", "lines", "code", "file",
    "files", "function", "functions", "module", "modules", "node", "nodes", "edit", "change",
    "break", "breaks", "depend", "depends", "slow", "using", "high", "ram", "memory", "flow",
    "workflow", "use", "uses", "who", "calls", "call", "if", "is", "it", "my", "me", "of",
    "on", "in", "to", "a", "an", "or", "be", "do", "i", "you", "we", "our", "your",
    "dependency", "dependencies", "rely", "relies",
}

# Generic construct words ("the COBOL *program*", "this *subroutine*"). They also occur in
# analyzer labels (Fortran nodes are labelled "PROGRAM MATRIX_KERNEL"), so they count only as
# weak evidence: a real name always outranks them and they never override a named language.
_CONSTRUCT_WORDS = {
    "program", "programs", "subroutine", "subroutines", "procedure", "procedures",
    "paragraph", "paragraphs", "division", "divisions", "section", "sections",
    "method", "methods", "routine", "routines",
}

# Language words -> source extensions. When a question names a language, only that
# language's files are candidates for matching, packing priority and citations (PS-02 #05).
LANGUAGE_EXTENSIONS: dict[str, tuple[str, ...]] = {
    "cobol": (".cob", ".cbl", ".cpy"),
    "fortran": (".f90", ".f95", ".f03", ".f", ".for"),
    "java": (".java",),
    "python": (".py",),
    "c": (".c", ".h"),
}
_LANGUAGE_RE = re.compile(r"(?<![\w.+#-])(cobol|fortran|java|python|c)(?![\w+#])", re.IGNORECASE)

# Progressive budgets: (max_nodes, snippet_nodes, snippet_lines, summary_chars, max_edges, impact_ids)
_BUDGETS: tuple[tuple[int, int, int, int, int, int], ...] = (
    (120, 16, MAX_SNIPPET_LINES, 160, 180, 40),
    (80, 10, MAX_SNIPPET_LINES, 140, 120, 30),
    (40, 6, MAX_SNIPPET_LINES, 120, 60, 20),
    (30, 4, 40, 90, 40, 15),
    (22, 3, 25, 70, 30, 12),
    (16, 2, 15, 50, 20, 10),
    (10, 1, 10, 40, 12, 8),
    (6, 0, 0, 30, 6, 6),
    (3, 0, 0, 0, 0, 4),
)


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------


def normalize_path(path: str) -> str:
    """Same normalization as contracts.schemas (backslashes -> '/', strip leading './')."""
    return re.sub(r"^(?:\./)+", "", path.replace("\\", "/"))


def node_index(graph: CodeGraphResponse) -> dict[str, GraphNode]:
    return {node.id: node for node in graph.nodes}


def clip(text: str, limit: int) -> str:
    text = " ".join((text or "").split())
    if limit <= 0:
        return ""
    return text if len(text) <= limit else text[: max(0, limit - 1)].rstrip() + "…"


def snippet_lines(node: GraphNode, max_lines: int = MAX_SNIPPET_LINES) -> str:
    if max_lines <= 0 or not node.code_snippet:
        return ""
    lines = node.code_snippet.splitlines()[: min(max_lines, MAX_SNIPPET_LINES)]
    return "\n".join(line.rstrip() for line in lines)


def citation_for_node(node: GraphNode, line: Optional[int] = None) -> Citation:
    use_line = line if line is not None and node.start_line <= line <= node.end_line else node.start_line
    return Citation(file_path=node.file_path, line=use_line, node_id=node.id)


def _name_parts(node: GraphNode) -> set[str]:
    raw = f"{node.id} {node.label} {node.file_path}".lower()
    parts = {p for p in re.split(r"[^a-z0-9_]+", raw) if p}
    for part in list(parts):
        parts.update(p for p in part.split("_") if p)
    return parts


def question_tokens(question: Optional[str]) -> list[str]:
    if not question:
        return []
    tokens = [t for t in re.split(r"[^a-z0-9_]+", question.lower()) if len(t) >= 3]
    seen: list[str] = []
    for token in tokens:
        if token not in _STOP_WORDS and token not in seen:
            seen.append(token)
    return seen


def question_languages(question: Optional[str]) -> list[str]:
    """Languages named in the question, in order of appearance ("the COBOL program" -> ["cobol"])."""
    found: list[str] = []
    for match in _LANGUAGE_RE.finditer(question or ""):
        word = match.group(1).lower()
        # A bare "C" only counts as a language next to a code word ("in C", "the C program").
        if word == "c" and not re.search(
            r"\b(in|the|a|my|this|written in|using)\s+c\b|\bc\s+(program|code|file|source|function|module)",
            (question or "").lower(),
        ):
            continue
        if word not in found:
            found.append(word)
    return found


def language_scope(graph: CodeGraphResponse, question: Optional[str]) -> set[str]:
    """Normalized file paths in the graph written in a language the question names.

    Empty when no language is named or the graph has no file in that language, in which case
    callers must not restrict anything (a missing language never hides the whole graph).
    """
    exts = tuple(ext for lang in question_languages(question) for ext in LANGUAGE_EXTENSIONS[lang])
    if not exts:
        return set()
    return {
        normalize_path(node.file_path)
        for node in graph.nodes
        if normalize_path(node.file_path).lower().endswith(exts)
    }


def match_question_nodes(
    graph: CodeGraphResponse, question: Optional[str], prefer_modules: bool = False
) -> list[GraphNode]:
    """Nodes whose id/label/file name matches a meaningful token in the question.

    Ranking: real name hits first, then generic construct words ("program"), then kind.
    If the question names a language present in the graph, only that language's files compete.
    """
    tokens = question_tokens(question)
    if not tokens:
        return []
    scope = language_scope(graph, question)
    languages = set(question_languages(question))
    matches: list[tuple[int, int, int, int, GraphNode]] = []
    for order, node in enumerate(graph.nodes):
        if scope and normalize_path(node.file_path) not in scope:
            continue
        parts = _name_parts(node)
        strong = sum(1 for t in tokens if t in parts and t not in _CONSTRUCT_WORDS and t not in languages)
        weak = sum(1 for t in tokens if t in parts and t in _CONSTRUCT_WORDS)
        if not strong and not weak:
            continue
        kind_rank = _KIND_PRIORITY.get(node.kind, 9)
        if prefer_modules and node.kind == "module":
            kind_rank = -1
        matches.append((-strong, -weak, kind_rank, order, node))
    matches.sort(key=lambda item: item[:4])
    return [m[4] for m in matches]


def trace_peak_bytes(trace: Optional[ExecutionTraceResponse]) -> int:
    if not trace or not trace.steps:
        return 0
    return max(max(step.ram.peak_bytes, step.ram.current_bytes) for step in trace.steps)


# ---------------------------------------------------------------------------
# Packing
# ---------------------------------------------------------------------------


def _prioritized_ids(
    graph: CodeGraphResponse,
    trace: Optional[ExecutionTraceResponse],
    selected_node_id: Optional[str],
    question: Optional[str],
) -> list[str]:
    index = node_index(graph)
    ordered: list[str] = []

    def add(ids: Iterable[Optional[str]]) -> None:
        for node_id in ids:
            if node_id and node_id in index and node_id not in ordered:
                ordered.append(node_id)

    add([selected_node_id])
    add(node.id for node in match_question_nodes(graph, question)[:6])
    scope = language_scope(graph, question)
    if scope:  # "the COBOL program": its module and definitions must survive packing
        scoped = [n for n in graph.nodes if normalize_path(n.file_path) in scope]
        scoped.sort(key=lambda n: (_KIND_PRIORITY.get(n.kind, 9), n.start_line))
        add(n.id for n in scoped[:12])
    if selected_node_id and selected_node_id in graph.impact_map:
        entry = graph.impact_map[selected_node_id]
        add(entry.upstream)
        add(entry.downstream)
    if trace:
        add(report.node_id for report in trace.bottlenecks[:TOP_BOTTLENECKS])
    add([graph.root_node_id])
    rest = sorted(
        graph.nodes,
        key=lambda n: (_KIND_PRIORITY.get(n.kind, 9), normalize_path(n.file_path), n.start_line),
    )
    add(node.id for node in rest)
    return ordered


def _node_entry(node: GraphNode, summary_chars: int) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "id": node.id,
        "label": clip(node.label, 60),
        "kind": node.kind,
        "file": node.file_path,
        "lines": [node.start_line, node.end_line],
    }
    if node.parent_id:
        entry["parent"] = node.parent_id
    if node.complexity and node.complexity > 1:
        entry["complexity"] = node.complexity
    summary = clip(node.summary, summary_chars)
    if summary:
        entry["summary"] = summary
    return entry


def _build(
    graph: CodeGraphResponse,
    trace: Optional[ExecutionTraceResponse],
    selected_node_id: Optional[str],
    ordered_ids: Sequence[str],
    budget: tuple[int, int, int, int, int, int],
) -> dict[str, Any]:
    max_nodes, snippet_nodes, snippet_max_lines, summary_chars, max_edges, impact_ids = budget
    index = node_index(graph)
    chosen = list(ordered_ids[:max_nodes])
    chosen_set = set(chosen)

    nodes: list[dict[str, Any]] = []
    snippets_left = snippet_nodes
    for node_id in chosen:
        node = index[node_id]
        entry = _node_entry(node, summary_chars)
        if snippets_left > 0 and node.kind not in ("module", "external"):
            code = snippet_lines(node, snippet_max_lines)
            if code:
                entry["code"] = code
                snippets_left -= 1
        nodes.append(entry)

    edges = [e for e in graph.edges if e.source in chosen_set and e.target in chosen_set]
    edges.sort(key=lambda e: _LINK_EDGE_PRIORITY.get(e.kind, 9))
    packed_edges = [[e.source, e.kind, e.target] for e in edges[:max_edges]]

    root = index.get(graph.root_node_id)
    context: dict[str, Any] = {
        "grounding_rule": GROUNDING_RULE,
        "project_id": graph.project_id,
        "language": graph.language,
        "root_node": _node_entry(root, 0) if root else {"id": graph.root_node_id},
        "selected_node_id": selected_node_id if selected_node_id in index else None,
        "nodes": nodes,
        "edges": packed_edges,
        "omitted_nodes": max(0, len(graph.nodes) - len(nodes)),
    }

    if selected_node_id and selected_node_id in graph.impact_map:
        entry = graph.impact_map[selected_node_id]
        context["impact"] = {
            "node_id": selected_node_id,
            "upstream": entry.upstream[:impact_ids],
            "downstream": entry.downstream[:impact_ids],
            "upstream_total": len(entry.upstream),
            "downstream_total": len(entry.downstream),
        }

    if trace is not None:
        context["trace"] = {
            "status": trace.status,
            "sandbox_mode": trace.sandbox_mode,
            "steps": len(trace.steps),
            "duration_ms": round(trace.duration_ms, 2),
            "peak_bytes": trace_peak_bytes(trace),
        }
        if trace.stderr.strip():
            context["trace"]["stderr"] = clip(trace.stderr, 160)
        context["bottlenecks"] = [
            {
                "node_id": b.node_id if b.node_id in index else None,
                "file": b.file_path,
                "line": b.line,
                "severity": b.severity,
                "avg_us": round(b.avg_time_us, 2),
                "peak_bytes": b.peak_alloc_bytes,
                "reason": clip(b.reason, 120 if summary_chars else 60),
            }
            for b in trace.bottlenecks[:TOP_BOTTLENECKS]
        ]
    return context


def serialize_context(context: dict[str, Any]) -> str:
    return json.dumps(context, separators=(",", ":"), ensure_ascii=False)


def pack_context(
    graph: CodeGraphResponse,
    trace: Optional[ExecutionTraceResponse] = None,
    selected_node_id: Optional[str] = None,
    question: Optional[str] = None,
    max_chars: int = DEFAULT_MAX_CHARS,
) -> dict[str, Any]:
    """Return the largest packed context whose compact JSON fits within max_chars."""
    ordered = _prioritized_ids(graph, trace, selected_node_id, question)
    context: dict[str, Any] = {}
    for budget in _BUDGETS:
        context = _build(graph, trace, selected_node_id, ordered, budget)
        if len(serialize_context(context)) <= max_chars:
            return context
    return context  # smallest budget; always tiny (3 nodes, no snippets/edges)


# ---------------------------------------------------------------------------
# Output-side grounding
# ---------------------------------------------------------------------------


def _coerce_line(value: Any) -> Optional[int]:
    try:
        line = int(value)
    except (TypeError, ValueError):
        return None
    return line if line >= 1 else None


def validate_citations(raw: Any, graph: CodeGraphResponse, limit: int = MAX_CITATIONS) -> list[Citation]:
    """Keep only citations that resolve to real graph nodes; normalize file/line/node_id."""
    if not isinstance(raw, (list, tuple)):
        return []
    index = node_index(graph)
    by_file: dict[str, list[GraphNode]] = {}
    for node in graph.nodes:
        by_file.setdefault(normalize_path(node.file_path), []).append(node)

    result: list[Citation] = []
    seen: set[tuple[str, int, Optional[str]]] = set()
    for item in raw:
        if isinstance(item, Citation):
            item = item.model_dump()
        if not isinstance(item, dict):
            continue
        node_id = item.get("node_id")
        line = _coerce_line(item.get("line"))
        file_path = item.get("file_path") or item.get("file")
        citation: Optional[Citation] = None

        if isinstance(node_id, str) and node_id in index:
            node = index[node_id]
            same_file = isinstance(file_path, str) and normalize_path(file_path) == normalize_path(node.file_path)
            citation = citation_for_node(node, line if (same_file or not file_path) else None)
        elif isinstance(file_path, str) and line is not None:
            candidates = by_file.get(normalize_path(file_path))
            if candidates and line <= max(n.end_line for n in candidates):
                resolved = resolve_node_for_line(graph.nodes, file_path, line)
                if resolved in index:
                    citation = Citation(file_path=index[resolved].file_path, line=line, node_id=resolved)

        if citation is None:
            continue
        key = (citation.file_path, citation.line, citation.node_id)
        if key in seen:
            continue
        seen.add(key)
        result.append(citation)
        if len(result) >= limit:
            break
    return result
