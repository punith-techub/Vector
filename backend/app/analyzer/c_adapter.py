"""Tree-sitter C adapter extracting functions, structs, loops, branches, and memory ops."""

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
    make_edge_id,
    make_snippet,
)

try:
    import tree_sitter_c as _ts_c  # type: ignore
    from tree_sitter import Language as _TSLanguage, Parser as _TSParser  # type: ignore

    _C_LANGUAGE = _TSLanguage(_ts_c.language())
except Exception:  # pragma: no cover
    _C_LANGUAGE = None
    _TSParser = None  # type: ignore

_MEM_OPS = {"malloc", "calloc", "realloc", "free"}


class CAdapter(BaseLanguageAdapter):
    """Exact C AST/CFG extractor backed by tree-sitter-c."""

    language = "c"
    extensions = (".c", ".h")

    def parse_file(self, path: str, code: str, *, is_root: bool = False) -> ParsedModule:
        lines = code.splitlines()
        mod_id = make_node_id(path, "module")
        stem = PurePosixPath(path.replace("\\", "/")).stem
        parsed = ParsedModule(
            file_path=path,
            language="c",
            module_id=mod_id,
            module_stem=stem,
            group_label=f"C Module: {path}",
            group_description=f"Functions, pointers, structs, and heap ops in {path}.",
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
            summary=f"C source {path}",
            code_snippet=make_snippet(lines, 1, min(4, max(1, len(lines)))),
        )
        parsed.nodes.append(mod_node)

        if _C_LANGUAGE is not None and _TSParser is not None:
            self._parse_with_tree_sitter(path, code, lines, parsed)
        else:
            self._parse_with_regex(path, lines, parsed)

        mod_node.complexity = max(1, sum(1 for n in parsed.nodes if n.kind in ("branch", "loop")) + 1)
        return parsed

    def _parse_with_tree_sitter(
        self,
        path: str,
        code: str,
        lines: list[str],
        parsed: ParsedModule,
    ) -> None:
        parser = _TSParser(_C_LANGUAGE)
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

                if ctype == "preproc_include":
                    inc = txt(ch)
                    m = re.search(r'"([^"]+)"', inc)
                    if m:
                        parsed.pending_imports.append(PendingImport(parsed.module_id, m.group(1)))

                elif ctype == "struct_specifier" and ch.child_by_field_name("body") is not None:
                    name_n = ch.child_by_field_name("name")
                    sname = txt(name_n) if name_n else f"struct_{s_ln}"
                    cls_id = make_node_id(path, "class", name=sname)
                    add_node(
                        GraphNode(
                            id=cls_id,
                            label=f"struct {sname}",
                            kind="class",
                            file_path=path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            complexity=1,
                            summary=f"C struct {sname}",
                            code_snippet=make_snippet(lines, s_ln, e_ln),
                        )
                    )
                    add_edge(parent_id, cls_id, "data_flow", "struct")

                elif ctype == "function_definition":
                    decl = ch.child_by_field_name("declarator")
                    fname = _extract_c_fn_name(decl, txt) or f"fn_{s_ln}"
                    fn_id = make_node_id(path, "function", name=fname)
                    parsed.defined_functions[fname] = fn_id
                    add_node(
                        GraphNode(
                            id=fn_id,
                            label=f"{fname}()",
                            kind="function",
                            file_path=path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            complexity=1,
                            summary=f"C function {fname}",
                            code_snippet=make_snippet(lines, s_ln, e_ln),
                        )
                    )
                    body = ch.child_by_field_name("body")
                    if body is not None:
                        walk(body, fn_id, fn_id, fn_id)

                elif ctype in ("for_statement", "while_statement", "do_statement"):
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

                elif ctype == "compound_statement":
                    last_id = walk(ch, parent_id, enclosing_fn, last_id)

                else:
                    for call_n in _collect_c_calls(ch):
                        fn_n = call_n.child_by_field_name("function")
                        cname = txt(fn_n).strip() if fn_n else ""
                        if not cname:
                            continue
                        c_s = call_n.start_point[0] + 1
                        c_e = max(c_s, call_n.end_point[0] + 1)
                        call_id = make_node_id(path, "call", start_line=c_s)
                        call_txt = txt(call_n).strip()
                        tag = "heap op" if cname in _MEM_OPS else "call"
                        if add_node(
                            GraphNode(
                                id=call_id,
                                label=(lines[c_s - 1].strip() if c_s - 1 < len(lines) else call_txt)[:44],  # whole line, e.g. `p1 = realloc(p1, 256);`
                                kind="call",
                                file_path=path,
                                start_line=c_s,
                                end_line=c_e,
                                parent_id=parent_id,
                                complexity=1,
                                summary=f"C {tag}: {call_txt}",
                                code_snippet=(lines[c_s - 1].strip() if c_s - 1 < len(lines) else call_txt),
                            )
                        ):
                            if last_id:
                                add_edge(last_id, call_id, "data_flow", tag)
                            last_id = call_id
                        parsed.pending_calls.append(PendingCall(call_id, cname, enclosing_fn))

            return last_id

        walk(root, parsed.module_id, None, parsed.module_id)

    def _parse_with_regex(self, path: str, lines: list[str], parsed: ParsedModule) -> None:
        fn_re = re.compile(r"^\s*(?:[a-zA-Z_][\w\s\*]+)\s+([a-zA-Z_]\w*)\s*\([^;]*\)\s*\{?")
        mem_re = re.compile(r"\b(malloc|calloc|realloc|free)\s*\(")
        for idx, raw in enumerate(lines, start=1):
            m = fn_re.match(raw)
            if m and m.group(1) not in ("if", "for", "while", "switch"):
                fn_id = make_node_id(path, "function", name=m.group(1))
                parsed.defined_functions[m.group(1)] = fn_id
                parsed.nodes.append(
                    GraphNode(
                        id=fn_id,
                        label=f"{m.group(1)}()",
                        kind="function",
                        file_path=path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=parsed.module_id,
                        complexity=1,
                        summary=f"C function {m.group(1)}",
                        code_snippet=raw.strip(),
                    )
                )
            elif mem_re.search(raw):
                call_id = make_node_id(path, "call", start_line=idx)
                parsed.nodes.append(
                    GraphNode(
                        id=call_id,
                        label=raw.strip()[:44],
                        kind="call",
                        file_path=path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=parsed.module_id,
                        complexity=1,
                        summary=f"C heap op: {raw.strip()}",
                        code_snippet=raw.strip(),
                    )
                )


def _extract_c_fn_name(decl: Any, txt: Any) -> str:
    if decl is None:
        return ""
    if decl.type == "identifier":
        return txt(decl)
    for ch in decl.children:
        res = _extract_c_fn_name(ch, txt)
        if res:
            return res
    return ""


def _collect_c_calls(ts_node: Any) -> list[Any]:
    out: list[Any] = []
    if ts_node.type == "call_expression":
        out.append(ts_node)
    for ch in ts_node.children:
        if ch.type not in ("function_definition", "if_statement", "for_statement", "while_statement", "do_statement"):
            out.extend(_collect_c_calls(ch))
    return out
