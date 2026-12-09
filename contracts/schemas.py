"""Frozen shared Pydantic v2 data contracts and node-ID conventions for AURA CodeViz."""

from __future__ import annotations

from pathlib import PurePosixPath
from typing import Any, Literal, Optional, Sequence, Union
from pydantic import BaseModel, Field

LanguageName = Literal["python", "c", "java", "cobol", "fortran"]
ExecutableLanguage = Literal["python", "c"]
AbstractionLevel = Literal[1, 2, 3]
NodeKind = Literal[
    "module",
    "class",
    "function",
    "branch",
    "loop",
    "call",
    "statement",
    "external",
]
EdgeKind = Literal[
    "calls",
    "imports",
    "control_true",
    "control_false",
    "loop_back",
    "data_flow",
    "uses_db",
    "uses_api",
]
HeapStatus = Literal["allocated", "reallocated", "freed", "leaked"]
PipelineStage = Literal["FETCH", "DECODE", "EXECUTE", "MEMORY", "WRITEBACK"]
TraceEvent = Literal[
    "call",
    "line",
    "branch",
    "return",
    "alloc",
    "realloc",
    "free",
    "exception",
]
SeverityLevel = Literal["high", "medium", "low"]
ExecutionStatus = Literal["ok", "error", "timeout"]
SandboxMode = Literal["docker", "local_isolated", "c_vm"]
ExecutionModeRequest = Literal["auto", "docker", "local"]
AIMode = Literal["gemini", "deterministic_fallback"]

InputWidgetType = Literal[
    "number_array",
    "number_slider",
    "stack_queue_ops",
    "heap_ops",
    "select",
    "number",
    "string",
    "boolean",
    "json",
]
PresetSchemaKind = Literal[
    "array_search",
    "stack_queue",
    "heap_lab",
    "sorting",
    "order_app",
    "analysis_only",
]


# ---------------------------------------------------------------------------
# Frozen Core Models (Roles_Phase-1.pdf Page 2)
# ---------------------------------------------------------------------------


class CodeFile(BaseModel):
    path: str
    content: str
    language: Optional[LanguageName] = None


class AnalyzeRequest(BaseModel):
    files: list[CodeFile]
    entry_file: Optional[str] = None
    language: str = "auto"
    abstraction_level: AbstractionLevel = 2


class GraphNode(BaseModel):
    id: str
    label: str
    kind: NodeKind
    file_path: str
    start_line: int
    end_line: int
    parent_id: Optional[str] = None
    group_id: Optional[str] = None
    complexity: int = 1
    summary: str = ""
    code_snippet: str = ""


class GraphEdge(BaseModel):
    id: str
    source: str
    target: str
    kind: EdgeKind
    label: Optional[str] = None


class SemanticGroup(BaseModel):
    id: str
    label: str
    description: str
    node_ids: list[str] = Field(default_factory=list)
    abstraction_level: AbstractionLevel = 2


class ImpactEntry(BaseModel):
    upstream: list[str] = Field(default_factory=list)
    downstream: list[str] = Field(default_factory=list)


class CodeGraphResponse(BaseModel):
    project_id: str
    language: str
    root_node_id: str
    nodes: list[GraphNode]
    edges: list[GraphEdge]
    groups: list[SemanticGroup]
    impact_map: dict[str, ImpactEntry]
    warnings: list[str] = Field(default_factory=list)


class ExecuteRequest(BaseModel):
    language: ExecutableLanguage
    files: list[CodeFile]
    entry_file: str = ""
    inputs: dict[str, Any] = Field(default_factory=dict)
    max_steps: int = Field(default=400, ge=1, le=5000)
    mode: ExecutionModeRequest = "auto"
    # Optional frontend-provided graph nodes so execution stays ID-locked even if code was edited.
    graph_nodes: Optional[list[GraphNode]] = None


class StackVariable(BaseModel):
    value: Any
    type: str
    addr: str
    points_to: Optional[str] = None


class StackFrame(BaseModel):
    fn_name: str
    frame_id: int
    variables: dict[str, StackVariable] = Field(default_factory=dict)


class HeapBlock(BaseModel):
    addr: str
    size_bytes: int
    label: str
    status: HeapStatus
    alloc_step: int


class RamState(BaseModel):
    stack_frames: list[StackFrame] = Field(default_factory=list)
    heap_blocks: list[HeapBlock] = Field(default_factory=list)
    current_bytes: int = 0
    peak_bytes: int = 0
    fragmentation_pct: float = 0.0


class CpuFlags(BaseModel):
    ZF: bool = False
    LT: bool = False
    GT: bool = False


class CpuState(BaseModel):
    pc_line: int
    cycle_count: int
    stage: PipelineStage
    instruction: str
    registers: dict[str, Union[int, str]] = Field(default_factory=dict)
    flags: CpuFlags = Field(default_factory=CpuFlags)
    line_time_us: float = 0.0


class TraceStep(BaseModel):
    step_index: int
    node_id: str
    file_path: str
    line: int
    event: TraceEvent
    operation_label: str
    ram: RamState
    cpu: CpuState


class BottleneckReport(BaseModel):
    node_id: str
    file_path: str
    line: int
    severity: SeverityLevel
    reason: str
    avg_time_us: float
    peak_alloc_bytes: int


