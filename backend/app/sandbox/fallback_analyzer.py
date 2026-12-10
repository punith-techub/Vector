"""Deterministic multi-language Tree-sitter + NetworkX fallback analyzer.

Lives under backend/app/sandbox/ so it never collides with backend/app/analyzer/
or backend/app/routes/analyze.py when Eshan's branch is merged. Provides exact AST,
CFG, dependency, SemanticGroup, and NetworkX impact_map generation across Python,
C, Java, FORTRAN, and COBOL.
"""

from __future__ import annotations

import ast
import re
from pathlib import PurePosixPath
from typing import Any, Optional, Sequence

import networkx as nx
import tree_sitter
import tree_sitter_c
import tree_sitter_fortran
import tree_sitter_java

from contracts.schemas import (
    AbstractionLevel,
    AnalyzeRequest,
    CodeFile,
    CodeGraphResponse,
    EdgeKind,
    GraphEdge,
    GraphNode,
    ImpactEntry,
    LanguageName,
    SemanticGroup,
    make_node_id,
)

_C_LANG = tree_sitter.Language(tree_sitter_c.language())
_JAVA_LANG = tree_sitter.Language(tree_sitter_java.language())
_FORTRAN_LANG = tree_sitter.Language(tree_sitter_fortran.language())

_EXT_MAP: dict[str, LanguageName] = {
    ".py": "python",
    ".c": "c",
    ".h": "c",
    ".java": "java",
    ".f90": "fortran",
    ".f95": "fortran",
    ".f03": "fortran",
    ".f": "fortran",
    ".for": "fortran",
    ".cob": "cobol",
    ".cbl": "cobol",
}

_DB_HINTS = ("sqlite3", "INSERT INTO", "SELECT ", "UPDATE ", "DELETE FROM", "EXEC SQL", "cursor", "commit")
_API_HINTS = ("requests.", "httpx.", "urllib", "fetch(", "http://", "https://")


def detect_file_language(file_obj: CodeFile, fallback_lang: str = "auto") -> LanguageName:
    """Resolve language from CodeFile.language, extension, or request language."""
    if file_obj.language in ("python", "c", "java", "cobol", "fortran"):
        return file_obj.language
    ext = PurePosixPath(file_obj.path.replace("\\", "/")).suffix.lower()
    if ext in _EXT_MAP:
        return _EXT_MAP[ext]
    if fallback_lang in ("python", "c", "java", "cobol", "fortran"):
        return fallback_lang  # type: ignore[return-value]
    return "python"


def _snippet(lines: list[str], start_line: int, end_line: int, limit: int = 4) -> str:
    s = max(0, start_line - 1)
    e = min(len(lines), max(start_line, end_line))
    return "\n".join(lines[s:e][:limit])


class _GraphAccumulator:
    """Collects unique GraphNodes & GraphEdges and tracks call/import resolution."""

    def __init__(self, root_module_id: str, abstraction_level: AbstractionLevel) -> None:
        self.root_module_id = root_module_id
        self.abstraction_level = abstraction_level
        self.nodes: list[GraphNode] = []
        self.edges: list[GraphEdge] = []
        self._node_ids: set[str] = set()
        self._edge_keys: set[tuple[str, str, str]] = set()
        self.fn_lookup: dict[str, str] = {}
        self.module_by_stem: dict[str, str] = {}
        self.pending_calls: list[tuple[str, str, str]] = []
        self.pending_imports: list[tuple[str, str]] = []
        self.groups: list[SemanticGroup] = []

    def add_node(self, node: GraphNode) -> bool:
        if node.id in self._node_ids:
            return False
        self._node_ids.add(node.id)
        self.nodes.append(node)
        return True

    def add_edge(self, source: str, target: str, kind: EdgeKind, label: Optional[str] = None) -> None:
        if source == target:
            return
        if source not in self._node_ids or target not in self._node_ids:
            return
        key = (source, target, kind)
        if key in self._edge_keys:
            return
        self._edge_keys.add(key)
        self.edges.append(
            GraphEdge(
                id=f"e-{len(self.edges) + 1}",
                source=source,
                target=target,
                kind=kind,
                label=label,
            )
        )


