"""Deterministic Tree-sitter C interpreter with 4096-byte virtual heap & CPU VM."""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any, Optional, Sequence, Union

import tree_sitter
import tree_sitter_c

from contracts.schemas import (
    CodeFile,
    CpuFlags,
    CpuState,
    ExecutionTraceResponse,
    GraphNode,
    HeapBlock,
    HeapStatus,
    PipelineStage,
    RamState,
    StackFrame,
    StackVariable,
    TraceEvent,
    TraceStep,
    resolve_node_for_line,
)
from app.sandbox.bottleneck_profiler import profile_trace

_C_LANGUAGE = tree_sitter.Language(tree_sitter_c.language())
HEAP_BASE_ADDR = 0x1000
HEAP_CAPACITY_BYTES = 4096
HEAP_END_ADDR = HEAP_BASE_ADDR + HEAP_CAPACITY_BYTES

DEFAULT_C_HEAP_OPS: list[dict[str, Any]] = [
    {"op": "malloc", "id": "p1", "bytes": 64},
    {"op": "malloc", "id": "p2", "bytes": 128},
    {"op": "malloc", "id": "p3", "bytes": 64},
    {"op": "free", "id": "p2"},
    {"op": "realloc", "id": "p1", "bytes": 256},
    {"op": "calloc", "id": "p4", "count": 4, "elem_bytes": 8},
    {"op": "free", "id": "p3"},
]

_STAGES: tuple[PipelineStage, ...] = ("FETCH", "DECODE", "EXECUTE", "MEMORY", "WRITEBACK")


class _ReturnSignal(Exception):
    def __init__(self, value: Any = 0) -> None:
        self.value = value


class _BreakSignal(Exception):
    pass


class _ContinueSignal(Exception):
    pass


class _StepLimitSignal(Exception):
    pass


class _CSimError(Exception):
    pass


@dataclass
class _HeapSegment:
    start: int
    size: int
    label: str
    status: HeapStatus
    alloc_step: int
    active: bool


