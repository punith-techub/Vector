"""Deterministic COBOL parser for DIVISION, SECTION, paragraphs, PERFORM, CALL, and EXEC SQL."""

from __future__ import annotations

import re
from pathlib import PurePosixPath
from typing import Optional

from contracts.schemas import EdgeKind, GraphEdge, GraphNode, make_node_id

from app.analyzer.base_adapter import (
    BaseLanguageAdapter,
    ParsedModule,
    PendingCall,
    make_edge_id,
    make_snippet,
)

_DIVISION_RE = re.compile(r"^\s*(IDENTIFICATION|ENVIRONMENT|DATA|PROCEDURE)\s+DIVISION\b", re.IGNORECASE)
_SECTION_RE = re.compile(r"^\s*([A-Z0-9-]+)\s+SECTION\s*\.", re.IGNORECASE)
_PARA_RE = re.compile(r"^\s*([A-Z0-9][A-Z0-9-]+)\s*\.\s*$")
_PERFORM_RE = re.compile(r"\bPERFORM\s+([A-Z0-9-]+)(?:\s+UNTIL\b|\s+VARYING\b)?", re.IGNORECASE)
_CALL_RE = re.compile(r"\bCALL\s+['\"]([A-Za-z0-9_-]+)['\"]", re.IGNORECASE)
_EXEC_SQL_RE = re.compile(r"\bEXEC\s+SQL\b", re.IGNORECASE)
_IF_RE = re.compile(r"^\s*(?:IF|EVALUATE)\b", re.IGNORECASE)


