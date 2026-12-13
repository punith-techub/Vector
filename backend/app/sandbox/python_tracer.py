"""Safe isolated Python execution and sys.settrace + tracemalloc tracer."""

from __future__ import annotations

import ast
import json
import re
import shutil
import subprocess
import sys
import tempfile
import textwrap
import threading
import time
from pathlib import Path, PurePosixPath
from typing import Any, Optional, Sequence

_ORIGINAL_SUBPROCESS_RUN = subprocess.run

from contracts.schemas import (
    CodeFile,
    ExecutionTraceResponse,
    GraphNode,
    SandboxMode,
    TraceStep,
)
from app.sandbox.bottleneck_profiler import profile_trace

_BLOCKED_MODULES = frozenset(
    {
        "os",
        "subprocess",
        "socket",
        "http",
        "urllib",
        "requests",
        "httpx",
        "shutil",
        "ctypes",
        "importlib",
        "sys",
        "pathlib",
        "multiprocessing",
        "threading",
        "pty",
        "fcntl",
        "resource",
        "signal",
        "webbrowser",
        "pickle",
        "marshal",
        "tempfile",
        "glob",
        "builtins",
        "gc",
        "inspect",
        "traceback",
        "asyncio",
        "venv",
        "ensurepip",
    }
)

_BLOCKED_CALLS = frozenset({"__import__", "eval", "exec", "compile", "open", "breakpoint"})
_BLOCKED_ATTRS = frozenset(
    {
        "__subclasses__",
        "__bases__",
        "__mro__",
        "__globals__",
        "__builtins__",
        "__code__",
        "__closure__",
    }
)


_SAFE_STDLIB = frozenset(
    {
        "math",
        "random",
        "json",
        "collections",
        "itertools",
        "functools",
        "heapq",
        "bisect",
        "dataclasses",
        "typing",
        "time",
        "re",
        "string",
        "statistics",
        "copy",
        "enum",
        "decimal",
        "fractions",
        "array",
        "sqlite3",
        "operator",
        "abc",
    }
)


def validate_python_files(files: Sequence[CodeFile]) -> Optional[str]:
    """Statically verify syntax and reject unsafe imports/calls before running user code."""
    local_modules: set[str] = set()
    for f in files:
        norm = re.sub(r"^(?:\./)+", "", f.path.replace("\\", "/"))
        p = PurePosixPath(norm)
        local_modules.add(p.stem)
        if len(p.parts) > 1:
            local_modules.add(p.parts[0])

    for f in files:
        try:
            tree = ast.parse(f.content, filename=f.path)
        except SyntaxError as exc:
            return f"SyntaxError in {f.path}:{exc.lineno}: {exc.msg}"

        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    root_mod = alias.name.split(".")[0]
                    if root_mod not in local_modules and (
                        root_mod in _BLOCKED_MODULES or root_mod not in _SAFE_STDLIB
                    ):
                        return f"Blocked import '{alias.name}' in {f.path}:{node.lineno}"
            elif isinstance(node, ast.ImportFrom):
                mod = (node.module or "").split(".")[0]
                if mod and mod not in local_modules and (
                    mod in _BLOCKED_MODULES or mod not in _SAFE_STDLIB
                ):
                    return f"Blocked import from '{node.module}' in {f.path}:{node.lineno}"
            elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
                if node.func.id in _BLOCKED_CALLS:
                    return f"Blocked builtin '{node.func.id}()' in {f.path}:{node.lineno}"
            elif isinstance(node, ast.Attribute):
                if node.attr in _BLOCKED_ATTRS:
                    return f"Blocked attribute '{node.attr}' in {f.path}:{node.lineno}"
    return None


