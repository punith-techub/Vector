"""Tree-sitter Python adapter with deterministic AST fallback."""

from __future__ import annotations

import ast
import re
from pathlib import PurePosixPath
from typing import Any, Optional

from contracts.schemas import EdgeKind, GraphEdge, GraphNode, make_node_id

from app.analyzer.base_adapter import (
    BaseLanguageAdapter,
    ImportBinding,
    ParsedModule,
    PendingCall,
    PendingImport,
    is_api_sink_name,
    is_db_sink_name,
    make_edge_id,
    make_snippet,
)

try:
    import tree_sitter_python as _ts_python  # type: ignore
    from tree_sitter import Language as _TSLanguage, Parser as _TSParser  # type: ignore

    _PY_LANGUAGE = _TSLanguage(_ts_python.language())
except Exception:  # pragma: no cover - optional runtime fallback
    _PY_LANGUAGE = None
    _TSParser = None  # type: ignore


def _node_text(source_bytes: bytes, ts_node: Any) -> str:
    return source_bytes[ts_node.start_byte : ts_node.end_byte].decode("utf-8", errors="replace")


def _child_by_field(ts_node: Any, field: str) -> Any:
    return ts_node.child_by_field_name(field)


class PythonAdapter(BaseLanguageAdapter):
    """Exact Python AST/CFG extractor backed by tree-sitter-python."""

    language = "python"
    extensions = (".py",)

    def parse_file(self, path: str, code: str, *, is_root: bool = False) -> ParsedModule:
        lines = code.splitlines()
        mod_id = make_node_id(path, "module")
        stem = PurePosixPath(path.replace("\\", "/")).stem
        parsed = ParsedModule(
            file_path=path,
            language="python",
            module_id=mod_id,
            module_stem=stem,
            group_label=f"Module: {path}",
            group_description=f"Functions, control flow, and calls in {path}.",
        )
        mod_node = GraphNode(
            id=mod_id,
            label=PurePosixPath(path).name or path,
            kind="module",
            file_path=path,
            start_line=1,
            end_line=max(1, len(lines)),
            parent_id=None,
            complexity=1,
            summary=f"Python module {path}",
            code_snippet=make_snippet(lines, 1, min(4, max(1, len(lines)))),
        )
        parsed.nodes.append(mod_node)

        if _PY_LANGUAGE is not None and _TSParser is not None:
            self._parse_with_tree_sitter(path, code, lines, parsed)
        else:
            self._parse_with_ast(path, code, lines, parsed)

        mod_node.complexity = max(1, sum(1 for n in parsed.nodes if n.kind in ("branch", "loop")) + 1)
        return parsed

    def _parse_with_tree_sitter(
        self,
        path: str,
        code: str,
        lines: list[str],
        parsed: ParsedModule,
    ) -> None:
        parser = _TSParser(_PY_LANGUAGE)
        source_bytes = code.encode("utf-8")
        tree = parser.parse(source_bytes)
        root = tree.root_node

        seen_ids: set[str] = {parsed.module_id}
        qual_names: dict[str, str] = {}
        edge_counter = 0

        def add_edge(source: str, target: str, kind: EdgeKind, label: Optional[str] = None) -> None:
            nonlocal edge_counter
            if source == target:
                return
            edge_counter += 1
            parsed.edges.append(
                GraphEdge(
                    id=make_edge_id(parsed.module_stem, edge_counter, source, target),
                    source=source,
                    target=target,
                    kind=kind,
                    label=label,
                )
            )

        def add_node(node: GraphNode) -> bool:
            if node.id in seen_ids:
                return False
            seen_ids.add(node.id)
            parsed.nodes.append(node)
            return True

        def add_statement(stmt_node: Any, parent_id: str, last_id: Optional[str]) -> Optional[str]:
            """Add a simple-statement node chained after last_id; return the new flow tail."""
            s_ln = stmt_node.start_point[0] + 1
            e_ln = max(s_ln, stmt_node.end_point[0] + 1)
            stmt_txt = lines[s_ln - 1].strip() if s_ln - 1 < len(lines) else _node_text(source_bytes, stmt_node).strip()
            stmt_id = make_node_id(path, "statement", start_line=s_ln)
            if add_node(
                GraphNode(
                    id=stmt_id,
                    label=stmt_txt[:44],
                    kind="statement",
                    file_path=path,
                    start_line=s_ln,
                    end_line=e_ln,
                    parent_id=parent_id,
                    complexity=1,
                    summary=f"Statement: {stmt_txt[:120]}",
                    code_snippet=make_snippet(lines, s_ln, e_ln),
                )
            ):
                if last_id:
                    add_edge(last_id, stmt_id, "data_flow", "next")
                return stmt_id
            return last_id

        def walk_block(
            ts_node: Any,
            parent_id: str,
            enclosing_fn_id: Optional[str],
            prev_flow_id: Optional[str],
        ) -> Optional[str]:
            last_id = prev_flow_id
            for child in ts_node.children:
                ctype = child.type
                s_ln = child.start_point[0] + 1
                e_ln = max(s_ln, child.end_point[0] + 1)

                if ctype in ("import_statement", "import_from_statement"):
                    try:
                        imp_tree = ast.parse(_node_text(source_bytes, child).strip())
                    except SyntaxError:
                        imp_tree = None
                    for imp_stmt in (imp_tree.body if imp_tree else []):
                        _record_import(parsed, imp_stmt)

                elif ctype == "class_definition":
                    name_node = _child_by_field(child, "name")
                    cname = _node_text(source_bytes, name_node) if name_node else f"Class_{s_ln}"
                    cls_qual = f"{qual_names[parent_id]}.{cname}" if parent_id in qual_names else cname
                    cls_id = make_node_id(path, "class", name=cls_qual)
                    qual_names[cls_id] = cls_qual
                    add_node(
                        GraphNode(
                            id=cls_id,
                            label=f"class {cname}",
                            kind="class",
                            file_path=path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            complexity=2,
                            summary=f"Class {cname} in {path}",
                            code_snippet=make_snippet(lines, s_ln, e_ln),
                        )
                    )
                    add_edge(parent_id, cls_id, "data_flow", "defines")
                    body = _child_by_field(child, "body")
                    if body is not None:
                        walk_block(body, cls_id, enclosing_fn_id, None)

                elif ctype == "function_definition":
                    name_node = _child_by_field(child, "name")
                    fname = _node_text(source_bytes, name_node) if name_node else f"fn_{s_ln}"
                    params_node = _child_by_field(child, "parameters")
                    params_txt = _node_text(source_bytes, params_node) if params_node else "()"
                    if parent_id in qual_names:
                        # Methods and nested functions: qualify by owner so same names never collide.
                        fn_qual = f"{qual_names[parent_id]}.{fname}"
                        fn_id = make_node_id(path, "function", name=fn_qual)
                        parsed.defined_functions.setdefault(fname, fn_id)
                    else:
                        fn_qual = fname
                        fn_id = make_node_id(path, "function", name=fname)
                        parsed.defined_functions[fname] = fn_id
                    qual_names[fn_id] = fn_qual
                    body = _child_by_field(child, "body")
                    branch_count = _count_ts_nodes(body, {"if_statement", "elif_clause", "for_statement", "while_statement"})
                    add_node(
                        GraphNode(
                            id=fn_id,
                            label=f"{fname}{params_txt}",
                            kind="function",
                            file_path=path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            complexity=1 + branch_count,
                            summary=f"Function {fname}{params_txt}",
                            code_snippet=make_snippet(lines, s_ln, e_ln),
                        )
                    )
                    if body is not None:
                        walk_block(body, fn_id, fn_id, fn_id)

                elif ctype in ("for_statement", "while_statement"):
                    loop_id = make_node_id(path, "loop", start_line=s_ln)
                    header = lines[s_ln - 1].strip().rstrip(":") if s_ln - 1 < len(lines) else ctype
                    add_node(
                        GraphNode(
                            id=loop_id,
                            label=header[:44],
                            kind="loop",
                            file_path=path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            complexity=2,
                            summary=f"Loop: {header}",
                            code_snippet=make_snippet(lines, s_ln, e_ln),
                        )
                    )
                    if last_id:
                        add_edge(last_id, loop_id, "control_true", "enter loop")
                    body = _child_by_field(child, "body")
                    if body is not None:
                        end_body = walk_block(body, loop_id, enclosing_fn_id, loop_id)
                        if end_body and end_body != loop_id:
                            add_edge(end_body, loop_id, "loop_back", "iterate")
                    last_id = loop_id

                elif ctype == "if_statement":
                    br_id = make_node_id(path, "branch", start_line=s_ln)
                    cond_node = _child_by_field(child, "condition")
                    cond_txt = _node_text(source_bytes, cond_node) if cond_node else "cond"
                    add_node(
                        GraphNode(
                            id=br_id,
                            label=f"if {cond_txt}"[:44],
                            kind="branch",
                            file_path=path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            complexity=1,
                            summary=f"Branch: if {cond_txt}",
                            code_snippet=make_snippet(lines, s_ln, e_ln),
                        )
                    )
                    if last_id:
                        edge_kind: EdgeKind = "control_true" if last_id != parent_id else "control_true"
                        add_edge(last_id, br_id, edge_kind, "branch")
                    conseq = _child_by_field(child, "consequence")
                    if conseq is not None:
                        walk_block(conseq, br_id, enclosing_fn_id, br_id)
                    prev_alt = br_id
                    for alt in child.children:
                        if alt.type in ("elif_clause", "else_clause"):
                            alt_s = alt.start_point[0] + 1
                            alt_e = max(alt_s, alt.end_point[0] + 1)
                            alt_id = make_node_id(path, "branch", start_line=alt_s)
                            alt_hdr = lines[alt_s - 1].strip().rstrip(":") if alt_s - 1 < len(lines) else alt.type
                            add_node(
                                GraphNode(
                                    id=alt_id,
                                    label=alt_hdr[:44],
                                    kind="branch",
                                    file_path=path,
                                    start_line=alt_s,
                                    end_line=alt_e,
                                    parent_id=parent_id,
                                    complexity=1,
                                    summary=f"Branch: {alt_hdr}",
                                    code_snippet=make_snippet(lines, alt_s, alt_e),
                                )
                            )
                            add_edge(prev_alt, alt_id, "control_false", "else")
                            alt_body = _child_by_field(alt, "body") or alt
                            walk_block(alt_body, alt_id, enclosing_fn_id, alt_id)
                            prev_alt = alt_id
                    last_id = prev_alt

                elif ctype == "return_statement":
                    ret_id = make_node_id(path, "statement", start_line=s_ln)
                    ret_txt = _node_text(source_bytes, child).strip()
                    add_node(
                        GraphNode(
                            id=ret_id,
                            label=ret_txt[:44],
                            kind="statement",
                            file_path=path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            complexity=1,
                            summary=f"Return statement: {ret_txt}",
                            code_snippet=ret_txt,
                        )
                    )
                    if last_id:
                        add_edge(last_id, ret_id, "control_false" if parent_id.endswith("loop") else "data_flow", "return")
                    last_id = ret_id
                    # Calls inside the returned expression resolve from the return's statement node.
                    for call_node in _collect_ts_calls(child):
                        fn_expr = _child_by_field(call_node, "function")
                        if fn_expr is None:
                            continue
                        callee = re.sub(r"\s+", "", _node_text(source_bytes, fn_expr))
                        parsed.pending_calls.append(
                            PendingCall(ret_id, callee.split(".")[-1], enclosing_fn_id, callee=callee)
                        )

                else:
                    # Check for call expressions inside expressions/assignments
                    calls = _collect_ts_calls(child)
                    if ctype in _TS_SIMPLE_STATEMENTS and not _is_ts_docstring(child):
                        # Represent the line with a statement node unless a call node on the same
                        # line will already stand for it (e.g. `print(total)`).
                        if not any(c.start_point[0] == child.start_point[0] for c in calls):
                            last_id = add_statement(child, parent_id, last_id)
                    for call_node in calls:
                        fn_expr = _child_by_field(call_node, "function")
                        if fn_expr is None:
                            continue
                        call_name = _node_text(source_bytes, fn_expr).strip()
                        c_s = call_node.start_point[0] + 1
                        c_e = max(c_s, call_node.end_point[0] + 1)
                        call_id = make_node_id(path, "call", start_line=c_s)
                        call_txt = _node_text(source_bytes, call_node).strip()
                        if add_node(
                            GraphNode(
                                id=call_id,
                                # Label with the whole source line (like the ast path) so
                                # `avg = total / len(nums)` reads as the statement, not `len(nums)`.
                                label=(lines[c_s - 1].strip() if c_s - 1 < len(lines) else call_txt)[:44],
                                kind="call",
                                file_path=path,
                                start_line=c_s,
                                end_line=c_e,
                                parent_id=parent_id,
                                complexity=1,
                                summary=f"Call {call_name}",
                                code_snippet=(lines[c_s - 1].strip() if c_s - 1 < len(lines) else call_txt),
                            )
                        ):
                            if last_id:
                                add_edge(last_id, call_id, "data_flow", "next")
                            last_id = call_id

                        short_name = call_name.split(".")[-1]
                        parsed.pending_calls.append(PendingCall(call_id, short_name, enclosing_fn_id, callee=re.sub(r"\s+", "", call_name)))
                        if short_name not in parsed.defined_functions and is_db_sink_name(call_name):
                            ext_id = make_node_id(path, "external", name=f"{parsed.module_stem}_db")
                            add_node(
                                GraphNode(
                                    id=ext_id,
                                    label=f"DB Sink ({short_name})",
                                    kind="external",
                                    file_path=path,
                                    start_line=c_s,
                                    end_line=c_e,
                                    parent_id=enclosing_fn_id or parent_id,
                                    complexity=1,
                                    summary=f"Database sink invoked by {call_name}",
                                    code_snippet=call_txt,
                                )
                            )
                            add_edge(call_id, ext_id, "uses_db", "SQL/DB")
                            if enclosing_fn_id:
                                add_edge(enclosing_fn_id, ext_id, "uses_db", "SQL/DB")
                        elif short_name not in parsed.defined_functions and is_api_sink_name(call_name):
                            ext_id = make_node_id(path, "external", name=f"{parsed.module_stem}_api")
                            add_node(
                                GraphNode(
                                    id=ext_id,
                                    label=f"API Sink ({short_name})",
                                    kind="external",
                                    file_path=path,
                                    start_line=c_s,
                                    end_line=c_e,
                                    parent_id=enclosing_fn_id or parent_id,
                                    complexity=1,
                                    summary=f"External API call {call_name}",
                                    code_snippet=call_txt,
                                )
                            )
                            add_edge(call_id, ext_id, "uses_api", "HTTP/API")
                            if enclosing_fn_id:
                                add_edge(enclosing_fn_id, ext_id, "uses_api", "HTTP/API")

                    if ctype == "decorated_definition":
                        defn = _child_by_field(child, "definition")
                        if defn is not None:
                            walk_block(child, parent_id, enclosing_fn_id, last_id)

            return last_id

        walk_block(root, parsed.module_id, None, parsed.module_id)

    def _parse_with_ast(
        self,
        path: str,
        code: str,
        lines: list[str],
        parsed: ParsedModule,
    ) -> None:
        try:
            tree = ast.parse(code)
        except SyntaxError:
            return

        edge_counter = 0
        seen_ids: set[str] = {parsed.module_id}
        qual_names: dict[str, str] = {}

        def add_edge(source: str, target: str, kind: EdgeKind, label: Optional[str] = None) -> None:
            nonlocal edge_counter
            if source == target:
                return
            edge_counter += 1
            parsed.edges.append(
                GraphEdge(
                    id=make_edge_id(parsed.module_stem, edge_counter, source, target),
                    source=source,
                    target=target,
                    kind=kind,
                    label=label,
                )
            )

        def add_node(node: GraphNode) -> bool:
            if node.id in seen_ids:
                return False
            seen_ids.add(node.id)
            parsed.nodes.append(node)
            return True

        def walk_stmts(stmts: list[ast.stmt], parent_id: str, enclosing_fn: Optional[str], prev_id: Optional[str]) -> Optional[str]:
            last_id = prev_id
            for stmt in stmts:
                s_ln = getattr(stmt, "lineno", 1)
                e_ln = getattr(stmt, "end_lineno", s_ln) or s_ln
                if isinstance(stmt, (ast.Import, ast.ImportFrom)):
                    _record_import(parsed, stmt)
                elif isinstance(stmt, ast.ClassDef):
                    cls_qual = f"{qual_names[parent_id]}.{stmt.name}" if parent_id in qual_names else stmt.name
                    cls_id = make_node_id(path, "class", name=cls_qual)
                    qual_names[cls_id] = cls_qual
                    add_node(
                        GraphNode(
                            id=cls_id,
                            label=f"class {stmt.name}",
                            kind="class",
                            file_path=path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            complexity=2,
                            summary=f"Class {stmt.name}",
                            code_snippet=make_snippet(lines, s_ln, e_ln),
                        )
                    )
                    walk_stmts(stmt.body, cls_id, enclosing_fn, None)
                elif isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    if parent_id in qual_names:
                        fn_qual = f"{qual_names[parent_id]}.{stmt.name}"
                        fn_id = make_node_id(path, "function", name=fn_qual)
                        parsed.defined_functions.setdefault(stmt.name, fn_id)
                    else:
                        fn_qual = stmt.name
                        fn_id = make_node_id(path, "function", name=stmt.name)
                        parsed.defined_functions[stmt.name] = fn_id
                    qual_names[fn_id] = fn_qual
                    args = ", ".join(a.arg for a in stmt.args.args)
                    add_node(
                        GraphNode(
                            id=fn_id,
                            label=f"{stmt.name}({args})",
                            kind="function",
                            file_path=path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            complexity=1,
                            summary=f"Function {stmt.name}({args})",
                            code_snippet=make_snippet(lines, s_ln, e_ln),
                        )
                    )
                    walk_stmts(stmt.body, fn_id, fn_id, fn_id)
                elif isinstance(stmt, (ast.For, ast.While)):
                    loop_id = make_node_id(path, "loop", start_line=s_ln)
                    hdr = lines[s_ln - 1].strip().rstrip(":") if s_ln - 1 < len(lines) else "loop"
                    add_node(
                        GraphNode(
                            id=loop_id,
                            label=hdr[:44],
                            kind="loop",
                            file_path=path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            complexity=2,
                            summary=f"Loop: {hdr}",
                            code_snippet=make_snippet(lines, s_ln, e_ln),
                        )
                    )
                    if last_id:
                        add_edge(last_id, loop_id, "control_true", "enter loop")
                    end_b = walk_stmts(stmt.body, loop_id, enclosing_fn, loop_id)
                    if end_b and end_b != loop_id:
                        add_edge(end_b, loop_id, "loop_back", "iterate")
                    last_id = loop_id
                elif isinstance(stmt, ast.If):
                    br_id = make_node_id(path, "branch", start_line=s_ln)
                    hdr = lines[s_ln - 1].strip().rstrip(":") if s_ln - 1 < len(lines) else "if"
                    add_node(
                        GraphNode(
                            id=br_id,
                            label=hdr[:44],
                            kind="branch",
                            file_path=path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            complexity=1,
                            summary=f"Branch: {hdr}",
                            code_snippet=make_snippet(lines, s_ln, e_ln),
                        )
                    )
                    if last_id:
                        add_edge(last_id, br_id, "control_true", "branch")
                    walk_stmts(stmt.body, br_id, enclosing_fn, br_id)
                    if stmt.orelse:
                        walk_stmts(stmt.orelse, br_id, enclosing_fn, br_id)
                    last_id = br_id
                elif isinstance(stmt, ast.Return):
                    ret_id = make_node_id(path, "statement", start_line=s_ln)
                    txt = make_snippet(lines, s_ln, e_ln, 1)
                    add_node(
                        GraphNode(
                            id=ret_id,
                            label=txt[:44],
                            kind="statement",
                            file_path=path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            complexity=1,
                            summary=f"Return: {txt}",
                            code_snippet=txt,
                        )
                    )
                    if last_id:
                        add_edge(last_id, ret_id, "data_flow", "return")
                    last_id = ret_id
                    for sub in ast.walk(stmt):
                        if isinstance(sub, ast.Call):
                            cname = _ast_call_name(sub.func)
                            if cname:
                                parsed.pending_calls.append(
                                    PendingCall(ret_id, cname.split(".")[-1], enclosing_fn, callee=cname)
                                )
                else:
                    if isinstance(stmt, _AST_SIMPLE_STATEMENTS) and not _is_ast_docstring(stmt):
                        has_call_on_line = any(
                            isinstance(sub, ast.Call) and getattr(sub, "lineno", None) == s_ln
                            for sub in ast.walk(stmt)
                        )
                        if not has_call_on_line:
                            stmt_id = make_node_id(path, "statement", start_line=s_ln)
                            txt = lines[s_ln - 1].strip() if s_ln - 1 < len(lines) else type(stmt).__name__
                            if add_node(
                                GraphNode(
                                    id=stmt_id,
                                    label=txt[:44],
                                    kind="statement",
                                    file_path=path,
                                    start_line=s_ln,
                                    end_line=e_ln,
                                    parent_id=parent_id,
                                    complexity=1,
                                    summary=f"Statement: {txt[:120]}",
                                    code_snippet=make_snippet(lines, s_ln, e_ln),
                                )
                            ):
                                if last_id:
                                    add_edge(last_id, stmt_id, "data_flow", "next")
                                last_id = stmt_id
                    for sub in ast.walk(stmt):
                        if isinstance(sub, ast.Call):
                            cname = _ast_call_name(sub.func)
                            if not cname:
                                continue
                            c_ln = getattr(sub, "lineno", s_ln)
                            call_id = make_node_id(path, "call", start_line=c_ln)
                            txt = make_snippet(lines, c_ln, c_ln, 1)
                            if add_node(
                                GraphNode(
                                    id=call_id,
                                    label=txt[:44],
                                    kind="call",
                                    file_path=path,
                                    start_line=c_ln,
                                    end_line=c_ln,
                                    parent_id=parent_id,
                                    complexity=1,
                                    summary=f"Call {cname}",
                                    code_snippet=txt,
                                )
                            ):
                                if last_id:
                                    add_edge(last_id, call_id, "data_flow", "next")
                                last_id = call_id
                            parsed.pending_calls.append(PendingCall(call_id, cname.split(".")[-1], enclosing_fn, callee=cname))
            return last_id

        walk_stmts(tree.body, parsed.module_id, None, parsed.module_id)


