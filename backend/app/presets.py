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

_CHESS_MAIN_CODE = r'''"""Vector chess engine: search for the best move, verify move generation, or self-play."""

from board import parse_fen, render, square_name, START_FEN
from movegen import in_check, is_attacked, legal_moves, make_move, perft
from search import MATE, best_move


def move_text(move):
    frm, to, promo = move
    return square_name(frm) + square_name(to) + promo


def describe(score):
    if abs(score) >= MATE - 100:
        plies = MATE - abs(score)
        return f"mate in {(plies + 1) // 2}" + ("" if score > 0 else " (against us)")
    return f"{score / 100:+.2f} pawns"


fen = __INPUTS__.get("fen", START_FEN)
depth = int(__INPUTS__.get("depth", 2))
mode = __INPUTS__.get("mode", "best_move")
plies = int(__INPUTS__.get("plies", 4))

def validate(pos):
    """Reject positions the move generator cannot play from (bad FEN or impossible board)."""
    if len(pos.squares) != 64:
        return "FEN board must describe exactly 64 squares"
    if pos.squares.count("K") != 1 or pos.squares.count("k") != 1:
        return "each side needs exactly one king"
    if any(pos.squares[sq] in "Pp" for sq in list(range(8)) + list(range(56, 64))):
        return "pawns cannot stand on the first or last rank"
    waiting = "b" if pos.side == "w" else "w"
    king = pos.squares.index("K" if waiting == "w" else "k")
    if is_attacked(pos, king, pos.side):
        return "the side not to move is in check, so this position is impossible"
    return None


def run(position):
    print(render(position))
    print(f"{'White' if position.side == 'w' else 'Black'} to move, {len(legal_moves(position))} legal moves")
    if mode == "perft":
        for d in range(1, depth + 1):
            print(f"perft({d}) = {perft(position, d)}")
    elif mode == "self_play":
        for ply in range(plies):
            move, score, stats = best_move(position, depth)
            if move is None:
                print("Game over:", "checkmate" if in_check(position) else "stalemate")
                break
            print(f"{ply + 1}. {move_text(move)}  ({describe(score)}, {stats['nodes']} nodes)")
            position = make_move(position, move)
        print(render(position))
    else:
        move, score, stats = best_move(position, depth)
        if move is None:
            print("No legal moves:", "checkmate" if in_check(position) else "stalemate")
        else:
            print(f"Best move: {move_text(move)}  ({describe(score)})")
            print(f"Searched {stats['nodes']} nodes, {stats['cutoffs']} alpha-beta cutoffs")


position = parse_fen(fen)
problem = validate(position)
if problem:
    print(f"Invalid position: {problem}")
else:
    run(position)
'''

_CHESS_BOARD_CODE = r'''"""Board state: 64 squares (a1 = 0 ... h8 = 63), FEN parsing and printing."""

START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
FILES = "abcdefgh"


class Position:
    def __init__(self, squares, side, castling, ep, halfmove=0, fullmove=1):
        self.squares = squares  # 64 chars: '.' empty, 'PNBRQK' white, 'pnbrqk' black
        self.side = side  # 'w' or 'b' to move
        self.castling = castling  # subset of 'KQkq' ('' if none)
        self.ep = ep  # en-passant target square index, or None
        self.halfmove = halfmove
        self.fullmove = fullmove


def square_name(sq):
    return FILES[sq % 8] + str(sq // 8 + 1)


def parse_square(name):
    return (int(name[1]) - 1) * 8 + FILES.index(name[0])


def color_of(piece):
    return "w" if piece.isupper() else "b"


def parse_fen(fen):
    parts = fen.split()
    squares = ["."] * 64
    rank = 7
    file = 0
    for ch in parts[0]:
        if ch == "/":
            rank -= 1
            file = 0
        elif ch.isdigit():
            file += int(ch)
        elif ch in "PNBRQKpnbrqk" and 0 <= rank < 8 and file < 8:
            squares[rank * 8 + file] = ch
            file += 1
        else:
            return Position([], "w", "", None)  # malformed: main.validate() reports it
    side = parts[1] if len(parts) > 1 else "w"
    castling = parts[2] if len(parts) > 2 and parts[2] != "-" else ""
    ep = parse_square(parts[3]) if len(parts) > 3 and parts[3] != "-" else None
    halfmove = int(parts[4]) if len(parts) > 4 else 0
    fullmove = int(parts[5]) if len(parts) > 5 else 1
    return Position(squares, side, castling, ep, halfmove, fullmove)


def render(pos):
    rows = []
    for rank in range(7, -1, -1):
        row = " ".join(pos.squares[rank * 8 + f] for f in range(8))
        rows.append(f"{rank + 1} | {row}")
    rows.append("    " + " ".join(FILES))
    return "\n".join(rows)
'''

