"""NetworkX GraphBuilder assembling multi-language ParsedModules into CodeGraphResponse."""

from __future__ import annotations

from pathlib import PurePosixPath
from typing import Optional

from contracts.schemas import (
    AbstractionLevel,
    AnalyzeRequest,
    CodeGraphResponse,
    GraphEdge,
    GraphNode,
    SemanticGroup,
    make_node_id,
)

from app.analyzer.base_adapter import ParsedModule, make_edge_id
from app.analyzer.impact_engine import compute_impact_map
from app.analyzer.registry import detect_file_language, get_adapter

_LEVEL_1_KINDS = {"module", "external"}
_LEVEL_2_KINDS = {"module", "class", "function", "loop", "branch", "external"}


def _filter_by_abstraction(
    nodes: list[GraphNode],
    edges: list[GraphEdge],
    level: AbstractionLevel,
    root_id: str,
) -> tuple[list[GraphNode], list[GraphEdge]]:
    """Filter nodes by abstraction level while preserving parent_id & edge connectivity."""
    if level >= 3:
        return nodes, edges

    allowed = _LEVEL_1_KINDS if level == 1 else _LEVEL_2_KINDS

    kept_ids = {n.id for n in nodes if n.kind in allowed or n.id == root_id}
    by_id = {n.id: n for n in nodes}

    filtered_nodes: list[GraphNode] = []
    for n in nodes:
        if n.id not in kept_ids:
            continue
        parent = n.parent_id
        while parent and parent not in kept_ids:
            parent_node = by_id.get(parent)
            parent = parent_node.parent_id if parent_node else None
        filtered_nodes.append(n.model_copy(update={"parent_id": parent}))

    # Re-project edges across removed intermediate nodes so cross-file impact stays intact.
    adj: dict[str, list[tuple[str, GraphEdge]]] = {}
    for e in edges:
        adj.setdefault(e.source, []).append((e.target, e))

    filtered_edges: list[GraphEdge] = []
    seen_pairs: set[tuple[str, str, str]] = set()
    used_edge_ids: set[str] = set()
    edge_idx = 0

    for src in kept_ids:
        # BFS through non-kept nodes to reach next kept descendants
        queue = list(adj.get(src, []))
        visited_hidden: set[str] = set()
        while queue:
            tgt, orig_edge = queue.pop(0)
            if tgt in kept_ids:
                if tgt != src:
                    key = (src, tgt, orig_edge.kind)
                    if key not in seen_pairs:
                        seen_pairs.add(key)
                        edge_idx += 1
                        candidate_id = (
                            orig_edge.id
                            if orig_edge.source == src and orig_edge.target == tgt and orig_edge.id not in used_edge_ids
                            else f"e-proj-{edge_idx}"
                        )
                        while candidate_id in used_edge_ids:
                            edge_idx += 1
                            candidate_id = f"e-proj-{edge_idx}"
                        used_edge_ids.add(candidate_id)
                        filtered_edges.append(
                            GraphEdge(
                                id=candidate_id,
                                source=src,
                                target=tgt,
                                kind=orig_edge.kind,
                                label=orig_edge.label,
                            )
                        )
            elif tgt not in visited_hidden:
                visited_hidden.add(tgt)
                for next_tgt, next_edge in adj.get(tgt, []):
                    queue.append((next_tgt, orig_edge if orig_edge.kind in ("calls", "imports", "uses_db", "uses_api") else next_edge))

    return filtered_nodes, filtered_edges


