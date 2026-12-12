"""Unified sandbox execution orchestrator (Python isolated/Docker + C VirtualHeap VM)."""

from __future__ import annotations

import ast
import asyncio
import inspect
import os
from typing import Any, AsyncIterator, Optional, Sequence

import tree_sitter
import tree_sitter_c

from contracts.schemas import (
    AnalyzeRequest,
    CodeFile,
    CodeGraphResponse,
    ExecuteRequest,
    ExecutionTraceResponse,
    GraphNode,
    SandboxMode,
    WsCompleteMessage,
    WsStartedMessage,
    WsTraceStepMessage,
    make_node_id,
)
from app.sandbox.c_memory_sim import simulate_c_program
from app.sandbox.docker_executor import execute_python_docker, is_docker_available
from app.sandbox.fallback_analyzer import build_fallback_code_graph
from app.sandbox.python_tracer import execute_python_isolated

_C_LANGUAGE = tree_sitter.Language(tree_sitter_c.language())
DEFAULT_TIMEOUT_SEC = float(os.getenv("SANDBOX_TIMEOUT_SEC", "5.0"))


def _build_python_fallback_nodes(files: Sequence[CodeFile]) -> list[GraphNode]:
    """Deterministic Python AST GraphNode builder using canonical contracts.schemas.make_node_id."""
    nodes: list[GraphNode] = []
    for f in files:
        lines = f.content.splitlines()
        mod_id = make_node_id(f.path, "module")
        nodes.append(
            GraphNode(
                id=mod_id,
                label=f.path,
                kind="module",
                file_path=f.path,
                start_line=1,
                end_line=max(1, len(lines)),
                parent_id=None,
                complexity=1,
                summary=f"Module {f.path}",
                code_snippet="\n".join(lines[:4]),
            )
        )
        try:
            tree = ast.parse(f.content, filename=f.path)
        except SyntaxError:
            continue

        for node in ast.walk(tree):
            start_ln = getattr(node, "lineno", None)
            if start_ln is None:
                continue
            end_ln = getattr(node, "end_lineno", start_ln) or start_ln
            snippet = "\n".join(lines[max(0, start_ln - 1) : min(len(lines), end_ln)][:4])

            if isinstance(node, ast.ClassDef):
                nodes.append(
                    GraphNode(
                        id=make_node_id(f.path, "class", name=node.name),
                        label=f"class {node.name}",
                        kind="class",
                        file_path=f.path,
                        start_line=start_ln,
                        end_line=end_ln,
                        parent_id=mod_id,
                        complexity=1,
                        summary=f"Class {node.name}",
                        code_snippet=snippet,
                    )
                )
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                nodes.append(
                    GraphNode(
                        id=make_node_id(f.path, "function", name=node.name),
                        label=f"{node.name}()",
                        kind="function",
                        file_path=f.path,
                        start_line=start_ln,
                        end_line=end_ln,
                        parent_id=mod_id,
                        complexity=1,
                        summary=f"Function {node.name}",
                        code_snippet=snippet,
                    )
                )
            elif isinstance(node, (ast.While, ast.For, ast.AsyncFor)):
                nodes.append(
                    GraphNode(
                        id=make_node_id(f.path, "loop", start_line=start_ln),
                        label=lines[start_ln - 1].strip() if start_ln <= len(lines) else "loop",
                        kind="loop",
                        file_path=f.path,
                        start_line=start_ln,
                        end_line=end_ln,
                        parent_id=mod_id,
                        complexity=1,
                        summary="Loop block",
                        code_snippet=snippet,
                    )
                )
            elif isinstance(node, ast.If):
                nodes.append(
                    GraphNode(
                        id=make_node_id(f.path, "branch", start_line=start_ln),
                        label=lines[start_ln - 1].strip() if start_ln <= len(lines) else "if",
                        kind="branch",
                        file_path=f.path,
                        start_line=start_ln,
                        end_line=end_ln,
                        parent_id=mod_id,
                        complexity=1,
                        summary="Conditional branch",
                        code_snippet=snippet,
                    )
                )
            elif isinstance(node, ast.Call):
                nodes.append(
                    GraphNode(
                        id=make_node_id(f.path, "call", start_line=start_ln),
                        label=lines[start_ln - 1].strip() if start_ln <= len(lines) else "call",
                        kind="call",
                        file_path=f.path,
                        start_line=start_ln,
                        end_line=end_ln,
                        parent_id=mod_id,
                        complexity=1,
                        summary="Call expression",
                        code_snippet=snippet,
                    )
                )
    return nodes