_CHESS_MOVEGEN_CODE = r'''"""Legal move generation: pawns (double push, en passant, promotion), pieces, castling."""

from board import Position, color_of

KNIGHT_STEPS = [(1, 2), (2, 1), (2, -1), (1, -2), (-1, -2), (-2, -1), (-2, 1), (-1, 2)]
KING_STEPS = [(1, 0), (1, 1), (0, 1), (-1, 1), (-1, 0), (-1, -1), (0, -1), (1, -1)]
BISHOP_DIRS = [(1, 1), (1, -1), (-1, 1), (-1, -1)]
ROOK_DIRS = [(1, 0), (-1, 0), (0, 1), (0, -1)]
PROMOTIONS = "qrbn"


def on_board(rank, file):
    return 0 <= rank < 8 and 0 <= file < 8


def is_attacked(pos, sq, by_side):
    """True if square `sq` is attacked by any piece of `by_side`."""
    rank, file = divmod(sq, 8)
    pawn, knight, king = ("P", "N", "K") if by_side == "w" else ("p", "n", "k")
    bishop, rook, queen = ("B", "R", "Q") if by_side == "w" else ("b", "r", "q")
    pawn_rank = rank - 1 if by_side == "w" else rank + 1
    for df in (-1, 1):
        if on_board(pawn_rank, file + df) and pos.squares[pawn_rank * 8 + file + df] == pawn:
            return True
    for dr, df in KNIGHT_STEPS:
        r, f = rank + dr, file + df
        if on_board(r, f) and pos.squares[r * 8 + f] == knight:
            return True
    for dr, df in KING_STEPS:
        r, f = rank + dr, file + df
        if on_board(r, f) and pos.squares[r * 8 + f] == king:
            return True
    for dirs, slider in ((BISHOP_DIRS, bishop), (ROOK_DIRS, rook)):
        for dr, df in dirs:
            r, f = rank + dr, file + df
            while on_board(r, f):
                piece = pos.squares[r * 8 + f]
                if piece != ".":
                    if piece == slider or piece == queen:
                        return True
                    break
                r, f = r + dr, f + df
    return False


def king_square(pos, side):
    return pos.squares.index("K" if side == "w" else "k")


def in_check(pos):
    enemy = "b" if pos.side == "w" else "w"
    return is_attacked(pos, king_square(pos, pos.side), enemy)


def _pawn_moves(pos, sq, rank, file, moves):
    forward = 1 if pos.side == "w" else -1
    start_rank = 1 if pos.side == "w" else 6
    last_rank = 7 if pos.side == "w" else 0
    one = sq + 8 * forward
    if pos.squares[one] == ".":
        if rank + forward == last_rank:
            for promo in PROMOTIONS:
                moves.append((sq, one, promo))
        else:
            moves.append((sq, one, ""))
            two = sq + 16 * forward
            if rank == start_rank and pos.squares[two] == ".":
                moves.append((sq, two, ""))
    for df in (-1, 1):
        if not on_board(rank + forward, file + df):
            continue
        target = sq + 8 * forward + df
        victim = pos.squares[target]
        if (victim != "." and color_of(victim) != pos.side) or target == pos.ep:
            if rank + forward == last_rank:
                for promo in PROMOTIONS:
                    moves.append((sq, target, promo))
            else:
                moves.append((sq, target, ""))


def _step_moves(pos, sq, rank, file, steps, moves):
    for dr, df in steps:
        r, f = rank + dr, file + df
        if on_board(r, f):
            target = pos.squares[r * 8 + f]
            if target == "." or color_of(target) != pos.side:
                moves.append((sq, r * 8 + f, ""))


def _slide_moves(pos, sq, rank, file, dirs, moves):
    for dr, df in dirs:
        r, f = rank + dr, file + df
        while on_board(r, f):
            target = pos.squares[r * 8 + f]
            if target == ".":
                moves.append((sq, r * 8 + f, ""))
            else:
                if color_of(target) != pos.side:
                    moves.append((sq, r * 8 + f, ""))
                break
            r, f = r + dr, f + df


def _castle_moves(pos, moves):
    side, enemy = pos.side, ("b" if pos.side == "w" else "w")
    base = 0 if side == "w" else 56
    king_flag, queen_flag = ("K", "Q") if side == "w" else ("k", "q")
    rook = "R" if side == "w" else "r"
    if is_attacked(pos, base + 4, enemy):
        return
    if king_flag in pos.castling and pos.squares[base + 7] == rook:
        if pos.squares[base + 5] == "." and pos.squares[base + 6] == ".":
            if not is_attacked(pos, base + 5, enemy) and not is_attacked(pos, base + 6, enemy):
                moves.append((base + 4, base + 6, ""))
    if queen_flag in pos.castling and pos.squares[base] == rook:
        if pos.squares[base + 1] == "." and pos.squares[base + 2] == "." and pos.squares[base + 3] == ".":
            if not is_attacked(pos, base + 3, enemy) and not is_attacked(pos, base + 2, enemy):
                moves.append((base + 4, base + 2, ""))


def pseudo_moves(pos):
    moves = []
    for sq, piece in enumerate(pos.squares):
        if piece == "." or color_of(piece) != pos.side:
            continue
        rank, file = divmod(sq, 8)
        kind = piece.lower()
        if kind == "p":
            _pawn_moves(pos, sq, rank, file, moves)
        elif kind == "n":
            _step_moves(pos, sq, rank, file, KNIGHT_STEPS, moves)
        elif kind == "k":
            _step_moves(pos, sq, rank, file, KING_STEPS, moves)
            _castle_moves(pos, moves)
        elif kind == "b":
            _slide_moves(pos, sq, rank, file, BISHOP_DIRS, moves)
        elif kind == "r":
            _slide_moves(pos, sq, rank, file, ROOK_DIRS, moves)
        else:
            _slide_moves(pos, sq, rank, file, BISHOP_DIRS + ROOK_DIRS, moves)
    return moves


_ROOK_HOMES = {0: "Q", 7: "K", 56: "q", 63: "k"}


def make_move(pos, move):
    """Return the new Position after `move` (positions are never mutated)."""
    frm, to, promo = move
    squares = list(pos.squares)
    piece = squares[frm]
    captured = squares[to]
    squares[frm] = "."
    if piece in "Pp" and to == pos.ep:
        squares[to - 8 if piece == "P" else to + 8] = "."  # en-passant capture
    if promo:
        piece = promo.upper() if pos.side == "w" else promo
    squares[to] = piece
    if piece in "Kk" and abs(to - frm) == 2:  # castling: move the rook too
        rook_from, rook_to = (frm + 3, frm + 1) if to > frm else (frm - 4, frm - 1)
        squares[rook_to] = squares[rook_from]
        squares[rook_from] = "."
    castling = pos.castling
    if piece == "K":
        castling = castling.replace("K", "").replace("Q", "")
    elif piece == "k":
        castling = castling.replace("k", "").replace("q", "")
    for sq in (frm, to):
        if sq in _ROOK_HOMES:
            castling = castling.replace(_ROOK_HOMES[sq], "")
    ep = (frm + to) // 2 if piece in "Pp" and abs(to - frm) == 16 else None
    halfmove = 0 if piece in "Pp" or captured != "." else pos.halfmove + 1
    fullmove = pos.fullmove + (1 if pos.side == "b" else 0)
    side = "b" if pos.side == "w" else "w"
    return Position(squares, side, castling, ep, halfmove, fullmove)


def legal_moves(pos):
    """Pseudo-legal moves that do not leave our own king in check."""
    legal = []
    for move in pseudo_moves(pos):
        after = make_move(pos, move)
        if not is_attacked(after, king_square(after, pos.side), after.side):
            legal.append(move)
    return legal


def perft(pos, depth):
    """Count leaf positions `depth` plies deep (standard move-generator correctness test)."""
    if depth == 0:
        return 1
    total = 0
    for move in legal_moves(pos):
        total += perft(make_move(pos, move), depth - 1)
    return total
'''