def build_code_graph(request: AnalyzeRequest) -> CodeGraphResponse:
    """Parse all source files via LanguageAdapters, resolve cross-file links, and compute NetworkX impact."""
    if not request.files:
        return CodeGraphResponse(
            project_id="vector-empty",
            language=request.language or "python",
            root_node_id="empty",
            nodes=[],
            edges=[],
            groups=[],
            impact_map={},
            warnings=["No source files provided for analysis."],
        )

    entry_path = request.entry_file or request.files[0].path
    ordered_files = sorted(
        request.files,
        key=lambda f: (0 if f.path == entry_path else 1, f.path),
    )

    primary_lang = detect_file_language(ordered_files[0], request.language)
    parsed_modules: list[ParsedModule] = []
    warnings: list[str] = []

    for idx, f_obj in enumerate(ordered_files):
        lang = detect_file_language(f_obj, request.language)
        adapter = get_adapter(lang)
        try:
            pm = adapter.parse_file(f_obj.path, f_obj.content, is_root=(idx == 0))
            parsed_modules.append(pm)
        except Exception as exc:  # pragma: no cover - defensive guard
            warnings.append(f"Failed to parse {f_obj.path} with {lang} adapter: {exc}")

    if not parsed_modules:
        return CodeGraphResponse(
            project_id=f"vector-{PurePosixPath(entry_path).stem}",
            language=primary_lang,
            root_node_id=make_node_id(entry_path, "module"),
            nodes=[],
            edges=[],
            groups=[],
            impact_map={},
            warnings=warnings or ["No modules parsed."],
        )

    root_module_id = parsed_modules[0].module_id
    all_nodes: list[GraphNode] = []
    all_edges: list[GraphEdge] = []
    groups: list[SemanticGroup] = []

    module_by_stem: dict[str, str] = {}
    fn_lookup: dict[str, str] = {}
    seen_node_ids: set[str] = set()
    seen_edge_ids: set[str] = set()
    existing_edge_pairs: set[tuple[str, str, str]] = set()
    cross_edge_counter = 0

    def append_edge(source: str, target: str, kind: str, label: Optional[str] = None) -> None:
        nonlocal cross_edge_counter
        if source == target:
            return
        key = (source, target, kind)
        if key in existing_edge_pairs:
            return
        existing_edge_pairs.add(key)
        cross_edge_counter += 1
        edge_id = make_edge_id("xref", cross_edge_counter, source, target)
        while edge_id in seen_edge_ids:
            cross_edge_counter += 1
            edge_id = make_edge_id("xref", cross_edge_counter, source, target)
        seen_edge_ids.add(edge_id)
        all_edges.append(
            GraphEdge(
                id=edge_id,
                source=source,
                target=target,
                kind=kind,  # type: ignore[arg-type]
                label=label,
            )
        )

    for idx, pm in enumerate(parsed_modules):
        module_by_stem[pm.module_stem] = pm.module_id
        for fn_name, fn_id in pm.defined_functions.items():
            fn_lookup.setdefault(fn_name, fn_id)

        group_id = f"grp-{pm.module_stem}"
        group_node_ids: list[str] = []

        for node in pm.nodes:
            if node.id in seen_node_ids:
                continue
            seen_node_ids.add(node.id)
            updated = node.model_copy(
                update={
                    "group_id": group_id,
                    "parent_id": root_module_id if (node.kind == "module" and idx > 0 and node.parent_id is None) else node.parent_id,
                }
            )
            all_nodes.append(updated)
            group_node_ids.append(updated.id)

            # Ensure module/class -> child function structural connectivity for NetworkX impact paths.
            if updated.parent_id and updated.kind in ("function", "class"):
                append_edge(updated.parent_id, updated.id, "data_flow", "defines")

        for edge in pm.edges:
            key = (edge.source, edge.target, edge.kind)
            if key not in existing_edge_pairs:
                existing_edge_pairs.add(key)
                edge_id = edge.id
                if edge_id in seen_edge_ids:
                    cross_edge_counter += 1
                    edge_id = make_edge_id(pm.module_stem, cross_edge_counter, edge.source, edge.target)
                    while edge_id in seen_edge_ids:
                        cross_edge_counter += 1
                        edge_id = make_edge_id(pm.module_stem, cross_edge_counter, edge.source, edge.target)
                    edge = edge.model_copy(update={"id": edge_id})
                seen_edge_ids.add(edge_id)
                all_edges.append(edge)

        groups.append(
            SemanticGroup(
                id=group_id,
                label=pm.group_label or f"Module: {pm.file_path}",
                description=pm.group_description or f"Nodes in {pm.file_path}",
                node_ids=group_node_ids,
                abstraction_level=1 if idx == 0 else 2,
            )
        )

    # Resolve cross-file imports & function calls
    for pm in parsed_modules:
        for imp in pm.pending_imports:
            target_mod = module_by_stem.get(imp.target_stem)
            if target_mod:
                append_edge(imp.source_module_id, target_mod, "imports", f"import {imp.target_stem}")

        for call in pm.pending_calls:
            target_fn = fn_lookup.get(call.target_name)
            if target_fn and target_fn != call.enclosing_fn_id:
                append_edge(call.source_node_id, target_fn, "calls", f"call {call.target_name}")

    visible_nodes, visible_edges = _filter_by_abstraction(
        all_nodes,
        all_edges,
        request.abstraction_level,
        root_module_id,
    )

    visible_ids = {n.id for n in visible_nodes}
    visible_groups = [
        g.model_copy(update={"node_ids": [nid for nid in g.node_ids if nid in visible_ids]})
        for g in groups
    ]
    visible_groups = [g for g in visible_groups if g.node_ids]

    impact_map = compute_impact_map(visible_nodes, visible_edges)

    return CodeGraphResponse(
        project_id=f"vector-{PurePosixPath(entry_path).stem}",
        language=primary_lang,
        root_node_id=root_module_id,
        nodes=visible_nodes,
        edges=visible_edges,
        groups=visible_groups,
        impact_map=impact_map,
        warnings=warnings,
    )