def _parse_python_file(
    file_obj: CodeFile,
    acc: _GraphAccumulator,
    is_root_module: bool,
) -> list[str]:
    lines = file_obj.content.splitlines()
    mod_id = make_node_id(file_obj.path, "module")
    stem = PurePosixPath(file_obj.path.replace("\\", "/")).stem
    acc.module_by_stem[stem] = mod_id
    group_id = f"grp-{stem}"
    group_nodes: list[str] = []

    has_db = any(h in file_obj.content for h in _DB_HINTS)
    has_api = any(h in file_obj.content for h in _API_HINTS)
    mod_parent = None if is_root_module else acc.root_module_id

    try:
        tree = ast.parse(file_obj.content, filename=file_obj.path)
    except SyntaxError:
        acc.add_node(
            GraphNode(
                id=mod_id,
                label=file_obj.path,
                kind="module",
                file_path=file_obj.path,
                start_line=1,
                end_line=max(1, len(lines)),
                parent_id=mod_parent,
                group_id=group_id,
                complexity=1,
                summary=f"Module {file_obj.path} (syntax check pending)",
                code_snippet=_snippet(lines, 1, len(lines)),
            )
        )
        group_nodes.append(mod_id)
        acc.groups.append(
            SemanticGroup(
                id=group_id,
                label=f"{stem} module",
                description=f"Source module {file_obj.path}",
                node_ids=group_nodes,
                abstraction_level=1,
            )
        )
        return group_nodes

    mod_complexity = 1 + sum(
        1 for n in ast.walk(tree) if isinstance(n, (ast.If, ast.While, ast.For, ast.AsyncFor))
    )
    acc.add_node(
        GraphNode(
            id=mod_id,
            label=file_obj.path,
            kind="module",
            file_path=file_obj.path,
            start_line=1,
            end_line=max(1, len(lines)),
            parent_id=mod_parent,
            group_id=group_id,
            complexity=mod_complexity,
            summary=f"Module {file_obj.path} ({len(lines)} lines)",
            code_snippet=_snippet(lines, 1, len(lines)),
        )
    )
    group_nodes.append(mod_id)

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                acc.pending_imports.append((mod_id, alias.name.split(".")[0]))
        elif isinstance(node, ast.ImportFrom) and node.module:
            acc.pending_imports.append((mod_id, node.module.split(".")[0]))

    def _visit_if_chain(
        if_stmt: ast.If,
        parent_id: str,
        enclosing_loop: Optional[str],
        incoming_node: Optional[str],
    ) -> Optional[str]:
        """Emit an if/elif/else chain with clean control_true / control_false edges."""
        s_ln = getattr(if_stmt, "lineno", 1)
        e_ln = getattr(if_stmt, "end_lineno", s_ln) or s_ln
        snip = _snippet(lines, s_ln, e_ln)
        br_id = make_node_id(file_obj.path, "branch", start_line=s_ln)
        header = lines[s_ln - 1].strip() if s_ln <= len(lines) else "if"
        if acc.add_node(
            GraphNode(
                id=br_id,
                label=header[:38],
                kind="branch",
                file_path=file_obj.path,
                start_line=s_ln,
                end_line=e_ln,
                parent_id=parent_id,
                group_id=group_id,
                complexity=2,
                summary=f"Conditional branch at line {s_ln}",
                code_snippet=snip,
            )
        ):
            group_nodes.append(br_id)
            if incoming_node is not None:
                acc.add_edge(incoming_node, br_id, "control_true", "check")
            _visit_block(if_stmt.body, br_id, enclosing_loop=enclosing_loop)

        tail = br_id
        if if_stmt.orelse:
            first_else = if_stmt.orelse[0]
            if isinstance(first_else, ast.If):
                elif_id = _visit_if_chain(first_else, parent_id, enclosing_loop, incoming_node=None)
                if elif_id:
                    acc.add_edge(br_id, elif_id, "control_false", "elif")
                    tail = elif_id
            else:
                el_ln = max(s_ln + 1, getattr(first_else, "lineno", s_ln + 1) - 1)
                el_end = getattr(if_stmt.orelse[-1], "end_lineno", el_ln) or el_ln
                el_id = make_node_id(file_obj.path, "branch", start_line=el_ln)
                el_hdr = lines[el_ln - 1].strip() if el_ln <= len(lines) else "else:"
                if acc.add_node(
                    GraphNode(
                        id=el_id,
                        label=f"else: {el_hdr[:28]}" if not el_hdr.startswith("else") else el_hdr[:38],
                        kind="branch",
                        file_path=file_obj.path,
                        start_line=el_ln,
                        end_line=el_end,
                        parent_id=parent_id,
                        group_id=group_id,
                        complexity=1,
                        summary=f"Else branch at line {el_ln}",
                        code_snippet=_snippet(lines, el_ln, el_end),
                    )
                ):
                    group_nodes.append(el_id)
                    acc.add_edge(br_id, el_id, "control_false", "false")
                    if enclosing_loop:
                        acc.add_edge(el_id, enclosing_loop, "loop_back", "next")
                    _visit_block(if_stmt.orelse, el_id, enclosing_loop=enclosing_loop)
                    tail = el_id
        return tail

    def _visit_block(
        stmts: Sequence[ast.stmt],
        parent_id: str,
        enclosing_loop: Optional[str] = None,
        prev_ctrl_node: Optional[str] = None,
    ) -> Optional[str]:
        last_node = prev_ctrl_node
        for stmt in stmts:
            s_ln = getattr(stmt, "lineno", 1)
            e_ln = getattr(stmt, "end_lineno", s_ln) or s_ln
            snip = _snippet(lines, s_ln, e_ln)

            if isinstance(stmt, ast.ClassDef):
                if acc.abstraction_level >= 2:
                    cls_id = make_node_id(file_obj.path, "class", name=stmt.name)
                    cls_cx = 1 + sum(
                        1 for n in ast.walk(stmt) if isinstance(n, (ast.If, ast.While, ast.For))
                    )
                    if acc.add_node(
                        GraphNode(
                            id=cls_id,
                            label=f"class {stmt.name}",
                            kind="class",
                            file_path=file_obj.path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            group_id=group_id,
                            complexity=cls_cx,
                            summary=f"Class {stmt.name}",
                            code_snippet=snip,
                        )
                    ):
                        group_nodes.append(cls_id)
                        acc.add_edge(parent_id, cls_id, "calls", "defines")
                        _visit_block(stmt.body, cls_id)
                continue

            if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
                if acc.abstraction_level >= 2:
                    fn_id = make_node_id(file_obj.path, "function", name=stmt.name)
                    args = ", ".join(a.arg for a in stmt.args.args[:4])
                    if len(stmt.args.args) > 4:
                        args += ", ..."
                    fn_cx = 1 + sum(
                        1 for n in ast.walk(stmt) if isinstance(n, (ast.If, ast.While, ast.For))
                    )
                    if acc.add_node(
                        GraphNode(
                            id=fn_id,
                            label=f"{stmt.name}({args})",
                            kind="function",
                            file_path=file_obj.path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            group_id=group_id,
                            complexity=fn_cx,
                            summary=f"Function {stmt.name} (L{s_ln}-L{e_ln})",
                            code_snippet=snip,
                        )
                    ):
                        group_nodes.append(fn_id)
                        acc.fn_lookup[stmt.name] = fn_id
                        acc.fn_lookup[f"{stem}.{stmt.name}"] = fn_id
                        tail = _visit_block(stmt.body, fn_id)
                        # Check SQLite / API external sink inside function
                        fn_src = "\n".join(lines[s_ln - 1 : e_ln])
                        if any(h in fn_src for h in ("sqlite3.connect", "INSERT INTO", "CREATE TABLE", "SELECT ")):
                            ext_id = make_node_id(file_obj.path, "external", name=f"{stem}_db")
                            if acc.add_node(
                                GraphNode(
                                    id=ext_id,
                                    label="SQLite: orders DB",
                                    kind="external",
                                    file_path=file_obj.path,
                                    start_line=s_ln,
                                    end_line=e_ln,
                                    parent_id=fn_id,
                                    group_id=group_id,
                                    complexity=1,
                                    summary=f"Database operations inside {stmt.name}()",
                                    code_snippet=snip,
                                )
                            ):
                                group_nodes.append(ext_id)
                            acc.add_edge(fn_id, ext_id, "uses_db", "SQL")
                        if tail and enclosing_loop:
                            acc.add_edge(tail, enclosing_loop, "loop_back", "next")
                continue

            if isinstance(stmt, (ast.While, ast.For, ast.AsyncFor)):
                if acc.abstraction_level >= 2:
                    loop_id = make_node_id(file_obj.path, "loop", start_line=s_ln)
                    header = lines[s_ln - 1].strip() if s_ln <= len(lines) else "loop"
                    loop_cx = 1 + sum(
                        1 for n in ast.walk(stmt) if isinstance(n, (ast.If, ast.While, ast.For))
                    )
                    if acc.add_node(
                        GraphNode(
                            id=loop_id,
                            label=header[:38],
                            kind="loop",
                            file_path=file_obj.path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            group_id=group_id,
                            complexity=loop_cx,
                            summary=f"Loop at line {s_ln}",
                            code_snippet=snip,
                        )
                    ):
                        group_nodes.append(loop_id)
                        if last_node:
                            acc.add_edge(last_node, loop_id, "data_flow", "step")
                        else:
                            acc.add_edge(parent_id, loop_id, "control_true", "enter")
                        body_tail = _visit_block(stmt.body, loop_id, enclosing_loop=loop_id)
                        if body_tail and body_tail != loop_id:
                            acc.add_edge(body_tail, loop_id, "loop_back", "iterate")
                        last_node = loop_id
                continue

            if isinstance(stmt, ast.If):
                if acc.abstraction_level >= 2:
                    last_node = _visit_if_chain(
                        stmt,
                        parent_id=parent_id,
                        enclosing_loop=enclosing_loop,
                        incoming_node=last_node or parent_id,
                    )
                continue

            # Calls inside statements (top-level calls at level >= 2, nested calls at level >= 3)
            stmt_calls: list[str] = []
            for sub in ast.walk(stmt):
                if isinstance(sub, ast.Call):
                    if isinstance(sub.func, ast.Name):
                        stmt_calls.append(sub.func.id)
                    elif isinstance(sub.func, ast.Attribute):
                        stmt_calls.append(sub.func.attr)

            is_top_level = parent_id == mod_id
            should_emit_call = bool(stmt_calls) and (
                (is_top_level and acc.abstraction_level >= 2) or acc.abstraction_level >= 3
            )
            if should_emit_call:
                call_id = make_node_id(file_obj.path, "call", start_line=s_ln)
                label_txt = lines[s_ln - 1].strip() if s_ln <= len(lines) else f"{stmt_calls[0]}()"
                if acc.add_node(
                    GraphNode(
                        id=call_id,
                        label=label_txt[:38],
                        kind="call",
                        file_path=file_obj.path,
                        start_line=s_ln,
                        end_line=e_ln,
                        parent_id=parent_id,
                        group_id=group_id,
                        complexity=1,
                        summary=f"Calls {', '.join(stmt_calls[:3])}",
                        code_snippet=snip,
                    )
                ):
                    group_nodes.append(call_id)
                    acc.add_edge(last_node or parent_id, call_id, "data_flow", "exec")
                    for target_name in stmt_calls:
                        acc.pending_calls.append((call_id, target_name, parent_id))
                    last_node = call_id
            else:
                for target_name in stmt_calls:
                    acc.pending_calls.append((parent_id, target_name, parent_id))

            if isinstance(stmt, ast.Return) and acc.abstraction_level >= 3:
                ret_id = make_node_id(file_obj.path, "statement", start_line=s_ln)
                ret_txt = lines[s_ln - 1].strip() if s_ln <= len(lines) else "return"
                if acc.add_node(
                    GraphNode(
                        id=ret_id,
                        label=ret_txt[:38],
                        kind="statement",
                        file_path=file_obj.path,
                        start_line=s_ln,
                        end_line=e_ln,
                        parent_id=parent_id,
                        group_id=group_id,
                        complexity=1,
                        summary=f"Return at line {s_ln}",
                        code_snippet=snip,
                    )
                ):
                    group_nodes.append(ret_id)
                    acc.add_edge(last_node or parent_id, ret_id, "control_false" if enclosing_loop else "data_flow", "return")
                    last_node = ret_id

        return last_node

    _visit_block(tree.body, mod_id)

    if acc.abstraction_level == 1 and has_db:
        ext_id = make_node_id(file_obj.path, "external", name=f"{stem}_db")
        if acc.add_node(
            GraphNode(
                id=ext_id,
                label="SQLite: orders DB",
                kind="external",
                file_path=file_obj.path,
                start_line=1,
                end_line=max(1, len(lines)),
                parent_id=mod_id,
                group_id=group_id,
                complexity=1,
                summary=f"Database persistence in {file_obj.path}",
                code_snippet=_snippet(lines, 1, len(lines)),
            )
        ):
            group_nodes.append(ext_id)
        acc.add_edge(mod_id, ext_id, "uses_db", "SQL")

    if has_api:
        ext_api = make_node_id(file_obj.path, "external", name=f"{stem}_http")
        if acc.add_node(
            GraphNode(
                id=ext_api,
                label="External HTTP API",
                kind="external",
                file_path=file_obj.path,
                start_line=1,
                end_line=max(1, len(lines)),
                parent_id=mod_id,
                group_id=group_id,
                complexity=1,
                summary=f"Outbound HTTP call in {file_obj.path}",
                code_snippet=_snippet(lines, 1, len(lines)),
            )
        ):
            group_nodes.append(ext_api)
        acc.add_edge(mod_id, ext_api, "uses_api", "HTTP")

    acc.groups.append(
        SemanticGroup(
            id=group_id,
            label=f"{stem} workflow",
            description=f"Components inside {file_obj.path}",
            node_ids=list(dict.fromkeys(group_nodes)),
            abstraction_level=acc.abstraction_level,
        )
    )
    return group_nodes