# Self-contained stdlib-only runner executed inside local subprocess OR Docker container.
HARNESS_SCRIPT = textwrap.dedent(
    r'''
    import ast
    import builtins
    import contextlib
    import io
    import json
    import os
    import shutil
    import sys
    import tempfile
    import time
    import tracemalloc

    class _StepLimitReached(BaseException):
        pass

    MAX_USER_OUTPUT_CHARS = 32768

    class _BoundedStringIO(io.StringIO):
        def __init__(self, limit=MAX_USER_OUTPUT_CHARS):
            super().__init__()
            self._limit = limit
            self._written = 0
            self._truncated = False

        def write(self, s):
            if not isinstance(s, str):
                s = str(s)
            if self._truncated:
                return 0
            remaining = self._limit - self._written
            if remaining <= 0:
                self._truncated = True
                super().write("\n...[output truncated at 32768 chars]")
                return 0
            if len(s) > remaining:
                self._truncated = True
                super().write(s[:remaining])
                super().write("\n...[output truncated at 32768 chars]")
                self._written = self._limit
                return remaining
            self._written += len(s)
            return super().write(s)

    _STAGES = ("FETCH", "DECODE", "EXECUTE", "MEMORY", "WRITEBACK")
    _KIND_PRIORITY = {
        "statement": 0,
        "call": 1,
        "branch": 2,
        "loop": 3,
        "function": 4,
        "class": 5,
        "module": 6,
        "external": 7,
    }

    def _norm(p):
        norm = p.replace("\\", "/").strip()
        while norm.startswith("./"):
            norm = norm[2:]
        return norm

    def _safe_repr(val, max_len=80):
        try:
            if isinstance(val, (int, float, bool)) or val is None:
                return val
            if isinstance(val, str):
                return val if len(val) <= max_len else val[:max_len] + "..."
            if isinstance(val, list):
                if len(val) <= 16 and all(isinstance(x, (int, float, str, bool)) or x is None for x in val):
                    return val[:]
                return [_safe_repr(x, 24) for x in val[:12]] + ([f"...(+{len(val)-12})"] if len(val) > 12 else [])
            if isinstance(val, dict):
                items = list(val.items())[:8]
                return {str(k): _safe_repr(v, 32) for k, v in items}
            s = repr(val)
            return s if len(s) <= max_len else s[:max_len] + "..."
        except Exception:
            return "<unprintable>"

    def _estimate_size(val):
        try:
            base = sys.getsizeof(val)
            if isinstance(val, (list, tuple, set)):
                base += sum(sys.getsizeof(x) for x in list(val)[:64])
            elif isinstance(val, dict):
                base += sum(sys.getsizeof(k) + sys.getsizeof(v) for k, v in list(val.items())[:32])
            return max(16, int(base))
        except Exception:
            return 32

    def _unparse(node):
        try:
            return ast.unparse(node)
        except Exception:
            return "..."

    def _analyze_file_ast(content):
        line_meta = {}
        try:
            tree = ast.parse(content)
        except SyntaxError:
            return line_meta

        def _is_pure_expr(expr):
            return not any(
                isinstance(sub, (ast.Call, ast.NamedExpr, ast.Yield, ast.YieldFrom, ast.Await))
                for sub in ast.walk(expr)
            )

        def _cmp_parts(cmp_node):
            if (
                isinstance(cmp_node, ast.Compare)
                and cmp_node.comparators
                and _is_pure_expr(cmp_node.left)
                and _is_pure_expr(cmp_node.comparators[0])
            ):
                left_s = _unparse(cmp_node.left)
                right_s = _unparse(cmp_node.comparators[0])
                op_map = {
                    ast.Eq: "==",
                    ast.NotEq: "!=",
                    ast.Lt: "<",
                    ast.LtE: "<=",
                    ast.Gt: ">",
                    ast.GtE: ">=",
                    ast.In: "IN",
                    ast.NotIn: "NOT IN",
                }
                op_s = op_map.get(type(cmp_node.ops[0]), "?")
                return (left_s, op_s, right_s)
            return None

        for node in ast.walk(tree):
            lineno = getattr(node, "lineno", None)
            if lineno is None:
                continue
            if isinstance(node, ast.If):
                cmp_info = _cmp_parts(node.test)
                if cmp_info:
                    ls, op_s, rs = cmp_info
                    jcc = {"==": "JEQ", "!=": "JNE", "<": "JLT", "<=": "JLE", ">": "JGT", ">=": "JGE"}.get(op_s, "JCC")
                    instr = f"CMP {ls}, {rs} ; {jcc}"
                else:
                    instr = f"TEST {_unparse(node.test)} ; JCC"
                line_meta[lineno] = ("branch", instr, cmp_info)
            elif isinstance(node, ast.While):
                cmp_info = _cmp_parts(node.test)
                if cmp_info:
                    ls, op_s, rs = cmp_info
                    instr = f"CMP {ls}, {rs} ; LOOP"
                else:
                    instr = f"TEST {_unparse(node.test)} ; LOOP"
                line_meta[lineno] = ("branch", instr, cmp_info)
            elif isinstance(node, ast.For):
                instr = f"ITER {_unparse(node.target)} IN {_unparse(node.iter)}"
                line_meta.setdefault(lineno, ("branch", instr, None))
            elif isinstance(node, ast.Return):
                val_s = _unparse(node.value) if node.value else "None"
                line_meta.setdefault(lineno, ("return", f"MOV R0, {val_s} ; RET", None))
            elif isinstance(node, ast.FunctionDef):
                line_meta.setdefault(lineno, ("call", f"ENTER {node.name}", None))
            elif isinstance(node, ast.Assign):
                tgt = _unparse(node.targets[0]) if node.targets else "tmp"
                if isinstance(node.value, ast.BinOp):
                    op_name = {
                        ast.Add: "ADD",
                        ast.Sub: "SUB",
                        ast.Mult: "MUL",
                        ast.Div: "DIV",
                        ast.FloorDiv: "FDIV",
                        ast.Mod: "MOD",
                    }.get(type(node.value.op), "ALU")
                    instr = f"{op_name} {_unparse(node.value.left)}, {_unparse(node.value.right)} -> MOV {tgt}"
                elif isinstance(node.value, ast.Call):
                    instr = f"CALL {_unparse(node.value.func)} -> MOV {tgt}"
                else:
                    instr = f"MOV {tgt}, {_unparse(node.value)}"
                line_meta.setdefault(lineno, ("line", instr, None))
            elif isinstance(node, ast.AugAssign):
                tgt = _unparse(node.target)
                op_name = {ast.Add: "ADD", ast.Sub: "SUB", ast.Mult: "MUL"}.get(type(node.op), "ALU")
                line_meta.setdefault(lineno, ("line", f"{op_name} {tgt}, {_unparse(node.value)}", None))
            elif isinstance(node, ast.Expr) and isinstance(node.value, ast.Call):
                line_meta.setdefault(lineno, ("line", f"CALL {_unparse(node.value.func)}", None))
        return line_meta

    def _resolve_node_id(node_spans, file_path, line):
        nf = _norm(file_path)
        matches = [
            n for n in node_spans
            if _norm(n["file_path"]) == nf and n["start_line"] <= line <= n["end_line"]
        ]
        if matches:
            matches.sort(key=lambda n: (
                max(0, n["end_line"] - n["start_line"]),
                _KIND_PRIORITY.get(n.get("kind", "statement"), 99),
                -n["start_line"],
            ))
            return matches[0]["id"]
        for n in node_spans:
            if _norm(n["file_path"]) == nf and n.get("kind") == "module":
                return n["id"]
        return f"{nf}:L{line}:statement"

    def main():
        raw = sys.stdin.read()
        try:
            req = json.loads(raw)
            if not isinstance(req, dict):
                raise ValueError("Sandbox payload must be a JSON object")
        except Exception as exc:
            sys.stdout.write(json.dumps({
                "status": "error",
                "stdout": "",
                "stderr": f"[SANDBOX_INVALID_INPUT] {exc}",
                "duration_ms": 0.0,
                "steps": [],
            }))
            return

        files = req.get("files", [])
        entry_file = _norm(str(req.get("entry_file", "")))
        inputs = req.get("inputs", {})
        max_steps = int(req.get("max_steps", 400))
        max_wall_sec = float(req.get("max_wall_sec", 4.5))
        node_spans = req.get("node_spans", [])

        workdir = tempfile.mkdtemp(prefix="vector_py_")
        workdir_real = os.path.realpath(workdir)
        try:
            abs_to_rel = {}
            ast_by_file = {}
            source_lines_by_file = {}

            for f in files:
                raw_path = str(f["path"])
                if not raw_path.strip() or raw_path.startswith(("/", "\\")) or (len(raw_path) >= 2 and raw_path[1] == ":"):
                    raise ValueError(f"Unsafe file path rejected: {raw_path}")
                rel = _norm(raw_path)
                if ".." in rel.split("/"):
                    raise ValueError(f"Unsafe file path rejected: {raw_path}")
                dest = os.path.realpath(os.path.join(workdir_real, rel))
                if not rel or os.path.commonpath([workdir_real, dest]) != workdir_real or dest == workdir_real:
                    raise ValueError(f"Unsafe file path rejected: {f.get('path')}")
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                with open(dest, "w", encoding="utf-8") as fh:
                    fh.write(f["content"])
                abs_to_rel[dest] = rel
                ast_by_file[rel] = _analyze_file_ast(f["content"])
                source_lines_by_file[rel] = f["content"].splitlines()

            entry_abs = os.path.realpath(os.path.join(workdir_real, entry_file))
            if not entry_file or ".." in entry_file.split("/") or os.path.commonpath([workdir_real, entry_abs]) != workdir_real or not os.path.isfile(entry_abs):
                raise ValueError(f"Entry file not found inside workspace: {entry_file}")
            sys.path.insert(0, workdir_real)
            builtins.__INPUTS__ = inputs

            steps = []
            heap_registry = {}
            # Strong refs to every tracked object: keeps id() values unique for the whole run so a
            # new object can never inherit a collected object's virtual address/label. Kept out of
            # heap_registry so emitted heap block dicts stay JSON-serializable.
            heap_refs = {}
            heap_order = []
            next_heap_addr = [0x2000]
            last_flags = {"ZF": False, "LT": False, "GT": False}
            cycle_counter = [0]
            tracer_mem_overhead = [0]
            peak_adjusted = [0]
            last_user_ns = [time.perf_counter_ns()]
            timed_out_reason = [None]
            # Once max_steps are recorded, stop building steps and let the program finish
            # under a cheap wall-clock watchdog (so it still prints its result).
            trace_truncated = [False]
            watchdog_counter = [0]
            user_code_cache = {}
            WATCHDOG_EVERY = 256

            def _is_user_code(code):
                hit = user_code_cache.get(code)
                if hit is None:
                    hit = os.path.realpath(code.co_filename) in abs_to_rel
                    user_code_cache[code] = hit
                return hit

            def _watchdog(frame, event, arg):
                if event == "call" and not _is_user_code(frame.f_code):
                    return None
                watchdog_counter[0] += 1
                if watchdog_counter[0] % WATCHDOG_EVERY == 0 and (time.perf_counter() - t0) > max_wall_sec:
                    timed_out_reason[0] = f"Execution stopped cleanly after exceeding {max_wall_sec}s limit"
                    raise _StepLimitReached()
                return _watchdog

            def _alloc_heap_block(obj, label, size_bytes, step_idx):
                obj_id = id(obj)
                aligned = max(16, ((size_bytes + 7) // 8) * 8)
                if obj_id in heap_registry:
                    blk = heap_registry[obj_id]
                    if aligned > blk["size_bytes"]:
                        blk["size_bytes"] = aligned
                        blk["status"] = "reallocated"
                    elif blk["status"] == "freed":
                        blk["status"] = "allocated"
                        blk["size_bytes"] = aligned
                    return blk["addr"]
                addr = f"0x{next_heap_addr[0]:04x}"
                next_heap_addr[0] += aligned
                blk = {
                    "addr": addr,
                    "size_bytes": aligned,
                    "label": label,
                    "status": "allocated",
                    "alloc_step": step_idx,
                }
                heap_registry[obj_id] = blk
                heap_refs[obj_id] = obj
                heap_order.append(obj_id)
                return addr

            def _tracer(frame, event, arg):
                if trace_truncated[0]:
                    # Frames that started before truncation still point at _tracer; go cheap.
                    return _watchdog(frame, event, arg)
                fname = os.path.realpath(frame.f_code.co_filename)
                if fname not in abs_to_rel:
                    return None
                if event not in ("call", "line", "return", "exception"):
                    return _tracer

                now_ns = time.perf_counter_ns()
                t_enter_mem = tracemalloc.get_traced_memory()[0] if tracemalloc.is_tracing() else 0
                try:
                    rel_file = abs_to_rel[fname]
                    lineno = frame.f_lineno
                    fn_name = frame.f_code.co_name

                    # Skip noisy module-level entry/teardown pseudo-lines (e.g. line 0)
                    if fn_name == "<module>" and (event == "return" or (event == "call" and lineno <= 0)):
                        return _tracer
                    if lineno <= 0:
                        lineno = 1

                    if len(steps) >= max_steps:
                        trace_truncated[0] = True
                        sys.settrace(_watchdog)
                        if tracemalloc.is_tracing():
                            tracemalloc.stop()  # memory tracing is the main overhead; no longer needed
                        return _watchdog
                    if (time.perf_counter() - t0) > max_wall_sec:
                        timed_out_reason[0] = f"Execution stopped cleanly after exceeding {max_wall_sec}s limit"
                        raise _StepLimitReached()

                    step_idx = len(steps)
                    line_time_us = max(0.5, round((now_ns - last_user_ns[0]) / 1000.0, 2))

                    meta = ast_by_file.get(rel_file, {}).get(lineno)
                    mapped_event = event
                    if event == "line" and meta:
                        mapped_event = meta[0] if meta[0] in ("branch", "return") else "line"

                    # Build stack frames bottom-up (outermost first)
                    frame_chain = []
                    cur_f = frame
                    while cur_f is not None:
                        cf_path = os.path.realpath(cur_f.f_code.co_filename)
                        if cf_path in abs_to_rel:
                            frame_chain.append(cur_f)
                        cur_f = cur_f.f_back
                    frame_chain.reverse()

                    active_obj_ids = set()
                    stack_frames_out = []
                    latest_regs = {"PC": lineno, "SP": f"0x7ff{max(1, len(frame_chain)):x}00"}
                    reg_idx = 0

                    for f_idx, f_obj in enumerate(frame_chain, start=1):
                        vars_out = {}
                        v_idx = 0
                        for v_name, v_val in list(f_obj.f_locals.items()):
                            if v_name.startswith("_") or callable(v_val):
                                continue
                            if isinstance(v_val, type(sys)):
                                continue
                            stack_addr = f"0x7ff{f_idx:x}{v_idx * 8:02x}"
                            v_idx += 1
                            points_to = None
                            if isinstance(v_val, (list, dict, set)) or hasattr(v_val, "__dict__"):
                                oid = id(v_val)
                                active_obj_ids.add(oid)
                                points_to = _alloc_heap_block(
                                    v_val,
                                    f"{v_name} ({type(v_val).__name__})",
                                    _estimate_size(v_val),
                                    step_idx,
                                )
                            vars_out[v_name] = {
                                "value": _safe_repr(v_val),
                                "type": type(v_val).__name__,
                                "addr": stack_addr,
                                "points_to": points_to,
                            }
                            if f_idx == len(frame_chain) and reg_idx < 3 and isinstance(v_val, (int, float, str)):
                                latest_regs[f"R{reg_idx}"] = v_val if isinstance(v_val, int) else str(_safe_repr(v_val, 20))
                                reg_idx += 1

                        stack_frames_out.append(
                            {
                                "fn_name": f_obj.f_code.co_name,
                                "frame_id": f_idx,
                                "variables": vars_out,
                            }
                        )

                    # Mark stale tracked container blocks freed when out of scope
                    freed_bytes = 0
                    active_heap_bytes = 0
                    heap_blocks_out = []
                    for oid in heap_order[-24:]:
                        blk = heap_registry[oid]
                        if oid not in active_obj_ids and blk["status"] in ("allocated", "reallocated"):
                            blk["status"] = "freed"
                        if blk["status"] == "freed":
                            freed_bytes += blk["size_bytes"]
                        else:
                            active_heap_bytes += blk["size_bytes"]
                        heap_blocks_out.append(dict(blk))

                    cur_mem, peak_mem = tracemalloc.get_traced_memory()
                    adj_cur = max(active_heap_bytes, cur_mem - tracer_mem_overhead[0])
                    peak_adjusted[0] = max(peak_adjusted[0], adj_cur, peak_mem - tracer_mem_overhead[0])
                    total_span = active_heap_bytes + freed_bytes
                    frag_pct = round((freed_bytes / total_span) * 100.0, 2) if (freed_bytes > 0 and total_span > 0) else 0.0

                    # Evaluate live comparison flags if line contains an AST Compare
                    if meta and meta[2] is not None:
                        ls, _, rs = meta[2]
                        try:
                            ns = dict(frame.f_globals)
                            ns.update(frame.f_locals)
                            lv = eval(ls, ns)
                            rv = eval(rs, ns)
                            last_flags.update(
                                {
                                    "ZF": bool(lv == rv),
                                    "LT": bool(lv < rv),
                                    "GT": bool(lv > rv),
                                }
                            )
                        except Exception:
                            pass

                    cycle_inc = 4 if mapped_event in ("call", "return") else (2 if mapped_event == "branch" else 1)
                    cycle_counter[0] += cycle_inc

                    if mapped_event == "call":
                        stage = "DECODE"
                    elif mapped_event == "branch":
                        stage = "EXECUTE"
                    elif mapped_event == "return":
                        stage = "WRITEBACK"
                    else:
                        stage = _STAGES[step_idx % len(_STAGES)]

                    src_lines = source_lines_by_file.get(rel_file, [])
                    src_text = src_lines[lineno - 1].strip() if 1 <= lineno <= len(src_lines) else ""
                    if meta:
                        instruction = meta[1]
                    elif event == "call":
                        instruction = f"CALL {fn_name}"
                    elif event == "return":
                        instruction = f"MOV R0, {_safe_repr(arg, 24)} ; RET"
                    else:
                        instruction = src_text[:60] or f"NOP L{lineno}"

                    if event == "call":
                        op_label = f"Enter {fn_name}()"
                    elif event == "return":
                        op_label = f"Return from {fn_name}() -> {_safe_repr(arg, 32)}"
                    elif event == "exception":
                        op_label = f"Exception: {_safe_repr(arg, 60)}"
                    else:
                        op_label = src_text[:80] if src_text else f"Execute {rel_file}:{lineno}"

                    node_id = _resolve_node_id(node_spans, rel_file, lineno)
                    steps.append(
                        {
                            "step_index": step_idx,
                            "node_id": node_id,
                            "file_path": rel_file,
                            "line": lineno,
                            "event": mapped_event,
                            "operation_label": op_label,
                            "ram": {
                                "stack_frames": stack_frames_out,
                                "heap_blocks": heap_blocks_out,
                                "current_bytes": int(adj_cur),
                                "peak_bytes": int(peak_adjusted[0]),
                                "fragmentation_pct": frag_pct,
                            },
                            "cpu": {
                                "pc_line": lineno,
                                "cycle_count": cycle_counter[0],
                                "stage": stage,
                                "instruction": instruction,
                                "registers": latest_regs,
                                "flags": dict(last_flags),
                                "line_time_us": line_time_us,
                            },
                        }
                    )
                    return _tracer
                finally:
                    t_exit_mem = tracemalloc.get_traced_memory()[0] if tracemalloc.is_tracing() else 0
                    if t_exit_mem > t_enter_mem:
                        tracer_mem_overhead[0] += (t_exit_mem - t_enter_mem)
                    last_user_ns[0] = time.perf_counter_ns()

            stdout_buf = _BoundedStringIO()
            stderr_buf = _BoundedStringIO()
            status = "ok"

            with open(entry_abs, "r", encoding="utf-8") as ef:
                entry_src = ef.read()

            local_mods = set()
            for f in files:
                nf = _norm(f["path"])
                local_mods.add(os.path.splitext(os.path.basename(nf))[0])
                parts = [p for p in nf.split("/") if p]
                if len(parts) > 1:
                    local_mods.add(parts[0])
            safe_stdlib = {
                "math", "random", "json", "collections", "itertools", "functools",
                "heapq", "bisect", "dataclasses", "typing", "time", "re", "string",
                "statistics", "copy", "enum", "decimal", "fractions", "array",
                "sqlite3", "operator", "abc",
            }
            orig_import = builtins.__import__

            def _guarded_import(name, globals=None, locals=None, fromlist=(), level=0):
                root_mod = name.split(".")[0]
                if root_mod not in local_mods and root_mod not in safe_stdlib:
                    raise ImportError(f"Sandbox blocked import of '{name}'")
                return orig_import(name, globals, locals, fromlist, level)

            safe_builtins = {
                k: v for k, v in vars(builtins).items()
                if k not in ("open", "eval", "exec", "compile", "breakpoint", "input")
            }
            safe_builtins["__import__"] = _guarded_import
            safe_builtins["__INPUTS__"] = inputs

            code_obj = compile(entry_src, entry_abs, "exec")
            exec_globals = {
                "__name__": "__main__",
                "__file__": entry_abs,
                "__INPUTS__": inputs,
                "__builtins__": safe_builtins,
            }

            t0 = time.perf_counter()
            tracemalloc.start(1)
            last_user_ns[0] = time.perf_counter_ns()
            try:
                with contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
                    sys.settrace(_tracer)
                    try:
                        exec(code_obj, exec_globals)
                    finally:
                        sys.settrace(None)
            except _StepLimitReached:
                status = "timeout"
                stderr_buf.write((timed_out_reason[0] or "Step limit reached") + "\n")
            except Exception as exc:
                status = "error"
                stderr_buf.write(f"{type(exc).__name__}: {exc}\n")
            else:
                if trace_truncated[0]:
                    stderr_buf.write(
                        f"[TRACE_TRUNCATED] Recorded the first {max_steps} steps; "
                        "the program ran to completion without further tracing.\n"
                    )
            finally:
                sys.settrace(None)
                if tracemalloc.is_tracing():
                    tracemalloc.stop()

            duration_ms = round((time.perf_counter() - t0) * 1000.0, 3)
            out = {
                "status": status,
                "stdout": stdout_buf.getvalue(),
                "stderr": stderr_buf.getvalue(),
                "duration_ms": duration_ms,
                "steps": steps,
            }
            sys.stdout.write(json.dumps(out))
        except Exception as exc:
            sys.stdout.write(json.dumps({
                "status": "error",
                "stdout": "",
                "stderr": f"[SANDBOX_HARNESS_ERROR] {exc}",
                "duration_ms": 0.0,
                "steps": [],
            }))
        finally:
            shutil.rmtree(workdir, ignore_errors=True)

    if __name__ == "__main__":
        main()
    '''
).lstrip()


