"""Deterministic mock CodeGraphResponse, ExecutionTraceResponse, and AI fixtures."""

from __future__ import annotations

from typing import Any

from contracts.schemas import (
    AIChatResponse,
    BottleneckReport,
    Citation,
    CodeGraphResponse,
    CpuFlags,
    CpuState,
    ExecutionTraceResponse,
    GraphEdge,
    GraphNode,
    HeapBlock,
    ImpactEntry,
    RamState,
    SemanticGroup,
    StackFrame,
    StackVariable,
    TraceStep,
    make_node_id,
)

# ---------------------------------------------------------------------------
# 1. Binary Search Lab Fixtures
# ---------------------------------------------------------------------------

_BS_MOD_ID = make_node_id("binary_search.py", "module")
_BS_FN_ID = make_node_id("binary_search.py", "function", name="binary_search")
_BS_LOOP_ID = make_node_id("binary_search.py", "loop", start_line=4)
_BS_CMP_EQ_ID = make_node_id("binary_search.py", "branch", start_line=6)
_BS_CMP_LT_ID = make_node_id("binary_search.py", "branch", start_line=8)
_BS_ELSE_ID = make_node_id("binary_search.py", "branch", start_line=10)
_BS_RET_NOT_FOUND_ID = make_node_id("binary_search.py", "statement", start_line=12)
_BS_CALL_ID = make_node_id("binary_search.py", "call", start_line=16)

SAMPLE_BINARY_SEARCH_GRAPH = CodeGraphResponse(
    project_id="preset-binary-search-lab",
    language="python",
    root_node_id=_BS_MOD_ID,
    nodes=[
        GraphNode(
            id=_BS_MOD_ID,
            label="binary_search.py",
            kind="module",
            file_path="binary_search.py",
            start_line=1,
            end_line=17,
            parent_id=None,
            group_id="grp-bs-entry",
            complexity=4,
            summary="Entry module running binary search on sorted input array.",
            code_snippet="arr = __INPUTS__.get('arr', ...)\nresult = binary_search(arr, key)",
        ),
        GraphNode(
            id=_BS_FN_ID,
            label="binary_search(arr, key)",
            kind="function",
            file_path="binary_search.py",
            start_line=1,
            end_line=12,
            parent_id=_BS_MOD_ID,
            group_id="grp-bs-algo",
            complexity=4,
            summary="O(log n) divide-and-conquer search over sorted array.",
            code_snippet="def binary_search(arr, key):\n    low = 0\n    high = len(arr) - 1",
        ),
        GraphNode(
            id=_BS_LOOP_ID,
            label="while low <= high",
            kind="loop",
            file_path="binary_search.py",
            start_line=4,
            end_line=11,
            parent_id=_BS_FN_ID,
            group_id="grp-bs-algo",
            complexity=3,
            summary="Halves search window [low, high] each iteration.",
            code_snippet="while low <= high:\n    mid = (low + high) // 2",
        ),
        GraphNode(
            id=_BS_CMP_EQ_ID,
            label="if arr[mid] == key",
            kind="branch",
            file_path="binary_search.py",
            start_line=6,
            end_line=7,
            parent_id=_BS_LOOP_ID,
            group_id="grp-bs-algo",
            complexity=1,
            summary="Match found: return mid index.",
            code_snippet="if arr[mid] == key:\n    return mid",
        ),
        GraphNode(
            id=_BS_CMP_LT_ID,
            label="elif arr[mid] < key",
            kind="branch",
            file_path="binary_search.py",
            start_line=8,
            end_line=9,
            parent_id=_BS_LOOP_ID,
            group_id="grp-bs-algo",
            complexity=1,
            summary="Target in upper half: low = mid + 1.",
            code_snippet="elif arr[mid] < key:\n    low = mid + 1",
        ),
        GraphNode(
            id=_BS_ELSE_ID,
            label="else: high = mid - 1",
            kind="branch",
            file_path="binary_search.py",
            start_line=10,
            end_line=11,
            parent_id=_BS_LOOP_ID,
            group_id="grp-bs-algo",
            complexity=1,
            summary="Target in lower half: high = mid - 1.",
            code_snippet="else:\n    high = mid - 1",
        ),
        GraphNode(
            id=_BS_RET_NOT_FOUND_ID,
            label="return -1",
            kind="statement",
            file_path="binary_search.py",
            start_line=12,
            end_line=12,
            parent_id=_BS_FN_ID,
            group_id="grp-bs-algo",
            complexity=1,
            summary="Key not present in array.",
            code_snippet="return -1",
        ),
        GraphNode(
            id=_BS_CALL_ID,
            label="binary_search(arr, key)",
            kind="call",
            file_path="binary_search.py",
            start_line=16,
            end_line=16,
            parent_id=_BS_MOD_ID,
            group_id="grp-bs-entry",
            complexity=1,
            summary="Invoke binary_search with user inputs.",
            code_snippet="result = binary_search(arr, key)",
        ),
    ],
    edges=[
        GraphEdge(id="e-bs-1", source=_BS_MOD_ID, target=_BS_CALL_ID, kind="data_flow", label="inputs"),
        GraphEdge(id="e-bs-2", source=_BS_CALL_ID, target=_BS_FN_ID, kind="calls", label="call"),
        GraphEdge(id="e-bs-3", source=_BS_FN_ID, target=_BS_LOOP_ID, kind="control_true", label="enter loop"),
        GraphEdge(id="e-bs-4", source=_BS_LOOP_ID, target=_BS_CMP_EQ_ID, kind="control_true", label="low <= high"),
        GraphEdge(id="e-bs-5", source=_BS_CMP_EQ_ID, target=_BS_CMP_LT_ID, kind="control_false", label="arr[mid] != key"),
        GraphEdge(id="e-bs-6", source=_BS_CMP_LT_ID, target=_BS_ELSE_ID, kind="control_false", label="arr[mid] > key"),
        GraphEdge(id="e-bs-7", source=_BS_CMP_LT_ID, target=_BS_LOOP_ID, kind="loop_back", label="next half"),
        GraphEdge(id="e-bs-8", source=_BS_ELSE_ID, target=_BS_LOOP_ID, kind="loop_back", label="next half"),
        GraphEdge(id="e-bs-9", source=_BS_LOOP_ID, target=_BS_RET_NOT_FOUND_ID, kind="control_false", label="exhausted"),
    ],
    groups=[
        SemanticGroup(
            id="grp-bs-entry",
            label="Driver & Input Binding",
            description="Reads array & target key and invokes search.",
            node_ids=[_BS_MOD_ID, _BS_CALL_ID],
            abstraction_level=1,
        ),
        SemanticGroup(
            id="grp-bs-algo",
            label="Binary Search Core",
            description="Midpoint halving loop and three-way key comparison.",
            node_ids=[_BS_FN_ID, _BS_LOOP_ID, _BS_CMP_EQ_ID, _BS_CMP_LT_ID, _BS_ELSE_ID, _BS_RET_NOT_FOUND_ID],
            abstraction_level=2,
        ),
    ],
    impact_map={
        _BS_MOD_ID: ImpactEntry(
            upstream=[],
            downstream=[_BS_CALL_ID, _BS_FN_ID, _BS_LOOP_ID, _BS_CMP_EQ_ID, _BS_CMP_LT_ID, _BS_ELSE_ID, _BS_RET_NOT_FOUND_ID],
        ),
        _BS_FN_ID: ImpactEntry(
            upstream=[_BS_MOD_ID, _BS_CALL_ID],
            downstream=[_BS_LOOP_ID, _BS_CMP_EQ_ID, _BS_CMP_LT_ID, _BS_ELSE_ID, _BS_RET_NOT_FOUND_ID],
        ),
        _BS_LOOP_ID: ImpactEntry(
            upstream=[_BS_MOD_ID, _BS_CALL_ID, _BS_FN_ID],
            downstream=[_BS_CMP_EQ_ID, _BS_CMP_LT_ID, _BS_ELSE_ID, _BS_RET_NOT_FOUND_ID],
        ),
    },
    warnings=[],
)

