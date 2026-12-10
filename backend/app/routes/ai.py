"""Shashank's Gemini Smart AI router (auto-mounted by backend/app/main.py via guarded import).

POST /api/ai/chat          -> AIChatResponse          (natural-language Q&A with citations)
POST /api/ai/group         -> GroupResponse           (student-friendly SemanticGroup names)
POST /api/ai/bottlenecks   -> BottleneckAdviceResponse (slow lines, quadratic loops, leaks + fixes)
POST /api/ai/explain-diff  -> ExplainDiffResponse     (how a code edit improved or broke behaviour)

Every endpoint answers HTTP 200 even when GEMINI_API_KEY is unset or Gemini fails/times
out: the services fall back to grounded templates with ai_mode='deterministic_fallback'.
Handlers are sync `def`s so FastAPI runs the blocking Gemini call in its threadpool.
"""

from __future__ import annotations

from fastapi import APIRouter

from contracts.schemas import AIChatRequest, AIChatResponse

from app.ai import bottleneck_advisor, grouping_service, qa_service
from app.ai.models import (
    BottleneckAdviceRequest,
    BottleneckAdviceResponse,
    ExplainDiffRequest,
    ExplainDiffResponse,
    GroupRequest,
    GroupResponse,
)

router = APIRouter(prefix="/api/ai", tags=["ai"])


@router.post("/chat", response_model=AIChatResponse)
def ai_chat(request: AIChatRequest) -> AIChatResponse:
    """Answer workflow, impact, performance and language questions with clickable citations."""
    return qa_service.answer(request)


@router.post("/group", response_model=GroupResponse)
def ai_group(request: GroupRequest) -> GroupResponse:
    """Assign clean student-friendly names and 1-line summaries to SemanticGroups."""
    return grouping_service.group(request)


@router.post("/bottlenecks", response_model=BottleneckAdviceResponse)
def ai_bottlenecks(request: BottleneckAdviceRequest) -> BottleneckAdviceResponse:
    """Explain slow lines, quadratic loops and memory leaks, and suggest concrete fixes."""
    return bottleneck_advisor.advise(request)


@router.post("/explain-diff", response_model=ExplainDiffResponse)
def ai_explain_diff(request: ExplainDiffRequest) -> ExplainDiffResponse:
    """Summarize how a user's code edit improved or broke behaviour."""
    return qa_service.explain_diff(request)
