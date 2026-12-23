"""Skill distillation from accepted fixes (Section 12.10)."""

from __future__ import annotations

from collections import Counter
from typing import Any


def draft_candidate_skill(accepted_fixes: list[dict[str, Any]], *, min_occurrences: int = 3) -> str | None:
    """Cluster accepted fixes by tag/module and draft a candidate SKILL.md when >= min_occurrences."""
    if len(accepted_fixes) < min_occurrences:
        return None
    tags = Counter(str(f.get("tags") or "general").strip() for f in accepted_fixes)
    top_tag, count = tags.most_common(1)[0]
    if count < min_occurrences:
        return None
    samples = [f for f in accepted_fixes if str(f.get("tags") or "general").strip() == top_tag][:5]
    bullets = "\n".join(f"- **{s.get('title', '')}**：{s.get('cause', '')} -> {s.get('change', '')}" for s in samples)
    return (
        f"---\n"
        f"name: distilled-{top_tag.lower().replace(' ', '-')}\n"
        f"description: 从 {count} 条已接受的历史修复中沉淀的常见根因与检查清单\n"
        f"when_to_use: 处理与 {top_tag} 相关的缺陷修复\n"
        f"harness:\n"
        f"  kind: checklist\n"
        f"  applies_to: [plan, code, review]\n"
        f"  triggers:\n"
        f"    tags: [{top_tag}]\n"
        f"---\n\n"
        f"# 常见根因与修复要点\n\n{bullets}\n"
    )
