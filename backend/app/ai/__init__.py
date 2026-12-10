"""Shashank's Smart AI package for Vector Phase-1.

Modules:
    gemini_client      -- thin, lazily-imported google-genai wrapper with hard timeouts
    context_packer     -- anti-hallucination context packing + citation validation
    grouping_service   -- SemanticGroup naming (POST /api/ai/group)
    qa_service         -- natural-language Q&A and code-diff explanation
                          (POST /api/ai/chat, POST /api/ai/explain-diff)
    bottleneck_advisor -- slow-line / quadratic-loop / leak diagnostics
                          (POST /api/ai/bottlenecks)
    models             -- request/response models for the AI endpoints that are
                          not part of the frozen shared contracts

Every service returns a grounded deterministic answer (ai_mode="deterministic_fallback")
whenever GEMINI_API_KEY is unset or the Gemini call fails, times out, or returns
ungrounded output.
"""

__all__ = [
    "bottleneck_advisor",
    "context_packer",
    "gemini_client",
    "grouping_service",
    "models",
    "qa_service",
]
