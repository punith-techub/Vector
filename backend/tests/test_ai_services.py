"""Tests for Shashank's Smart AI track: context packer, Gemini fallback, citations and routes."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
_BACKEND_ROOT = Path(__file__).resolve().parents[1]
for p in (str(_PROJECT_ROOT), str(_BACKEND_ROOT)):
    if p not in sys.path:
        sys.path.insert(0, p)

from app.ai import gemini_client  # noqa: E402
from app.ai.context_packer import (  # noqa: E402
    DEFAULT_MAX_CHARS,
    GROUNDING_RULE,
    MAX_SNIPPET_LINES,
    pack_context,
    serialize_context,
    validate_citations,
)
from app.ai.grouping_service import fallback_groups  # noqa: E402
from app.main import app  # noqa: E402
from contracts.sample_fixtures import (  # noqa: E402
    SAMPLE_BINARY_SEARCH_GRAPH,
    SAMPLE_BINARY_SEARCH_TRACE,
    SAMPLE_C_HEAP_GRAPH,
    SAMPLE_C_HEAP_TRACE,
    SAMPLE_ORDER_APP_GRAPH,
    SAMPLE_ORDER_APP_TRACE,
)
from contracts.schemas import (  # noqa: E402
    AIChatResponse,
    CodeGraphResponse,
    ExecutionTraceResponse,
    GraphNode,
)

client = TestClient(app)


@pytest.fixture(autouse=True)
def _no_gemini_key(monkeypatch: pytest.MonkeyPatch) -> None:
    """Never let a developer's backend/.env key turn these into live network tests."""
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)


@pytest.fixture(scope="module")
def order_app_live() -> tuple[dict, CodeGraphResponse, ExecutionTraceResponse]:
    """Real multi-file sample: the 4-file Order App preset analyzed and executed end to end."""
    presets = {p["id"]: p for p in client.get("/api/presets").json()}
    preset = presets["order-transaction-app"]
    graph_resp = client.post(
        "/api/analyze",
        json={"files": preset["files"], "entry_file": preset["entry_file"], "abstraction_level": 3},
    )
    assert graph_resp.status_code == 200
    graph = CodeGraphResponse.model_validate(graph_resp.json())
    trace_resp = client.post(
        "/api/execute",
        json={
            "language": "python",
            "files": preset["files"],
            "entry_file": preset["entry_file"],
            "inputs": preset["default_inputs"],
            "graph_nodes": [n.model_dump() for n in graph.nodes],
        },
    )
    assert trace_resp.status_code == 200
    trace = ExecutionTraceResponse.model_validate(trace_resp.json())
    return preset, graph, trace


def _assert_citations_grounded(citations: list[dict], graph: CodeGraphResponse) -> None:
    by_id = {n.id: n for n in graph.nodes}
    assert citations, "expected at least one citation"
    for cite in citations:
        node = by_id.get(cite["node_id"])
        assert node is not None, f"citation references unknown node {cite['node_id']!r}"
        assert cite["file_path"] == node.file_path
        assert node.start_line <= cite["line"] <= node.end_line


# ---------------------------------------------------------------------------
# Context packer & zero guess
# ---------------------------------------------------------------------------


def test_context_packer_compact_and_preserves_exact_node_ids_on_fixture() -> None:
    graph = SAMPLE_ORDER_APP_GRAPH
    context = pack_context(graph, SAMPLE_ORDER_APP_TRACE, "pricing.compute_order_total", "Which modules depend on pricing?")
    payload = serialize_context(context)
    assert len(payload) < DEFAULT_MAX_CHARS
    graph_ids = {n.id for n in graph.nodes}
    packed_ids = [n["id"] for n in context["nodes"]]
    assert packed_ids and set(packed_ids) <= graph_ids
    assert packed_ids[0] == "pricing.compute_order_total"  # selected node first
    assert context["grounding_rule"] == GROUNDING_RULE
    assert set(context["impact"]["upstream"]) <= graph_ids
    assert len(context["bottlenecks"]) <= 5
    for edge in context["edges"]:
        assert edge[0] in graph_ids and edge[2] in graph_ids


