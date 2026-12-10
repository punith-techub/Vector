"""Semantic grouping service (POST /api/ai/group) -- PS-02 #07 Intelligent Simplification.

Deterministic fallback names every group from the verified graph (module names, roles
inferred from DB/API sinks and identifier vocabulary, counts of functions/branches/loops).
Gemini may only *rename/re-describe existing groups*: membership (node_ids) is never taken
from the model, so grouping can never reference invented nodes.
"""

from __future__ import annotations

import json
import logging
import re
from typing import Optional

from contracts.schemas import CodeGraphResponse, GraphNode, SemanticGroup, module_qualifier

from app.ai import gemini_client
from app.ai.context_packer import GROUNDING_RULE, clip, node_index, normalize_path
from app.ai.models import GroupRequest, GroupResponse

logger = logging.getLogger("vector.ai.grouping")

_MAX_LABEL = 48
_MAX_DESCRIPTION = 180

# (role label, vocabulary) checked in order against identifiers inside a group.
_ROLE_VOCAB: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("Security & Auth", ("auth", "token", "login", "verify", "password", "session", "permission")),
    ("Pricing & Billing", ("price", "pricing", "total", "tax", "discount", "coupon", "payroll", "salary", "invoice")),
    ("Search Algorithm", ("search", "binary", "find", "lookup")),
    ("Sorting Algorithm", ("sort", "bubble", "quick", "merge", "partition")),
    ("Data Structures", ("stack", "queue", "push", "pop", "enqueue", "dequeue")),
    ("Memory Management", ("malloc", "calloc", "realloc", "free", "heap", "alloc")),
    ("Math & Compute", ("matrix", "compute", "multiply", "sum", "calc")),
    ("Order Handling", ("order", "cart", "checkout", "transaction")),
)


def _identifiers(nodes: list[GraphNode]) -> set[str]:
    words: set[str] = set()
    for node in nodes:
        name = node.label.split("(", 1)[0]  # names only: parameters like user_token are not roles
        for part in re.split(r"[^a-z0-9]+", f"{name} {node.id}".lower()):
            if part:
                words.add(part)
    return words


def _derive_groups(graph: CodeGraphResponse, level: int) -> list[SemanticGroup]:
    """Group by module/file when the analyzer did not provide groups."""
    buckets: dict[str, list[str]] = {}
    order: list[str] = []
    for node in graph.nodes:
        if node.kind == "external":
            key = normalize_path(node.file_path) if node.file_path else "external"
        else:
            key = normalize_path(node.file_path) or "project"
        if key not in buckets:
            buckets[key] = []
            order.append(key)
        buckets[key].append(node.id)
    groups = []
    for key in order:
        qualifier = module_qualifier(key) if "." in key else key
        groups.append(
            SemanticGroup(
                id=f"grp-{qualifier}",
                label=f"{qualifier} workflow",
                description=f"Components inside {key}",
                node_ids=buckets[key],
                abstraction_level=level if level in (1, 2, 3) else 2,  # type: ignore[arg-type]
            )
        )
    return groups