def _build_c_fallback_nodes(files: Sequence[CodeFile]) -> list[GraphNode]:
    """Deterministic Tree-sitter C GraphNode builder using canonical contracts.schemas.make_node_id."""
    parser = tree_sitter.Parser(_C_LANGUAGE)
    nodes: list[GraphNode] = []

    for f in files:
        raw = f.content.encode("utf-8")
        lines = f.content.splitlines()
        mod_id = make_node_id(f.path, "module")
        nodes.append(
            GraphNode(
                id=mod_id,
                label=f.path,
                kind="module",
                file_path=f.path,
                start_line=1,
                end_line=max(1, len(lines)),
                parent_id=None,
                complexity=1,
                summary=f"C Module {f.path}",
                code_snippet="\n".join(lines[:4]),
            )
        )
        tree = parser.parse(raw)
        stack = [tree.root_node]
        while stack:
            cur = stack.pop()
            s_line = cur.start_point[0] + 1
            e_line = cur.end_point[0] + 1
            snippet = "\n".join(lines[max(0, s_line - 1) : min(len(lines), e_line)][:4])
            if cur.type == "function_definition":
                decl = cur.child_by_field_name("declarator")
                fn_name = "fn"
                if decl is not None:
                    inner = decl.child_by_field_name("declarator") or decl
                    fn_name = raw[inner.start_byte : inner.end_byte].decode("utf-8", errors="replace").split("(")[0].strip("* ")
                nodes.append(
                    GraphNode(
                        id=make_node_id(f.path, "function", name=fn_name),
                        label=f"{fn_name}()",
                        kind="function",
                        file_path=f.path,
                        start_line=s_line,
                        end_line=e_line,
                        parent_id=mod_id,
                        complexity=1,
                        summary=f"C function {fn_name}",
                        code_snippet=snippet,
                    )
                )
            elif cur.type in ("while_statement", "for_statement", "do_statement"):
                nodes.append(
                    GraphNode(
                        id=make_node_id(f.path, "loop", start_line=s_line),
                        label=lines[s_line - 1].strip() if s_line <= len(lines) else "loop",
                        kind="loop",
                        file_path=f.path,
                        start_line=s_line,
                        end_line=e_line,
                        parent_id=mod_id,
                        complexity=1,
                        summary="C loop",
                        code_snippet=snippet,
                    )
                )
            elif cur.type == "if_statement":
                nodes.append(
                    GraphNode(
                        id=make_node_id(f.path, "branch", start_line=s_line),
                        label=lines[s_line - 1].strip() if s_line <= len(lines) else "if",
                        kind="branch",
                        file_path=f.path,
                        start_line=s_line,
                        end_line=e_line,
                        parent_id=mod_id,
                        complexity=1,
                        summary="C conditional branch",
                        code_snippet=snippet,
                    )
                )
            elif cur.type == "call_expression":
                fn_n = cur.child_by_field_name("function")
                fn_label = raw[fn_n.start_byte : fn_n.end_byte].decode("utf-8", errors="replace") if fn_n else "call"
                nodes.append(
                    GraphNode(
                        id=make_node_id(f.path, "call", start_line=s_line),
                        label=f"{fn_label}(...)",
                        kind="call",
                        file_path=f.path,
                        start_line=s_line,
                        end_line=e_line,
                        parent_id=mod_id,
                        complexity=1,
                        summary=f"Call {fn_label}",
                        code_snippet=snippet,
                    )
                )
            stack.extend(reversed(cur.children))
    return nodes


def _try_eshan_analyzer(request: ExecuteRequest) -> Optional[list[GraphNode]]:
    """Guarded integration with Eshan's analyzer module when merged."""
    try:
        from app.routes import analyze as analyze_route  # type: ignore
    except ImportError:
        return None

    try:
        req_obj = AnalyzeRequest(
            files=request.files,
            entry_file=request.entry_file or None,
            language=request.language,
            abstraction_level=3,
        )
        for fn_name in ("api_analyze", "analyze_code", "analyze", "run_analyze"):
            fn = getattr(analyze_route, fn_name, None)
            if callable(fn) and not inspect.iscoroutinefunction(fn):
                res = fn(req_obj)
                if isinstance(res, CodeGraphResponse):
                    return res.nodes
                if isinstance(res, dict) and "nodes" in res:
                    return [GraphNode.model_validate(n) for n in res["nodes"]]
    except Exception:
        return None
    return None


def resolve_graph_nodes(request: ExecuteRequest) -> list[GraphNode]:
    """Return GraphNodes matching analysis phase for stable node_id trace mapping."""
    if request.graph_nodes:
        return list(request.graph_nodes)
    eshan_nodes = _try_eshan_analyzer(request)
    if eshan_nodes:
        return eshan_nodes
    req_obj = AnalyzeRequest(
        files=request.files,
        entry_file=request.entry_file or None,
        language=request.language,
        abstraction_level=3,
    )
    fallback_graph = build_fallback_code_graph(req_obj)
    if fallback_graph.nodes:
        return fallback_graph.nodes
    if request.language == "c":
        return _build_c_fallback_nodes(request.files)
    return _build_python_fallback_nodes(request.files)


