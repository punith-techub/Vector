"""Static analysis and NetworkX dependency impact API routes."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from contracts.schemas import AnalyzeRequest, CodeFile, CodeGraphResponse, ImpactEntry

from app.analyzer.graph_builder import build_code_graph
from app.analyzer.impact_engine import compute_node_impact

router = APIRouter(tags=["analyze"])


class ImpactRequest(BaseModel):
    """Request payload for single-node upstream/downstream impact lookup."""

    node_id: str
    files: list[CodeFile] = []
    entry_file: Optional[str] = None
    language: str = "auto"
    graph: Optional[CodeGraphResponse] = None


@router.post("/api/analyze", response_model=CodeGraphResponse)
def api_analyze(request: AnalyzeRequest) -> CodeGraphResponse:
    """Analyze source files with Tree-sitter + LanguageAdapters and build NetworkX CodeGraph."""
    return build_code_graph(request)


@router.post("/api/analyze/impact", response_model=ImpactEntry)
def api_analyze_impact(request: ImpactRequest) -> ImpactEntry:
    """Compute or look up upstream/downstream NetworkX impact for a target GraphNode."""
    graph = request.graph or build_code_graph(
        AnalyzeRequest(
            files=request.files,
            entry_file=request.entry_file,
            language=request.language,
            abstraction_level=3,
        )
    )
    entry = compute_node_impact(graph, request.node_id)
    if entry is None:
        raise HTTPException(status_code=404, detail=f"Node '{request.node_id}' not found")
    return entry
