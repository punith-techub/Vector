"""Thin google-genai wrapper used by every Smart AI service.

Design rules:
* google-genai is imported lazily so the FastAPI app always boots (and the
  deterministic fallback always works) even if the SDK is missing.
* Configuration is read from the environment on every call, so tests and
  operators can toggle GEMINI_API_KEY without restarting the process.
* Every failure mode (no key, no SDK, network/API error, timeout, empty or
  non-JSON output) raises GeminiUnavailable; callers then fall back to the
  deterministic graph/profiler answer. The API key is never logged.
"""

from __future__ import annotations

import concurrent.futures
import json
import logging
import os
import re
from typing import Any

logger = logging.getLogger("vector.ai.gemini")

DEFAULT_MODEL = "gemini-2.5-flash"
DEFAULT_TIMEOUT_SEC = 12.0
# Gemini 2.5 counts thinking tokens against this cap; too low truncates the JSON reply.
_MAX_OUTPUT_TOKENS = 8192

_EXECUTOR = concurrent.futures.ThreadPoolExecutor(max_workers=4, thread_name_prefix="vector-gemini")
_FENCE_RE = re.compile(r"^\s*```(?:json)?\s*|\s*```\s*$", re.IGNORECASE)


class GeminiUnavailable(RuntimeError):
    """Raised whenever a live Gemini answer cannot be produced."""


def _api_key() -> str:
    return os.getenv("GEMINI_API_KEY", "").strip()


def is_configured() -> bool:
    """True when a Gemini API key is present in the environment."""
    return bool(_api_key())


def model_name() -> str:
    return os.getenv("GEMINI_MODEL", "").strip() or DEFAULT_MODEL


def timeout_seconds() -> float:
    raw = os.getenv("GEMINI_TIMEOUT_SEC", "").strip()
    try:
        value = float(raw) if raw else DEFAULT_TIMEOUT_SEC
    except ValueError:
        value = DEFAULT_TIMEOUT_SEC
    return min(max(value, 1.0), 60.0)


def _parse_json_object(text: str) -> dict[str, Any]:
    cleaned = _FENCE_RE.sub("", text.strip())
    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError:
        # Some responses wrap the object in prose; take the outermost {...} span.
        start, end = cleaned.find("{"), cleaned.rfind("}")
        if start == -1 or end <= start:
            raise GeminiUnavailable("Gemini returned non-JSON output") from None
        try:
            parsed = json.loads(cleaned[start : end + 1])
        except json.JSONDecodeError as exc:
            raise GeminiUnavailable("Gemini returned non-JSON output") from exc
    if not isinstance(parsed, dict):
        raise GeminiUnavailable("Gemini returned JSON that is not an object")
    return parsed


def _call_gemini(api_key: str, system_instruction: str, prompt: str, timeout_ms: int) -> str:
    from google import genai  # lazy: keeps the app bootable without the SDK
    from google.genai import types

    client = genai.Client(api_key=api_key, http_options=types.HttpOptions(timeout=timeout_ms))
    response = client.models.generate_content(
        model=model_name(),
        contents=prompt,
        config=types.GenerateContentConfig(
            system_instruction=system_instruction,
            temperature=0.2,
            response_mime_type="application/json",
            max_output_tokens=_MAX_OUTPUT_TOKENS,
        ),
    )
    return response.text or ""


def generate_json(system_instruction: str, prompt: str) -> dict[str, Any]:
    """Ask Gemini for a JSON object. Raises GeminiUnavailable on any failure."""
    api_key = _api_key()
    if not api_key:
        raise GeminiUnavailable("GEMINI_API_KEY is not set")
    try:
        import google.genai  # noqa: F401
    except ImportError as exc:
        raise GeminiUnavailable("google-genai SDK is not installed") from exc

    timeout = timeout_seconds()
    future = _EXECUTOR.submit(_call_gemini, api_key, system_instruction, prompt, int(timeout * 1000))
    try:
        # Small grace period on top of the HTTP timeout so the SDK can raise first.
        text = future.result(timeout=timeout + 2.0)
    except concurrent.futures.TimeoutError as exc:
        future.cancel()
        logger.warning("Gemini call timed out after %.1fs; using deterministic fallback", timeout)
        raise GeminiUnavailable("Gemini request timed out") from exc
    except Exception as exc:  # SDK/network/API errors of any type
        logger.warning("Gemini call failed (%s); using deterministic fallback", type(exc).__name__)
        raise GeminiUnavailable(f"Gemini request failed: {type(exc).__name__}") from exc

    if not text.strip():
        raise GeminiUnavailable("Gemini returned an empty response")
    return _parse_json_object(text)