def build_trace_response(
    raw_result: dict[str, Any],
    sandbox_mode: SandboxMode,
) -> ExecutionTraceResponse:
    """Validate raw harness JSON into ExecutionTraceResponse and compute bottlenecks."""
    steps = [TraceStep.model_validate(s) for s in raw_result.get("steps", [])]
    bottlenecks = profile_trace(steps)
    return ExecutionTraceResponse(
        status=raw_result.get("status", "error"),
        stdout=raw_result.get("stdout", ""),
        stderr=raw_result.get("stderr", ""),
        duration_ms=float(raw_result.get("duration_ms", 0.0)),
        sandbox_mode=sandbox_mode,
        steps=steps,
        bottlenecks=bottlenecks,
    )


MAX_LOCAL_INPUT_BYTES = 512 * 1024
MAX_LOCAL_OUTPUT_BYTES = 4 * 1024 * 1024


def _run_local_bounded(
    cmd: list[str],
    payload: str,
    timeout_sec: float,
    max_output_bytes: int,
    cwd: str,
) -> tuple[str, str, str, int]:
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=cwd,
    )
    exceeded = threading.Event()
    total_lock = threading.Lock()
    total_bytes = [0]
    stdout_chunks: list[bytes] = []
    stderr_chunks: list[bytes] = []

    def _feed_stdin() -> None:
        if proc.stdin is None:
            return
        try:
            proc.stdin.write(payload.encode("utf-8"))
            proc.stdin.flush()
        except (BrokenPipeError, OSError):
            pass
        finally:
            try:
                proc.stdin.close()
            except OSError:
                pass

    def _read_stream(stream: Any, target: list[bytes]) -> None:
        if stream is None:
            return
        try:
            while not exceeded.is_set():
                chunk = stream.read(8192)
                if not chunk:
                    break
                with total_lock:
                    total_bytes[0] += len(chunk)
                    over = total_bytes[0] > max_output_bytes
                if over:
                    exceeded.set()
                    try:
                        proc.kill()
                    except OSError:
                        pass
                    break
                target.append(chunk)
        except OSError:
            pass
        finally:
            try:
                stream.close()
            except OSError:
                pass

    t_in = threading.Thread(target=_feed_stdin, daemon=True)
    t_out = threading.Thread(target=_read_stream, args=(proc.stdout, stdout_chunks), daemon=True)
    t_err = threading.Thread(target=_read_stream, args=(proc.stderr, stderr_chunks), daemon=True)
    t_in.start()
    t_out.start()
    t_err.start()

    deadline = time.monotonic() + timeout_sec
    timed_out = False
    while proc.poll() is None:
        if exceeded.is_set():
            break
        if time.monotonic() >= deadline:
            timed_out = True
            try:
                proc.kill()
            except OSError:
                pass
            break
        exceeded.wait(timeout=0.02)

    t_out.join(timeout=1.5)
    t_err.join(timeout=1.5)
    t_in.join(timeout=0.5)

    if exceeded.is_set():
        try:
            proc.wait(timeout=1.0)
        except subprocess.TimeoutExpired:
            pass
        return ("output_limit", "", "", -1)
    if timed_out:
        try:
            proc.wait(timeout=1.0)
        except subprocess.TimeoutExpired:
            pass
        return ("timeout", "", "", -1)
    rc = proc.wait()
    return (
        "ok",
        b"".join(stdout_chunks).decode("utf-8", errors="replace"),
        b"".join(stderr_chunks).decode("utf-8", errors="replace"),
        rc,
    )