def test_context_packer_compact_on_live_multi_file_sample(order_app_live) -> None:
    _, graph, trace = order_app_live
    assert len({n.file_path for n in graph.nodes}) == 4
    context = pack_context(graph, trace, "db.save_order", "What breaks if I edit this function?")
    assert len(serialize_context(context)) < 6000
    assert {n["id"] for n in context["nodes"]} <= {n.id for n in graph.nodes}
    assert "db.save_order" in {n["id"] for n in context["nodes"]}


def test_context_packer_caps_snippets_at_60_lines_and_respects_tiny_budgets() -> None:
    big = "\n".join(f"    x{i} = {i}" for i in range(200))
    nodes = [
        GraphNode(id="big.py", label="big.py", kind="module", file_path="big.py", start_line=1, end_line=205),
        GraphNode(
            id="big.huge", label="huge()", kind="function", file_path="big.py", start_line=2, end_line=203,
            parent_id="big.py", code_snippet="def huge():\n" + big,
        ),
    ]
    graph = CodeGraphResponse(
        project_id="big", language="python", root_node_id="big.py", nodes=nodes, edges=[], groups=[], impact_map={}
    )
    context = pack_context(graph, None, "big.huge", max_chars=20000)
    code = next(n["code"] for n in context["nodes"] if n["id"] == "big.huge")
    assert len(code.splitlines()) <= MAX_SNIPPET_LINES
    tiny = pack_context(graph, None, "big.huge", max_chars=900)
    assert len(serialize_context(tiny)) <= 900


def test_validate_citations_drops_invented_links_and_normalizes() -> None:
    graph = SAMPLE_ORDER_APP_GRAPH
    raw = [
        {"file_path": "api.py", "line": 6, "node_id": "api.handle_create_order"},  # valid
        {"file_path": "ghost.py", "line": 3, "node_id": "ghost.fn"},  # invented node
        {"file_path": "db.py", "line": 9999},  # line outside the file
        {"file_path": "pricing.py", "line": 9},  # valid by file+line -> resolved node
        {"node_id": "auth.verify_token"},  # node only -> start line
        "not-a-dict",
    ]
    cites = validate_citations(raw, graph)
    ids = [c.node_id for c in cites]
    assert "ghost.fn" not in ids
    assert ids[0] == "api.handle_create_order"
    assert all(c.node_id in {n.id for n in graph.nodes} for c in cites)
    assert any(c.file_path == "pricing.py" and c.line == 9 for c in cites)
    assert any(c.node_id == "auth.verify_token" for c in cites)
    assert len(cites) == 3


# ---------------------------------------------------------------------------
# AI fallback guarantee (no GEMINI_API_KEY)
# ---------------------------------------------------------------------------


def test_health_reports_ai_router_mounted() -> None:
    assert client.get("/api/health").json()["routes"]["ai"] is True


@pytest.mark.parametrize(
    ("question", "selected", "expect_in_answer"),
    [
        ("Explain customer-transaction flow", None, "handle_create_order"),
        ("Which modules depend on pricing?", None, "api.py"),
        ("What breaks if I edit this function?", "db.save_order", "Upstream"),
        ("Why is this line slow or using high RAM?", None, "Performance"),
    ],
)
def test_chat_fallback_returns_grounded_citations(question, selected, expect_in_answer) -> None:
    resp = client.post(
        "/api/ai/chat",
        json={
            "question": question,
            "graph": SAMPLE_ORDER_APP_GRAPH.model_dump(),
            "trace": SAMPLE_ORDER_APP_TRACE.model_dump(),
            "selected_node_id": selected,
        },
    )
    assert resp.status_code == 200
    body = AIChatResponse.model_validate(resp.json())
    assert body.ai_mode == "deterministic_fallback"
    assert expect_in_answer in body.answer
    _assert_citations_grounded(resp.json()["citations"], SAMPLE_ORDER_APP_GRAPH)


