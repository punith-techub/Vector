"""Abstract base adapter and parsed intermediate structures for Vector."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Optional

from contracts.schemas import EdgeKind, GraphEdge, GraphNode, LanguageName


@dataclass
class PendingImport:
    """Unresolved module import to link across files in GraphBuilder."""

    source_module_id: str
    target_stem: str


@dataclass
class PendingCall:
    """Unresolved function/method call to link across files in GraphBuilder."""

    source_node_id: str
    target_name: str
    enclosing_fn_id: Optional[str] = None
    # Full callee expression as written (e.g. "bb.helper", "self.run"); empty means target_name.
    callee: str = ""


@dataclass
class ImportBinding:
    """A local name bound by an import: `import b as bb` -> (b, None); `from c import f as g` -> (c, f)."""

    module: str
    attr: Optional[str] = None


@dataclass
class ParsedModule:
    """Normalized AST/CFG extraction output from a single source file."""

    file_path: str
    language: LanguageName
    module_id: str
    module_stem: str
    nodes: list[GraphNode] = field(default_factory=list)
    edges: list[GraphEdge] = field(default_factory=list)
    defined_functions: dict[str, str] = field(default_factory=dict)
    pending_imports: list[PendingImport] = field(default_factory=list)
    pending_calls: list[PendingCall] = field(default_factory=list)
    import_bindings: dict[str, ImportBinding] = field(default_factory=dict)
    group_label: str = ""
    group_description: str = ""


class BaseLanguageAdapter(ABC):
    """Pluggable language adapter contract (PS-02 Rule #8)."""

    language: LanguageName
    extensions: tuple[str, ...] = ()

    @abstractmethod
    def parse_file(self, path: str, code: str, *, is_root: bool = False) -> ParsedModule:
        """Parse a single source file into deterministic GraphNodes and local edges."""
        raise NotImplementedError


def make_snippet(lines: list[str], start_line: int, end_line: int, max_lines: int = 4) -> str:
    """Extract a concise 1-based inclusive code snippet."""
    if not lines:
        return ""
    s_idx = max(0, start_line - 1)
    e_idx = min(len(lines), max(s_idx + 1, end_line), s_idx + max_lines)
    return "\n".join(lines[s_idx:e_idx]).strip()


def make_edge_id(prefix: str, idx: int, source: str, target: str) -> str:
    """Build a deterministic edge identifier."""
    return f"e-{prefix}-{idx}"


def is_db_sink_name(name: str) -> bool:
    """Detect common SQL/database sink identifiers across languages."""
    lowered = name.lower()
    return any(
        tok in lowered
        for tok in (
            "sql",
            "sqlite",
            "execute",
            "query",
            "insert",
            "select",
            "update",
            "commit",
            "cursor",
            "jdbc",
            "preparestatement",
            "db.",
            "db_",
        )
    )


def is_api_sink_name(name: str) -> bool:
    """Detect common HTTP/network API sink identifiers."""
    lowered = name.lower()
    return any(
        tok in lowered
        for tok in ("http", "fetch", "requests.", "urllib", "axios", "curl", "webhook", "post", "get_json")
    )