def _friendly_group(group: SemanticGroup, graph: CodeGraphResponse) -> SemanticGroup:
    index = node_index(graph)
    members = [index[i] for i in group.node_ids if i in index]
    if not members:
        return group
    member_ids = {m.id for m in members}

    files = []
    for member in members:
        path = normalize_path(member.file_path)
        if path and path not in files:
            files.append(path)
    module_names = [module_qualifier(f) for f in files] or [group.label]

    out_kinds = {e.kind for e in graph.edges if e.source in member_ids}
    # Role vocabulary comes from what the group *defines*, not from call sites into other modules.
    definitions = [m for m in members if m.kind in ("function", "class", "module", "loop")]
    words = _identifiers(definitions or members)
    root = index.get(graph.root_node_id)
    is_entry = root is not None and normalize_path(root.file_path) in files

    if "uses_db" in out_kinds or any(m.kind == "external" and "db" in m.id.lower() for m in members):
        role = "Data Storage"
    elif "uses_api" in out_kinds:
        role = "External API"
    else:
        role = next((label for label, vocab in _ROLE_VOCAB if words & set(vocab)), "")
    if not role:
        role = "Entry Point" if is_entry else "Core Logic"
    elif is_entry and role not in ("Data Storage", "External API"):
        role = f"Entry Point · {role}"

    title = module_names[0].replace("_", " ").replace(".", " / ").title()
    label = clip(f"{title} — {role}", _MAX_LABEL)

    functions = [m for m in members if m.kind in ("function", "class")]
    branches = sum(1 for m in members if m.kind == "branch")
    loops = sum(1 for m in members if m.kind == "loop")
    parts: list[str] = []
    if functions:
        names = ", ".join(f.label for f in functions[:3])
        more = f" +{len(functions) - 3} more" if len(functions) > 3 else ""
        parts.append(f"{len(functions)} function(s) ({names}{more})")
    if branches:
        parts.append(f"{branches} decision point(s)")
    if loops:
        parts.append(f"{loops} loop(s)")
    location = ", ".join(files[:3]) if files else "the project"
    description = (", ".join(parts) or f"{len(members)} code element(s)") + f" in {location}."
    if role.startswith("Entry Point"):
        description += " Execution starts here."
    if "uses_db" in out_kinds:
        description += " Reads/writes the database."
    if "uses_api" in out_kinds:
        description += " Calls an external API."

    return SemanticGroup(
        id=group.id,
        label=label,
        description=clip(description, _MAX_DESCRIPTION),
        node_ids=[i for i in group.node_ids if i in index],
        abstraction_level=group.abstraction_level,
    )


def fallback_groups(graph: CodeGraphResponse, level: Optional[int] = None) -> list[SemanticGroup]:
    base = graph.groups or _derive_groups(graph, level or 2)
    groups = [_friendly_group(g, graph) for g in base]
    if level in (1, 2, 3):
        groups = [g.model_copy(update={"abstraction_level": level}) for g in groups]
    return groups


_SYSTEM = (
    "You name groups of source-code elements for students learning a codebase. "
    + GROUNDING_RULE
    + " You may only rename and re-describe the groups you are given, using their member "
    "labels. Labels: at most 5 words, friendly, no file extensions. Descriptions: one sentence. "
    'Reply with JSON: {"groups":[{"id":"<given id>","label":"...","description":"..."}]}'
)


def _gemini_refine(groups: list[SemanticGroup], graph: CodeGraphResponse) -> Optional[list[SemanticGroup]]:
    index = node_index(graph)
    payload = [
        {
            "id": g.id,
            "current_label": g.label,
            "current_description": g.description,
            "members": [
                f"{index[i].kind}:{clip(index[i].label, 40)}" for i in g.node_ids[:10] if i in index
            ],
        }
        for g in groups[:24]
    ]
    prompt = "GROUPS(JSON):\n" + json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    try:
        data = gemini_client.generate_json(_SYSTEM, prompt)
    except gemini_client.GeminiUnavailable as exc:
        logger.info("Grouping fallback: %s", exc)
        return None

    proposals = data.get("groups")
    if not isinstance(proposals, list):
        return None
    by_id = {p.get("id"): p for p in proposals if isinstance(p, dict)}
    refined: list[SemanticGroup] = []
    changed = 0
    for group in groups:
        proposal = by_id.get(group.id)
        label = proposal.get("label") if proposal else None
        description = proposal.get("description") if proposal else None
        if isinstance(label, str) and label.strip() and isinstance(description, str) and description.strip():
            changed += 1
            refined.append(
                group.model_copy(
                    update={
                        "label": clip(label, _MAX_LABEL),
                        "description": clip(description, _MAX_DESCRIPTION),
                    }
                )
            )
        else:
            refined.append(group)
    return refined if changed else None


def group(request: GroupRequest) -> GroupResponse:
    groups = fallback_groups(request.graph, request.abstraction_level)
    if groups and gemini_client.is_configured():
        refined = _gemini_refine(groups, request.graph)
        if refined is not None:
            return GroupResponse(groups=refined, ai_mode="gemini")
    return GroupResponse(groups=groups, ai_mode="deterministic_fallback")