_BS_HEAP_ARR = HeapBlock(
    addr="0x2000",
    size_bytes=104,
    label="arr (list[6])",
    status="allocated",
    alloc_step=0,
)

SAMPLE_BINARY_SEARCH_TRACE = ExecutionTraceResponse(
    status="ok",
    stdout="Found key=16 at index=4\n",
    stderr="",
    duration_ms=1.84,
    sandbox_mode="local_isolated",
    steps=[
        TraceStep(
            step_index=0,
            node_id=_BS_CALL_ID,
            file_path="binary_search.py",
            line=16,
            event="call",
            operation_label="Call binary_search([2,5,8,12,16,23], 16)",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="<module>",
                        frame_id=1,
                        variables={
                            "arr": StackVariable(value=[2, 5, 8, 12, 16, 23], type="list", addr="0x7ff100", points_to="0x2000"),
                            "key": StackVariable(value=16, type="int", addr="0x7ff108"),
                        },
                    )
                ],
                heap_blocks=[_BS_HEAP_ARR],
                current_bytes=104,
                peak_bytes=104,
                fragmentation_pct=0.0,
            ),
            cpu=CpuState(
                pc_line=16,
                cycle_count=4,
                stage="DECODE",
                instruction="CALL binary_search, arr, key",
                registers={"PC": 16, "SP": "0x7ff100", "R0": 16},
                flags=CpuFlags(ZF=False, LT=False, GT=False),
                line_time_us=14.2,
            ),
        ),
        TraceStep(
            step_index=1,
            node_id=_BS_FN_ID,
            file_path="binary_search.py",
            line=2,
            event="line",
            operation_label="Init low=0, high=5",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="binary_search",
                        frame_id=2,
                        variables={
                            "arr": StackVariable(value=[2, 5, 8, 12, 16, 23], type="list", addr="0x7ff200", points_to="0x2000"),
                            "key": StackVariable(value=16, type="int", addr="0x7ff208"),
                            "low": StackVariable(value=0, type="int", addr="0x7ff210"),
                            "high": StackVariable(value=5, type="int", addr="0x7ff218"),
                        },
                    )
                ],
                heap_blocks=[_BS_HEAP_ARR],
                current_bytes=104,
                peak_bytes=104,
                fragmentation_pct=0.0,
            ),
            cpu=CpuState(
                pc_line=2,
                cycle_count=7,
                stage="WRITEBACK",
                instruction="MOV low, 0 ; MOV high, 5",
                registers={"PC": 2, "SP": "0x7ff200", "R0": 0, "R1": 5},
                flags=CpuFlags(ZF=False, LT=True, GT=False),
                line_time_us=8.4,
            ),
        ),
        TraceStep(
            step_index=2,
            node_id=_BS_LOOP_ID,
            file_path="binary_search.py",
            line=5,
            event="branch",
            operation_label="Compute mid = (0 + 5) // 2 = 2",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="binary_search",
                        frame_id=2,
                        variables={
                            "arr": StackVariable(value=[2, 5, 8, 12, 16, 23], type="list", addr="0x7ff200", points_to="0x2000"),
                            "key": StackVariable(value=16, type="int", addr="0x7ff208"),
                            "low": StackVariable(value=0, type="int", addr="0x7ff210"),
                            "high": StackVariable(value=5, type="int", addr="0x7ff218"),
                            "mid": StackVariable(value=2, type="int", addr="0x7ff220"),
                        },
                    )
                ],
                heap_blocks=[_BS_HEAP_ARR],
                current_bytes=104,
                peak_bytes=104,
                fragmentation_pct=0.0,
            ),
            cpu=CpuState(
                pc_line=5,
                cycle_count=11,
                stage="EXECUTE",
                instruction="ADD low, high -> SHR 1 -> MOV mid",
                registers={"PC": 5, "SP": "0x7ff200", "ACC": 2, "R0": 0, "R1": 5},
                flags=CpuFlags(ZF=False, LT=True, GT=False),
                line_time_us=11.0,
            ),
        ),
        TraceStep(
            step_index=3,
            node_id=_BS_CMP_LT_ID,
            file_path="binary_search.py",
            line=8,
            event="branch",
            operation_label="Compare arr[2]=8 < key=16 -> True",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="binary_search",
                        frame_id=2,
                        variables={
                            "arr": StackVariable(value=[2, 5, 8, 12, 16, 23], type="list", addr="0x7ff200", points_to="0x2000"),
                            "key": StackVariable(value=16, type="int", addr="0x7ff208"),
                            "low": StackVariable(value=0, type="int", addr="0x7ff210"),
                            "high": StackVariable(value=5, type="int", addr="0x7ff218"),
                            "mid": StackVariable(value=2, type="int", addr="0x7ff220"),
                        },
                    )
                ],
                heap_blocks=[_BS_HEAP_ARR],
                current_bytes=104,
                peak_bytes=104,
                fragmentation_pct=0.0,
            ),
            cpu=CpuState(
                pc_line=8,
                cycle_count=14,
                stage="EXECUTE",
                instruction="CMP arr[mid], key ; JLT",
                registers={"PC": 8, "SP": "0x7ff200", "R0": 8, "R1": 16},
                flags=CpuFlags(ZF=False, LT=True, GT=False),
                line_time_us=15.6,
            ),
        ),
        TraceStep(
            step_index=4,
            node_id=_BS_LOOP_ID,
            file_path="binary_search.py",
            line=5,
            event="branch",
            operation_label="low=3, high=5 -> mid = (3 + 5) // 2 = 4",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="binary_search",
                        frame_id=2,
                        variables={
                            "arr": StackVariable(value=[2, 5, 8, 12, 16, 23], type="list", addr="0x7ff200", points_to="0x2000"),
                            "key": StackVariable(value=16, type="int", addr="0x7ff208"),
                            "low": StackVariable(value=3, type="int", addr="0x7ff210"),
                            "high": StackVariable(value=5, type="int", addr="0x7ff218"),
                            "mid": StackVariable(value=4, type="int", addr="0x7ff220"),
                        },
                    )
                ],
                heap_blocks=[_BS_HEAP_ARR],
                current_bytes=104,
                peak_bytes=104,
                fragmentation_pct=0.0,
            ),
            cpu=CpuState(
                pc_line=5,
                cycle_count=18,
                stage="MEMORY",
                instruction="ADD low, high -> SHR 1 -> MOV mid",
                registers={"PC": 5, "SP": "0x7ff200", "ACC": 4, "R0": 3, "R1": 5},
                flags=CpuFlags(ZF=False, LT=True, GT=False),
                line_time_us=10.8,
            ),
        ),
        TraceStep(
            step_index=5,
            node_id=_BS_CMP_EQ_ID,
            file_path="binary_search.py",
            line=7,
            event="return",
            operation_label="Match arr[4]==16 -> return 4",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="binary_search",
                        frame_id=2,
                        variables={
                            "arr": StackVariable(value=[2, 5, 8, 12, 16, 23], type="list", addr="0x7ff200", points_to="0x2000"),
                            "key": StackVariable(value=16, type="int", addr="0x7ff208"),
                            "low": StackVariable(value=3, type="int", addr="0x7ff210"),
                            "high": StackVariable(value=5, type="int", addr="0x7ff218"),
                            "mid": StackVariable(value=4, type="int", addr="0x7ff220"),
                        },
                    )
                ],
                heap_blocks=[_BS_HEAP_ARR],
                current_bytes=104,
                peak_bytes=104,
                fragmentation_pct=0.0,
            ),
            cpu=CpuState(
                pc_line=7,
                cycle_count=22,
                stage="WRITEBACK",
                instruction="CMP arr[mid], key ; MOV R0, mid ; RET",
                registers={"PC": 7, "SP": "0x7ff200", "R0": 4, "R1": 16},
                flags=CpuFlags(ZF=True, LT=False, GT=False),
                line_time_us=12.1,
            ),
        ),
    ],
    bottlenecks=[
        BottleneckReport(
            node_id=_BS_LOOP_ID,
            file_path="binary_search.py",
            line=5,
            severity="low",
            reason="Executed 2 times (midpoint computation), avg 10.9 us",
            avg_time_us=10.9,
            peak_alloc_bytes=0,
        )
    ],
)