def _parse_c_file(
    file_obj: CodeFile,
    acc: _GraphAccumulator,
    is_root_module: bool,
) -> list[str]:
    lines = file_obj.content.splitlines()
    raw = file_obj.content.encode("utf-8")
    mod_id = make_node_id(file_obj.path, "module")
    stem = PurePosixPath(file_obj.path.replace("\\", "/")).stem
    group_id = f"grp-{stem}"
    group_nodes: list[str] = []
    mod_parent = None if is_root_module else acc.root_module_id

    parser = tree_sitter.Parser(_C_LANG)
    tree = parser.parse(raw)

    acc.add_node(
        GraphNode(
            id=mod_id,
            label=file_obj.path,
            kind="module",
            file_path=file_obj.path,
            start_line=1,
            end_line=max(1, len(lines)),
            parent_id=mod_parent,
            group_id=group_id,
            complexity=2,
            summary=f"C source module {file_obj.path}",
            code_snippet=_snippet(lines, 1, len(lines)),
        )
    )
    group_nodes.append(mod_id)

    if acc.abstraction_level == 1:
        acc.groups.append(
            SemanticGroup(
                id=group_id,
                label=f"{stem} C module",
                description=f"C module {file_obj.path}",
                node_ids=group_nodes,
                abstraction_level=1,
            )
        )
        return group_nodes

    def _text(node: tree_sitter.Node) -> str:
        return raw[node.start_byte : node.end_byte].decode("utf-8", errors="replace")

    def _walk_c(node: tree_sitter.Node, parent_id: str, prev_seq: Optional[str] = None) -> Optional[str]:
        cur_prev = prev_seq
        for child in node.children:
            s_ln = child.start_point[0] + 1
            e_ln = child.end_point[0] + 1
            snip = _snippet(lines, s_ln, e_ln)

            if child.type == "function_definition":
                decl = child.child_by_field_name("declarator")
                fn_name = "fn"
                if decl is not None:
                    inner = decl.child_by_field_name("declarator") or decl
                    fn_name = _text(inner).split("(")[0].strip("* ") or "fn"
                fn_id = make_node_id(file_obj.path, "function", name=fn_name)
                if acc.add_node(
                    GraphNode(
                        id=fn_id,
                        label=f"{fn_name}()",
                        kind="function",
                        file_path=file_obj.path,
                        start_line=s_ln,
                        end_line=e_ln,
                        parent_id=parent_id,
                        group_id=group_id,
                        complexity=2,
                        summary=f"C function {fn_name} (L{s_ln}-L{e_ln})",
                        code_snippet=snip,
                    )
                ):
                    group_nodes.append(fn_id)
                    acc.fn_lookup[fn_name] = fn_id
                    acc.add_edge(parent_id, fn_id, "calls", "entry")
                    body = child.child_by_field_name("body")
                    if body:
                        _walk_c(body, fn_id)
                continue

            if child.type in ("while_statement", "for_statement", "do_statement"):
                loop_id = make_node_id(file_obj.path, "loop", start_line=s_ln)
                hdr = lines[s_ln - 1].strip() if s_ln <= len(lines) else "loop"
                if acc.add_node(
                    GraphNode(
                        id=loop_id,
                        label=hdr[:38],
                        kind="loop",
                        file_path=file_obj.path,
                        start_line=s_ln,
                        end_line=e_ln,
                        parent_id=parent_id,
                        group_id=group_id,
                        complexity=2,
                        summary=f"C loop at L{s_ln}",
                        code_snippet=snip,
                    )
                ):
                    group_nodes.append(loop_id)
                    acc.add_edge(cur_prev or parent_id, loop_id, "control_true", "loop")
                    body = child.child_by_field_name("body")
                    if body:
                        tail = _walk_c(body, loop_id)
                        if tail:
                            acc.add_edge(tail, loop_id, "loop_back", "next")
                    cur_prev = loop_id
                continue

            if child.type == "if_statement":
                br_id = make_node_id(file_obj.path, "branch", start_line=s_ln)
                hdr = lines[s_ln - 1].strip() if s_ln <= len(lines) else "if"
                if acc.add_node(
                    GraphNode(
                        id=br_id,
                        label=hdr[:38],
                        kind="branch",
                        file_path=file_obj.path,
                        start_line=s_ln,
                        end_line=e_ln,
                        parent_id=parent_id,
                        group_id=group_id,
                        complexity=2,
                        summary=f"C branch at L{s_ln}",
                        code_snippet=snip,
                    )
                ):
                    group_nodes.append(br_id)
                    acc.add_edge(cur_prev or parent_id, br_id, "control_true", "if")
                    cur_prev = br_id
                continue

            if child.type == "call_expression":
                fn_node = child.child_by_field_name("function")
                fn_label = _text(fn_node) if fn_node else "call"
                is_heap_op = fn_label in ("malloc", "calloc", "realloc", "free")
                if is_heap_op or acc.abstraction_level >= 3:
                    call_id = make_node_id(file_obj.path, "call", start_line=s_ln)
                    line_txt = lines[s_ln - 1].strip() if s_ln <= len(lines) else f"{fn_label}(...)"
                    if acc.add_node(
                        GraphNode(
                            id=call_id,
                            label=line_txt[:38],
                            kind="call",
                            file_path=file_obj.path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            group_id=group_id,
                            complexity=1,
                            summary=f"C heap/call op: {fn_label}",
                            code_snippet=snip,
                        )
                    ):
                        group_nodes.append(call_id)
                        acc.add_edge(cur_prev or parent_id, call_id, "data_flow" if cur_prev else "calls")
                        acc.pending_calls.append((call_id, fn_label, parent_id))
                        cur_prev = call_id
                continue

            cur_prev = _walk_c(child, parent_id, cur_prev)
        return cur_prev

    _walk_c(tree.root_node, mod_id)
    acc.groups.append(
        SemanticGroup(
            id=group_id,
            label=f"{stem} C heap & execution",
            description=f"C structures and heap calls in {file_obj.path}",
            node_ids=list(dict.fromkeys(group_nodes)),
            abstraction_level=acc.abstraction_level,
        )
    )
    return group_nodes


