"""Unit and API tests for Eshan's multi-language Tree-sitter + NetworkX analyzer."""

from __future__ import annotations

import sys
from pathlib import Path

from fastapi.testclient import TestClient

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))
if str(_PROJECT_ROOT / "backend") not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT / "backend"))

from app.analyzer.registry import detect_file_language, get_adapter, supported_languages
from app.main import app
from app.presets import get_preset
from contracts.schemas import CodeFile, make_node_id

client = TestClient(app)


def test_supported_languages_and_extension_detection() -> None:
    assert set(supported_languages()) == {"python", "c", "java", "fortran", "cobol"}
    assert detect_file_language(CodeFile(path="app.py", content="")) == "python"
    assert detect_file_language(CodeFile(path="heap.c", content="")) == "c"
    assert detect_file_language(CodeFile(path="OrderService.java", content="")) == "java"
    assert detect_file_language(CodeFile(path="matrix.f90", content="")) == "fortran"
    assert detect_file_language(CodeFile(path="payroll.cob", content="")) == "cobol"


def test_multifile_python_order_app_and_impact() -> None:
    preset = get_preset("order-transaction-app")
    assert preset is not None

    resp = client.post(
        "/api/analyze",
        json={
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "language": "python",
            "abstraction_level": 3,
        },
    )
    assert resp.status_code == 200
    data = resp.json()

    edge_kinds = {e["kind"] for e in data["edges"]}
    assert "imports" in edge_kinds
    assert "calls" in edge_kinds
    assert "uses_db" in edge_kinds

    assert "db.save_order" in data["impact_map"]
    assert "api.py" in data["impact_map"]["db.save_order"]["upstream"]

    impact_resp = client.post(
        "/api/analyze/impact",
        json={
            "node_id": "db.save_order",
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "language": "python",
        },
    )
    assert impact_resp.status_code == 200
    assert "api.py" in impact_resp.json()["upstream"]

    missing_resp = client.post(
        "/api/analyze/impact",
        json={
            "node_id": "nonexistent.node",
            "files": [f.model_dump() for f in preset.files],
            "entry_file": preset.entry_file,
            "language": "python",
        },
    )
    assert missing_resp.status_code == 404


def test_all_five_languages_parse_with_valid_lines() -> None:
    samples = [
        (
            "python",
            "search.py",
            "def binary_search(arr, key):\n    low = 0\n    while low < len(arr):\n        if arr[low] == key:\n            return low\n        low += 1\n    return -1\n",
        ),
        (
            "c",
            "heap_demo.c",
            "#include <stdlib.h>\nint main() {\n    int *p = (int*)malloc(16);\n    p = (int*)realloc(p, 32);\n    if (p != NULL) {\n        free(p);\n    }\n    return 0;\n}\n",
        ),
        (
            "java",
            "OrderService.java",
            "public class OrderService {\n    public void processOrder(int qty) {\n        if (qty > 0) {\n            saveOrder(qty);\n        }\n    }\n    public void saveOrder(int qty) {}\n}\n",
        ),
        (
            "fortran",
            "matrix.f90",
            "PROGRAM MATRIX\n  INTEGER :: I\n  DO I = 1, 10\n    IF (I .GT. 5) THEN\n      CALL COMPUTE(I)\n    END IF\n  END DO\nEND PROGRAM MATRIX\nSUBROUTINE COMPUTE(X)\n  INTEGER :: X\nEND SUBROUTINE COMPUTE\n",
        ),
        (
            "cobol",
            "payroll.cob",
            "       IDENTIFICATION DIVISION.\n       PROGRAM-ID. PAYROLL.\n       PROCEDURE DIVISION.\n       MAIN-PARA.\n           PERFORM CALC-TAX.\n           EXEC SQL SELECT * FROM EMP END-EXEC.\n           STOP RUN.\n       CALC-TAX.\n           IF GROSS > 1000\n               CALL 'TAXMOD'\n           END-IF.\n",
        ),
    ]

    for lang, path, code in samples:
        adapter = get_adapter(lang)
        parsed = adapter.parse_file(path, code, is_root=True)
        assert len(parsed.nodes) >= 3, f"{lang} parsed only {len(parsed.nodes)} nodes"
        for node in parsed.nodes:
            assert node.start_line >= 1
            assert node.end_line >= node.start_line
            assert node.file_path == path
            if node.kind == "module":
                assert node.id == make_node_id(path, "module")


def test_abstraction_levels_progressive_detail() -> None:
    preset = get_preset("binary-search-lab")
    assert preset is not None

    counts = []
    for level in (1, 2, 3):
        resp = client.post(
            "/api/analyze",
            json={
                "files": [f.model_dump() for f in preset.files],
                "entry_file": preset.entry_file,
                "language": "python",
                "abstraction_level": level,
            },
        )
        assert resp.status_code == 200
        counts.append(len(resp.json()["nodes"]))

    assert counts[0] <= counts[1] <= counts[2]