# ---------------------------------------------------------------------------
# 2. C Dynamic Memory Lab Fixtures (0x1000+ Heap, realloc, free, frag, leak)
# ---------------------------------------------------------------------------

_C_MOD_ID = make_node_id("heap_lab.c", "module")
_C_MAIN_ID = make_node_id("heap_lab.c", "function", name="main")
_C_M1_ID = make_node_id("heap_lab.c", "call", start_line=5)
_C_M2_ID = make_node_id("heap_lab.c", "call", start_line=6)
_C_M3_ID = make_node_id("heap_lab.c", "call", start_line=7)
_C_FREE2_ID = make_node_id("heap_lab.c", "call", start_line=8)
_C_REALLOC_ID = make_node_id("heap_lab.c", "call", start_line=9)
_C_CALLOC_ID = make_node_id("heap_lab.c", "call", start_line=10)
_C_FREE3_ID = make_node_id("heap_lab.c", "call", start_line=11)

SAMPLE_C_HEAP_GRAPH = CodeGraphResponse(
    project_id="preset-c-dynamic-memory",
    language="c",
    root_node_id=_C_MOD_ID,
    nodes=[
        GraphNode(
            id=_C_MOD_ID,
            label="heap_lab.c",
            kind="module",
            file_path="heap_lab.c",
            start_line=1,
            end_line=14,
            parent_id=None,
            group_id="grp-c-heap",
            complexity=2,
            summary="C virtual heap allocation, fragmentation, and leak lab.",
            code_snippet="#include <stdlib.h>\nint main() { ... }",
        ),
        GraphNode(
            id=_C_MAIN_ID,
            label="main()",
            kind="function",
            file_path="heap_lab.c",
            start_line=4,
            end_line=14,
            parent_id=_C_MOD_ID,
            group_id="grp-c-heap",
            complexity=2,
            summary="Allocates, frees, and reallocates heap blocks starting at 0x1000.",
            code_snippet="int main() {\n    int *p1 = (int *)malloc(64);",
        ),
        GraphNode(
            id=_C_M1_ID,
            label="malloc(64) -> p1",
            kind="call",
            file_path="heap_lab.c",
            start_line=5,
            end_line=5,
            parent_id=_C_MAIN_ID,
            group_id="grp-c-heap",
            complexity=1,
            summary="Carves 64 bytes at 0x1000.",
            code_snippet="int *p1 = (int *)malloc(64);",
        ),
        GraphNode(
            id=_C_M2_ID,
            label="malloc(128) -> p2",
            kind="call",
            file_path="heap_lab.c",
            start_line=6,
            end_line=6,
            parent_id=_C_MAIN_ID,
            group_id="grp-c-heap",
            complexity=1,
            summary="Carves 128 bytes at 0x1040.",
            code_snippet="int *p2 = (int *)malloc(128);",
        ),
        GraphNode(
            id=_C_M3_ID,
            label="malloc(64) -> p3",
            kind="call",
            file_path="heap_lab.c",
            start_line=7,
            end_line=7,
            parent_id=_C_MAIN_ID,
            group_id="grp-c-heap",
            complexity=1,
            summary="Carves 64 bytes at 0x10c0.",
            code_snippet="int *p3 = (int *)malloc(64);",
        ),
        GraphNode(
            id=_C_FREE2_ID,
            label="free(p2)",
            kind="call",
            file_path="heap_lab.c",
            start_line=8,
            end_line=8,
            parent_id=_C_MAIN_ID,
            group_id="grp-c-heap",
            complexity=1,
            summary="Frees middle block p2 creating heap fragmentation.",
            code_snippet="free(p2);",
        ),
        GraphNode(
            id=_C_REALLOC_ID,
            label="realloc(p1, 256)",
            kind="call",
            file_path="heap_lab.c",
            start_line=9,
            end_line=9,
            parent_id=_C_MAIN_ID,
            group_id="grp-c-heap",
            complexity=1,
            summary="Allocates new 256B block, copies p1, retires old block.",
            code_snippet="p1 = (int *)realloc(p1, 256);",
        ),
        GraphNode(
            id=_C_CALLOC_ID,
            label="calloc(4, 8) -> p4",
            kind="call",
            file_path="heap_lab.c",
            start_line=10,
            end_line=10,
            parent_id=_C_MAIN_ID,
            group_id="grp-c-heap",
            complexity=1,
            summary="Zero-initializes 32 bytes for p4.",
            code_snippet="int *p4 = (int *)calloc(4, 8);",
        ),
        GraphNode(
            id=_C_FREE3_ID,
            label="free(p3)",
            kind="call",
            file_path="heap_lab.c",
            start_line=11,
            end_line=11,
            parent_id=_C_MAIN_ID,
            group_id="grp-c-heap",
            complexity=1,
            summary="Frees block p3; p1 and p4 leak at exit.",
            code_snippet="free(p3);",
        ),
    ],
    edges=[
        GraphEdge(id="e-c-1", source=_C_MOD_ID, target=_C_MAIN_ID, kind="calls"),
        GraphEdge(id="e-c-2", source=_C_MAIN_ID, target=_C_M1_ID, kind="calls"),
        GraphEdge(id="e-c-3", source=_C_M1_ID, target=_C_M2_ID, kind="data_flow"),
        GraphEdge(id="e-c-4", source=_C_M2_ID, target=_C_M3_ID, kind="data_flow"),
        GraphEdge(id="e-c-5", source=_C_M3_ID, target=_C_FREE2_ID, kind="data_flow"),
        GraphEdge(id="e-c-6", source=_C_FREE2_ID, target=_C_REALLOC_ID, kind="data_flow"),
        GraphEdge(id="e-c-7", source=_C_REALLOC_ID, target=_C_CALLOC_ID, kind="data_flow"),
        GraphEdge(id="e-c-8", source=_C_CALLOC_ID, target=_C_FREE3_ID, kind="data_flow"),
    ],
    groups=[
        SemanticGroup(
            id="grp-c-heap",
            label="Virtual Heap Allocator Ops",
            description="malloc, free, realloc, and calloc operations at 0x1000+.",
            node_ids=[
                _C_MOD_ID,
                _C_MAIN_ID,
                _C_M1_ID,
                _C_M2_ID,
                _C_M3_ID,
                _C_FREE2_ID,
                _C_REALLOC_ID,
                _C_CALLOC_ID,
                _C_FREE3_ID,
            ],
            abstraction_level=2,
        )
    ],
    impact_map={
        _C_FREE2_ID: ImpactEntry(
            upstream=[_C_M2_ID, _C_MAIN_ID],
            downstream=[_C_REALLOC_ID],
        )
    },
    warnings=[],
)

