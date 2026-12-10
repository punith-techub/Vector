"""Extensible language adapter registry with extension and dropdown resolution."""

from __future__ import annotations

from pathlib import PurePosixPath
from typing import Optional

from contracts.schemas import CodeFile, LanguageName

from app.analyzer.base_adapter import BaseLanguageAdapter
from app.analyzer.c_adapter import CAdapter
from app.analyzer.cobol_adapter import CobolAdapter
from app.analyzer.fortran_adapter import FortranAdapter
from app.analyzer.java_adapter import JavaAdapter
from app.analyzer.python_adapter import PythonAdapter

_EXTENSION_MAP: dict[str, LanguageName] = {
    ".py": "python",
    ".c": "c",
    ".h": "c",
    ".java": "java",
    ".f90": "fortran",
    ".f": "fortran",
    ".f95": "fortran",
    ".f03": "fortran",
    ".cob": "cobol",
    ".cbl": "cobol",
}

_ADAPTERS: dict[LanguageName, BaseLanguageAdapter] = {
    "python": PythonAdapter(),
    "c": CAdapter(),
    "java": JavaAdapter(),
    "fortran": FortranAdapter(),
    "cobol": CobolAdapter(),
}


def supported_languages() -> tuple[LanguageName, ...]:
    """Return all registered language names."""
    return tuple(_ADAPTERS.keys())


def detect_file_language(file_obj: CodeFile, requested_language: str = "auto") -> LanguageName:
    """Resolve language from file override, extension, or requested dropdown value."""
    if file_obj.language and file_obj.language in _ADAPTERS:
        return file_obj.language
    ext = PurePosixPath(file_obj.path.replace("\\", "/")).suffix.lower()
    if ext in _EXTENSION_MAP:
        return _EXTENSION_MAP[ext]
    req = (requested_language or "").strip().lower()
    if req in _ADAPTERS:
        return req  # type: ignore[return-value]
    return "python"


def get_adapter(language: str) -> BaseLanguageAdapter:
    """Return the registered adapter for a language (defaults to PythonAdapter)."""
    key = (language or "python").strip().lower()
    return _ADAPTERS.get(key, _ADAPTERS["python"])  # type: ignore[arg-type]


def register_adapter(language: LanguageName, adapter: BaseLanguageAdapter) -> None:
    """Register or override a language adapter."""
    _ADAPTERS[language] = adapter
    for ext in adapter.extensions:
        _EXTENSION_MAP[ext.lower()] = language