def _record_import(parsed: ParsedModule, stmt: ast.stmt) -> None:
    """Record module-level import edges and local name bindings for import-aware call resolution."""
    if isinstance(stmt, ast.Import):
        for alias in stmt.names:
            parsed.pending_imports.append(PendingImport(parsed.module_id, alias.name.split(".")[0]))
            if alias.asname:
                parsed.import_bindings[alias.asname] = ImportBinding(alias.name)
            else:
                root = alias.name.split(".")[0]
                parsed.import_bindings.setdefault(root, ImportBinding(root))
    elif isinstance(stmt, ast.ImportFrom):
        module = (stmt.module or "").strip(".")
        if module:
            parsed.pending_imports.append(PendingImport(parsed.module_id, module.split(".")[0]))
        for alias in stmt.names:
            if alias.name == "*":
                continue
            local = alias.asname or alias.name
            if module:
                parsed.import_bindings[local] = ImportBinding(module, alias.name)
            else:  # `from . import util` binds a sibling module
                parsed.pending_imports.append(PendingImport(parsed.module_id, alias.name))
                parsed.import_bindings[local] = ImportBinding(alias.name)


_TS_SIMPLE_STATEMENTS = frozenset(
    {
        "expression_statement",
        "pass_statement",
        "break_statement",
        "continue_statement",
        "raise_statement",
        "delete_statement",
        "assert_statement",
        "global_statement",
        "nonlocal_statement",
        "print_statement",
        "exec_statement",
        "type_alias_statement",
    }
)