class VirtualHeap:
    """Contiguous 4096-byte virtual heap starting at 0x1000 (first-fit, 8-byte aligned)."""

    def __init__(self) -> None:
        self.segments: list[_HeapSegment] = []
        self.high_water: int = HEAP_BASE_ADDR
        self.peak_bytes: int = 0
        self.mem_store: dict[int, list[int]] = {}

    @staticmethod
    def align8(size: int) -> int:
        return max(8, ((max(1, int(size)) + 7) // 8) * 8)

    def current_bytes(self) -> int:
        return sum(seg.size for seg in self.segments if seg.active)

    def fragmentation_pct(self) -> float:
        active = [s for s in self.segments if s.active]
        if not active:
            return 0.0
        highest_end = max(s.start + s.size for s in active)
        span = highest_end - HEAP_BASE_ADDR
        if span <= 0:
            return 0.0
        used = sum(s.size for s in active)
        holes = max(0, span - used)
        return round((holes / span) * 100.0, 2)

    def to_heap_blocks(self) -> list[HeapBlock]:
        return [
            HeapBlock(
                addr=f"0x{s.start:04x}",
                size_bytes=s.size,
                label=s.label,
                status=s.status,
                alloc_step=s.alloc_step,
            )
            for s in sorted(self.segments, key=lambda seg: seg.start)
        ]

    def _update_peak(self) -> None:
        cur = self.current_bytes()
        if cur > self.peak_bytes:
            self.peak_bytes = cur

    def malloc(self, label: str, size_bytes: int, step_idx: int) -> int:
        aligned = self.align8(size_bytes)
        self.segments.sort(key=lambda s: s.start)

        # First-fit scan across contiguous runs of inactive segments.
        i = 0
        while i < len(self.segments):
            if not self.segments[i].active:
                run_start_idx = i
                run_start_addr = self.segments[i].start
                run_total = 0
                j = i
                while j < len(self.segments) and not self.segments[j].active:
                    run_total += self.segments[j].size
                    j += 1
                if run_total >= aligned:
                    tail_size = run_total - aligned
                    new_seg = _HeapSegment(
                        start=run_start_addr,
                        size=aligned,
                        label=label,
                        status="allocated",
                        alloc_step=step_idx,
                        active=True,
                    )
                    replacement = [new_seg]
                    if tail_size > 0:
                        replacement.append(
                            _HeapSegment(
                                start=run_start_addr + aligned,
                                size=tail_size,
                                label="free gap",
                                status="freed",
                                alloc_step=self.segments[run_start_idx].alloc_step,
                                active=False,
                            )
                        )
                    self.segments[run_start_idx:j] = replacement
                    self.mem_store[run_start_addr] = [0] * aligned
                    self._update_peak()
                    return run_start_addr
                i = j
            else:
                i += 1

        if self.high_water + aligned > HEAP_END_ADDR:
            raise _CSimError(
                f"Virtual heap OOM: requested {aligned} B at 0x{self.high_water:04x} exceeds 4096 B limit"
            )

        addr = self.high_water
        self.high_water += aligned
        self.segments.append(
            _HeapSegment(
                start=addr,
                size=aligned,
                label=label,
                status="allocated",
                alloc_step=step_idx,
                active=True,
            )
        )
        self.mem_store[addr] = [0] * aligned
        self._update_peak()
        return addr

    def calloc(self, label: str, count: int, elem_bytes: int, step_idx: int) -> int:
        total = max(1, int(count)) * max(1, int(elem_bytes))
        return self.malloc(f"{label} (calloc)", total, step_idx)

    def free(self, addr: int) -> Optional[_HeapSegment]:
        if addr == 0:
            return None
        for seg in self.segments:
            if seg.active and seg.start == addr:
                seg.active = False
                seg.status = "freed"
                return seg
        raise _CSimError(f"Invalid free(): address 0x{addr:04x} is not an active allocation")

    def realloc(self, addr: int, new_size: int, label: str, step_idx: int) -> tuple[int, bool]:
        """Return (new_addr, moved). Grows in-place if adjacent space fits, else allocates new + marks old reallocated."""
        if addr == 0:
            return self.malloc(label, new_size, step_idx), True
        if new_size <= 0:
            self.free(addr)
            return 0, False

        self.segments.sort(key=lambda s: s.start)
        idx = next((i for i, s in enumerate(self.segments) if s.active and s.start == addr), None)
        if idx is None:
            raise _CSimError(f"Invalid realloc(): 0x{addr:04x} is not an active allocation")

        seg = self.segments[idx]
        aligned = self.align8(new_size)

        # Case 1: shrink or same size in place
        if aligned <= seg.size:
            remainder = seg.size - aligned
            seg.size = aligned
            seg.status = "reallocated"
            if remainder > 0:
                self.segments.insert(
                    idx + 1,
                    _HeapSegment(
                        start=seg.start + aligned,
                        size=remainder,
                        label="free gap",
                        status="freed",
                        alloc_step=step_idx,
                        active=False,
                    ),
                )
            self._update_peak()
            return seg.start, False

        # Case 2: check adjacent inactive blocks right after seg (or tail if seg is last)
        adj_free = 0
        j = idx + 1
        while j < len(self.segments) and not self.segments[j].active:
            adj_free += self.segments[j].size
            j += 1

        is_tail = j == len(self.segments)
        if seg.size + adj_free >= aligned:
            total_avail = seg.size + adj_free
            seg.size = aligned
            seg.status = "reallocated"
            tail_left = total_avail - aligned
            replacement = [seg]
            if tail_left > 0:
                replacement.append(
                    _HeapSegment(
                        start=seg.start + aligned,
                        size=tail_left,
                        label="free gap",
                        status="freed",
                        alloc_step=step_idx,
                        active=False,
                    )
                )
            self.segments[idx:j] = replacement
            old_data = self.mem_store.get(addr, [])
            self.mem_store[addr] = (old_data + [0] * aligned)[:aligned]
            self._update_peak()
            return seg.start, False

        if is_tail and (seg.start + aligned <= HEAP_END_ADDR):
            seg.size = aligned
            seg.status = "reallocated"
            self.segments[idx + 1 : j] = []
            self.high_water = seg.start + aligned
            old_data = self.mem_store.get(addr, [])
            self.mem_store[addr] = (old_data + [0] * aligned)[:aligned]
            self._update_peak()
            return seg.start, False

        # Case 3: allocate new block, copy bytes, retire old block as status='reallocated'
        old_label = seg.label
        old_data = self.mem_store.get(addr, [])
        seg.active = False
        seg.status = "reallocated"
        seg.label = f"{old_label} (old)"

        new_addr = self.malloc(label or old_label, aligned, step_idx)
        self.mem_store[new_addr] = (old_data + [0] * aligned)[:aligned]
        self._update_peak()
        return new_addr, True

    def mark_leaks(self) -> list[_HeapSegment]:
        leaked: list[_HeapSegment] = []
        for seg in self.segments:
            if seg.active:
                seg.status = "leaked"
                leaked.append(seg)
        return leaked


@dataclass
class _VarSlot:
    name: str
    c_type: str
    value: Any
    is_pointer: bool = False
    is_array: bool = False
    stack_addr: str = "0x7ff100"
    freed_addr: Optional[int] = None


@dataclass
class _CFrame:
    fn_name: str
    frame_id: int
    slots: dict[str, _VarSlot] = field(default_factory=dict)


def _node_text(code_bytes: bytes, node: tree_sitter.Node) -> str:
    return code_bytes[node.start_byte : node.end_byte].decode("utf-8", errors="replace")


def _parse_heap_op_item(item: Any, idx: int) -> dict[str, Any]:
    if isinstance(item, dict):
        return dict(item)
    if isinstance(item, str):
        parts = [p.strip() for p in item.split(":")]
        op = parts[0].lower()
        if op == "malloc":
            ptr_id = parts[1] if len(parts) > 2 else f"p{idx + 1}"
            nbytes = int(parts[2]) if len(parts) > 2 else int(parts[1])
            return {"op": "malloc", "id": ptr_id, "bytes": nbytes}
        if op == "calloc":
            if len(parts) >= 4:
                return {"op": "calloc", "id": parts[1], "count": int(parts[2]), "elem_bytes": int(parts[3])}
            return {"op": "calloc", "id": parts[1] if len(parts) > 1 else f"p{idx + 1}", "count": 4, "elem_bytes": 8}
        if op == "realloc":
            return {"op": "realloc", "id": parts[1], "bytes": int(parts[2])}
        if op == "free":
            return {"op": "free", "id": parts[1]}
    raise _CSimError(f"Unsupported heap_op entry: {item!r}")


class CMemoryVM:
    """Tree-sitter C AST executor paired with VirtualHeap and CPU pipeline state."""

    def __init__(
        self,
        files: Sequence[CodeFile],
        entry_file: str,
        inputs: dict[str, Any],
        max_steps: int,
        nodes: Sequence[GraphNode],
    ) -> None:
        self.files = list(files)
        self.entry_file = entry_file or (files[0].path if files else "main.c")
        self.inputs = inputs or {}
        self.max_steps = max_steps
        self.nodes = list(nodes)
        self.heap = VirtualHeap()
        self.frames: list[_CFrame] = []
        self.functions: dict[str, tuple[str, bytes, tree_sitter.Node]] = {}
        self.globals_slots: dict[str, _VarSlot] = {}
        self.steps: list[TraceStep] = []
        self.stdout_parts: list[str] = []
        self.cycle_count = 0
        self.flags = CpuFlags()
        self.last_t_ns = time.perf_counter_ns()

    def _next_stack_addr(self, frame_id: int, slot_idx: int) -> str:
        return f"0x7ff{frame_id:x}{slot_idx * 8:02x}"

    def _lookup_slot(self, name: str) -> Optional[_VarSlot]:
        if self.frames and name in self.frames[-1].slots:
            return self.frames[-1].slots[name]
        return self.globals_slots.get(name)

    def _snapshot_ram(self) -> RamState:
        stack_frames: list[StackFrame] = []
        for frame in self.frames:
            vars_dict: dict[str, StackVariable] = {}
            for vname, slot in frame.slots.items():
                if slot.is_pointer:
                    addr_val = int(slot.value) if isinstance(slot.value, int) else 0
                    display_val = f"0x{addr_val:04x}" if addr_val >= HEAP_BASE_ADDR else "NULL (freed)"
                    points_to = f"0x{addr_val:04x}" if addr_val >= HEAP_BASE_ADDR else None
                    vars_dict[vname] = StackVariable(
                        value=display_val,
                        type=slot.c_type,
                        addr=slot.stack_addr,
                        points_to=points_to,
                    )
                else:
                    vars_dict[vname] = StackVariable(
                        value=slot.value,
                        type=slot.c_type,
                        addr=slot.stack_addr,
                    )
            stack_frames.append(
                StackFrame(fn_name=frame.fn_name, frame_id=frame.frame_id, variables=vars_dict)
            )
        return RamState(
            stack_frames=stack_frames,
            heap_blocks=self.heap.to_heap_blocks(),
            current_bytes=self.heap.current_bytes(),
            peak_bytes=self.heap.peak_bytes,
            fragmentation_pct=self.heap.fragmentation_pct(),
        )

    def _emit_step(
        self,
        file_path: str,
        line: int,
        event: TraceEvent,
        operation_label: str,
        instruction: str,
        stage: Optional[PipelineStage] = None,
        cycles: int = 2,
        registers_extra: Optional[dict[str, Union[int, str]]] = None,
    ) -> None:
        if len(self.steps) >= self.max_steps:
            raise _StepLimitSignal(f"Execution stopped cleanly after reaching max_steps={self.max_steps}")

        now_ns = time.perf_counter_ns()
        line_time_us = max(1.0, round((now_ns - self.last_t_ns) / 1000.0, 2))
        self.cycle_count += cycles
        step_idx = len(self.steps)
        chosen_stage = stage or _STAGES[step_idx % len(_STAGES)]

        regs: dict[str, Union[int, str]] = {
            "PC": line,
            "SP": f"0x7ff{max(1, len(self.frames)):x}00",
        }
        if registers_extra:
            regs.update(registers_extra)
        elif self.frames:
            r_idx = 0
            for slot in self.frames[-1].slots.values():
                if r_idx >= 2:
                    break
                if slot.is_pointer and isinstance(slot.value, int):
                    regs[f"R{r_idx}"] = f"0x{slot.value:04x}" if slot.value else "0x0"
                    r_idx += 1
                elif isinstance(slot.value, int):
                    regs[f"R{r_idx}"] = slot.value
                    r_idx += 1

        node_id = resolve_node_for_line(self.nodes, file_path, line)
        self.steps.append(
            TraceStep(
                step_index=step_idx,
                node_id=node_id,
                file_path=file_path,
                line=line,
                event=event,
                operation_label=operation_label,
                ram=self._snapshot_ram(),
                cpu=CpuState(
                    pc_line=line,
                    cycle_count=self.cycle_count,
                    stage=chosen_stage,
                    instruction=instruction,
                    registers=regs,
                    flags=self.flags.model_copy(),
                    line_time_us=line_time_us,
                ),
            )
        )
        self.last_t_ns = time.perf_counter_ns()

    def _run_interactive_heap_ops(self, ops: list[Any], file_path: str, code_bytes: bytes, root: tree_sitter.Node) -> None:
        """Simulate custom heap_ops from InputTweakerPanel mapped onto C AST call nodes."""
        call_lines: dict[str, int] = {}
        fallback_line = 4
        stack_walk = [root]
        while stack_walk:
            cur = stack_walk.pop()
            if cur.type == "call_expression":
                fn_node = cur.child_by_field_name("function")
                if fn_node is not None:
                    fn_name = _node_text(code_bytes, fn_node)
                    call_lines.setdefault(fn_name, cur.start_point[0] + 1)
            elif cur.type == "function_definition":
                fallback_line = cur.start_point[0] + 1
            stack_walk.extend(reversed(cur.children))

        frame = _CFrame(fn_name="main", frame_id=1)
        self.frames.append(frame)

        for idx, raw_op in enumerate(ops):
            op_obj = _parse_heap_op_item(raw_op, idx)
            op = str(op_obj["op"]).lower()
            ptr_id = str(op_obj.get("id", f"p{idx + 1}"))
            line = call_lines.get(op, fallback_line)

            if op == "malloc":
                nbytes = int(op_obj.get("bytes", 64))
                addr = self.heap.malloc(ptr_id, nbytes, len(self.steps))
                slot = frame.slots.get(ptr_id)
                if slot is None:
                    slot = _VarSlot(
                        name=ptr_id,
                        c_type="int *",
                        value=addr,
                        is_pointer=True,
                        stack_addr=self._next_stack_addr(1, len(frame.slots)),
                    )
                    frame.slots[ptr_id] = slot
                else:
                    slot.value = addr
                    slot.freed_addr = None
                self._emit_step(
                    file_path,
                    line,
                    "alloc",
                    f"{ptr_id} = malloc({nbytes}) -> 0x{addr:04x}",
                    f"CALL malloc {nbytes} ; MOV {ptr_id}, 0x{addr:04x}",
                    stage="MEMORY",
                    cycles=6,
                    registers_extra={"R0": f"0x{addr:04x}", "ACC": nbytes},
                )
            elif op == "calloc":
                count = int(op_obj.get("count", 4))
                elem_bytes = int(op_obj.get("elem_bytes", 8))
                addr = self.heap.calloc(ptr_id, count, elem_bytes, len(self.steps))
                slot = frame.slots.get(ptr_id)
                if slot is None:
                    slot = _VarSlot(
                        name=ptr_id,
                        c_type="int *",
                        value=addr,
                        is_pointer=True,
                        stack_addr=self._next_stack_addr(1, len(frame.slots)),
                    )
                    frame.slots[ptr_id] = slot
                else:
                    slot.value = addr
                    slot.freed_addr = None
                self._emit_step(
                    file_path,
                    line,
                    "alloc",
                    f"{ptr_id} = calloc({count}, {elem_bytes}) -> 0x{addr:04x}",
                    f"CALL calloc {count}, {elem_bytes} ; ZERO 0x{addr:04x}",
                    stage="MEMORY",
                    cycles=7,
                    registers_extra={"R0": f"0x{addr:04x}", "ACC": count * elem_bytes},
                )
            elif op == "realloc":
                nbytes = int(op_obj.get("bytes", 128))
                slot = frame.slots.get(ptr_id)
                if slot is not None and slot.freed_addr is not None:
                    raise _CSimError(
                        f"Invalid realloc(): '{ptr_id}' was already freed (0x{slot.freed_addr:04x})"
                    )
                old_addr = int(slot.value) if (slot and isinstance(slot.value, int)) else 0
                new_addr, moved = self.heap.realloc(old_addr, nbytes, ptr_id, len(self.steps))
                if slot is None:
                    slot = _VarSlot(
                        name=ptr_id,
                        c_type="int *",
                        value=new_addr,
                        is_pointer=True,
                        stack_addr=self._next_stack_addr(1, len(frame.slots)),
                    )
                    frame.slots[ptr_id] = slot
                else:
                    slot.value = new_addr
                    slot.freed_addr = None
                note = f"moved -> 0x{new_addr:04x}" if moved else f"grew in-place at 0x{new_addr:04x}"
                self._emit_step(
                    file_path,
                    line,
                    "realloc",
                    f"{ptr_id} = realloc(0x{old_addr:04x}, {nbytes}) -> {note}",
                    f"CALL realloc 0x{old_addr:04x}, {nbytes}",
                    stage="MEMORY",
                    cycles=10,
                    registers_extra={"R0": f"0x{new_addr:04x}", "ACC": nbytes},
                )
            elif op == "free":
                slot = frame.slots.get(ptr_id)
                if slot is None:
                    raise _CSimError(f"Invalid free(): pointer '{ptr_id}' was never allocated")
                if slot.freed_addr is not None:
                    raise _CSimError(
                        f"Double free detected on '{ptr_id}' (already freed 0x{slot.freed_addr:04x})"
                    )
                old_addr = int(slot.value) if isinstance(slot.value, int) else 0
                self.heap.free(old_addr)
                slot.freed_addr = old_addr if old_addr >= HEAP_BASE_ADDR else None
                slot.value = 0
                frag = self.heap.fragmentation_pct()
                self._emit_step(
                    file_path,
                    line,
                    "free",
                    f"free({ptr_id}) at 0x{old_addr:04x} (fragmentation {frag}%)",
                    f"CALL free 0x{old_addr:04x}",
                    stage="EXECUTE",
                    cycles=4,
                    registers_extra={"R0": 0},
                )

        leaked = self.heap.mark_leaks()
        exit_line = max(call_lines.values(), default=fallback_line) + 1
        leak_msg = (
            f"Exit main(): {len(leaked)} leaked block(s)"
            if leaked
            else "Exit main(): 0 leaks, heap clean"
        )
        self.stdout_parts.append(f"Heap VM completed ({len(ops)} ops, {len(leaked)} leaked)\n")
        self._emit_step(
            file_path,
            exit_line,
            "return",
            leak_msg,
            "MOV R0, 0 ; RET",
            stage="WRITEBACK",
            cycles=3,
            registers_extra={"R0": 0},
        )

    def _parse_files(self) -> tuple[str, bytes, tree_sitter.Node]:
        parser = tree_sitter.Parser(_C_LANGUAGE)
        entry_data: Optional[tuple[str, bytes, tree_sitter.Node]] = None

        for f in self.files:
            raw = f.content.encode("utf-8")
            tree = parser.parse(raw)
            if f.path == self.entry_file or entry_data is None:
                entry_data = (f.path, raw, tree.root_node)

            for child in tree.root_node.children:
                if child.type == "function_definition":
                    decl = child.child_by_field_name("declarator")
                    fn_name = self._extract_declarator_name(raw, decl)
                    if fn_name:
                        self.functions[fn_name] = (f.path, raw, child)
                elif child.type == "declaration":
                    self._exec_declaration(f.path, raw, child, is_global=True)

        assert entry_data is not None
        return entry_data

    def _extract_declarator_name(self, raw: bytes, node: Optional[tree_sitter.Node]) -> Optional[str]:
        if node is None:
            return None
        if node.type == "identifier":
            return _node_text(raw, node)
        if node.type == "function_declarator":
            inner = node.child_by_field_name("declarator")
            return self._extract_declarator_name(raw, inner)
        if node.type in ("pointer_declarator", "array_declarator", "parenthesized_declarator"):
            for c in node.children:
                if c.is_named:
                    res = self._extract_declarator_name(raw, c)
                    if res:
                        return res
        return None

    def _has_pointer_declarator(self, node: tree_sitter.Node) -> bool:
        if node.type == "pointer_declarator":
            return True
        return any(self._has_pointer_declarator(c) for c in node.children if c.is_named)

    def _has_array_declarator(self, node: tree_sitter.Node) -> bool:
        if node.type == "array_declarator":
            return True
        return any(self._has_array_declarator(c) for c in node.children if c.is_named)

    def _eval_expr(self, file_path: str, raw: bytes, node: Optional[tree_sitter.Node], target_hint: str = "ptr") -> Any:
        if node is None:
            return 0
        t = node.type
        if t == "number_literal":
            txt = _node_text(raw, node).rstrip("uUlL")
            if txt.startswith(("0x", "0X")):
                return int(txt, 16)
            if "." in txt:
                return float(txt)
            return int(txt)
        if t == "char_literal":
            txt = _node_text(raw, node).strip("'")
            return ord(txt[0]) if txt else 0
        if t == "string_literal":
            txt = _node_text(raw, node)
            if len(txt) >= 2 and txt.startswith('"') and txt.endswith('"'):
                txt = txt[1:-1]
            return bytes(txt, "utf-8").decode("unicode_escape")
        if t == "true":
            return 1
        if t == "false":
            return 0
        if t == "null":
            return 0
        if t == "identifier":
            name = _node_text(raw, node)
            if name == "NULL":
                return 0
            slot = self._lookup_slot(name)
            if slot is None:
                raise _CSimError(f"Undefined identifier '{name}' at {file_path}:{node.start_point[0] + 1}")
            return slot.value
        if t == "parenthesized_expression":
            for c in node.children:
                if c.is_named:
                    return self._eval_expr(file_path, raw, c, target_hint=target_hint)
            return 0
        if t == "cast_expression":
            val_node = node.child_by_field_name("value")
            return self._eval_expr(file_path, raw, val_node, target_hint=target_hint)
        if t == "sizeof_expression":
            txt = _node_text(raw, node).lower()
            if "double" in txt or "*" in txt or "long" in txt:
                return 8
            if "char" in txt:
                return 1
            return 4
        if t == "unary_expression":
            op_node = node.child(0)
            op = _node_text(raw, op_node) if op_node else ""
            arg = node.child_by_field_name("argument") or (node.children[-1] if node.children else None)
            val = self._eval_expr(file_path, raw, arg, target_hint=target_hint)
            if op == "-":
                return -val
            if op == "!":
                return 0 if val else 1
            if op == "+":
                return +val
            return val
        if t == "pointer_expression":
            op_node = node.child(0)
            op = _node_text(raw, op_node) if op_node else ""
            arg = node.child_by_field_name("argument") or (node.children[-1] if node.children else None)
            if op == "*" and arg is not None:
                addr = int(self._eval_expr(file_path, raw, arg, target_hint=target_hint))
                buf = self.heap.mem_store.get(addr)
                return buf[0] if buf else 0
            return self._eval_expr(file_path, raw, arg, target_hint=target_hint)
        if t == "subscript_expression":
            arr_node = node.child_by_field_name("argument")
            idx_node = node.child_by_field_name("index")
            arr_val = self._eval_expr(file_path, raw, arr_node, target_hint=target_hint)
            idx_val = int(self._eval_expr(file_path, raw, idx_node, target_hint=target_hint))
            if isinstance(arr_val, list):
                if 0 <= idx_val < len(arr_val):
                    return arr_val[idx_val]
                raise _CSimError(f"Array index {idx_val} out of bounds")
            if isinstance(arr_val, int) and arr_val >= HEAP_BASE_ADDR:
                buf = self.heap.mem_store.get(arr_val, [])
                return buf[idx_val] if 0 <= idx_val < len(buf) else 0
            return 0
        if t == "binary_expression":
            left_n = node.child_by_field_name("left")
            right_n = node.child_by_field_name("right")
            op_n = node.child_by_field_name("operator")
            op = _node_text(raw, op_n) if op_n else "+"
            lv = self._eval_expr(file_path, raw, left_n, target_hint=target_hint)
            if op == "&&":
                return 1 if (lv and self._eval_expr(file_path, raw, right_n, target_hint=target_hint)) else 0
            if op == "||":
                return 1 if (lv or self._eval_expr(file_path, raw, right_n, target_hint=target_hint)) else 0
            rv = self._eval_expr(file_path, raw, right_n, target_hint=target_hint)

            if op in ("==", "!=", "<", "<=", ">", ">="):
                self.flags = CpuFlags(
                    ZF=bool(lv == rv),
                    LT=bool(lv < rv),
                    GT=bool(lv > rv),
                )
            if op == "+":
                return lv + rv
            if op == "-":
                return lv - rv
            if op == "*":
                return lv * rv
            if op == "/":
                return int(lv // rv) if isinstance(lv, int) and isinstance(rv, int) else lv / rv
            if op == "%":
                return lv % rv
            if op == "==":
                return 1 if lv == rv else 0
            if op == "!=":
                return 1 if lv != rv else 0
            if op == "<":
                return 1 if lv < rv else 0
            if op == "<=":
                return 1 if lv <= rv else 0
            if op == ">":
                return 1 if lv > rv else 0
            if op == ">=":
                return 1 if lv >= rv else 0
            return 0
        if t == "update_expression":
            txt = _node_text(raw, node)
            ident = next((c for c in node.children if c.type == "identifier"), None)
            if ident is not None:
                name = _node_text(raw, ident)
                slot = self._lookup_slot(name)
                if slot is not None and isinstance(slot.value, (int, float)):
                    old = slot.value
                    delta = 1 if "++" in txt else -1
                    slot.value = old + delta
                    return slot.value if txt.startswith(("++", "--")) else old
            return 0
        if t == "assignment_expression":
            left_n = node.child_by_field_name("left")
            right_n = node.child_by_field_name("right")
            op_n = node.child_by_field_name("operator")
            op = _node_text(raw, op_n) if op_n else "="
            if left_n is not None and left_n.type == "identifier":
                name = _node_text(raw, left_n)
                rval = self._eval_expr(file_path, raw, right_n, target_hint=name)
                slot = self._lookup_slot(name)
                if slot is None:
                    raise _CSimError(f"Undefined assignment target '{name}'")
                if op == "=":
                    slot.value = rval
                    slot.freed_addr = None
                elif op == "+=":
                    slot.value += rval
                elif op == "-=":
                    slot.value -= rval
                elif op == "*=":
                    slot.value *= rval
                elif op == "/=":
                    slot.value = int(slot.value // rval) if isinstance(slot.value, int) else slot.value / rval
                return slot.value
            if left_n is not None and left_n.type == "subscript_expression":
                arr_n = left_n.child_by_field_name("argument")
                idx_n = left_n.child_by_field_name("index")
                arr_name = _node_text(raw, arr_n) if arr_n else "arr"
                rval = self._eval_expr(file_path, raw, right_n, target_hint=arr_name)
                idx = int(self._eval_expr(file_path, raw, idx_n, target_hint=arr_name))
                slot = self._lookup_slot(arr_name)
                if slot and isinstance(slot.value, list) and 0 <= idx < len(slot.value):
                    slot.value[idx] = rval
                elif slot and slot.is_pointer and isinstance(slot.value, int) and slot.value >= HEAP_BASE_ADDR:
                    buf = self.heap.mem_store.get(slot.value)
                    if buf and 0 <= idx < len(buf):
                        buf[idx] = rval
                return rval
            return 0
        if t == "call_expression":
            return self._exec_call(file_path, raw, node, target_hint=target_hint)
        if t == "initializer_list":
            return [
                self._eval_expr(file_path, raw, c, target_hint=target_hint)
                for c in node.children
                if c.is_named
            ]
        return 0

    def _exec_call(
        self,
        file_path: str,
        raw: bytes,
        node: tree_sitter.Node,
        target_hint: str = "ptr",
    ) -> Any:
        fn_node = node.child_by_field_name("function")
        fn_name = _node_text(raw, fn_node) if fn_node else "unknown"
        args_node = node.child_by_field_name("arguments")
        arg_nodes = [c for c in (args_node.children if args_node else []) if c.is_named]
        line = node.start_point[0] + 1

        if fn_name == "malloc":
            size_val = int(self._eval_expr(file_path, raw, arg_nodes[0], target_hint=target_hint)) if arg_nodes else 8
            addr = self.heap.malloc(target_hint, size_val, len(self.steps))
            if self.frames and target_hint in self.frames[-1].slots:
                self.frames[-1].slots[target_hint].value = addr
                self.frames[-1].slots[target_hint].freed_addr = None
            self._emit_step(
                file_path,
                line,
                "alloc",
                f"{target_hint} = malloc({size_val}) -> 0x{addr:04x}",
                f"CALL malloc {size_val} ; MOV {target_hint}, 0x{addr:04x}",
                stage="MEMORY",
                cycles=6,
                registers_extra={"R0": f"0x{addr:04x}", "ACC": size_val},
            )
            return addr

        if fn_name == "calloc":
            cnt = int(self._eval_expr(file_path, raw, arg_nodes[0], target_hint=target_hint)) if len(arg_nodes) >= 1 else 1
            esz = int(self._eval_expr(file_path, raw, arg_nodes[1], target_hint=target_hint)) if len(arg_nodes) >= 2 else 4
            addr = self.heap.calloc(target_hint, cnt, esz, len(self.steps))
            if self.frames and target_hint in self.frames[-1].slots:
                self.frames[-1].slots[target_hint].value = addr
                self.frames[-1].slots[target_hint].freed_addr = None
            self._emit_step(
                file_path,
                line,
                "alloc",
                f"{target_hint} = calloc({cnt}, {esz}) -> 0x{addr:04x}",
                f"CALL calloc {cnt}, {esz} ; ZERO 0x{addr:04x}",
                stage="MEMORY",
                cycles=7,
                registers_extra={"R0": f"0x{addr:04x}", "ACC": cnt * esz},
            )
            return addr

        if fn_name == "realloc":
            ptr_name = _node_text(raw, arg_nodes[0]) if arg_nodes else target_hint
            slot = self._lookup_slot(ptr_name)
            if slot is not None and slot.freed_addr is not None:
                raise _CSimError(
                    f"Invalid realloc(): '{ptr_name}' was already freed (0x{slot.freed_addr:04x})"
                )
            old_addr = int(self._eval_expr(file_path, raw, arg_nodes[0], target_hint=ptr_name)) if arg_nodes else 0
            new_sz = int(self._eval_expr(file_path, raw, arg_nodes[1], target_hint=ptr_name)) if len(arg_nodes) >= 2 else 8
            new_addr, moved = self.heap.realloc(old_addr, new_sz, ptr_name, len(self.steps))
            if slot is not None:
                slot.value = new_addr
                slot.freed_addr = None
            note = f"moved -> 0x{new_addr:04x}" if moved else f"grew in-place at 0x{new_addr:04x}"
            self._emit_step(
                file_path,
                line,
                "realloc",
                f"{ptr_name} = realloc(0x{old_addr:04x}, {new_sz}) -> {note}",
                f"CALL realloc 0x{old_addr:04x}, {new_sz}",
                stage="MEMORY",
                cycles=10,
                registers_extra={"R0": f"0x{new_addr:04x}", "ACC": new_sz},
            )
            return new_addr

        if fn_name == "free":
            ptr_name = _node_text(raw, arg_nodes[0]) if arg_nodes else "ptr"
            slot = self._lookup_slot(ptr_name)
            if slot is not None and slot.freed_addr is not None:
                raise _CSimError(
                    f"Double free detected on '{ptr_name}' (already freed 0x{slot.freed_addr:04x})"
                )
            addr = int(self._eval_expr(file_path, raw, arg_nodes[0], target_hint=ptr_name)) if arg_nodes else 0
            self.heap.free(addr)
            if slot is not None and slot.is_pointer:
                slot.freed_addr = addr if addr >= HEAP_BASE_ADDR else None
                slot.value = 0
            frag = self.heap.fragmentation_pct()
            self._emit_step(
                file_path,
                line,
                "free",
                f"free({ptr_name}) at 0x{addr:04x} (fragmentation {frag}%)",
                f"CALL free 0x{addr:04x}",
                stage="EXECUTE",
                cycles=4,
                registers_extra={"R0": 0},
            )
            return 0

        if fn_name == "printf":
            eval_args = [self._eval_expr(file_path, raw, a, target_hint=target_hint) for a in arg_nodes]
            rendered = self._format_printf(eval_args)
            self.stdout_parts.append(rendered)
            self._emit_step(
                file_path,
                line,
                "line",
                f"printf({rendered.strip()!r})",
                "SYSCALL write stdout",
                stage="WRITEBACK",
                cycles=3,
            )
            return len(rendered)

        if fn_name in self.functions:
            arg_vals = [self._eval_expr(file_path, raw, a) for a in arg_nodes]
            return self._invoke_function(fn_name, arg_vals, caller_file=file_path, caller_line=line)

        return 0

    @staticmethod
    def _format_printf(args: list[Any]) -> str:
        if not args:
            return ""
        fmt = str(args[0])
        rest = args[1:]
        out = []
        arg_idx = 0
        i = 0
        while i < len(fmt):
            if fmt[i] == "%" and i + 1 < len(fmt):
                spec = fmt[i + 1]
                if spec == "%":
                    out.append("%")
                    i += 2
                    continue
                if arg_idx < len(rest):
                    val = rest[arg_idx]
                    arg_idx += 1
                    if spec == "p":
                        out.append(f"0x{int(val):04x}" if isinstance(val, int) and val > 0 else "0x0")
                    elif spec in ("x", "X"):
                        out.append(format(int(val), spec))
                    elif spec in ("d", "i", "u"):
                        out.append(str(int(val)))
                    elif spec == "f":
                        out.append(f"{float(val):.2f}")
                    else:
                        out.append(str(val))
                i += 2
            else:
                out.append(fmt[i])
                i += 1
        return "".join(out)

    def _exec_declaration(
        self,
        file_path: str,
        raw: bytes,
        node: tree_sitter.Node,
        is_global: bool = False,
    ) -> None:
        type_node = node.child_by_field_name("type")
        base_type = _node_text(raw, type_node) if type_node else "int"
        line = node.start_point[0] + 1

        for child in node.children:
            if child.type == "init_declarator":
                decl_n = child.child_by_field_name("declarator")
                val_n = child.child_by_field_name("value")
                name = self._extract_declarator_name(raw, decl_n) or "var"
                is_ptr = self._has_pointer_declarator(decl_n) if decl_n else False
                is_arr = self._has_array_declarator(decl_n) if decl_n else False
                c_type = f"{base_type} *" if is_ptr else (f"{base_type}[]" if is_arr else base_type)

                target_map = self.globals_slots if is_global or not self.frames else self.frames[-1].slots
                frame_id = 0 if is_global or not self.frames else self.frames[-1].frame_id
                slot = _VarSlot(
                    name=name,
                    c_type=c_type,
                    value=0,
                    is_pointer=is_ptr,
                    is_array=is_arr,
                    stack_addr=self._next_stack_addr(frame_id, len(target_map)),
                )
                target_map[name] = slot

                # Allow interactive input injection for arr / key / n in main()
                if is_arr and name == "arr" and "arr" in self.inputs and isinstance(self.inputs["arr"], list):
                    val = list(self.inputs["arr"])
                elif name == "key" and "key" in self.inputs and isinstance(self.inputs["key"], int):
                    val = int(self.inputs["key"])
                else:
                    val = self._eval_expr(file_path, raw, val_n, target_hint=name)
                slot.value = val

                if name == "n" and "arr" in self.inputs and isinstance(self.inputs["arr"], list):
                    arr_slot = self._lookup_slot("arr")
                    if arr_slot and isinstance(arr_slot.value, list):
                        slot.value = len(arr_slot.value)

                # If val_n wasn't already an alloc call that emitted its own step, emit declaration step.
                raw_val_txt = _node_text(raw, val_n) if val_n else ""
                if not is_global and not any(fn in raw_val_txt for fn in ("malloc(", "calloc(", "realloc(")):
                    self._emit_step(
                        file_path,
                        line,
                        "line",
                        f"Declare {c_type} {name} = {slot.value}",
                        f"MOV {name}, {raw_val_txt[:32]}",
                        stage="WRITEBACK",
                        cycles=2,
                    )

            elif child.type in ("identifier", "pointer_declarator", "array_declarator"):
                name = self._extract_declarator_name(raw, child)
                if not name:
                    continue
                is_ptr = self._has_pointer_declarator(child)
                is_arr = self._has_array_declarator(child)
                c_type = f"{base_type} *" if is_ptr else (f"{base_type}[]" if is_arr else base_type)
                target_map = self.globals_slots if is_global or not self.frames else self.frames[-1].slots
                frame_id = 0 if is_global or not self.frames else self.frames[-1].frame_id
                init_val: Any = [0] * 16 if is_arr else 0
                if is_arr and name == "arr" and "arr" in self.inputs and isinstance(self.inputs["arr"], list):
                    init_val = list(self.inputs["arr"])
                target_map[name] = _VarSlot(
                    name=name,
                    c_type=c_type,
                    value=init_val,
                    is_pointer=is_ptr,
                    is_array=is_arr,
                    stack_addr=self._next_stack_addr(frame_id, len(target_map)),
                )

    def _exec_stmt(self, file_path: str, raw: bytes, node: Optional[tree_sitter.Node]) -> None:
        if node is None:
            return
        t = node.type
        line = node.start_point[0] + 1

        if t == "compound_statement":
            for c in node.children:
                if c.is_named:
                    self._exec_stmt(file_path, raw, c)
            return

        if t == "declaration":
            self._exec_declaration(file_path, raw, node, is_global=False)
            return

        if t == "expression_statement":
            expr = next((c for c in node.children if c.is_named), None)
            if expr is not None:
                txt = _node_text(raw, expr)
                val = self._eval_expr(file_path, raw, expr)
                if not any(fn in txt for fn in ("malloc(", "calloc(", "realloc(", "free(", "printf(")):
                    self._emit_step(
                        file_path,
                        line,
                        "line",
                        f"{txt[:70]} -> {val}",
                        txt[:60],
                        stage="EXECUTE",
                        cycles=2,
                    )
            return

        if t == "if_statement":
            cond = node.child_by_field_name("condition")
            conseq = node.child_by_field_name("consequence")
            alt = node.child_by_field_name("alternative")
            cond_val = bool(self._eval_expr(file_path, raw, cond))
            self._emit_step(
                file_path,
                line,
                "branch",
                f"if {_node_text(raw, cond)} -> {cond_val}",
                f"CMP {_node_text(raw, cond)[:40]} ; JCC",
                stage="EXECUTE",
                cycles=2,
            )
            if cond_val:
                self._exec_stmt(file_path, raw, conseq)
            elif alt is not None:
                # else_clause wraps either statement or nested if_statement
                inner = next((c for c in alt.children if c.is_named), None)
                self._exec_stmt(file_path, raw, inner)
            return

        if t == "while_statement":
            cond = node.child_by_field_name("condition")
            body = node.child_by_field_name("body")
            while True:
                cond_val = bool(self._eval_expr(file_path, raw, cond))
                self._emit_step(
                    file_path,
                    line,
                    "branch",
                    f"while {_node_text(raw, cond)} -> {cond_val}",
                    f"CMP {_node_text(raw, cond)[:40]} ; LOOP",
                    stage="EXECUTE",
                    cycles=2,
                )
                if not cond_val:
                    break
                try:
                    self._exec_stmt(file_path, raw, body)
                except _ContinueSignal:
                    continue
                except _BreakSignal:
                    break
            return

        if t == "for_statement":
            init = node.child_by_field_name("initializer")
            cond = node.child_by_field_name("condition")
            upd = node.child_by_field_name("update")
            body = node.child_by_field_name("body")
            if init is not None:
                if init.type == "declaration":
                    self._exec_declaration(file_path, raw, init, is_global=False)
                else:
                    self._eval_expr(file_path, raw, init)
            while True:
                cond_val = bool(self._eval_expr(file_path, raw, cond)) if cond is not None else True
                self._emit_step(
                    file_path,
                    line,
                    "branch",
                    f"for ({_node_text(raw, cond) if cond else '1'}) -> {cond_val}",
                    f"CMP {_node_text(raw, cond)[:36] if cond else '1'} ; LOOP",
                    stage="EXECUTE",
                    cycles=2,
                )
                if not cond_val:
                    break
                try:
                    self._exec_stmt(file_path, raw, body)
                except _ContinueSignal:
                    pass
                except _BreakSignal:
                    break
                if upd is not None:
                    self._eval_expr(file_path, raw, upd)
            return

        if t == "break_statement":
            raise _BreakSignal()

        if t == "continue_statement":
            raise _ContinueSignal()

        if t == "return_statement":
            expr = next((c for c in node.children if c.is_named), None)
            ret_val = self._eval_expr(file_path, raw, expr) if expr is not None else 0
            if self.frames and self.frames[-1].fn_name == "main":
                leaked = self.heap.mark_leaks()
                op_msg = (
                    f"return {ret_val} ({len(leaked)} leaked block(s))"
                    if leaked
                    else f"return {ret_val}"
                )
            else:
                op_msg = f"return {ret_val}"
            self._emit_step(
                file_path,
                line,
                "return",
                op_msg,
                f"MOV R0, {ret_val} ; RET",
                stage="WRITEBACK",
                cycles=3,
                registers_extra={"R0": ret_val if isinstance(ret_val, (int, str)) else 0},
            )
            raise _ReturnSignal(ret_val)

    def _invoke_function(
        self,
        fn_name: str,
        arg_vals: list[Any],
        caller_file: Optional[str] = None,
        caller_line: Optional[int] = None,
    ) -> Any:
        file_path, raw, fn_node = self.functions[fn_name]
        fn_line = fn_node.start_point[0] + 1
        decl = fn_node.child_by_field_name("declarator")
        params_node = decl.child_by_field_name("parameters") if decl else None
        param_decls = [c for c in (params_node.children if params_node else []) if c.type == "parameter_declaration"]

        frame_id = len(self.frames) + 1
        frame = _CFrame(fn_name=fn_name, frame_id=frame_id)
        for idx, pdecl in enumerate(param_decls):
            type_n = pdecl.child_by_field_name("type")
            p_decl_n = pdecl.child_by_field_name("declarator")
            p_name = self._extract_declarator_name(raw, p_decl_n) or f"arg{idx}"
            base_t = _node_text(raw, type_n) if type_n else "int"
            is_ptr = self._has_pointer_declarator(p_decl_n) if p_decl_n else False
            is_arr = self._has_array_declarator(p_decl_n) if p_decl_n else False
            c_type = f"{base_t} *" if is_ptr else (f"{base_t}[]" if is_arr else base_t)
            val = arg_vals[idx] if idx < len(arg_vals) else 0
            frame.slots[p_name] = _VarSlot(
                name=p_name,
                c_type=c_type,
                value=val,
                is_pointer=is_ptr,
                is_array=is_arr,
                stack_addr=self._next_stack_addr(frame_id, len(frame.slots)),
            )

        self.frames.append(frame)
        self._emit_step(
            caller_file or file_path,
            caller_line or fn_line,
            "call",
            f"Call {fn_name}()",
            f"CALL {fn_name}",
            stage="DECODE",
            cycles=4,
        )

        body = fn_node.child_by_field_name("body")
        ret_val: Any = 0
        try:
            self._exec_stmt(file_path, raw, body)
        except _ReturnSignal as sig:
            ret_val = sig.value
        finally:
            self.frames.pop()
        return ret_val

    def run(self) -> ExecutionTraceResponse:
        t0 = time.perf_counter()
        status = "ok"
        stderr = ""

        try:
            entry_path, entry_raw, entry_root = self._parse_files()
            heap_ops = self.inputs.get("heap_ops")
            use_custom_ops = isinstance(heap_ops, list) and (
                bool(self.inputs.get("force_heap_ops")) or heap_ops != DEFAULT_C_HEAP_OPS
            )
            if use_custom_ops:
                self._run_interactive_heap_ops(heap_ops, entry_path, entry_raw, entry_root)
            elif "main" in self.functions:
                self._invoke_function("main", [])
            else:
                raise _CSimError("No main() function found in C program")
        except _StepLimitSignal as exc:
            status = "timeout"
            stderr = str(exc)
        except _CSimError as exc:
            status = "error"
            stderr = str(exc)
        except Exception as exc:
            status = "error"
            stderr = f"C VM error: {exc}"

        duration_ms = round((time.perf_counter() - t0) * 1000.0, 3)
        bottlenecks = profile_trace(self.steps)
        return ExecutionTraceResponse(
            status=status,
            stdout="".join(self.stdout_parts),
            stderr=stderr,
            duration_ms=duration_ms,
            sandbox_mode="c_vm",
            steps=self.steps,
            bottlenecks=bottlenecks,
        )


def simulate_c_program(
    files: Sequence[CodeFile],
    entry_file: str,
    inputs: dict[str, Any],
    max_steps: int,
    nodes: Sequence[GraphNode],
) -> ExecutionTraceResponse:
    """Parse and deterministically simulate a C program on the 4096-byte VirtualHeap VM."""
    vm = CMemoryVM(
        files=files,
        entry_file=entry_file,
        inputs=inputs,
        max_steps=max_steps,
        nodes=nodes,
    )
    return vm.run()
