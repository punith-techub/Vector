"""Tree-sitter FORTRAN adapter extracting programs, subroutines, functions, DO loops, IFs, and CALLs."""

from __future__ import annotations

import re
from pathlib import PurePosixPath
from typing import Any, Optional

from contracts.schemas import EdgeKind, GraphEdge, GraphNode, make_node_id

from app.analyzer.base_adapter import (
    BaseLanguageAdapter,
    ParsedModule,
    PendingCall,
    make_edge_id,
    make_snippet,
)

try:
    import tree_sitter_fortran as _ts_fortran  # type: ignore
    from tree_sitter import Language as _TSLanguage, Parser as _TSParser  # type: ignore

    _FORTRAN_LANGUAGE = _TSLanguage(_ts_fortran.language())
except Exception:  # pragma: no cover
    _FORTRAN_LANGUAGE = None
    _TSParser = None  # type: ignore


class FortranAdapter(BaseLanguageAdapter):
    """Exact FORTRAN AST/CFG extractor backed by tree-sitter-fortran."""

    language = "fortran"
    extensions = (".f90", ".f", ".f95", ".f03")

    def parse_file(self, path: str, code: str, *, is_root: bool = False) -> ParsedModule:
        lines = code.splitlines()
        mod_id = make_node_id(path, "module")
        stem = PurePosixPath(path.replace("\\", "/")).stem
        parsed = ParsedModule(
            file_path=path,
            language="fortran",
            module_id=mod_id,
            module_stem=stem,
            group_label=f"FORTRAN Unit: {path}",
            group_description=f"Programs, subroutines, DO loops, and calls in {path}.",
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
            summary=f"FORTRAN source {path}",
            code_snippet=make_snippet(lines, 1, min(4, max(1, len(lines)))),
        )
        parsed.nodes.append(mod_node)

        if _FORTRAN_LANGUAGE is not None and _TSParser is not None:
            self._parse_with_tree_sitter(path, code, lines, parsed)
        else:
            self._parse_with_regex(path, lines, parsed)

        mod_node.complexity = max(1, sum(1 for n in parsed.nodes if n.kind in ("branch", "loop")) + 1)
        return parsed

    def _parse_with_tree_sitter(self, path: str, code: str, lines: list[str], parsed: ParsedModule) -> None:
        parser = _TSParser(_FORTRAN_LANGUAGE)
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
                if not ch.is_named:
                    continue
                ctype = ch.type
                s_ln = ch.start_point[0] + 1
                e_ln = max(s_ln, ch.end_point[0] + 1)

                if ctype in ("program", "subroutine", "function", "module"):
                    name = _find_fortran_name(ch, txt) or f"{ctype}_{s_ln}"
                    fn_id = make_node_id(path, "function", name=name)
                    parsed.defined_functions[name.lower()] = fn_id
                    add_node(
                        GraphNode(
                            id=fn_id,
                            label=f"{ctype.upper()} {name}",
                            kind="function",
                            file_path=path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            complexity=1,
                            summary=f"FORTRAN {ctype} {name}",
                            code_snippet=make_snippet(lines, s_ln, e_ln),
                        )
                    )
                    if last_id:
                        add_edge(last_id, fn_id, "data_flow", ctype)
                    walk(ch, fn_id, fn_id, fn_id)

                elif ctype in ("do_loop_statement", "do_statement"):
                    loop_id = make_node_id(path, "loop", start_line=s_ln)
                    hdr = lines[s_ln - 1].strip() if s_ln - 1 < len(lines) else "DO"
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
                            summary=f"FORTRAN loop: {hdr}",
                            code_snippet=make_snippet(lines, s_ln, e_ln),
                        )
                    )
                    if last_id:
                        add_edge(last_id, loop_id, "control_true", "DO")
                    end_b = walk(ch, loop_id, enclosing_fn, loop_id)
                    if end_b and end_b != loop_id:
                        add_edge(end_b, loop_id, "loop_back", "END DO")
                    last_id = loop_id

                elif ctype == "if_statement":
                    br_id = make_node_id(path, "branch", start_line=s_ln)
                    hdr = lines[s_ln - 1].strip() if s_ln - 1 < len(lines) else "IF"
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
                            summary=f"FORTRAN IF: {hdr}",
                            code_snippet=make_snippet(lines, s_ln, e_ln),
                        )
                    )
                    if last_id:
                        add_edge(last_id, br_id, "control_true", "IF")
                    walk(ch, br_id, enclosing_fn, br_id)
                    last_id = br_id

                elif ctype == "subroutine_call":
                    call_id = make_node_id(path, "call", start_line=s_ln)
                    call_txt = txt(ch).strip()
                    target = _find_fortran_name(ch, txt) or call_txt
                    if add_node(
                        GraphNode(
                            id=call_id,
                            label=call_txt[:44],
                            kind="call",
                            file_path=path,
                            start_line=s_ln,
                            end_line=e_ln,
                            parent_id=parent_id,
                            complexity=1,
                            summary=f"FORTRAN CALL {target}",
                            code_snippet=call_txt,
                        )
                    ):
                        if last_id:
                            add_edge(last_id, call_id, "calls", "CALL")
                        last_id = call_id
                    parsed.pending_calls.append(PendingCall(call_id, target.lower(), enclosing_fn))

                else:
                    last_id = walk(ch, parent_id, enclosing_fn, last_id)

            return last_id

        walk(root, parsed.module_id, None, parsed.module_id)

    def _parse_with_regex(self, path: str, lines: list[str], parsed: ParsedModule) -> None:
        unit_re = re.compile(r"^\s*(?:PROGRAM|SUBROUTINE|FUNCTION)\s+([A-Za-z_]\w*)", re.IGNORECASE)
        do_re = re.compile(r"^\s*DO\b", re.IGNORECASE)
        if_re = re.compile(r"^\s*IF\b", re.IGNORECASE)
        call_re = re.compile(r"^\s*CALL\s+([A-Za-z_]\w*)", re.IGNORECASE)

        for idx, raw in enumerate(lines, start=1):
            um = unit_re.match(raw)
            if um:
                uid = make_node_id(path, "function", name=um.group(1))
                parsed.defined_functions[um.group(1).lower()] = uid
                parsed.nodes.append(
                    GraphNode(
                        id=uid,
                        label=raw.strip()[:44],
                        kind="function",
                        file_path=path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=parsed.module_id,
                        complexity=1,
                        summary=f"FORTRAN unit {um.group(1)}",
                        code_snippet=raw.strip(),
                    )
                )
            elif do_re.match(raw):
                lid = make_node_id(path, "loop", start_line=idx)
                parsed.nodes.append(
                    GraphNode(
                        id=lid,
                        label=raw.strip()[:44],
                        kind="loop",
                        file_path=path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=parsed.module_id,
                        complexity=2,
                        summary=f"FORTRAN loop: {raw.strip()}",
                        code_snippet=raw.strip(),
                    )
                )
            elif if_re.match(raw):
                bid = make_node_id(path, "branch", start_line=idx)
                parsed.nodes.append(
                    GraphNode(
                        id=bid,
                        label=raw.strip()[:44],
                        kind="branch",
                        file_path=path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=parsed.module_id,
                        complexity=1,
                        summary=f"FORTRAN IF: {raw.strip()}",
                        code_snippet=raw.strip(),
                    )
                )
            elif call_re.match(raw):
                cm = call_re.match(raw)
                cid = make_node_id(path, "call", start_line=idx)
                parsed.nodes.append(
                    GraphNode(
                        id=cid,
                        label=raw.strip()[:44],
                        kind="call",
                        file_path=path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=parsed.module_id,
                        complexity=1,
                        summary=f"FORTRAN CALL {cm.group(1) if cm else ''}",
                        code_snippet=raw.strip(),
                    )
                )


def _find_fortran_name(ts_node: Any, txt: Any) -> str:
    for ch in ts_node.children:
        if ch.type in ("name", "identifier"):
            return txt(ch).strip()
        if ch.type in ("subroutine_statement", "function_statement", "program_statement", "module_statement"):
            for sub in ch.children:
                if sub.type in ("name", "identifier"):
                    return txt(sub).strip()
    return ""