SAMPLE_C_HEAP_TRACE = ExecutionTraceResponse(
    status="ok",
    stdout="Heap lab complete: p1=0x1100 p4=0x1040\n",
    stderr="",
    duration_ms=0.95,
    sandbox_mode="c_vm",
    steps=[
        TraceStep(
            step_index=0,
            node_id=_C_M1_ID,
            file_path="heap_lab.c",
            line=5,
            event="alloc",
            operation_label="p1 = malloc(64) -> 0x1000",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="main",
                        frame_id=1,
                        variables={
                            "p1": StackVariable(value="0x1000", type="int *", addr="0x7ff100", points_to="0x1000")
                        },
                    )
                ],
                heap_blocks=[
                    HeapBlock(addr="0x1000", size_bytes=64, label="p1", status="allocated", alloc_step=0)
                ],
                current_bytes=64,
                peak_bytes=64,
                fragmentation_pct=0.0,
            ),
            cpu=CpuState(
                pc_line=5,
                cycle_count=6,
                stage="MEMORY",
                instruction="CALL malloc 64 ; MOV p1, 0x1000",
                registers={"PC": 5, "SP": "0x7ff100", "R0": "0x1000"},
                flags=CpuFlags(ZF=False, LT=False, GT=False),
                line_time_us=18.0,
            ),
        ),
        TraceStep(
            step_index=1,
            node_id=_C_M2_ID,
            file_path="heap_lab.c",
            line=6,
            event="alloc",
            operation_label="p2 = malloc(128) -> 0x1040",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="main",
                        frame_id=1,
                        variables={
                            "p1": StackVariable(value="0x1000", type="int *", addr="0x7ff100", points_to="0x1000"),
                            "p2": StackVariable(value="0x1040", type="int *", addr="0x7ff108", points_to="0x1040"),
                        },
                    )
                ],
                heap_blocks=[
                    HeapBlock(addr="0x1000", size_bytes=64, label="p1", status="allocated", alloc_step=0),
                    HeapBlock(addr="0x1040", size_bytes=128, label="p2", status="allocated", alloc_step=1),
                ],
                current_bytes=192,
                peak_bytes=192,
                fragmentation_pct=0.0,
            ),
            cpu=CpuState(
                pc_line=6,
                cycle_count=12,
                stage="MEMORY",
                instruction="CALL malloc 128 ; MOV p2, 0x1040",
                registers={"PC": 6, "SP": "0x7ff100", "R0": "0x1040"},
                flags=CpuFlags(),
                line_time_us=16.5,
            ),
        ),
        TraceStep(
            step_index=2,
            node_id=_C_M3_ID,
            file_path="heap_lab.c",
            line=7,
            event="alloc",
            operation_label="p3 = malloc(64) -> 0x10c0",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="main",
                        frame_id=1,
                        variables={
                            "p1": StackVariable(value="0x1000", type="int *", addr="0x7ff100", points_to="0x1000"),
                            "p2": StackVariable(value="0x1040", type="int *", addr="0x7ff108", points_to="0x1040"),
                            "p3": StackVariable(value="0x10c0", type="int *", addr="0x7ff110", points_to="0x10c0"),
                        },
                    )
                ],
                heap_blocks=[
                    HeapBlock(addr="0x1000", size_bytes=64, label="p1", status="allocated", alloc_step=0),
                    HeapBlock(addr="0x1040", size_bytes=128, label="p2", status="allocated", alloc_step=1),
                    HeapBlock(addr="0x10c0", size_bytes=64, label="p3", status="allocated", alloc_step=2),
                ],
                current_bytes=256,
                peak_bytes=256,
                fragmentation_pct=0.0,
            ),
            cpu=CpuState(
                pc_line=7,
                cycle_count=18,
                stage="MEMORY",
                instruction="CALL malloc 64 ; MOV p3, 0x10c0",
                registers={"PC": 7, "SP": "0x7ff100", "R0": "0x10c0"},
                flags=CpuFlags(),
                line_time_us=15.0,
            ),
        ),
        TraceStep(
            step_index=3,
            node_id=_C_FREE2_ID,
            file_path="heap_lab.c",
            line=8,
            event="free",
            operation_label="free(p2) at 0x1040 (50.0% fragmentation)",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="main",
                        frame_id=1,
                        variables={
                            "p1": StackVariable(value="0x1000", type="int *", addr="0x7ff100", points_to="0x1000"),
                            "p2": StackVariable(value="NULL (freed)", type="int *", addr="0x7ff108"),
                            "p3": StackVariable(value="0x10c0", type="int *", addr="0x7ff110", points_to="0x10c0"),
                        },
                    )
                ],
                heap_blocks=[
                    HeapBlock(addr="0x1000", size_bytes=64, label="p1", status="allocated", alloc_step=0),
                    HeapBlock(addr="0x1040", size_bytes=128, label="p2", status="freed", alloc_step=1),
                    HeapBlock(addr="0x10c0", size_bytes=64, label="p3", status="allocated", alloc_step=2),
                ],
                current_bytes=128,
                peak_bytes=256,
                fragmentation_pct=50.0,
            ),
            cpu=CpuState(
                pc_line=8,
                cycle_count=22,
                stage="EXECUTE",
                instruction="CALL free 0x1040",
                registers={"PC": 8, "SP": "0x7ff100", "R0": 0},
                flags=CpuFlags(ZF=True, LT=False, GT=False),
                line_time_us=12.4,
            ),
        ),
        TraceStep(
            step_index=4,
            node_id=_C_REALLOC_ID,
            file_path="heap_lab.c",
            line=9,
            event="realloc",
            operation_label="p1 = realloc(0x1000, 256) -> moved to 0x1100",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="main",
                        frame_id=1,
                        variables={
                            "p1": StackVariable(value="0x1100", type="int *", addr="0x7ff100", points_to="0x1100"),
                            "p2": StackVariable(value="NULL (freed)", type="int *", addr="0x7ff108"),
                            "p3": StackVariable(value="0x10c0", type="int *", addr="0x7ff110", points_to="0x10c0"),
                        },
                    )
                ],
                heap_blocks=[
                    HeapBlock(addr="0x1000", size_bytes=64, label="p1 (old)", status="reallocated", alloc_step=0),
                    HeapBlock(addr="0x1040", size_bytes=128, label="p2", status="freed", alloc_step=1),
                    HeapBlock(addr="0x10c0", size_bytes=64, label="p3", status="allocated", alloc_step=2),
                    HeapBlock(addr="0x1100", size_bytes=256, label="p1", status="allocated", alloc_step=4),
                ],
                current_bytes=320,
                peak_bytes=384,
                fragmentation_pct=37.5,
            ),
            cpu=CpuState(
                pc_line=9,
                cycle_count=34,
                stage="MEMORY",
                instruction="CALL realloc 0x1000, 256 ; MEMCPY -> 0x1100",
                registers={"PC": 9, "SP": "0x7ff100", "R0": "0x1100"},
                flags=CpuFlags(),
                line_time_us=38.2,
            ),
        ),
        TraceStep(
            step_index=5,
            node_id=_C_CALLOC_ID,
            file_path="heap_lab.c",
            line=10,
            event="alloc",
            operation_label="p4 = calloc(4, 8) -> first-fit 0x1000 (32B)",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="main",
                        frame_id=1,
                        variables={
                            "p1": StackVariable(value="0x1100", type="int *", addr="0x7ff100", points_to="0x1100"),
                            "p2": StackVariable(value="NULL (freed)", type="int *", addr="0x7ff108"),
                            "p3": StackVariable(value="0x10c0", type="int *", addr="0x7ff110", points_to="0x10c0"),
                            "p4": StackVariable(value="0x1000", type="int *", addr="0x7ff118", points_to="0x1000"),
                        },
                    )
                ],
                heap_blocks=[
                    HeapBlock(addr="0x1000", size_bytes=32, label="p4 (calloc)", status="allocated", alloc_step=5),
                    HeapBlock(addr="0x1020", size_bytes=32, label="p1 (old)", status="reallocated", alloc_step=0),
                    HeapBlock(addr="0x1040", size_bytes=128, label="p2", status="freed", alloc_step=1),
                    HeapBlock(addr="0x10c0", size_bytes=64, label="p3", status="allocated", alloc_step=2),
                    HeapBlock(addr="0x1100", size_bytes=256, label="p1", status="allocated", alloc_step=4),
                ],
                current_bytes=352,
                peak_bytes=384,
                fragmentation_pct=31.25,
            ),
            cpu=CpuState(
                pc_line=10,
                cycle_count=41,
                stage="WRITEBACK",
                instruction="CALL calloc 4, 8 ; ZERO 0x1000",
                registers={"PC": 10, "SP": "0x7ff100", "R0": "0x1000"},
                flags=CpuFlags(ZF=True, LT=False, GT=False),
                line_time_us=19.4,
            ),
        ),
        TraceStep(
            step_index=6,
            node_id=_C_FREE3_ID,
            file_path="heap_lab.c",
            line=13,
            event="return",
            operation_label="Exit main(): 2 unfreed blocks flagged leaked (288 B)",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="main",
                        frame_id=1,
                        variables={
                            "p1": StackVariable(value="0x1100", type="int *", addr="0x7ff100", points_to="0x1100"),
                            "p3": StackVariable(value="NULL (freed)", type="int *", addr="0x7ff110"),
                            "p4": StackVariable(value="0x1000", type="int *", addr="0x7ff118", points_to="0x1000"),
                        },
                    )
                ],
                heap_blocks=[
                    HeapBlock(addr="0x1000", size_bytes=32, label="p4 (calloc)", status="leaked", alloc_step=5),
                    HeapBlock(addr="0x1020", size_bytes=32, label="p1 (old)", status="reallocated", alloc_step=0),
                    HeapBlock(addr="0x1040", size_bytes=128, label="p2", status="freed", alloc_step=1),
                    HeapBlock(addr="0x10c0", size_bytes=64, label="p3", status="freed", alloc_step=2),
                    HeapBlock(addr="0x1100", size_bytes=256, label="p1", status="leaked", alloc_step=4),
                ],
                current_bytes=288,
                peak_bytes=384,
                fragmentation_pct=43.75,
            ),
            cpu=CpuState(
                pc_line=13,
                cycle_count=46,
                stage="WRITEBACK",
                instruction="MOV R0, 0 ; RET",
                registers={"PC": 13, "SP": "0x7ff100", "R0": 0},
                flags=CpuFlags(ZF=True, LT=False, GT=False),
                line_time_us=9.2,
            ),
        ),
    ],
    bottlenecks=[
        BottleneckReport(
            node_id=_C_REALLOC_ID,
            file_path="heap_lab.c",
            line=9,
            severity="medium",
            reason="realloc(p1, 256) forced block move & 64 B copy (38.2 us)",
            avg_time_us=38.2,
            peak_alloc_bytes=256,
        ),
        BottleneckReport(
            node_id=_C_M2_ID,
            file_path="heap_lab.c",
            line=6,
            severity="low",
            reason="Freed middle block p2 left 128 B fragmentation hole",
            avg_time_us=16.5,
            peak_alloc_bytes=128,
        ),
    ],
)