def test_chat_fallback_on_live_order_app(order_app_live) -> None:
    _, graph, trace = order_app_live
    resp = client.post(
        "/api/ai/chat",
        json={"question": "Which modules depend on pricing?", "graph": graph.model_dump(), "trace": trace.model_dump()},
    )
    assert resp.status_code == 200
    assert resp.json()["ai_mode"] == "deterministic_fallback"
    assert "api.py" in resp.json()["answer"]
    _assert_citations_grounded(resp.json()["citations"], graph)


def _analyze_preset(preset_id: str) -> CodeGraphResponse:
    preset = {p["id"]: p for p in client.get("/api/presets").json()}[preset_id]
    resp = client.post("/api/analyze", json={"files": preset["files"], "entry_file": preset["entry_file"]})
    return CodeGraphResponse.model_validate(resp.json())


def test_ps02_api_to_database_flow_question(order_app_live) -> None:
    _, graph, _ = order_app_live
    resp = client.post("/api/ai/chat", json={"question": "How does data flow from the API to the database?", "graph": graph.model_dump()})
    answer = resp.json()["answer"]
    assert answer.index("handle_create_order") < answer.index("save_order")
    assert "database" in answer
    _assert_citations_grounded(resp.json()["citations"], graph)


@pytest.mark.parametrize("question", [
    "What are the dependencies of the COBOL program?",
    "What does the cobol program rely on?",
])
def test_ps02_cobol_program_dependencies_question(question) -> None:
    graph = _analyze_preset("enterprise-multilang")
    resp = client.post("/api/ai/chat", json={"question": question, "graph": graph.model_dump()})
    body = resp.json()
    assert body["answer"].startswith("Impact of editing"), body["answer"][:120]
    assert "payroll.cob" in body["answer"]
    assert "Downstream" in body["answer"] and "AUDITLOG" in body["answer"]
    cited = {c["file_path"] for c in body["citations"]}
    assert cited == {"payroll.cob"}
    _assert_citations_grounded(body["citations"], graph)


def test_workflow_starts_at_entry_even_when_another_node_is_selected() -> None:
    resp = client.post(
        "/api/ai/chat",
        json={
            "question": "Explain customer-transaction flow",
            "graph": SAMPLE_ORDER_APP_GRAPH.model_dump(),
            "selected_node_id": "db.save_order",  # incidental selection (e.g. a bottleneck click)
        },
    )
    answer = resp.json()["answer"]
    assert answer.index("handle_create_order") < answer.index("save_order")
    assert "1. `handle_create_order" in answer


def test_workflow_honours_this_function() -> None:
    resp = client.post(
        "/api/ai/chat",
        json={
            "question": "Walk me through the flow of this function",
            "graph": SAMPLE_ORDER_APP_GRAPH.model_dump(),
            "selected_node_id": "pricing.compute_order_total",
        },
    )
    assert "starting at `compute_order_total" in resp.json()["answer"]


def test_chat_without_trace_and_blank_question_still_answers() -> None:
    resp = client.post("/api/ai/chat", json={"question": "", "graph": SAMPLE_BINARY_SEARCH_GRAPH.model_dump()})
    assert resp.status_code == 200
    assert resp.json()["ai_mode"] == "deterministic_fallback"
    _assert_citations_grounded(resp.json()["citations"], SAMPLE_BINARY_SEARCH_GRAPH)


def test_group_fallback_names_existing_groups_only(order_app_live) -> None:
    _, graph, _ = order_app_live
    resp = client.post("/api/ai/group", json={"graph": graph.model_dump()})
    assert resp.status_code == 200
    body = resp.json()
    assert body["ai_mode"] == "deterministic_fallback"
    graph_ids = {n.id for n in graph.nodes}
    labels = {g["id"]: g["label"] for g in body["groups"]}
    assert set(labels) == {g.id for g in graph.groups}
    assert "Data Storage" in labels["grp-db"]
    assert "Security & Auth" in labels["grp-auth"]
    assert "Security" not in labels["grp-api"]  # handle_create_order(user_token, ...) is not an auth role
    assert "Order Handling" in labels["grp-api"]
    for group in body["groups"]:
        assert set(group["node_ids"]) <= graph_ids
        assert group["description"].endswith(".")


