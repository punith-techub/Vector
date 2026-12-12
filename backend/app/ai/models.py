"""Request/response models for Shashank's AI endpoints.

The frozen shared contracts (contracts/schemas.py) define AIChatRequest/AIChatResponse.
The remaining AI endpoints (/group, /bottlenecks, /explain-diff) are owned by the
Shashank track, so their payload models live here and only *reuse* the frozen types.
"""

from __future__ import annotations

from typing import Optional

from pydantic import BaseModel, Field

from contracts.schemas import (
    MAX_FILES_PER_REQUEST,
    AbstractionLevel,
    AIMode,
    Citation,
    CodeFile,
    CodeGraphResponse,
    ExecutionTraceResponse,
    SemanticGroup,
    SeverityLevel,
)


# ---------------------------------------------------------------------------
# POST /api/ai/group
# ---------------------------------------------------------------------------


class GroupRequest(BaseModel):
    graph: CodeGraphResponse
    abstraction_level: Optional[AbstractionLevel] = None


class GroupResponse(BaseModel):
    groups: list[SemanticGroup] = Field(default_factory=list)
    ai_mode: AIMode


# ---------------------------------------------------------------------------
# POST /api/ai/bottlenecks
# ---------------------------------------------------------------------------


class BottleneckAdviceRequest(BaseModel):
    trace: Optional[ExecutionTraceResponse] = None
    graph: Optional[CodeGraphResponse] = None
    selected_node_id: Optional[str] = None


class BottleneckAdvice(BaseModel):
    node_id: str
    file_path: str
    line: int
    severity: SeverityLevel
    title: str
    explanation: str
    suggestion: str


class BottleneckAdviceResponse(BaseModel):
    summary: str
    items: list[BottleneckAdvice] = Field(default_factory=list)
    citations: list[Citation] = Field(default_factory=list)
    ai_mode: AIMode


# ---------------------------------------------------------------------------
# POST /api/ai/explain-diff
# ---------------------------------------------------------------------------


class ExplainDiffRequest(BaseModel):
    original_files: list[CodeFile] = Field(default_factory=list, max_length=MAX_FILES_PER_REQUEST)
    modified_files: list[CodeFile] = Field(default_factory=list, max_length=MAX_FILES_PER_REQUEST)
    graph: Optional[CodeGraphResponse] = None
    baseline_trace: Optional[ExecutionTraceResponse] = None
    current_trace: Optional[ExecutionTraceResponse] = None


class LineRange(BaseModel):
    start: int
    end: int


class FileDiffSummary(BaseModel):
    file_path: str
    added: int = 0
    removed: int = 0
    changed_ranges: list[LineRange] = Field(default_factory=list)
    node_ids: list[str] = Field(default_factory=list)


class RuntimeDelta(BaseModel):
    baseline_status: str
    current_status: str
    baseline_steps: int
    current_steps: int
    steps_delta: int
    baseline_peak_bytes: int
    current_peak_bytes: int
    peak_bytes_delta: int
    baseline_duration_ms: float
    current_duration_ms: float
    duration_ms_delta: float


class ExplainDiffResponse(BaseModel):
    summary: str
    verdict: str = "unknown"  # improved | regressed | broke | fixed | neutral | unknown
    changed_files: list[FileDiffSummary] = Field(default_factory=list)
    runtime_delta: Optional[RuntimeDelta] = None
    citations: list[Citation] = Field(default_factory=list)
    ai_mode: AIMode