# ---------------------------------------------------------------------------
# 3. Multi-File Customer Order Transaction Fixtures
# ---------------------------------------------------------------------------

_ORD_API_MOD = make_node_id("api.py", "module")
_ORD_API_FN = make_node_id("api.py", "function", name="handle_create_order")
_ORD_AUTH_MOD = make_node_id("auth.py", "module")
_ORD_AUTH_FN = make_node_id("auth.py", "function", name="verify_token")
_ORD_PRICE_MOD = make_node_id("pricing.py", "module")
_ORD_PRICE_FN = make_node_id("pricing.py", "function", name="compute_order_total")
_ORD_DB_MOD = make_node_id("db.py", "module")
_ORD_DB_FN = make_node_id("db.py", "function", name="save_order")
_ORD_DB_EXT = make_node_id("db.py", "external", name="sqlite_orders")

SAMPLE_ORDER_APP_GRAPH = CodeGraphResponse(
    project_id="preset-order-transaction-app",
    language="python",
    root_node_id=_ORD_API_MOD,
    nodes=[
        GraphNode(
            id=_ORD_API_MOD,
            label="api.py",
            kind="module",
            file_path="api.py",
            start_line=1,
            end_line=24,
            parent_id=None,
            group_id="grp-ord-gateway",
            complexity=2,
            summary="API entry handler orchestrating auth, pricing, and DB persistence.",
            code_snippet="from auth import verify_token\nfrom pricing import compute_order_total\nfrom db import save_order",
        ),
        GraphNode(
            id=_ORD_API_FN,
            label="handle_create_order(...)",
            kind="function",
            file_path="api.py",
            start_line=6,
            end_line=18,
            parent_id=_ORD_API_MOD,
            group_id="grp-ord-gateway",
            complexity=2,
            summary="Validates user token, computes order quote, saves order.",
            code_snippet="def handle_create_order(user_token, item_id, qty, coupon):\n    user = verify_token(user_token)",
        ),
        GraphNode(
            id=_ORD_AUTH_MOD,
            label="auth.py",
            kind="module",
            file_path="auth.py",
            start_line=1,
            end_line=14,
            parent_id=_ORD_API_MOD,
            group_id="grp-ord-auth",
            complexity=2,
            summary="Token verification and tier resolution.",
            code_snippet="def verify_token(token): ...",
        ),
        GraphNode(
            id=_ORD_AUTH_FN,
            label="verify_token(token)",
            kind="function",
            file_path="auth.py",
            start_line=3,
            end_line=14,
            parent_id=_ORD_AUTH_MOD,
            group_id="grp-ord-auth",
            complexity=2,
            summary="Checks token prefix and returns user tier.",
            code_snippet="def verify_token(token: str) -> dict:",
        ),
        GraphNode(
            id=_ORD_PRICE_MOD,
            label="pricing.py",
            kind="module",
            file_path="pricing.py",
            start_line=1,
            end_line=22,
            parent_id=_ORD_API_MOD,
            group_id="grp-ord-pricing",
            complexity=3,
            summary="Catalog lookup, tier discounts, coupons, and tax calculation.",
            code_snippet="def compute_order_total(item_id, qty, coupon, tier): ...",
        ),
        GraphNode(
            id=_ORD_PRICE_FN,
            label="compute_order_total(...)",
            kind="function",
            file_path="pricing.py",
            start_line=8,
            end_line=22,
            parent_id=_ORD_PRICE_MOD,
            group_id="grp-ord-pricing",
            complexity=3,
            summary="Computes subtotal, discount, 18% GST tax, and final total.",
            code_snippet="def compute_order_total(item_id, qty, coupon, tier):",
        ),
        GraphNode(
            id=_ORD_DB_MOD,
            label="db.py",
            kind="module",
            file_path="db.py",
            start_line=1,
            end_line=18,
            parent_id=_ORD_API_MOD,
            group_id="grp-ord-db",
            complexity=2,
            summary="In-memory SQLite persistence layer for customer orders.",
            code_snippet="def save_order(order_record): ...",
        ),
        GraphNode(
            id=_ORD_DB_FN,
            label="save_order(order_record)",
            kind="function",
            file_path="db.py",
            start_line=5,
            end_line=18,
            parent_id=_ORD_DB_MOD,
            group_id="grp-ord-db",
            complexity=2,
            summary="Executes INSERT INTO orders and returns persisted order ID.",
            code_snippet="def save_order(order_record: dict) -> dict:",
        ),
        GraphNode(
            id=_ORD_DB_EXT,
            label="SQLite: orders table",
            kind="external",
            file_path="db.py",
            start_line=10,
            end_line=14,
            parent_id=_ORD_DB_FN,
            group_id="grp-ord-db",
            complexity=1,
            summary="Database sink receiving INSERT INTO orders.",
            code_snippet='conn.execute("INSERT INTO orders VALUES (?, ?, ?)", ...)',
        ),
    ],
    edges=[
        GraphEdge(id="e-ord-1", source=_ORD_API_MOD, target=_ORD_AUTH_MOD, kind="imports", label="imports"),
        GraphEdge(id="e-ord-2", source=_ORD_API_MOD, target=_ORD_PRICE_MOD, kind="imports", label="imports"),
        GraphEdge(id="e-ord-3", source=_ORD_API_MOD, target=_ORD_DB_MOD, kind="imports", label="imports"),
        GraphEdge(id="e-ord-4", source=_ORD_API_FN, target=_ORD_AUTH_FN, kind="calls", label="verify"),
        GraphEdge(id="e-ord-5", source=_ORD_API_FN, target=_ORD_PRICE_FN, kind="calls", label="price"),
        GraphEdge(id="e-ord-6", source=_ORD_API_FN, target=_ORD_DB_FN, kind="calls", label="persist"),
        GraphEdge(id="e-ord-7", source=_ORD_DB_FN, target=_ORD_DB_EXT, kind="uses_db", label="INSERT orders"),
    ],
    groups=[
        SemanticGroup(
            id="grp-ord-gateway",
            label="API Gateway",
            description="Request entrypoint & transaction orchestration.",
            node_ids=[_ORD_API_MOD, _ORD_API_FN],
            abstraction_level=1,
        ),
        SemanticGroup(
            id="grp-ord-auth",
            label="Authentication",
            description="Bearer token verification and user tier lookup.",
            node_ids=[_ORD_AUTH_MOD, _ORD_AUTH_FN],
            abstraction_level=1,
        ),
        SemanticGroup(
            id="grp-ord-pricing",
            label="Pricing & Discounts",
            description="Line-item subtotal, coupons, and GST computation.",
            node_ids=[_ORD_PRICE_MOD, _ORD_PRICE_FN],
            abstraction_level=1,
        ),
        SemanticGroup(
            id="grp-ord-db",
            label="Order Database",
            description="SQLite order persistence sink.",
            node_ids=[_ORD_DB_MOD, _ORD_DB_FN, _ORD_DB_EXT],
            abstraction_level=1,
        ),
    ],
    impact_map={
        _ORD_API_MOD: ImpactEntry(
            upstream=[],
            downstream=[_ORD_API_FN, _ORD_AUTH_MOD, _ORD_AUTH_FN, _ORD_PRICE_MOD, _ORD_PRICE_FN, _ORD_DB_MOD, _ORD_DB_FN, _ORD_DB_EXT],
        ),
        _ORD_PRICE_FN: ImpactEntry(
            upstream=[_ORD_API_MOD, _ORD_API_FN],
            downstream=[_ORD_DB_FN, _ORD_DB_EXT],
        ),
        _ORD_DB_FN: ImpactEntry(
            upstream=[_ORD_API_MOD, _ORD_API_FN, _ORD_DB_MOD],
            downstream=[_ORD_DB_EXT],
        ),
    },
    warnings=[],
)