def _parse_java_file(file_obj: CodeFile, acc: _GraphAccumulator, is_root_module: bool) -> list[str]:
    lines = file_obj.content.splitlines()
    raw = file_obj.content.encode("utf-8")
    mod_id = make_node_id(file_obj.path, "module")
    stem = PurePosixPath(file_obj.path.replace("\\", "/")).stem
    group_id = f"grp-{stem}"
    group_nodes: list[str] = []
    mod_parent = None if is_root_module else acc.root_module_id

    parser = tree_sitter.Parser(_JAVA_LANG)
    tree = parser.parse(raw)

    acc.add_node(
        GraphNode(
            id=mod_id,
            label=file_obj.path,
            kind="module",
            file_path=file_obj.path,
            start_line=1,
            end_line=max(1, len(lines)),
            parent_id=mod_parent,
            group_id=group_id,
            complexity=2,
            summary=f"Java unit {file_obj.path}",
            code_snippet=_snippet(lines, 1, len(lines)),
        )
    )
    group_nodes.append(mod_id)

    def _text(node: tree_sitter.Node) -> str:
        return raw[node.start_byte : node.end_byte].decode("utf-8", errors="replace")

    if acc.abstraction_level >= 2:
        def _walk_java(node: tree_sitter.Node, parent_id: str) -> None:
            for child in node.children:
                s_ln = child.start_point[0] + 1
                e_ln = child.end_point[0] + 1
                snip = _snippet(lines, s_ln, e_ln)
                if child.type == "class_declaration":
                    name_n = child.child_by_field_name("name")
                    cname = _text(name_n) if name_n else stem
                    cid = make_node_id(file_obj.path, "class", name=cname)
                    if acc.add_node(
                        GraphNode(
                            id=cid,
                            label=f"class {cname}",
                            kind="class",
                            file_path=file_obj.path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            group_id=group_id,
                            complexity=2,
                            summary=f"Java class {cname}",
                            code_snippet=snip,
                        )
                    ):
                        group_nodes.append(cid)
                        acc.add_edge(parent_id, cid, "calls", "class")
                        _walk_java(child, cid)
                elif child.type == "method_declaration":
                    name_n = child.child_by_field_name("name")
                    mname = _text(name_n) if name_n else f"method_{s_ln}"
                    mid = make_node_id(file_obj.path, "function", name=mname)
                    if acc.add_node(
                        GraphNode(
                            id=mid,
                            label=f"{mname}()",
                            kind="function",
                            file_path=file_obj.path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            group_id=group_id,
                            complexity=2,
                            summary=f"Java method {mname}",
                            code_snippet=snip,
                        )
                    ):
                        group_nodes.append(mid)
                        acc.fn_lookup[mname] = mid
                        acc.add_edge(parent_id, mid, "calls", "method")
                        body_txt = _text(child)
                        if "INSERT INTO" in body_txt or "SELECT " in body_txt:
                            ext_id = make_node_id(file_obj.path, "external", name=f"{mname}_db")
                            if acc.add_node(
                                GraphNode(
                                    id=ext_id,
                                    label="SQL: ORDERS table",
                                    kind="external",
                                    file_path=file_obj.path,
                                    start_line=s_ln,
                                    end_line=e_ln,
                                    parent_id=mid,
                                    group_id=group_id,
                                    complexity=1,
                                    summary="SQL query sink",
                                    code_snippet=snip,
                                )
                            ):
                                group_nodes.append(ext_id)
                            acc.add_edge(mid, ext_id, "uses_db", "SQL")
                        _walk_java(child, mid)
                elif child.type in ("for_statement", "while_statement") and acc.abstraction_level >= 3:
                    lid = make_node_id(file_obj.path, "loop", start_line=s_ln)
                    hdr = lines[s_ln - 1].strip() if s_ln <= len(lines) else "loop"
                    if acc.add_node(
                        GraphNode(
                            id=lid,
                            label=hdr[:38],
                            kind="loop",
                            file_path=file_obj.path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            group_id=group_id,
                            complexity=2,
                            summary=f"Loop at L{s_ln}",
                            code_snippet=snip,
                        )
                    ):
                        group_nodes.append(lid)
                        acc.add_edge(parent_id, lid, "control_true", "loop")
                elif child.type == "if_statement" and acc.abstraction_level >= 3:
                    bid = make_node_id(file_obj.path, "branch", start_line=s_ln)
                    hdr = lines[s_ln - 1].strip() if s_ln <= len(lines) else "if"
                    if acc.add_node(
                        GraphNode(
                            id=bid,
                            label=hdr[:38],
                            kind="branch",
                            file_path=file_obj.path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            group_id=group_id,
                            complexity=1,
                            summary=f"Branch at L{s_ln}",
                            code_snippet=snip,
                        )
                    ):
                        group_nodes.append(bid)
                        acc.add_edge(parent_id, bid, "control_true", "if")
                else:
                    _walk_java(child, parent_id)

        _walk_java(tree.root_node, mod_id)

    acc.groups.append(
        SemanticGroup(
            id=group_id,
            label=f"Java: {stem}",
            description=f"Java classes & methods in {file_obj.path}",
            node_ids=list(dict.fromkeys(group_nodes)),
            abstraction_level=acc.abstraction_level,
        )
    )
    return group_nodes