def test_fortran_matrix_preset_has_no_spurious_keyword_nodes() -> None:
    preset = get_preset("enterprise-multilang")
    assert preset is not None
    fortran_file = next(f for f in preset.files if f.path == "matrix.f90")
    parsed = get_adapter("fortran").parse_file(fortran_file.path, fortran_file.content, is_root=True)
    fn_labels = [n.label for n in parsed.nodes if n.kind == "function"]
    assert fn_labels == [
        "PROGRAM MATRIX_KERNEL",
        "SUBROUTINE MATMUL_TILE",
        "FUNCTION TRACE_NORM",
    ]
    assert not any(
        any(tok in n.id for tok in ("program_1", "program_13", "subroutine_15", "subroutine_28", "function_30", "function_38"))
        for n in parsed.nodes
    )


def test_java_order_service_detects_sql_declaration_db_edge() -> None:
    preset = get_preset("enterprise-multilang")
    assert preset is not None
    java_file = next(f for f in preset.files if f.path == "OrderService.java")
    parsed = get_adapter("java").parse_file(java_file.path, java_file.content, is_root=True)
    assert any(n.kind == "external" and n.id == "ext:OrderService_db" for n in parsed.nodes)
    assert any(
        e.kind == "uses_db" and e.source == "OrderService.persistOrder" and e.target == "ext:OrderService_db"
        for e in parsed.edges
    )


# ---------------------------------------------------------------------------
# Live visualization: statement nodes in execution order & qualified methods
# ---------------------------------------------------------------------------

_SCRIPT_SRC = "nums=[5,3,8]\ntotal=0\nfor n in nums:\n    if n>4:\n        total+=n\nprint(total)\n"
_TWO_CLASSES_SRC = (
    "class A:\n    def run(self):\n        return 1\n\n"
    "class B:\n    def run(self):\n        return 2\n"
)


