"""Six built-in Phase-1 interactive presets (Python, C, Multi-File, Legacy Enterprise)."""

from __future__ import annotations

import re
from typing import Optional, Sequence

from contracts.schemas import CodeFile, InputFieldSchema, Preset, PresetInputSchema
from app.sandbox.c_memory_sim import DEFAULT_C_HEAP_OPS

_BINARY_SEARCH_CODE = """def binary_search(arr, key):
    low = 0
    high = len(arr) - 1
    while low <= high:
        mid = (low + high) // 2
        if arr[mid] == key:
            return mid
        elif arr[mid] < key:
            low = mid + 1
        else:
            high = mid - 1
    return -1


arr = __INPUTS__.get("arr", [2, 5, 8, 12, 16, 23, 38, 56, 72, 91])
key = __INPUTS__.get("key", 16)
result = binary_search(arr, key)
print(f"Found key={key} at index={result}")
"""

_STACK_QUEUE_CODE = """from collections import deque


def push_item(stack, val):
    stack.append(val)
    return stack


def pop_item(stack):
    if not stack:
        return None
    return stack.pop()


def enqueue_item(queue, val):
    queue.append(val)
    return queue


def dequeue_item(queue):
    if not queue:
        return None
    return queue.popleft()


def run_ops(ops):
    stack = []
    queue = deque()
    history = []
    for raw in ops:
        if isinstance(raw, str) and ":" in raw:
            cmd, arg = raw.split(":", 1)
            val = int(arg) if arg.lstrip("-").isdigit() else arg
        else:
            cmd, val = str(raw), None
        cmd = cmd.strip().lower()
        if cmd == "push":
            push_item(stack, val)
            history.append(f"push({val}) -> stack={stack}")
        elif cmd == "pop":
            popped = pop_item(stack)
            history.append(f"pop() -> {popped}, stack={stack}")
        elif cmd == "enqueue":
            enqueue_item(queue, val)
            history.append(f"enqueue({val}) -> queue={list(queue)}")
        elif cmd == "dequeue":
            front = dequeue_item(queue)
            history.append(f"dequeue() -> {front}, queue={list(queue)}")
    return stack, list(queue), history


ops = __INPUTS__.get("ops", ["push:10", "push:25", "pop", "enqueue:7", "enqueue:14", "dequeue"])
final_stack, final_queue, log = run_ops(ops)
print(f"Final stack={final_stack} queue={final_queue}")
"""

_C_HEAP_CODE = """#include <stdio.h>
#include <stdlib.h>

int main() {
    int *p1 = (int *)malloc(64);
    int *p2 = (int *)malloc(128);
    int *p3 = (int *)malloc(64);
    free(p2);
    p1 = (int *)realloc(p1, 256);
    int *p4 = (int *)calloc(4, 8);
    free(p3);
    printf("Heap lab complete: p1=%p p4=%p\\n", (void *)p1, (void *)p4);
    return 0;
}
"""

_SORTING_LAB_CODE = """def bubble_sort(nums):
    arr = list(nums)
    n = len(arr)
    for i in range(n):
        for j in range(0, n - i - 1):
            if arr[j] > arr[j + 1]:
                arr[j], arr[j + 1] = arr[j + 1], arr[j]
    return arr


def quick_sort(nums):
    arr = list(nums)

    def _sort(lo, hi):
        mid = (lo + hi) // 2
        arr[mid], arr[hi] = arr[hi], arr[mid]
        pivot = arr[hi]
        i = lo
        for j in range(lo, hi):
            if arr[j] <= pivot:
                arr[i], arr[j] = arr[j], arr[i]
                i += 1
        arr[i], arr[hi] = arr[hi], arr[i]
        if lo < i - 1:
            _sort(lo, i - 1)
        if i + 1 < hi:
            _sort(i + 1, hi)

    if len(arr) > 1:
        _sort(0, len(arr) - 1)
    return arr


data = __INPUTS__.get("arr", [64, 34, 25, 12, 22, 11, 90, 5])
algo = __INPUTS__.get("algorithm", "both")

if algo in ("bubble", "both"):
    b_out = bubble_sort(data)
    print(f"BubbleSort: {b_out}")

if algo in ("quick", "both"):
    q_out = quick_sort(data)
    print(f"QuickSort: {q_out}")
"""

