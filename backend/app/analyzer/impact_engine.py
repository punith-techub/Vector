"""NetworkX dependency graph and upstream/downstream impact engine."""

from __future__ import annotations

from typing import Sequence

import networkx as nx

from contracts.schemas import CodeGraphResponse, GraphEdge, GraphNode, ImpactEntry


def build_nx_graph(nodes: Sequence[GraphNode], edges: Sequence[GraphEdge]) -> nx.DiGraph:
    """Construct a NetworkX DiGraph from GraphNodes and GraphEdges."""
    graph = nx.DiGraph()
    for node in nodes:
        graph.add_node(node.id, kind=node.kind, file_path=node.file_path)
    for edge in edges:
        if edge.source in graph and edge.target in graph:
            graph.add_edge(edge.source, edge.target, kind=edge.kind, label=edge.label)
    return graph


def compute_impact_map(
    nodes: Sequence[GraphNode],
    edges: Sequence[GraphEdge],
) -> dict[str, ImpactEntry]:
    """Compute exact upstream (nx.ancestors) and downstream (nx.descendants) impact for every node."""
    nx_graph = build_nx_graph(nodes, edges)
    impact_map: dict[str, ImpactEntry] = {}
    for node in nodes:
        upstream = sorted(nx.ancestors(nx_graph, node.id))
        downstream = sorted(nx.descendants(nx_graph, node.id))
        impact_map[node.id] = ImpactEntry(upstream=upstream, downstream=downstream)
    return impact_map


def compute_node_impact(graph: CodeGraphResponse, node_id: str) -> ImpactEntry | None:
    """Return ImpactEntry for a single node from precomputed map or NetworkX fallback."""
    if node_id in graph.impact_map:
        return graph.impact_map[node_id]
    if not any(n.id == node_id for n in graph.nodes):
        return None
    nx_graph = build_nx_graph(graph.nodes, graph.edges)
    return ImpactEntry(
        upstream=sorted(nx.ancestors(nx_graph, node_id)),
        downstream=sorted(nx.descendants(nx_graph, node_id)),
    )