def _parse_fortran_file(file_obj: CodeFile, acc: _GraphAccumulator, is_root_module: bool) -> list[str]:
    lines = file_obj.content.splitlines()
    raw = file_obj.content.encode("utf-8")
    mod_id = make_node_id(file_obj.path, "module")
    stem = PurePosixPath(file_obj.path.replace("\\", "/")).stem
    group_id = f"grp-{stem}"
    group_nodes: list[str] = []
    mod_parent = None if is_root_module else acc.root_module_id

    parser = tree_sitter.Parser(_FORTRAN_LANG)
    tree = parser.parse(raw)

    acc.add_node(
        GraphNode(
            id=mod_id,
            label=file_obj.path,
            kind="module",
            file_path=file_obj.path,
            start_line=1,
            end_line=max(1, len(lines)),
            parent_id=mod_parent,
            group_id=group_id,
            complexity=2,
            summary=f"FORTRAN unit {file_obj.path}",
            code_snippet=_snippet(lines, 1, len(lines)),
        )
    )
    group_nodes.append(mod_id)

    def _text(node: tree_sitter.Node) -> str:
        return raw[node.start_byte : node.end_byte].decode("utf-8", errors="replace")

    if acc.abstraction_level >= 2:
        def _walk_f(node: tree_sitter.Node, parent_id: str) -> None:
            for child in node.children:
                s_ln = child.start_point[0] + 1
                e_ln = child.end_point[0] + 1
                snip = _snippet(lines, s_ln, e_ln)
                if child.type in ("program", "subroutine", "function"):
                    hdr = lines[s_ln - 1].strip() if s_ln <= len(lines) else child.type
                    m = re.search(r"(?:PROGRAM|SUBROUTINE|FUNCTION)\s+([A-Za-z0-9_]+)", hdr, re.I)
                    name = m.group(1) if m else f"{child.type}_{s_ln}"
                    fid = make_node_id(file_obj.path, "function", name=name)
                    if acc.add_node(
                        GraphNode(
                            id=fid,
                            label=f"{name}()",
                            kind="function",
                            file_path=file_obj.path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            group_id=group_id,
                            complexity=2,
                            summary=f"FORTRAN {child.type} {name}",
                            code_snippet=snip,
                        )
                    ):
                        group_nodes.append(fid)
                        acc.fn_lookup[name] = fid
                        acc.add_edge(parent_id, fid, "calls", child.type)
                        _walk_f(child, fid)
                elif child.type in ("do_loop_statement", "do_statement") and acc.abstraction_level >= 3:
                    lid = make_node_id(file_obj.path, "loop", start_line=s_ln)
                    hdr = lines[s_ln - 1].strip() if s_ln <= len(lines) else "DO"
                    if acc.add_node(
                        GraphNode(
                            id=lid,
                            label=hdr[:38],
                            kind="loop",
                            file_path=file_obj.path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            group_id=group_id,
                            complexity=2,
                            summary=f"FORTRAN DO loop at L{s_ln}",
                            code_snippet=snip,
                        )
                    ):
                        group_nodes.append(lid)
                        acc.add_edge(parent_id, lid, "control_true", "DO")
                elif child.type in ("subroutine_call", "call_expression"):
                    txt = _text(child)
                    m = re.search(r"CALL\s+([A-Za-z0-9_]+)", txt, re.I)
                    if m:
                        acc.pending_calls.append((parent_id, m.group(1), parent_id))
                else:
                    _walk_f(child, parent_id)

        _walk_f(tree.root_node, mod_id)

    acc.groups.append(
        SemanticGroup(
            id=group_id,
            label=f"FORTRAN: {stem}",
            description=f"FORTRAN programs & subroutines in {file_obj.path}",
            node_ids=list(dict.fromkeys(group_nodes)),
            abstraction_level=acc.abstraction_level,
        )
    )
    return group_nodes


