"""Tree-sitter Java adapter extracting classes, methods, calls, branches, loops, and DB sinks."""

from __future__ import annotations

import re
from pathlib import PurePosixPath
from typing import Any, Optional

from contracts.schemas import EdgeKind, GraphEdge, GraphNode, make_node_id

from app.analyzer.base_adapter import (
    BaseLanguageAdapter,
    ParsedModule,
    PendingCall,
    PendingImport,
    is_db_sink_name,
    make_edge_id,
    make_snippet,
)

try:
    import tree_sitter_java as _ts_java  # type: ignore
    from tree_sitter import Language as _TSLanguage, Parser as _TSParser  # type: ignore

    _JAVA_LANGUAGE = _TSLanguage(_ts_java.language())
except Exception:  # pragma: no cover
    _JAVA_LANGUAGE = None
    _TSParser = None  # type: ignore


_SQL_LITERAL_RE = re.compile(
    r"\b(?:INSERT\s+INTO|SELECT\s+.+\s+FROM|UPDATE\s+.+\s+SET|DELETE\s+FROM|CREATE\s+TABLE)\b",
    re.IGNORECASE | re.DOTALL,
)


class JavaAdapter(BaseLanguageAdapter):
    """Exact Java AST/CFG extractor backed by tree-sitter-java."""

    language = "java"
    extensions = (".java",)

    def parse_file(self, path: str, code: str, *, is_root: bool = False) -> ParsedModule:
        lines = code.splitlines()
        mod_id = make_node_id(path, "module")
        stem = PurePosixPath(path.replace("\\", "/")).stem
        parsed = ParsedModule(
            file_path=path,
            language="java",
            module_id=mod_id,
            module_stem=stem,
            group_label=f"Java Unit: {path}",
            group_description=f"Classes, methods, and DB/control flow in {path}.",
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
            summary=f"Java source {path}",
            code_snippet=make_snippet(lines, 1, min(4, max(1, len(lines)))),
        )
        parsed.nodes.append(mod_node)

        if _JAVA_LANGUAGE is not None and _TSParser is not None:
            self._parse_with_tree_sitter(path, code, lines, parsed)
        else:
            self._parse_with_regex(path, lines, parsed)

        mod_node.complexity = max(1, sum(1 for n in parsed.nodes if n.kind in ("branch", "loop")) + 1)
        return parsed

    def _parse_with_tree_sitter(self, path: str, code: str, lines: list[str], parsed: ParsedModule) -> None:
        parser = _TSParser(_JAVA_LANGUAGE)
        source_bytes = code.encode("utf-8")
        tree = parser.parse(source_bytes)
        root = tree.root_node

        seen_ids: set[str] = {parsed.module_id}
        edge_counter = 0

        def txt(n: Any) -> str:
            return source_bytes[n.start_byte : n.end_byte].decode("utf-8", errors="replace")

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

        def walk(ts_node: Any, parent_id: str, enclosing_fn: Optional[str], prev_id: Optional[str]) -> Optional[str]:
            last_id = prev_id
            for ch in ts_node.children:
                ctype = ch.type
                s_ln = ch.start_point[0] + 1
                e_ln = max(s_ln, ch.end_point[0] + 1)

                if ctype == "import_declaration":
                    imp = txt(ch).replace("import", "").replace(";", "").strip().split(".")[-1]
                    if imp:
                        parsed.pending_imports.append(PendingImport(parsed.module_id, imp))

                elif ctype in ("class_declaration", "interface_declaration"):
                    name_n = ch.child_by_field_name("name")
                    cname = txt(name_n) if name_n else f"Class_{s_ln}"
                    cls_id = make_node_id(path, "class", name=cname)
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
                            summary=f"Java class {cname}",
                            code_snippet=make_snippet(lines, s_ln, e_ln),
                        )
                    )
                    add_edge(parent_id, cls_id, "data_flow", "defines")
                    body = ch.child_by_field_name("body")
                    if body is not None:
                        walk(body, cls_id, enclosing_fn, None)

                elif ctype in ("method_declaration", "constructor_declaration"):
                    name_n = ch.child_by_field_name("name")
                    mname = txt(name_n) if name_n else f"method_{s_ln}"
                    fn_id = make_node_id(path, "function", name=mname)
                    parsed.defined_functions[mname] = fn_id
                    add_node(
                        GraphNode(
                            id=fn_id,
                            label=f"{mname}()",
                            kind="function",
                            file_path=path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            complexity=1,
                            summary=f"Java method {mname}",
                            code_snippet=make_snippet(lines, s_ln, e_ln),
                        )
                    )
                    body = ch.child_by_field_name("body")
                    if body is not None:
                        walk(body, fn_id, fn_id, fn_id)

                elif ctype in ("for_statement", "enhanced_for_statement", "while_statement", "do_statement"):
                    loop_id = make_node_id(path, "loop", start_line=s_ln)
                    hdr = lines[s_ln - 1].strip() if s_ln - 1 < len(lines) else ctype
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
                        add_edge(last_id, loop_id, "control_true", "loop")
                    body = ch.child_by_field_name("body")
                    if body is not None:
                        end_b = walk(body, loop_id, enclosing_fn, loop_id)
                        if end_b and end_b != loop_id:
                            add_edge(end_b, loop_id, "loop_back", "iterate")
                    last_id = loop_id

                elif ctype == "if_statement":
                    br_id = make_node_id(path, "branch", start_line=s_ln)
                    hdr = lines[s_ln - 1].strip() if s_ln - 1 < len(lines) else "if"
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
                    conseq = ch.child_by_field_name("consequence")
                    if conseq is not None:
                        walk(conseq, br_id, enclosing_fn, br_id)
                    alt = ch.child_by_field_name("alternative")
                    if alt is not None:
                        walk(alt, br_id, enclosing_fn, br_id)
                    last_id = br_id

                elif ctype in ("class_body", "block"):
                    last_id = walk(ch, parent_id, enclosing_fn, last_id)

                else:
                    matched_sql_stmt = False
                    for inv in _collect_java_calls(ch):
                        name_n = inv.child_by_field_name("name")
                        mname = txt(name_n) if name_n else ""
                        if not mname:
                            continue
                        c_s = inv.start_point[0] + 1
                        c_e = max(c_s, inv.end_point[0] + 1)
                        call_id = make_node_id(path, "call", start_line=c_s)
                        inv_txt = txt(inv).strip()
                        if add_node(
                            GraphNode(
                                id=call_id,
                                label=inv_txt[:44],
                                kind="call",
                                file_path=path,
                                start_line=c_s,
                                end_line=c_e,
                                parent_id=parent_id,
                                complexity=1,
                                summary=f"Call {mname}",
                                code_snippet=inv_txt,
                            )
                        ):
                            if last_id:
                                add_edge(last_id, call_id, "data_flow", "call")
                            last_id = call_id
                        parsed.pending_calls.append(PendingCall(call_id, mname, enclosing_fn))
                        if is_db_sink_name(inv_txt):
                            matched_sql_stmt = True
                            ext_id = make_node_id(path, "external", name=f"{parsed.module_stem}_db")
                            add_node(
                                GraphNode(
                                    id=ext_id,
                                    label=f"DB Sink ({mname})",
                                    kind="external",
                                    file_path=path,
                                    start_line=c_s,
                                    end_line=c_e,
                                    parent_id=enclosing_fn or parent_id,
                                    complexity=1,
                                    summary=f"Java DB call: {inv_txt}",
                                    code_snippet=inv_txt,
                                )
                            )
                            add_edge(call_id, ext_id, "uses_db", "JDBC/SQL")
                            if enclosing_fn:
                                add_edge(enclosing_fn, ext_id, "uses_db", "JDBC/SQL")

                    if not matched_sql_stmt and ctype in ("local_variable_declaration", "expression_statement", "field_declaration"):
                        stmt_txt = txt(ch).strip()
                        if _SQL_LITERAL_RE.search(stmt_txt):
                            stmt_id = make_node_id(path, "statement", start_line=s_ln)
                            add_node(
                                GraphNode(
                                    id=stmt_id,
                                    label=stmt_txt[:44],
                                    kind="statement",
                                    file_path=path,
                                    start_line=s_ln,
                                    end_line=e_ln,
                                    parent_id=parent_id,
                                    complexity=1,
                                    summary=f"Java SQL query: {stmt_txt[:80]}",
                                    code_snippet=make_snippet(lines, s_ln, e_ln),
                                )
                            )
                            if last_id:
                                add_edge(last_id, stmt_id, "data_flow", "sql")
                            last_id = stmt_id
                            ext_id = make_node_id(path, "external", name=f"{parsed.module_stem}_db")
                            add_node(
                                GraphNode(
                                    id=ext_id,
                                    label="DB Sink (SQL)",
                                    kind="external",
                                    file_path=path,
                                    start_line=s_ln,
                                    end_line=e_ln,
                                    parent_id=enclosing_fn or parent_id,
                                    complexity=1,
                                    summary=f"Java SQL statement: {stmt_txt[:80]}",
                                    code_snippet=make_snippet(lines, s_ln, e_ln),
                                )
                            )
                            add_edge(stmt_id, ext_id, "uses_db", "JDBC/SQL")
                            if enclosing_fn:
                                add_edge(enclosing_fn, ext_id, "uses_db", "JDBC/SQL")

            return last_id

        walk(root, parsed.module_id, None, parsed.module_id)

    def _parse_with_regex(self, path: str, lines: list[str], parsed: ParsedModule) -> None:
        cls_re = re.compile(r"\bclass\s+([A-Za-z_]\w*)")
        meth_re = re.compile(r"^\s*(?:public|private|protected|static|\s)+[\w<>\[\]]+\s+([a-zA-Z_]\w*)\s*\(")
        for idx, raw in enumerate(lines, start=1):
            cm = cls_re.search(raw)
            if cm:
                cid = make_node_id(path, "class", name=cm.group(1))
                parsed.nodes.append(
                    GraphNode(
                        id=cid,
                        label=f"class {cm.group(1)}",
                        kind="class",
                        file_path=path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=parsed.module_id,
                        complexity=1,
                        summary=f"Java class {cm.group(1)}",
                        code_snippet=raw.strip(),
                    )
                )
                continue
            mm = meth_re.match(raw)
            if mm and mm.group(1) not in ("if", "for", "while", "switch"):
                mid = make_node_id(path, "function", name=mm.group(1))
                parsed.defined_functions[mm.group(1)] = mid
                parsed.nodes.append(
                    GraphNode(
                        id=mid,
                        label=f"{mm.group(1)}()",
                        kind="function",
                        file_path=path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=parsed.module_id,
                        complexity=1,
                        summary=f"Java method {mm.group(1)}",
                        code_snippet=raw.strip(),
                    )
                )


def _collect_java_calls(ts_node: Any) -> list[Any]:
    out: list[Any] = []
    if ts_node.type == "method_invocation":
        out.append(ts_node)
    for ch in ts_node.children:
        if ch.type not in ("method_declaration", "class_declaration", "if_statement", "for_statement", "while_statement"):
            out.extend(_collect_java_calls(ch))
    return out
