"""Chess Engine Lab preset: move-generation correctness (perft) and search behaviour."""

from __future__ import annotations

import importlib
import sys
from pathlib import Path

import pytest

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
_BACKEND_ROOT = Path(__file__).resolve().parents[1]
for _p in (str(_PROJECT_ROOT), str(_BACKEND_ROOT)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from contracts.schemas import AnalyzeRequest, ExecuteRequest
from app.analyzer.graph_builder import build_code_graph
from app.presets import get_preset, is_trusted_preset_source
from app.sandbox.runner import execute_code

START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
KIWIPETE = "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"


@pytest.fixture(scope="module")
def engine(tmp_path_factory):
    """Import the preset's engine modules (not main.py, which reads __INPUTS__) from a temp dir."""
    preset = get_preset("chess-engine")
    assert preset is not None
    folder = tmp_path_factory.mktemp("chess")
    for f in preset.files:
        (folder / f.path).write_text(f.content, encoding="utf-8")
    names = ("board", "movegen", "evaluate", "search")
    saved = {n: sys.modules.pop(n) for n in names if n in sys.modules}
    sys.path.insert(0, str(folder))
    try:
        mods = {n: importlib.import_module(n) for n in names}
        yield mods
    finally:
        sys.path.remove(str(folder))
        for n in names:
            sys.modules.pop(n, None)
        sys.modules.update(saved)


@pytest.mark.parametrize(
    ("fen", "expected"),
    [
        (START, [20, 400, 8902]),
        (KIWIPETE, [48, 2039]),  # castling, en passant, promotions, pins
        ("8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", [14, 191, 2812]),  # en passant edge cases
        ("r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", [6, 264]),  # promotions
        ("rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", [44, 1486]),
    ],
)
def test_perft_matches_published_counts(engine, fen, expected) -> None:
    pos = engine["board"].parse_fen(fen)
    assert [engine["movegen"].perft(pos, d) for d in range(1, len(expected) + 1)] == expected


@pytest.mark.parametrize(
    ("fen", "depth", "best"),
    [
        ("r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4", 2, "h5f7"),  # Scholar's mate
        ("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", 2, "a1a8"),  # back-rank mate
        ("rnb1kbnr/pppp1ppp/8/4p3/4P2q/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3", 2, "f3h4"),  # free queen
    ],
)
def test_search_finds_tactics(engine, fen, depth, best) -> None:
    move, score, stats = engine["search"].best_move(engine["board"].parse_fen(fen), depth)
    assert engine["board"].square_name(move[0]) + engine["board"].square_name(move[1]) + move[2] == best
    assert stats["nodes"] > 0


def test_search_reports_mate_score(engine) -> None:
    pos = engine["board"].parse_fen("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1")
    _, score, _ = engine["search"].best_move(pos, 2)
    assert score >= engine["search"].MATE - 10


def _run(inputs: dict) -> tuple[str, str]:
    preset = get_preset("chess-engine")
    assert preset is not None
    trace = execute_code(
        ExecuteRequest(
            language="python", files=preset.files, entry_file=preset.entry_file,
            inputs={**preset.default_inputs, **inputs}, max_steps=preset.max_steps,
        )
    )
    assert trace.status == "ok", trace.stderr
    assert 0 < len(trace.steps) <= preset.max_steps
    return trace.stdout, trace.stderr


def test_preset_is_trusted_and_executes_in_sandbox_harness() -> None:
    preset = get_preset("chess-engine")
    assert preset is not None and preset.max_steps == 500
    assert is_trusted_preset_source(preset.files, preset.entry_file, "python")
    stdout, stderr = _run({})
    assert "Best move: h5f7  (mate in 1)" in stdout
    assert "[TRACE_TRUNCATED]" in stderr  # search keeps running after the trace budget


def test_preset_perft_self_play_and_validation_modes() -> None:
    stdout, _ = _run({"fen": KIWIPETE, "mode": "perft", "depth": 2})
    assert "perft(1) = 48" in stdout and "perft(2) = 2039" in stdout
    stdout, _ = _run({"fen": START, "mode": "self_play", "plies": 4, "depth": 1})
    assert "1. " in stdout and "4. " in stdout
    stdout, _ = _run({"fen": "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"})
    assert "No legal moves: stalemate" in stdout
    stdout, _ = _run({"fen": "8/8/8/8/8/8/8/8 w - - 0 1"})
    assert "Invalid position: each side needs exactly one king" in stdout


def test_chess_graph_has_cross_module_calls() -> None:
    preset = get_preset("chess-engine")
    assert preset is not None
    graph = build_code_graph(AnalyzeRequest(files=preset.files, entry_file=preset.entry_file, abstraction_level=2))
    targets = {e.target for e in graph.edges if e.kind == "calls"}
    assert {"board.parse_fen", "movegen.legal_moves", "search.best_move", "evaluate.evaluate"} <= targets
