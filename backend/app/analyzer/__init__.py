"""Multi-language AST/CFG/Dependency analyzer and NetworkX impact engine for Vector."""

from app.analyzer.base_adapter import BaseLanguageAdapter, ParsedModule
from app.analyzer.graph_builder import build_code_graph
from app.analyzer.impact_engine import compute_impact_map, compute_node_impact
from app.analyzer.registry import detect_file_language, get_adapter, supported_languages

__all__ = [
    "BaseLanguageAdapter",
    "ParsedModule",
    "build_code_graph",
    "compute_impact_map",
    "compute_node_impact",
    "detect_file_language",
    "get_adapter",
    "supported_languages",
]