class CobolAdapter(BaseLanguageAdapter):
    """Pure-Python deterministic COBOL structural and control-flow adapter."""

    language = "cobol"
    extensions = (".cob", ".cbl")

    def parse_file(self, path: str, code: str, *, is_root: bool = False) -> ParsedModule:
        lines = code.splitlines()
        mod_id = make_node_id(path, "module")
        stem = PurePosixPath(path.replace("\\", "/")).stem
        parsed = ParsedModule(
            file_path=path,
            language="cobol",
            module_id=mod_id,
            module_stem=stem,
            group_label=f"COBOL Program: {path}",
            group_description=f"Divisions, paragraphs, PERFORMs, and EXEC SQL in {path}.",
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
            summary=f"COBOL program {path}",
            code_snippet=make_snippet(lines, 1, min(4, max(1, len(lines)))),
        )
        parsed.nodes.append(mod_node)

        seen_ids: set[str] = {mod_id}
        edge_counter = 0

        def add_edge(source: str, target: str, kind: EdgeKind, label: Optional[str] = None) -> None:
            nonlocal edge_counter
            if source == target:
                return
            edge_counter += 1
            parsed.edges.append(
                GraphEdge(
                    id=make_edge_id(stem, edge_counter, source, target),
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

        current_para: Optional[GraphNode] = None
        last_flow: str = mod_id
        pending_performs: list[tuple[str, str]] = []

        for idx, raw in enumerate(lines, start=1):
            stripped = raw.strip()
            if not stripped or stripped.startswith("*>"):
                continue
            if len(raw) >= 7 and raw[6] == "*":
                continue

            if _DIVISION_RE.match(stripped):
                div_name = _DIVISION_RE.match(stripped).group(1).upper()  # type: ignore[union-attr]
                div_id = make_node_id(path, "class", name=f"{div_name}_DIVISION")
                if add_node(
                    GraphNode(
                        id=div_id,
                        label=f"{div_name} DIVISION",
                        kind="class",
                        file_path=path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=mod_id,
                        complexity=1,
                        summary=f"COBOL {div_name} DIVISION",
                        code_snippet=stripped,
                    )
                ):
                    add_edge(mod_id, div_id, "data_flow", "division")
                    last_flow = div_id
                current_para = None
                continue

            sec_m = _SECTION_RE.match(stripped)
            if sec_m:
                sec_name = sec_m.group(1).upper()
                sec_id = make_node_id(path, "function", name=sec_name)
                parsed.defined_functions[sec_name] = sec_id
                if add_node(
                    GraphNode(
                        id=sec_id,
                        label=f"{sec_name} SECTION",
                        kind="function",
                        file_path=path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=mod_id,
                        complexity=1,
                        summary=f"COBOL section {sec_name}",
                        code_snippet=stripped,
                    )
                ):
                    add_edge(last_flow, sec_id, "data_flow", "section")
                    last_flow = sec_id
                continue

            para_m = _PARA_RE.match(stripped)
            if para_m and para_m.group(1).upper() not in ("END-IF", "END-PERFORM", "END-EXEC", "STOP"):
                pname = para_m.group(1).upper()
                if current_para is not None:
                    current_para.end_line = max(current_para.start_line, idx - 1)
                pid = make_node_id(path, "function", name=pname)
                parsed.defined_functions[pname] = pid
                pnode = GraphNode(
                    id=pid,
                    label=pname,
                    kind="function",
                    file_path=path,
                    start_line=idx,
                    end_line=idx,
                    parent_id=mod_id,
                    complexity=1,
                    summary=f"COBOL paragraph {pname}",
                    code_snippet=stripped,
                )
                if add_node(pnode):
                    add_edge(last_flow, pid, "data_flow", "paragraph")
                    current_para = pnode
                    last_flow = pid
                continue

            parent_id = current_para.id if current_para else mod_id
            if current_para is not None:
                current_para.end_line = idx

            if _EXEC_SQL_RE.search(stripped):
                sql_id = make_node_id(path, "call", start_line=idx)
                ext_id = make_node_id(path, "external", name=f"{stem}_sql")
                add_node(
                    GraphNode(
                        id=sql_id,
                        label=stripped[:44],
                        kind="call",
                        file_path=path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=parent_id,
                        complexity=1,
                        summary=f"COBOL EXEC SQL: {stripped}",
                        code_snippet=stripped,
                    )
                )
                add_node(
                    GraphNode(
                        id=ext_id,
                        label="DB2/SQL Sink",
                        kind="external",
                        file_path=path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=parent_id,
                        complexity=1,
                        summary="Embedded COBOL SQL database operation",
                        code_snippet=stripped,
                    )
                )
                add_edge(parent_id, sql_id, "data_flow", "EXEC SQL")
                add_edge(sql_id, ext_id, "uses_db", "EXEC SQL")
                continue

            perf_m = _PERFORM_RE.search(stripped)
            if perf_m:
                target_para = perf_m.group(1).upper()
                is_loop = "UNTIL" in stripped.upper() or "VARYING" in stripped.upper()
                kind = "loop" if is_loop else "call"
                nid = make_node_id(path, kind, start_line=idx)
                add_node(
                    GraphNode(
                        id=nid,
                        label=stripped[:44],
                        kind=kind,
                        file_path=path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=parent_id,
                        complexity=2 if is_loop else 1,
                        summary=f"COBOL PERFORM {target_para}",
                        code_snippet=stripped,
                    )
                )
                add_edge(parent_id, nid, "control_true" if is_loop else "calls", "PERFORM")
                pending_performs.append((nid, target_para))
                continue

            call_m = _CALL_RE.search(stripped)
            if call_m:
                callee = call_m.group(1)
                cid = make_node_id(path, "call", start_line=idx)
                ext_id = make_node_id(path, "external", name=callee)
                add_node(
                    GraphNode(
                        id=cid,
                        label=stripped[:44],
                        kind="call",
                        file_path=path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=parent_id,
                        complexity=1,
                        summary=f"COBOL CALL '{callee}'",
                        code_snippet=stripped,
                    )
                )
                add_node(
                    GraphNode(
                        id=ext_id,
                        label=f"External: {callee}",
                        kind="external",
                        file_path=path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=parent_id,
                        complexity=1,
                        summary=f"External COBOL subprogram {callee}",
                        code_snippet=stripped,
                    )
                )
                add_edge(parent_id, cid, "data_flow", f"CALL {callee}")
                add_edge(cid, ext_id, "calls", f"CALL {callee}")
                parsed.pending_calls.append(PendingCall(cid, callee, parent_id))
                continue

            if _IF_RE.match(stripped):
                bid = make_node_id(path, "branch", start_line=idx)
                add_node(
                    GraphNode(
                        id=bid,
                        label=stripped[:44],
                        kind="branch",
                        file_path=path,
                        start_line=idx,
                        end_line=idx,
                        parent_id=parent_id,
                        complexity=1,
                        summary=f"COBOL branch: {stripped}",
                        code_snippet=stripped,
                    )
                )
                add_edge(parent_id, bid, "control_true", "IF")

        for src_id, target_para in pending_performs:
            target_id = parsed.defined_functions.get(target_para)
            if target_id:
                add_edge(src_id, target_id, "calls", f"PERFORM {target_para}")

        mod_node.complexity = max(1, sum(1 for n in parsed.nodes if n.kind in ("branch", "loop")) + 1)
        return parsed