def _parse_cobol_file(file_obj: CodeFile, acc: _GraphAccumulator, is_root_module: bool) -> list[str]:
    lines = file_obj.content.splitlines()
    mod_id = make_node_id(file_obj.path, "module")
    stem = PurePosixPath(file_obj.path.replace("\\", "/")).stem
    group_id = f"grp-{stem}"
    group_nodes: list[str] = []
    mod_parent = None if is_root_module else acc.root_module_id

    prog_match = re.search(r"PROGRAM-ID\.\s*([A-Za-z0-9_-]+)", file_obj.content, re.I)
    prog_name = prog_match.group(1) if prog_match else file_obj.path

    acc.add_node(
        GraphNode(
            id=mod_id,
            label=f"{file_obj.path} ({prog_name})",
            kind="module",
            file_path=file_obj.path,
            start_line=1,
            end_line=max(1, len(lines)),
            parent_id=mod_parent,
            group_id=group_id,
            complexity=2,
            summary=f"COBOL program {prog_name}",
            code_snippet=_snippet(lines, 1, len(lines)),
        )
    )
    group_nodes.append(mod_id)

    if acc.abstraction_level >= 2:
        in_proc = False
        cur_para: Optional[str] = None
        for idx, raw_line in enumerate(lines, start=1):
            stripped = raw_line.strip()
            if not stripped or stripped.startswith("*"):
                continue
            if re.match(r"PROCEDURE\s+DIVISION\b", stripped, re.I):
                in_proc = True
                continue
            if not in_proc:
                continue
            para_m = re.match(r"^([A-Z0-9][A-Z0-9-]+)\.\s*$", stripped, re.I)
            if para_m and para_m.group(1).upper() not in ("END-EXEC", "END-IF", "STOP"):
                pname = para_m.group(1)
                pid = make_node_id(file_obj.path, "function", name=pname)
                if acc.add_node(
                    GraphNode(
                        id=pid,
                        label=pname,
                        kind="function",
                        file_path=file_obj.path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=mod_id,
                        group_id=group_id,
                        complexity=1,
                        summary=f"COBOL paragraph {pname}",
                        code_snippet=stripped,
                    )
                ):
                    group_nodes.append(pid)
                    acc.fn_lookup[pname] = pid
                    acc.add_edge(mod_id, pid, "calls", "paragraph")
                cur_para = pid
                continue

            perf_m = re.search(r"\bPERFORM\s+([A-Z0-9-]+)", stripped, re.I)
            if perf_m and cur_para:
                acc.pending_calls.append((cur_para, perf_m.group(1), cur_para))
            call_m = re.search(r'\bCALL\s+"([^"]+)"', stripped, re.I)
            if call_m:
                ext_id = make_node_id(file_obj.path, "external", name=call_m.group(1))
                if acc.add_node(
                    GraphNode(
                        id=ext_id,
                        label=f"CALL {call_m.group(1)}",
                        kind="external",
                        file_path=file_obj.path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=cur_para or mod_id,
                        group_id=group_id,
                        complexity=1,
                        summary=f"External COBOL subprogram {call_m.group(1)}",
                        code_snippet=stripped,
                    )
                ):
                    group_nodes.append(ext_id)
                acc.add_edge(cur_para or mod_id, ext_id, "uses_api", "CALL")
            if "EXEC SQL" in stripped.upper():
                ext_db = make_node_id(file_obj.path, "external", name=f"{stem}_sql")
                if acc.add_node(
                    GraphNode(
                        id=ext_db,
                        label="EXEC SQL: PAYROLL_LEDGER",
                        kind="external",
                        file_path=file_obj.path,
                        start_line=idx,
                        end_line=min(len(lines), idx + 2),
                        parent_id=cur_para or mod_id,
                        group_id=group_id,
                        complexity=1,
                        summary="Embedded SQL database sink",
                        code_snippet=_snippet(lines, idx, idx + 2),
                    )
                ):
                    group_nodes.append(ext_db)
                acc.add_edge(cur_para or mod_id, ext_db, "uses_db", "EXEC SQL")

    acc.groups.append(
        SemanticGroup(
            id=group_id,
            label=f"COBOL: {prog_name}",
            description=f"COBOL divisions and paragraphs in {file_obj.path}",
            node_ids=list(dict.fromkeys(group_nodes)),
            abstraction_level=acc.abstraction_level,
        )
    )
    return group_nodes