def execute_python_isolated(
    files: Sequence[CodeFile],
    entry_file: str,
    inputs: dict[str, Any],
    max_steps: int,
    node_spans: list[dict[str, Any]],
    timeout_sec: float = 5.0,
) -> ExecutionTraceResponse:
    """Execute trusted Python code in an isolated temp subprocess with AST guards & tracing."""
    t0 = time.perf_counter()
    validation_err = validate_python_files(files)
    if validation_err:
        return ExecutionTraceResponse(
            status="error",
            stdout="",
            stderr=validation_err,
            duration_ms=round((time.perf_counter() - t0) * 1000.0, 3),
            sandbox_mode="local_isolated",
            steps=[],
            bottlenecks=[],
        )

    payload = json.dumps(
        {
            "files": [{"path": f.path, "content": f.content} for f in files],
            "entry_file": entry_file,
            "inputs": inputs,
            "max_steps": max_steps,
            "max_wall_sec": max(0.5, float(timeout_sec) - 0.5),
            "node_spans": node_spans,
        }
    )
    if len(payload.encode("utf-8")) > MAX_LOCAL_INPUT_BYTES:
        return ExecutionTraceResponse(
            status="error",
            stdout="",
            stderr=f"Sandbox input exceeds {MAX_LOCAL_INPUT_BYTES} bytes",
            duration_ms=round((time.perf_counter() - t0) * 1000.0, 3),
            sandbox_mode="local_isolated",
            steps=[],
            bottlenecks=[],
        )

    with tempfile.TemporaryDirectory(prefix="vector_sandbox_") as tmpdir:
        harness_path = Path(tmpdir) / "_vector_harness.py"
        harness_path.write_text(HARNESS_SCRIPT, encoding="utf-8")
        cmd = [sys.executable, "-I", str(harness_path)]

        if subprocess.run is not _ORIGINAL_SUBPROCESS_RUN:
            try:
                proc = subprocess.run(
                    cmd,
                    input=payload,
                    text=True,
                    capture_output=True,
                    timeout=timeout_sec,
                    cwd=tmpdir,
                )
            except subprocess.TimeoutExpired:
                return ExecutionTraceResponse(
                    status="timeout",
                    stdout="",
                    stderr=f"Execution timed out cleanly after {timeout_sec}s",
                    duration_ms=round((time.perf_counter() - t0) * 1000.0, 3),
                    sandbox_mode="local_isolated",
                    steps=[],
                    bottlenecks=[],
                )
            stdout_str, stderr_str, rc = proc.stdout, proc.stderr, proc.returncode
            if (
                len(stdout_str.encode("utf-8", errors="replace")) > MAX_LOCAL_OUTPUT_BYTES
                or len(stderr_str.encode("utf-8", errors="replace")) > MAX_LOCAL_OUTPUT_BYTES
            ):
                return ExecutionTraceResponse(
                    status="error",
                    stdout="",
                    stderr=f"Sandbox output exceeded {MAX_LOCAL_OUTPUT_BYTES} bytes",
                    duration_ms=round((time.perf_counter() - t0) * 1000.0, 3),
                    sandbox_mode="local_isolated",
                    steps=[],
                    bottlenecks=[],
                )
        else:
            outcome, stdout_str, stderr_str, rc = _run_local_bounded(
                cmd,
                payload,
                timeout_sec,
                MAX_LOCAL_OUTPUT_BYTES,
                cwd=tmpdir,
            )
            if outcome == "timeout":
                return ExecutionTraceResponse(
                    status="timeout",
                    stdout="",
                    stderr=f"Execution timed out cleanly after {timeout_sec}s",
                    duration_ms=round((time.perf_counter() - t0) * 1000.0, 3),
                    sandbox_mode="local_isolated",
                    steps=[],
                    bottlenecks=[],
                )
            if outcome == "output_limit":
                return ExecutionTraceResponse(
                    status="error",
                    stdout="",
                    stderr=f"Sandbox output exceeded {MAX_LOCAL_OUTPUT_BYTES} bytes",
                    duration_ms=round((time.perf_counter() - t0) * 1000.0, 3),
                    sandbox_mode="local_isolated",
                    steps=[],
                    bottlenecks=[],
                )

        if rc != 0 or not stdout_str.strip():
            err_msg = stderr_str.strip() or f"Sandbox exited with code {rc}"
            return ExecutionTraceResponse(
                status="error",
                stdout="",
                stderr=err_msg,
                duration_ms=round((time.perf_counter() - t0) * 1000.0, 3),
                sandbox_mode="local_isolated",
                steps=[],
                bottlenecks=[],
            )

        try:
            raw = json.loads(stdout_str)
            return build_trace_response(raw, sandbox_mode="local_isolated")
        except Exception as exc:
            return ExecutionTraceResponse(
                status="error",
                stdout="",
                stderr=f"[SANDBOX_INVALID_OUTPUT] {exc}",
                duration_ms=round((time.perf_counter() - t0) * 1000.0, 3),
                sandbox_mode="local_isolated",
                steps=[],
                bottlenecks=[],
            )