SAMPLE_ORDER_APP_TRACE = ExecutionTraceResponse(
    status="ok",
    stdout="Order ORD-1001 persisted for alice (total=1132.8)\n",
    stderr="",
    duration_ms=2.4,
    sandbox_mode="local_isolated",
    steps=[
        TraceStep(
            step_index=0,
            node_id=_ORD_API_FN,
            file_path="api.py",
            line=6,
            event="call",
            operation_label="handle_create_order('tok_alice_pro', 'SKU-402', 3, 'VECTOR20')",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="handle_create_order",
                        frame_id=1,
                        variables={
                            "item_id": StackVariable(value="SKU-402", type="str", addr="0x7ff100"),
                            "qty": StackVariable(value=3, type="int", addr="0x7ff108"),
                        },
                    )
                ],
                heap_blocks=[
                    HeapBlock(addr="0x2000", size_bytes=128, label="order_inputs", status="allocated", alloc_step=0)
                ],
                current_bytes=128,
                peak_bytes=128,
                fragmentation_pct=0.0,
            ),
            cpu=CpuState(
                pc_line=6,
                cycle_count=4,
                stage="DECODE",
                instruction="CALL handle_create_order",
                registers={"PC": 6, "SP": "0x7ff100", "R0": 3},
                flags=CpuFlags(),
                line_time_us=12.0,
            ),
        ),
        TraceStep(
            step_index=1,
            node_id=_ORD_AUTH_FN,
            file_path="auth.py",
            line=4,
            event="call",
            operation_label="verify_token('tok_alice_pro') -> tier='pro'",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="verify_token",
                        frame_id=2,
                        variables={"token": StackVariable(value="tok_alice_pro", type="str", addr="0x7ff200")},
                    )
                ],
                heap_blocks=[
                    HeapBlock(addr="0x2000", size_bytes=128, label="order_inputs", status="allocated", alloc_step=0)
                ],
                current_bytes=128,
                peak_bytes=128,
                fragmentation_pct=0.0,
            ),
            cpu=CpuState(
                pc_line=4,
                cycle_count=9,
                stage="EXECUTE",
                instruction="CALL verify_token",
                registers={"PC": 4, "SP": "0x7ff200", "R0": "pro"},
                flags=CpuFlags(ZF=True),
                line_time_us=18.5,
            ),
        ),
        TraceStep(
            step_index=2,
            node_id=_ORD_PRICE_FN,
            file_path="pricing.py",
            line=12,
            event="line",
            operation_label="compute_order_total -> 1132.8",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="compute_order_total",
                        frame_id=2,
                        variables={
                            "qty": StackVariable(value=3, type="int", addr="0x7ff200"),
                            "total": StackVariable(value=1132.8, type="float", addr="0x7ff208"),
                        },
                    )
                ],
                heap_blocks=[
                    HeapBlock(addr="0x2000", size_bytes=256, label="pricing_quote", status="allocated", alloc_step=2)
                ],
                current_bytes=256,
                peak_bytes=256,
                fragmentation_pct=0.0,
            ),
            cpu=CpuState(
                pc_line=12,
                cycle_count=16,
                stage="EXECUTE",
                instruction="MUL unit_price, qty -> MOV total",
                registers={"PC": 12, "SP": "0x7ff200", "ACC": 1132},
                flags=CpuFlags(GT=True),
                line_time_us=22.0,
            ),
        ),
        TraceStep(
            step_index=3,
            node_id=_ORD_DB_FN,
            file_path="db.py",
            line=10,
            event="return",
            operation_label="save_order -> INSERT INTO orders",
            ram=RamState(
                stack_frames=[
                    StackFrame(
                        fn_name="save_order",
                        frame_id=2,
                        variables={"order_id": StackVariable(value="ORD-1001", type="str", addr="0x7ff200")},
                    )
                ],
                heap_blocks=[
                    HeapBlock(addr="0x2000", size_bytes=512, label="sqlite_row", status="allocated", alloc_step=3)
                ],
                current_bytes=512,
                peak_bytes=512,
                fragmentation_pct=0.0,
            ),
            cpu=CpuState(
                pc_line=10,
                cycle_count=24,
                stage="WRITEBACK",
                instruction="CALL sqlite_insert ; RET",
                registers={"PC": 10, "SP": "0x7ff200", "R0": "ORD-1001"},
                flags=CpuFlags(ZF=True),
                line_time_us=45.0,
            ),
        ),
    ],
    bottlenecks=[
        BottleneckReport(
            node_id=_ORD_DB_FN,
            file_path="db.py",
            line=10,
            severity="medium",
            reason="Database INSERT operation took 45.0 us and allocated 256 B",
            avg_time_us=45.0,
            peak_alloc_bytes=256,
        )
    ],
)