_ORDER_API_CODE = """from auth import verify_token
from pricing import compute_order_total
from db import save_order


def handle_create_order(user_token, item_id, qty, coupon=""):
    user = verify_token(user_token)
    quote = compute_order_total(item_id, qty, coupon, user["tier"])
    record = {
        "user": user["user"],
        "tier": user["tier"],
        "item_id": item_id,
        "qty": qty,
        "total": quote["total"],
    }
    saved = save_order(record)
    return {"receipt": saved, "quote": quote}


token = __INPUTS__.get("user_token", "tok_alice_pro")
item_id = __INPUTS__.get("item_id", "SKU-402")
qty = __INPUTS__.get("qty", 3)
coupon = __INPUTS__.get("coupon", "VECTOR20")
res = handle_create_order(token, item_id, qty, coupon)
print(f"Order {res['receipt']['order_id']} saved total={res['quote']['total']}")
"""

_ORDER_AUTH_CODE = """_TOKEN_DIRECTORY = {
    "tok_alice_pro": {"user": "alice", "tier": "pro"},
    "tok_bob_std": {"user": "bob", "tier": "standard"},
}


def verify_token(token):
    if not token or not token.startswith("tok_"):
        raise ValueError("Unauthorized token")
    return _TOKEN_DIRECTORY.get(token, {"user": "guest", "tier": "standard"})
"""

_ORDER_PRICING_CODE = """_CATALOG = {
    "SKU-402": 400.0,
    "SKU-101": 150.0,
    "SKU-999": 950.0,
}


def compute_order_total(item_id, qty, coupon, tier):
    unit_price = _CATALOG.get(item_id, 100.0)
    subtotal = unit_price * max(1, int(qty))
    tier_discount = 0.10 if tier == "pro" else 0.0
    coupon_discount = 0.20 if coupon == "VECTOR20" else 0.0
    discounted = subtotal * (1.0 - min(0.45, tier_discount + coupon_discount))
    tax = round(discounted * 0.18, 2)
    total = round(discounted + tax, 2)
    return {
        "unit_price": unit_price,
        "subtotal": subtotal,
        "tax": tax,
        "total": total,
    }
"""

_ORDER_DB_CODE = """import sqlite3


def save_order(order_record):
    conn = sqlite3.connect(":memory:")
    cur = conn.cursor()
    cur.execute(
        "CREATE TABLE IF NOT EXISTS orders (order_id TEXT, customer TEXT, item_id TEXT, qty INTEGER, total REAL)"
    )
    order_id = f"ORD-{1000 + int(order_record['qty'])}"
    cur.execute(
        "INSERT INTO orders VALUES (?, ?, ?, ?, ?)",
        (order_id, order_record["user"], order_record["item_id"], order_record["qty"], order_record["total"]),
    )
    conn.commit()
    conn.close()
    return {"order_id": order_id, **order_record}
"""

_JAVA_ORDER_CODE = """package com.vector.enterprise;

public class OrderService {
    private final double taxRate = 0.18;

    public boolean validateOrder(String customerId, int quantity) {
        if (customerId == null || customerId.isEmpty()) {
            return false;
        }
        return quantity > 0 && quantity <= 500;
    }

    public double calculateTotal(double unitPrice, int quantity) {
        double subtotal = 0.0;
        for (int i = 0; i < quantity; i++) {
            subtotal += unitPrice;
        }
        return subtotal * (1.0 + taxRate);
    }

    public String persistOrder(String customerId, double total) {
        String sql = "INSERT INTO ORDERS (CUSTOMER_ID, TOTAL) VALUES (?, ?)";
        return customerId + ":" + total + ":" + sql;
    }
}
"""

_COBOL_PAYROLL_CODE = """       IDENTIFICATION DIVISION.
       PROGRAM-ID. PAYROLL-BATCH.
       DATA DIVISION.
       WORKING-STORAGE SECTION.
       01 WS-HOURS        PIC 9(3) VALUE 42.
       01 WS-RATE         PIC 9(4)V99 VALUE 0050.00.
       01 WS-GROSS-PAY    PIC 9(6)V99 VALUE 0.
       01 WS-NET-PAY      PIC 9(6)V99 VALUE 0.
       PROCEDURE DIVISION.
       MAIN-PARAGRAPH.
           PERFORM COMPUTE-GROSS
           PERFORM TAX-DEDUCT
           CALL "AUDITLOG" USING WS-NET-PAY
           EXEC SQL
               INSERT INTO PAYROLL_LEDGER (EMP_PAY) VALUES (:WS-NET-PAY)
           END-EXEC.
           STOP RUN.
       COMPUTE-GROSS.
           IF WS-HOURS > 40
               COMPUTE WS-GROSS-PAY = (40 * WS-RATE) + ((WS-HOURS - 40) * WS-RATE * 1.5)
           ELSE
               COMPUTE WS-GROSS-PAY = WS-HOURS * WS-RATE
           END-IF.
       TAX-DEDUCT.
           COMPUTE WS-NET-PAY = WS-GROSS-PAY * 0.82.
"""