def build_fallback_code_graph(request: AnalyzeRequest) -> CodeGraphResponse:
    """Build a deterministic CodeGraphResponse across Python, C, Java, FORTRAN, COBOL."""
    if not request.files:
        empty_id = "empty"
        return CodeGraphResponse(
            project_id="vector-empty",
            language=request.language,
            root_node_id=empty_id,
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
    root_module_id = make_node_id(ordered_files[0].path, "module")
    acc = _GraphAccumulator(root_module_id=root_module_id, abstraction_level=request.abstraction_level)

    primary_lang = detect_file_language(ordered_files[0], request.language)
    for idx, f_obj in enumerate(ordered_files):
        lang = detect_file_language(f_obj, request.language)
        is_root = idx == 0
        if lang == "python":
            _parse_python_file(f_obj, acc, is_root)
        elif lang == "c":
            _parse_c_file(f_obj, acc, is_root)
        elif lang == "java":
            _parse_java_file(f_obj, acc, is_root)
        elif lang == "fortran":
            _parse_fortran_file(f_obj, acc, is_root)
        else:
            _parse_cobol_file(f_obj, acc, is_root)

    # Resolve cross-file imports & function calls
    for src_mod, imported_stem in acc.pending_imports:
        target_mod = acc.module_by_stem.get(imported_stem)
        if target_mod:
            acc.add_edge(src_mod, target_mod, "imports", "imports")

    for src_node, target_name, enclosing in acc.pending_calls:
        target_id = acc.fn_lookup.get(target_name)
        if target_id and target_id != enclosing:
            acc.add_edge(src_node, target_id, "calls", f"call {target_name}")

    # Compute exact upstream/downstream impact map with NetworkX
    nx_graph = nx.DiGraph()
    for n in acc.nodes:
        nx_graph.add_node(n.id)
    for e in acc.edges:
        nx_graph.add_edge(e.source, e.target, kind=e.kind)

    impact_map: dict[str, ImpactEntry] = {}
    for n in acc.nodes:
        upstream = sorted(nx.ancestors(nx_graph, n.id))
        downstream = sorted(nx.descendants(nx_graph, n.id))
        impact_map[n.id] = ImpactEntry(upstream=upstream, downstream=downstream)

    return CodeGraphResponse(
        project_id=f"vector-{PurePosixPath(entry_path).stem}",
        language=primary_lang,
        root_node_id=root_module_id,
        nodes=acc.nodes,
        edges=acc.edges,
        groups=acc.groups,
        impact_map=impact_map,
        warnings=[],
    )