_AST_SIMPLE_STATEMENTS = (
    ast.Assign,
    ast.AugAssign,
    ast.AnnAssign,
    ast.Expr,
    ast.Pass,
    ast.Break,
    ast.Continue,
    ast.Raise,
    ast.Delete,
    ast.Assert,
    ast.Global,
    ast.Nonlocal,
)


def _is_ts_docstring(ts_node: Any) -> bool:
    """True for a bare string-literal expression statement (docstring or no-op string)."""
    if ts_node.type != "expression_statement":
        return False
    named = [c for c in ts_node.children if c.is_named]
    return len(named) == 1 and named[0].type in ("string", "concatenated_string")


def _is_ast_docstring(stmt: ast.stmt) -> bool:
    return (
        isinstance(stmt, ast.Expr)
        and isinstance(stmt.value, ast.Constant)
        and isinstance(stmt.value.value, str)
    )


def _count_ts_nodes(ts_node: Any, types: set[str]) -> int:
    if ts_node is None:
        return 0
    count = 1 if ts_node.type in types else 0
    for ch in ts_node.children:
        count += _count_ts_nodes(ch, types)
    return count


def _collect_ts_calls(ts_node: Any) -> list[Any]:
    found: list[Any] = []
    if ts_node.type == "call":
        found.append(ts_node)
    for ch in ts_node.children:
        if ch.type not in ("function_definition", "class_definition", "if_statement", "for_statement", "while_statement"):
            found.extend(_collect_ts_calls(ch))
    return found


def _ast_call_name(node: ast.AST) -> str:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        base = _ast_call_name(node.value)
        return f"{base}.{node.attr}" if base else node.attr
    return ""