_FORTRAN_MATRIX_CODE = """PROGRAM MATRIX_KERNEL
    IMPLICIT NONE
    INTEGER, PARAMETER :: N = 4
    REAL :: A(N, N), B(N, N), C(N, N)
    REAL :: NORM_VAL
    A = 1.5
    B = 2.0
    CALL MATMUL_TILE(A, B, C, N)
    NORM_VAL = TRACE_NORM(C, N)
    IF (NORM_VAL > 0.0) THEN
        PRINT *, "Matrix Trace Norm:", NORM_VAL
    END IF
END PROGRAM MATRIX_KERNEL

SUBROUTINE MATMUL_TILE(A, B, C, N)
    INTEGER, INTENT(IN) :: N
    REAL, INTENT(IN) :: A(N, N), B(N, N)
    REAL, INTENT(OUT) :: C(N, N)
    INTEGER :: I, J, K
    DO I = 1, N
        DO J = 1, N
            C(I, J) = 0.0
            DO K = 1, N
                C(I, J) = C(I, J) + A(I, K) * B(K, J)
            END DO
        END DO
    END DO
END SUBROUTINE MATMUL_TILE

REAL FUNCTION TRACE_NORM(M, N)
    INTEGER, INTENT(IN) :: N
    REAL, INTENT(IN) :: M(N, N)
    INTEGER :: I
    TRACE_NORM = 0.0
    DO I = 1, N
        TRACE_NORM = TRACE_NORM + M(I, I)
    END DO
END FUNCTION TRACE_NORM
"""