class ExecutionTraceResponse(BaseModel):
    status: ExecutionStatus
    stdout: str
    stderr: str
    duration_ms: float
    sandbox_mode: SandboxMode
    steps: list[TraceStep] = Field(default_factory=list)
    bottlenecks: list[BottleneckReport] = Field(default_factory=list)


class AIChatRequest(BaseModel):
    question: str
    graph: CodeGraphResponse
    trace: Optional[ExecutionTraceResponse] = None
    selected_node_id: Optional[str] = None


class Citation(BaseModel):
    file_path: str
    line: int
    node_id: Optional[str] = None


class AIChatResponse(BaseModel):
    answer: str
    citations: list[Citation] = Field(default_factory=list)
    ai_mode: AIMode


# ---------------------------------------------------------------------------
# Frozen Gateway, Preset, WebSocket & Export Contracts
# ---------------------------------------------------------------------------


class InputFieldSchema(BaseModel):
    name: str
    label: str
    widget: InputWidgetType
    description: str = ""
    min: Optional[Union[int, float]] = None
    max: Optional[Union[int, float]] = None
    step: Optional[Union[int, float]] = None
    options: list[str] = Field(default_factory=list)
    item_format: Optional[str] = None
    allowed_ops: list[str] = Field(default_factory=list)


class PresetInputSchema(BaseModel):
    kind: PresetSchemaKind
    executable: bool = True
    fields: list[InputFieldSchema] = Field(default_factory=list)


class Preset(BaseModel):
    id: str
    title: str
    category: str
    language: LanguageName
    files: list[CodeFile]
    entry_file: str
    default_inputs: dict[str, Any] = Field(default_factory=dict)
    input_schema: PresetInputSchema
    description: str


class ExportRequest(BaseModel):
    format: Literal["html", "json"] = "html"
    title: str = "AURA CodeViz Report"
    graph: CodeGraphResponse
    trace: Optional[ExecutionTraceResponse] = None
    files: list[CodeFile] = Field(default_factory=list)
    svg_markup: Optional[str] = None


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded"] = "ok"
    service: str = "aura-codeviz-backend"
    version: str = "0.1.0"
    sandbox_modes: list[str] = Field(default_factory=list)
    docker_available: bool = False
    routes: dict[str, bool] = Field(default_factory=dict)


class WsStartedMessage(BaseModel):
    type: Literal["started"] = "started"
    sandbox_mode: SandboxMode
    entry_file: str


class WsTraceStepMessage(BaseModel):
    type: Literal["trace_step"] = "trace_step"
    step: TraceStep


class WsCompleteMessage(BaseModel):
    type: Literal["complete"] = "complete"
    trace: ExecutionTraceResponse


class WsErrorMessage(BaseModel):
    type: Literal["error"] = "error"
    message: str
    code: str = "execution_error"
    detail: Optional[str] = None


# ---------------------------------------------------------------------------
# Canonical Node ID Helpers (Shared by Analysis & Execution)
# ---------------------------------------------------------------------------

_KIND_SPECIFICITY: dict[str, int] = {
    "statement": 0,
    "call": 1,
    "branch": 2,
    "loop": 3,
    "function": 4,
    "class": 5,
    "module": 6,
    "external": 7,
}


def module_qualifier(file_path: str) -> str:
    """Return dotted module qualifier for a file path (e.g. 'db.py' -> 'db')."""
    normalized = file_path.replace("\\", "/").lstrip("./")
    p = PurePosixPath(normalized)
    without_ext = p.with_suffix("")
    return ".".join(without_ext.parts) if without_ext.parts else normalized


def make_node_id(
    file_path: str,
    kind: NodeKind,
    *,
    name: Optional[str] = None,
    start_line: int = 1,
) -> str:
    """Build deterministic GraphNode.id matching Eshan's analyzer & Punith's tracer."""
    normalized = file_path.replace("\\", "/").lstrip("./")
    if kind == "module":
        return normalized
    if kind == "external":
        return f"ext:{name or 'unknown'}"
    if kind in ("function", "class") and name:
        return f"{module_qualifier(normalized)}.{name}"
    return f"{normalized}:L{start_line}:{kind}"


def resolve_node_for_line(
    nodes: Sequence[GraphNode],
    file_path: str,
    line: int,
) -> str:
    """Map an executed (file_path, line) to the narrowest containing GraphNode.id."""
    normalized = file_path.replace("\\", "/").lstrip("./")
    candidates = [
        n
        for n in nodes
        if n.file_path.replace("\\", "/").lstrip("./") == normalized
        and n.start_line <= line <= n.end_line
    ]
    if not candidates:
        # Fallback to module node if present in that file, else deterministic statement ID.
        for n in nodes:
            if (
                n.file_path.replace("\\", "/").lstrip("./") == normalized
                and n.kind == "module"
            ):
                return n.id
        return make_node_id(normalized, "statement", start_line=line)

    candidates.sort(
        key=lambda n: (
            max(0, n.end_line - n.start_line),
            _KIND_SPECIFICITY.get(n.kind, 99),
            -n.start_line,
        )
    )
    return candidates[0].id