def test_group_fallback_derives_groups_when_analyzer_has_none() -> None:
    graph = SAMPLE_BINARY_SEARCH_GRAPH.model_copy(update={"groups": []})
    groups = fallback_groups(graph, 1)
    assert groups and all(g.abstraction_level == 1 for g in groups)
    assert {i for g in groups for i in g.node_ids} == {n.id for n in graph.nodes}


def test_bottlenecks_fallback_explains_and_suggests_fixes() -> None:
    resp = client.post(
        "/api/ai/bottlenecks",
        json={"graph": SAMPLE_ORDER_APP_GRAPH.model_dump(), "trace": SAMPLE_ORDER_APP_TRACE.model_dump()},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["ai_mode"] == "deterministic_fallback"
    assert body["items"] and all(item["suggestion"] for item in body["items"])
    _assert_citations_grounded(body["citations"], SAMPLE_ORDER_APP_GRAPH)


def test_bottlenecks_detects_c_heap_leaks_and_fragmentation() -> None:
    resp = client.post(
        "/api/ai/bottlenecks",
        json={"graph": SAMPLE_C_HEAP_GRAPH.model_dump(), "trace": SAMPLE_C_HEAP_TRACE.model_dump()},
    )
    assert resp.status_code == 200
    titles = {item["title"] for item in resp.json()["items"]}
    # The frozen C heap fixture leaks 'p1' and 'p4 (calloc)' and peaks at 50% fragmentation.
    assert any(b.status == "leaked" for b in SAMPLE_C_HEAP_TRACE.steps[-1].ram.heap_blocks)
    assert "Memory leak" in titles
    assert "Heap fragmentation" in titles
    assert "Repeated realloc copy/move" in titles


def test_bottlenecks_without_trace_asks_to_run() -> None:
    resp = client.post("/api/ai/bottlenecks", json={"graph": SAMPLE_BINARY_SEARCH_GRAPH.model_dump()})
    assert resp.status_code == 200
    assert "Run the sandbox" in resp.json()["summary"]


def test_explain_diff_maps_changed_lines_to_nodes_and_runtime_delta(order_app_live) -> None:
    preset, graph, trace = order_app_live
    modified = [dict(f) for f in preset["files"]]
    pricing = next(f for f in modified if f["path"] == "pricing.py")
    lines = pricing["content"].splitlines()
    target = next(i for i, line in enumerate(lines) if "return" in line and i > 8)
    lines[target] = lines[target] + "  # edited"
    pricing["content"] = "\n".join(lines) + "\n"
    faster = trace.model_copy(update={"steps": trace.steps[:-5], "duration_ms": trace.duration_ms / 2})

    resp = client.post(
        "/api/ai/explain-diff",
        json={
            "original_files": preset["files"],
            "modified_files": modified,
            "graph": graph.model_dump(),
            "baseline_trace": trace.model_dump(),
            "current_trace": faster.model_dump(),
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["ai_mode"] == "deterministic_fallback"
    assert len(body["changed_files"]) == 1
    changed = body["changed_files"][0]
    assert changed["file_path"] == "pricing.py"
    assert changed["changed_ranges"][0]["start"] == target + 1
    assert "pricing.compute_order_total" in changed["node_ids"]
    assert body["runtime_delta"]["steps_delta"] == -5
    assert body["verdict"] == "improved"
    _assert_citations_grounded(body["citations"], graph)


def test_explain_diff_detects_broken_run() -> None:
    files = [{"path": "binary_search.py", "content": "x = 1\n"}]
    broken = SAMPLE_BINARY_SEARCH_TRACE.model_copy(update={"status": "error", "stderr": "IndexError: list index out of range"})
    resp = client.post(
        "/api/ai/explain-diff",
        json={
            "original_files": files,
            "modified_files": [{"path": "binary_search.py", "content": "x = 2\n"}],
            "baseline_trace": SAMPLE_BINARY_SEARCH_TRACE.model_dump(),
            "current_trace": broken.model_dump(),
        },
    )
    assert resp.status_code == 200
    assert resp.json()["verdict"] == "broke"
    assert "IndexError" in resp.json()["summary"]


def test_invalid_payload_is_422_not_500() -> None:
    assert client.post("/api/ai/chat", json={"question": "hi"}).status_code == 422


# ---------------------------------------------------------------------------
# Gemini path (SDK mocked -- no network)
# ---------------------------------------------------------------------------


def test_gemini_failure_falls_back(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")

    def boom(*_args, **_kwargs):
        raise gemini_client.GeminiUnavailable("simulated timeout")

    monkeypatch.setattr(gemini_client, "generate_json", boom)
    for path, payload in (
        ("/api/ai/chat", {"question": "Explain customer-transaction flow", "graph": SAMPLE_ORDER_APP_GRAPH.model_dump()}),
        ("/api/ai/group", {"graph": SAMPLE_ORDER_APP_GRAPH.model_dump()}),
        ("/api/ai/bottlenecks", {"graph": SAMPLE_ORDER_APP_GRAPH.model_dump(), "trace": SAMPLE_ORDER_APP_TRACE.model_dump()}),
    ):
        resp = client.post(path, json=payload)
        assert resp.status_code == 200, path
        assert resp.json()["ai_mode"] == "deterministic_fallback", path


def test_gemini_answer_citations_are_filtered(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    captured: dict[str, str] = {}

    def fake(system: str, prompt: str) -> dict:
        captured["system"], captured["prompt"] = system, prompt
        return {
            "answer": "Orders flow from handle_create_order [api.py:6] into a made-up cache [cache.py:1].",
            "citations": [
                {"file_path": "api.py", "line": 6, "node_id": "api.handle_create_order"},
                {"file_path": "cache.py", "line": 1, "node_id": "cache.get"},
            ],
        }

    monkeypatch.setattr(gemini_client, "generate_json", fake)
    resp = client.post(
        "/api/ai/chat",
        json={"question": "Explain customer-transaction flow", "graph": SAMPLE_ORDER_APP_GRAPH.model_dump()},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["ai_mode"] == "gemini"
    assert [c["node_id"] for c in body["citations"]] == ["api.handle_create_order"]
    assert GROUNDING_RULE in captured["system"]
    assert len(captured["prompt"]) < 8000  # packed context, never raw files


def test_gemini_answer_without_valid_citations_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setattr(
        gemini_client,
        "generate_json",
        lambda *_a, **_k: {"answer": "It uses Redis.", "citations": [{"file_path": "redis.py", "line": 1}]},
    )
    resp = client.post("/api/ai/chat", json={"question": "Explain the flow", "graph": SAMPLE_ORDER_APP_GRAPH.model_dump()})
    assert resp.status_code == 200
    assert resp.json()["ai_mode"] == "deterministic_fallback"
    assert "Redis" not in resp.json()["answer"]


def test_gemini_group_cannot_change_membership(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    first = SAMPLE_ORDER_APP_GRAPH.groups[0]
    monkeypatch.setattr(
        gemini_client,
        "generate_json",
        lambda *_a, **_k: {"groups": [{"id": first.id, "label": "Checkout API", "description": "Handles requests.",
                                       "node_ids": ["invented.node"]}]},
    )
    resp = client.post("/api/ai/group", json={"graph": SAMPLE_ORDER_APP_GRAPH.model_dump()})
    body = resp.json()
    assert body["ai_mode"] == "gemini"
    renamed = next(g for g in body["groups"] if g["id"] == first.id)
    assert renamed["label"] == "Checkout API"
    assert renamed["node_ids"] == first.node_ids


def test_gemini_client_without_key_raises_unavailable() -> None:
    assert gemini_client.is_configured() is False
    with pytest.raises(gemini_client.GeminiUnavailable):
        gemini_client.generate_json("system", "prompt")