PRESETS: list[Preset] = [
    Preset(
        id="binary-search-lab",
        title="Binary Search Lab",
        category="Algorithms",
        language="python",
        files=[CodeFile(path="binary_search.py", content=_BINARY_SEARCH_CODE, language="python")],
        entry_file="binary_search.py",
        default_inputs={"arr": [2, 5, 8, 12, 16, 23, 38, 56, 72, 91], "key": 16},
        input_schema=PresetInputSchema(
            kind="array_search",
            executable=True,
            fields=[
                InputFieldSchema(
                    name="arr",
                    label="Sorted Array",
                    widget="number_array",
                    description="Sorted integer array searched by binary_search(arr, key).",
                ),
                InputFieldSchema(
                    name="key",
                    label="Target Key",
                    widget="number_slider",
                    description="Integer value to search for.",
                    min=0,
                    max=100,
                    step=1,
                ),
            ],
        ),
        description="Interactive binary search watching low/mid/high stack frames and CPU LT/GT/ZF flags.",
    ),
    Preset(
        id="stack-queue-sim",
        title="Stack & Queue Simulator",
        category="Data Structures",
        language="python",
        files=[CodeFile(path="stack_queue.py", content=_STACK_QUEUE_CODE, language="python")],
        entry_file="stack_queue.py",
        default_inputs={"ops": ["push:10", "push:25", "pop", "enqueue:7", "enqueue:14", "dequeue"]},
        input_schema=PresetInputSchema(
            kind="stack_queue",
            executable=True,
            fields=[
                InputFieldSchema(
                    name="ops",
                    label="Operations Sequence",
                    widget="stack_queue_ops",
                    description="Ordered list of push:<val>, pop, enqueue:<val>, dequeue actions.",
                    item_format="op[:value]",
                    allowed_ops=["push", "pop", "enqueue", "dequeue"],
                )
            ],
        ),
        description="Live LIFO Stack & FIFO Queue operation builder with heap & stack frame inspection.",
    ),
    Preset(
        id="c-dynamic-memory",
        title="C Dynamic Memory Lab",
        category="Memory & CPU VM",
        language="c",
        files=[CodeFile(path="heap_lab.c", content=_C_HEAP_CODE, language="c")],
        entry_file="heap_lab.c",
        default_inputs={"heap_ops": DEFAULT_C_HEAP_OPS},
        input_schema=PresetInputSchema(
            kind="heap_lab",
            executable=True,
            fields=[
                InputFieldSchema(
                    name="heap_ops",
                    label="Heap Operations",
                    widget="heap_ops",
                    description="Add malloc(bytes), calloc(count, elem_bytes), realloc(id, bytes), or free(id).",
                    allowed_ops=["malloc", "calloc", "realloc", "free"],
                )
            ],
        ),
        description="Deterministic 4096-byte virtual heap (0x1000+, 8B align) tracking realloc, fragmentation & leaks.",
    ),
    Preset(
        id="sorting-bottleneck",
        title="Sorting Bottleneck Lab",
        category="Performance & Bottlenecks",
        language="python",
        files=[CodeFile(path="sorting_lab.py", content=_SORTING_LAB_CODE, language="python")],
        entry_file="sorting_lab.py",
        default_inputs={"arr": [64, 34, 25, 12, 22, 11, 90, 5], "algorithm": "both"},
        input_schema=PresetInputSchema(
            kind="sorting",
            executable=True,
            fields=[
                InputFieldSchema(
                    name="arr",
                    label="Unsorted Array",
                    widget="number_array",
                    description="Numbers passed to BubbleSort and QuickSort.",
                ),
                InputFieldSchema(
                    name="algorithm",
                    label="Algorithm Mode",
                    widget="select",
                    description="Compare both algorithms or isolate one to measure Before/After delta.",
                    options=["both", "bubble", "quick"],
                ),
            ],
        ),
        description="Compare quadratic O(n^2) BubbleSort hotspots against O(n log n) QuickSort.",
    ),
    Preset(
        id="order-transaction-app",
        title="Customer Order Transaction Mini-App",
        category="Multi-File Architecture",
        language="python",
        files=[
            CodeFile(path="api.py", content=_ORDER_API_CODE, language="python"),
            CodeFile(path="auth.py", content=_ORDER_AUTH_CODE, language="python"),
            CodeFile(path="pricing.py", content=_ORDER_PRICING_CODE, language="python"),
            CodeFile(path="db.py", content=_ORDER_DB_CODE, language="python"),
        ],
        entry_file="api.py",
        default_inputs={
            "user_token": "tok_alice_pro",
            "item_id": "SKU-402",
            "qty": 3,
            "coupon": "VECTOR20",
        },
        input_schema=PresetInputSchema(
            kind="order_app",
            executable=True,
            fields=[
                InputFieldSchema(
                    name="user_token",
                    label="Auth Token",
                    widget="select",
                    options=["tok_alice_pro", "tok_bob_std"],
                ),
                InputFieldSchema(
                    name="item_id",
                    label="Item SKU",
                    widget="select",
                    options=["SKU-402", "SKU-101", "SKU-999"],
                ),
                InputFieldSchema(
                    name="qty",
                    label="Quantity",
                    widget="number",
                    min=1,
                    max=100,
                    step=1,
                ),
                InputFieldSchema(
                    name="coupon",
                    label="Coupon Code",
                    widget="string",
                ),
            ],
        ),
        description="4-file PS-02 workflow (api.py -> auth.py -> pricing.py -> db.py SQLite sink).",
    ),
    Preset(
        id="enterprise-multilang",
        title="Enterprise Multi-Lang Samples",
        category="Legacy & Extensibility",
        language="java",
        files=[
            CodeFile(path="OrderService.java", content=_JAVA_ORDER_CODE, language="java"),
            CodeFile(path="payroll.cob", content=_COBOL_PAYROLL_CODE, language="cobol"),
            CodeFile(path="matrix.f90", content=_FORTRAN_MATRIX_CODE, language="fortran"),
        ],
        entry_file="OrderService.java",
        default_inputs={},
        input_schema=PresetInputSchema(
            kind="analysis_only",
            executable=False,
            fields=[],
        ),
        description="Java, COBOL, and FORTRAN enterprise modules proving pluggable multi-language AST analysis.",
    ),
]

PRESETS_BY_ID: dict[str, Preset] = {p.id: p for p in PRESETS}


def list_presets() -> list[Preset]:
    return PRESETS


def get_preset(preset_id: str) -> Optional[Preset]:
    return PRESETS_BY_ID.get(preset_id)


def _norm_preset_path(path: str) -> str:
    return re.sub(r"^(?:\./)+", "", path.replace("\\", "/"))


def is_trusted_preset_source(
    files: Sequence[CodeFile],
    entry_file: str,
    language: str,
) -> bool:
    """Return True only when files and entry_file exactly match an executable built-in preset."""
    if not files or language not in ("python", "c"):
        return False
    norm_entry = _norm_preset_path(entry_file or files[0].path)
    incoming_pairs = [(_norm_preset_path(f.path), f.content) for f in files]
    if len({path for path, _ in incoming_pairs}) != len(incoming_pairs):
        return False
    incoming_map = dict(incoming_pairs)

    for preset in PRESETS:
        if preset.language != language or not preset.input_schema.executable:
            continue
        if _norm_preset_path(preset.entry_file) != norm_entry:
            continue
        preset_map = {_norm_preset_path(pf.path): pf.content for pf in preset.files}
        if incoming_map == preset_map:
            return True
    return False
