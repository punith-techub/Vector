"""Per-line bottleneck profiler aggregating CPU latency and heap allocation deltas."""

from __future__ import annotations

from collections import defaultdict
from typing import Sequence

from contracts.schemas import BottleneckReport, SeverityLevel, TraceStep

_SEVERITY_RANK: dict[SeverityLevel, int] = {
    "high": 3,
    "medium": 2,
    "low": 1,
}


def profile_trace(steps: Sequence[TraceStep], limit: int = 15) -> list[BottleneckReport]:
    """Aggregate per-line hit counts, avg/total latency, and peak byte deltas."""
    if not steps:
        return []

    buckets: dict[tuple[str, int], dict[str, object]] = defaultdict(
        lambda: {
            "node_id": "",
            "count": 0,
            "total_time_us": 0.0,
            "peak_alloc_bytes": 0,
            "events": set(),
        }
    )

    prev_bytes = 0
    for step in steps:
        key = (step.file_path, step.line)
        entry = buckets[key]
        entry["node_id"] = step.node_id
        entry["count"] = int(entry["count"]) + 1
        entry["total_time_us"] = float(entry["total_time_us"]) + float(step.cpu.line_time_us)

        delta_bytes = max(0, step.ram.current_bytes - prev_bytes)
        if step.event in ("alloc", "realloc") and step.ram.heap_blocks:
            # Also reflect the newly carved block size if delta was masked by prior frees.
            newest = max(step.ram.heap_blocks, key=lambda b: (b.alloc_step, b.size_bytes))
            delta_bytes = max(delta_bytes, newest.size_bytes)

        if delta_bytes > int(entry["peak_alloc_bytes"]):
            entry["peak_alloc_bytes"] = delta_bytes

        events = entry["events"]
        assert isinstance(events, set)
        events.add(step.event)
        prev_bytes = step.ram.current_bytes

    reports: list[tuple[float, BottleneckReport]] = []
    for (file_path, line), stats in buckets.items():
        count = int(stats["count"])
        total_time = float(stats["total_time_us"])
        avg_time = round(total_time / max(1, count), 2)
        peak_alloc = int(stats["peak_alloc_bytes"])
        events = stats["events"]
        assert isinstance(events, set)

        if count >= 10 or total_time >= 250.0 or peak_alloc >= 2048 or (count >= 5 and total_time >= 100.0):
            severity: SeverityLevel = "high"
        elif count >= 4 or total_time >= 60.0 or peak_alloc >= 192 or "realloc" in events:
            severity = "medium"
        else:
            severity = "low"

        reasons: list[str] = []
        if count >= 10:
            reasons.append(f"Hot loop/branch executed {count} times")
        elif count >= 2:
            reasons.append(f"Executed {count} times")
        else:
            reasons.append("Single execution")

        reasons.append(f"avg {avg_time} us (total {round(total_time, 2)} us)")
        if peak_alloc > 0:
            reasons.append(f"peak +{peak_alloc} B heap delta")
        if "realloc" in events:
            reasons.append("triggered realloc copy/move")

        score = (
            _SEVERITY_RANK[severity] * 10000.0
            + total_time
            + count * 15.0
            + peak_alloc / 64.0
        )
        reports.append(
            (
                score,
                BottleneckReport(
                    node_id=str(stats["node_id"]),
                    file_path=file_path,
                    line=line,
                    severity=severity,
                    reason=", ".join(reasons),
                    avg_time_us=avg_time,
                    peak_alloc_bytes=peak_alloc,
                ),
            )
        )

    reports.sort(key=lambda item: item[0], reverse=True)
    return [r for _, r in reports[:limit]]
