"""Progressive disclosure skill injection (L1 catalog, L2 active bodies, auto_mode_skip) (Section 12.6)."""

from __future__ import annotations

from harness.prompts.registry import sanitize_block
from harness.skills.discovery import SkillCatalog
from harness.skills.models import ProjectSkillSettings, SkillRef


def render_skills_catalog(catalog: SkillCatalog, settings: ProjectSkillSettings) -> str:
    """L1 catalog: name + short description of enabled skills."""
    enabled = catalog.enabled(settings)
    if not enabled:
        return "（当前项目未启用任何技能）"
    lines: list[str] = []
    for s in enabled:
        desc = (s.description or s.when_to_use or "").replace("\n", " ")[:200]
        lines.append(f"- `{s.name}` ({s.source}): {desc}")
    return "\n".join(lines)


def apply_auto_mode_skip(body: str, skip_items: list[str]) -> str:
    if not skip_items:
        return body
    note = "注意（自动修复模式覆盖）：请跳过以下人工流程步骤：" + "、".join(skip_items)
    return f"{note}\n\n{body}"


def render_active_skills(
    refs: list[SkillRef],
    node: str,
    catalog: SkillCatalog,
    *,
    auto_mode: bool = True,
    global_auto_skip: list[str] | None = None,
) -> str:
    """L2 active skill bodies filtered by node and wrapped in sanitized <skill> blocks."""
    blocks: list[str] = []
    for ref in refs:
        if node not in ref.applies_to:
            continue
        skill = catalog.get(ref.name)
        if skill is None:
            continue
        body = skill.body
        if auto_mode:
            skips = list(dict.fromkeys([*(ref.auto_mode_skip or []), *(global_auto_skip or [])]))
            body = apply_auto_mode_skip(body, skips)
        blocks.append(
            sanitize_block(
                "skill",
                body,
                name=ref.name,
                source=ref.source,
                version=f"sha:{ref.content_hash[:8]}",
            )
        )
    return "\n\n".join(blocks)