def _is_trusted_preset(files: Sequence[CodeFile], entry_file: str, language: str) -> bool:
    from app.presets import is_trusted_preset_source

    return is_trusted_preset_source(files, entry_file, language)


def _strict_docker_policy() -> bool:
    return os.getenv("SANDBOX_MODE", "auto").strip().lower() == "docker"


def resolve_sandbox_mode(request: ExecuteRequest) -> SandboxMode:
    """Predict which sandbox mode will execute this request (fail-closed for Docker and untrusted source)."""
    if request.language == "c":
        return "c_vm"
    if request.mode == "docker" or _strict_docker_policy():
        return "docker"
    entry_file = request.entry_file or (request.files[0].path if request.files else "")
    trusted = _is_trusted_preset(request.files, entry_file, request.language)
    if request.mode == "local":
        return "local_isolated"
    if not trusted:
        return "docker"
    if is_docker_available():
        return "docker"
    return "local_isolated"


def execute_code(request: ExecuteRequest) -> ExecutionTraceResponse:
    """Synchronously execute Python or C code inside the appropriate fail-closed sandbox."""
    if not request.files:
        fallback_mode: SandboxMode = (
            "c_vm"
            if request.language == "c"
            else ("docker" if request.mode == "docker" else "local_isolated")
        )
        return ExecutionTraceResponse(
            status="error",
            stdout="",
            stderr="No source files supplied for execution",
            duration_ms=0.0,
            sandbox_mode=fallback_mode,
            steps=[],
            bottlenecks=[],
        )

    entry_file = request.entry_file or request.files[0].path
    nodes = resolve_graph_nodes(request)

    if request.language == "c":
        return simulate_c_program(
            files=request.files,
            entry_file=entry_file,
            inputs=request.inputs,
            max_steps=request.max_steps,
            nodes=nodes,
        )

    node_spans = [
        {
            "id": n.id,
            "file_path": n.file_path,
            "start_line": n.start_line,
            "end_line": n.end_line,
            "kind": n.kind,
        }
        for n in nodes
    ]

    trusted = _is_trusted_preset(request.files, entry_file, request.language)

    if request.mode == "docker" or _strict_docker_policy() or (request.mode != "local" and not trusted):
        return execute_python_docker(
            files=request.files,
            entry_file=entry_file,
            inputs=request.inputs,
            max_steps=request.max_steps,
            node_spans=node_spans,
            timeout_sec=DEFAULT_TIMEOUT_SEC,
        )

    if request.mode == "local":
        if not trusted:
            return ExecutionTraceResponse(
                status="error",
                stdout="",
                stderr=(
                    "[LOCAL_EXECUTION_DENIED] Untrusted or edited Python source cannot execute "
                    "through local mode; Docker isolation is required."
                ),
                duration_ms=0.0,
                sandbox_mode="local_isolated",
                steps=[],
                bottlenecks=[],
            )
        return execute_python_isolated(
            files=request.files,
            entry_file=entry_file,
            inputs=request.inputs,
            max_steps=request.max_steps,
            node_spans=node_spans,
            timeout_sec=DEFAULT_TIMEOUT_SEC,
        )

    # Trusted built-in Python preset under mode="auto": use Docker when available, else local_isolated.
    if is_docker_available():
        return execute_python_docker(
            files=request.files,
            entry_file=entry_file,
            inputs=request.inputs,
            max_steps=request.max_steps,
            node_spans=node_spans,
            timeout_sec=DEFAULT_TIMEOUT_SEC,
        )

    return execute_python_isolated(
        files=request.files,
        entry_file=entry_file,
        inputs=request.inputs,
        max_steps=request.max_steps,
        node_spans=node_spans,
        timeout_sec=DEFAULT_TIMEOUT_SEC,
    )


async def stream_execute_code(
    request: ExecuteRequest,
    step_delay_ms: float = 0.0,
) -> AsyncIterator[dict[str, Any]]:
    """Async generator yielding started -> trace_step* -> complete WS envelopes."""
    entry_file = request.entry_file or (request.files[0].path if request.files else "")
    predicted_mode = resolve_sandbox_mode(request)
    yield WsStartedMessage(sandbox_mode=predicted_mode, entry_file=entry_file).model_dump()

    trace = await asyncio.to_thread(execute_code, request)
    for step in trace.steps:
        yield WsTraceStepMessage(step=step).model_dump()
        if step_delay_ms > 0:
            await asyncio.sleep(step_delay_ms / 1000.0)

    yield WsCompleteMessage(trace=trace).model_dump()