def _analyze_level3(path: str, content: str) -> dict:
    resp = client.post(
        "/api/analyze",
        json={"files": [{"path": path, "content": content}], "abstraction_level": 3},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def _with_both_parsers(monkeypatch, fn):
    """Run fn under the tree-sitter path and again under the stdlib ast fallback."""
    from app.analyzer import python_adapter

    fn()
    monkeypatch.setattr(python_adapter, "_PY_LANGUAGE", None)
    fn()


def test_function_less_script_yields_statement_chain(monkeypatch):
    def check():
        graph = _analyze_level3("pasted.py", _SCRIPT_SRC)
        by_line = {n["start_line"]: n for n in graph["nodes"] if n["kind"] != "module"}
        for line in (1, 2, 5):
            assert by_line[line]["kind"] == "statement", by_line.get(line)
        assert by_line[6]["kind"] in ("statement", "call")
        assert by_line[3]["kind"] == "loop" and by_line[4]["kind"] == "branch"

        # Connected flow chain: module -> L1 -> L2 -> loop -> branch -> L5, then loop -> L6
        flow = {(e["source"], e["target"]) for e in graph["edges"]}
        chain = ["pasted.py", by_line[1]["id"], by_line[2]["id"], by_line[3]["id"], by_line[4]["id"], by_line[5]["id"]]
        for src, dst in zip(chain, chain[1:]):
            assert (src, dst) in flow, (src, dst)
        assert (by_line[3]["id"], by_line[6]["id"]) in flow

    _with_both_parsers(monkeypatch, check)


def test_statement_nodes_hidden_at_function_level():
    resp = client.post(
        "/api/analyze",
        json={"files": [{"path": "pasted.py", "content": _SCRIPT_SRC}], "abstraction_level": 2},
    )
    assert resp.status_code == 200
    assert not [n for n in resp.json()["nodes"] if n["kind"] == "statement"]


def test_docstrings_are_not_statement_nodes(monkeypatch):
    def check():
        graph = _analyze_level3("d.py", '"""Module doc."""\ndef f():\n    """Fn doc."""\n    x = 1\n')
        labels = [n["label"] for n in graph["nodes"] if n["kind"] == "statement"]
        assert labels == ["x = 1"]

    _with_both_parsers(monkeypatch, check)


def test_same_name_methods_in_different_classes_are_distinct(monkeypatch):
    def check():
        graph = _analyze_level3("m.py", _TWO_CLASSES_SRC)
        fn_ids = {n["id"]: n for n in graph["nodes"] if n["kind"] == "function"}
        assert {"m.A.run", "m.B.run"} <= set(fn_ids)
        assert fn_ids["m.A.run"]["parent_id"] == "m.A"
        assert fn_ids["m.B.run"]["parent_id"] == "m.B"

    _with_both_parsers(monkeypatch, check)


def test_module_function_keeps_unqualified_id_and_wins_call_resolution():
    src = "class Svc:\n    def helper(self):\n        return 1\n\ndef helper():\n    return 2\n\ndef main():\n    helper()\n"
    graph = _analyze_level3("app.py", src)
    ids = {n["id"] for n in graph["nodes"]}
    assert {"app.helper", "app.Svc.helper", "app.main"} <= ids
    call_targets = {e["target"] for e in graph["edges"] if e["kind"] == "calls"}
    assert "app.helper" in call_targets and "app.Svc.helper" not in call_targets


def test_nested_functions_with_same_name_are_not_dropped():
    src = "def a():\n    def inner():\n        return 1\n    return inner()\n\ndef b():\n    def inner():\n        return 2\n    return inner()\n"
    graph = _analyze_level3("n.py", src)
    ids = {n["id"] for n in graph["nodes"] if n["kind"] == "function"}
    assert {"n.a.inner", "n.b.inner"} <= ids


# ---------------------------------------------------------------------------
# Import-aware cross-file call resolution
# ---------------------------------------------------------------------------


def _analyze_files(files: dict[str, str], entry: str, level: int = 2) -> dict:
    resp = client.post(
        "/api/analyze",
        json={
            "files": [{"path": p, "content": c} for p, c in files.items()],
            "entry_file": entry,
            "abstraction_level": level,
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()


def _call_edges(graph: dict) -> set[tuple[str, str]]:
    return {(e["source"], e["target"]) for e in graph["edges"] if e["kind"] == "calls"}


_HELPER_B = "def helper():\n    return 'b'\n"
_HELPER_C = "def helper():\n    return 'c'\n"


def test_from_import_and_alias_resolve_to_the_imported_module(monkeypatch):
    files = {
        "a.py": "from b import helper\nfrom c import helper as h2\n\ndef main():\n    helper()\n    h2()\n",
        "b.py": _HELPER_B,
        "c.py": _HELPER_C,
    }

    def check():
        edges = _call_edges(_analyze_files(files, "a.py"))
        assert ("a.main", "b.helper") in edges
        assert ("a.main", "c.helper") in edges

    _with_both_parsers(monkeypatch, check)


def test_ambiguous_bare_name_without_import_is_not_guessed(monkeypatch):
    files = {"a.py": "def main():\n    helper()\n", "b.py": _HELPER_B, "c.py": _HELPER_C}

    def check():
        edges = _call_edges(_analyze_files(files, "a.py"))
        assert not any(target.endswith(".helper") for _, target in edges)

    _with_both_parsers(monkeypatch, check)


def test_module_alias_attribute_call_resolves(monkeypatch):
    files = {
        "a.py": "import b as bb\nimport c\n\ndef main():\n    bb.helper()\n    c.helper()\n",
        "b.py": _HELPER_B,
        "c.py": _HELPER_C,
    }

    def check():
        edges = _call_edges(_analyze_files(files, "a.py"))
        assert ("a.main", "b.helper") in edges
        assert ("a.main", "c.helper") in edges

    _with_both_parsers(monkeypatch, check)


def test_self_method_call_resolves_to_own_class_method(monkeypatch):
    src = (
        "class A:\n    def run(self):\n        return self.step()\n\n    def step(self):\n        return 1\n\n"
        "class B:\n    def step(self):\n        return 2\n"
    )

    def check():
        graph = _analyze_files({"m.py": src}, "m.py", level=3)
        call_sources = {e["source"]: e["target"] for e in graph["edges"] if e["kind"] == "calls"}
        assert "m.A.step" in call_sources.values()
        assert "m.B.step" not in call_sources.values()

    _with_both_parsers(monkeypatch, check)


def test_same_stem_c_source_and_header_are_both_modules():
    files = {
        "foo.c": '#include "foo.h"\n\nint add(int a, int b) { return a + b; }\n',
        "foo.h": "int add(int a, int b);\n",
    }
    graph = _analyze_files(files, "foo.c", level=1)
    module_ids = {n["id"] for n in graph["nodes"] if n["kind"] == "module"}
    assert {"foo.c", "foo.h"} <= module_ids
    group_ids = [g["id"] for g in graph["groups"]]
    assert len(group_ids) == len(set(group_ids))
    assert any(e["kind"] == "imports" and e["source"] == "foo.c" and e["target"] == "foo.h" for e in graph["edges"])


def test_same_stem_python_packages_resolve_by_path():
    files = {
        "main.py": "from pkg.a import util\nfrom pkg.b.util import run\n\ndef go():\n    util.run()\n    run()\n",
        "pkg/a/util.py": "def run():\n    return 'a'\n",
        "pkg/b/util.py": "def run():\n    return 'b'\n",
    }
    graph = _analyze_files(files, "main.py")
    edges = _call_edges(graph)
    assert ("main.go", "pkg.a.util.run") in edges
    assert ("main.go", "pkg.b.util.run") in edges
