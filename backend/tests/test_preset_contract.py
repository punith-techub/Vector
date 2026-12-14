"""Contract tests for the per-preset trace step budget (Preset.max_steps)."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest
from pydantic import ValidationError

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))

from contracts.schemas import CodeFile, Preset, PresetInputSchema


def _preset(**extra: object) -> Preset:
    return Preset(
        id="p",
        title="P",
        category="c",
        language="python",
        files=[CodeFile(path="main.py", content="print(1)\n")],
        entry_file="main.py",
        input_schema=PresetInputSchema(kind="analysis_only"),
        description="d",
        **extra,
    )


def test_preset_max_steps_defaults_to_400() -> None:
    assert _preset().max_steps == 400


def test_preset_max_steps_accepts_up_to_5000_and_rejects_above() -> None:
    assert _preset(max_steps=5000).max_steps == 5000
    with pytest.raises(ValidationError):
        _preset(max_steps=6000)
    with pytest.raises(ValidationError):
        _preset(max_steps=0)