_CHESS_EVALUATE_CODE = r'''"""Static evaluation in centipawns from White's point of view."""

PIECE_VALUES = {"p": 100, "n": 320, "b": 330, "r": 500, "q": 900, "k": 0}
CENTER_BONUS = [0, 1, 2, 3, 3, 2, 1, 0]  # by file / rank: pieces like the middle


def evaluate(pos):
    score = 0
    for sq, piece in enumerate(pos.squares):
        if piece == ".":
            continue
        rank, file = divmod(sq, 8)
        kind = piece.lower()
        value = PIECE_VALUES[kind]
        if kind in "nb":
            value += 4 * (CENTER_BONUS[rank] + CENTER_BONUS[file])
        elif kind == "p":
            advance = rank if piece == "P" else 7 - rank
            value += 5 * advance + 2 * CENTER_BONUS[file]
        score += value if piece.isupper() else -value
    return score
'''

_CHESS_SEARCH_CODE = r'''"""Negamax alpha-beta search with capture-first move ordering and mate detection."""

from evaluate import PIECE_VALUES, evaluate
from movegen import in_check, legal_moves, make_move

MATE = 100000


def order_moves(pos, moves):
    def score(move):
        victim = pos.squares[move[1]]
        gain = PIECE_VALUES[victim.lower()] if victim != "." else 0
        return gain + (800 if move[2] == "q" else 0)

    return sorted(moves, key=score, reverse=True)


def negamax(pos, depth, alpha, beta, ply, stats):
    stats["nodes"] += 1
    if depth == 0:
        if in_check(pos) and not legal_moves(pos):
            return -MATE + ply  # checkmated at the horizon
        sign = 1 if pos.side == "w" else -1
        return sign * evaluate(pos)
    moves = legal_moves(pos)
    if not moves:
        return -MATE + ply if in_check(pos) else 0  # checkmate or stalemate
    best = -MATE - 1
    for move in order_moves(pos, moves):
        score = -negamax(make_move(pos, move), depth - 1, -beta, -alpha, ply + 1, stats)
        if score > best:
            best = score
        if score > alpha:
            alpha = score
        if alpha >= beta:
            stats["cutoffs"] += 1
            break
    return best


def best_move(pos, depth):
    stats = {"nodes": 0, "cutoffs": 0}
    moves = order_moves(pos, legal_moves(pos))
    best, best_score = None, -MATE - 1
    alpha, beta = -MATE - 1, MATE + 1
    for move in moves:
        score = -negamax(make_move(pos, move), depth - 1, -beta, -alpha, 1, stats)
        if score > best_score:
            best, best_score = move, score
        if score > alpha:
            alpha = score
    return best, best_score, stats
'''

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
    Preset(
        id="chess-engine",
        title="Chess Engine Lab",
        category="Algorithms & Search",
        language="python",
        files=[
            CodeFile(path="main.py", content=_CHESS_MAIN_CODE, language="python"),
            CodeFile(path="board.py", content=_CHESS_BOARD_CODE, language="python"),
            CodeFile(path="movegen.py", content=_CHESS_MOVEGEN_CODE, language="python"),
            CodeFile(path="evaluate.py", content=_CHESS_EVALUATE_CODE, language="python"),
            CodeFile(path="search.py", content=_CHESS_SEARCH_CODE, language="python"),
        ],
        entry_file="main.py",
        default_inputs={
            "fen": "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4",
            "depth": 2,
            "mode": "best_move",
            "plies": 4,
        },
        max_steps=500,
        input_schema=PresetInputSchema(
            kind="game",
            executable=True,
            fields=[
                InputFieldSchema(
                    name="fen",
                    label="Position (FEN)",
                    widget="string",
                    description="Board position in FEN. Default: White to move and mate in one (Scholar's mate).",
                ),
                InputFieldSchema(
                    name="depth",
                    label="Search depth (plies)",
                    widget="number_slider",
                    description="How many half-moves the alpha-beta search looks ahead.",
                    min=1,
                    max=3,
                    step=1,
                ),
                InputFieldSchema(
                    name="mode",
                    label="Engine mode",
                    widget="select",
                    description="best_move searches the position; perft counts legal positions; self_play plays the engine against itself.",
                    options=["best_move", "perft", "self_play"],
                ),
                InputFieldSchema(
                    name="plies",
                    label="Self-play half-moves",
                    widget="number_slider",
                    description="Number of half-moves to play in self_play mode.",
                    min=1,
                    max=12,
                    step=1,
                ),
            ],
        ),
        description="Complete chess engine: FEN parsing, legal move generation (castling, en passant, promotion), evaluation and alpha-beta search across 5 modules.",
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