SAMPLE_AI_CHAT_RESPONSE = AIChatResponse(
    answer=(
        "The customer-transaction workflow begins at handle_create_order in api.py:6, "
        "verifies the caller token in auth.py:3, computes discounts and tax via "
        "compute_order_total in pricing.py:8, and persists the order in db.py:5."
    ),
    citations=[
        Citation(file_path="api.py", line=6, node_id=_ORD_API_FN),
        Citation(file_path="auth.py", line=3, node_id=_ORD_AUTH_FN),
        Citation(file_path="pricing.py", line=8, node_id=_ORD_PRICE_FN),
        Citation(file_path="db.py", line=5, node_id=_ORD_DB_FN),
    ],
    ai_mode="deterministic_fallback",
)

SAMPLE_FIXTURES: dict[str, Any] = {
    "binary_search_graph": SAMPLE_BINARY_SEARCH_GRAPH,
    "binary_search_trace": SAMPLE_BINARY_SEARCH_TRACE,
    "c_heap_graph": SAMPLE_C_HEAP_GRAPH,
    "c_heap_trace": SAMPLE_C_HEAP_TRACE,
    "order_app_graph": SAMPLE_ORDER_APP_GRAPH,
    "order_app_trace": SAMPLE_ORDER_APP_TRACE,
    "ai_chat_response": SAMPLE_AI_CHAT_RESPONSE,
}


def get_sample_fixtures() -> dict[str, Any]:
    """Return all deterministic sample fixtures serialized as JSON-safe dicts."""
    return {key: model.model_dump() for key, model in SAMPLE_FIXTURES.items()}
