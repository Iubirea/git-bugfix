"""Skill rule + semantic matching, single-workflow selection, and budget trimming (Section 12.5 & 27.6)."""

from __future__ import annotations

import fnmatch
from typing import Any

from harness.llm.budget import estimate_tokens
from harness.rag.indexer import compute_sparse_vector, cosine_similarity
from harness.skills.discovery import SkillCatalog
from harness.skills.models import ProjectSkillSettings, SkillManifest, SkillRef

BUGFIX_HINTS = ("bugfix", "缺陷", "修复", "defect", "fix", "排障")


def _match_rules(skill: SkillManifest, defect_text: str, defect_tags: str, candidate_paths: list[str]) -> str | None:
    tr = skill.harness.triggers
    if not (tr.tags or tr.paths or tr.keywords or tr.languages):
        return None
    lower_text = defect_text.lower()
    lower_tags = defect_tags.lower()
    for tag in tr.tags:
        if tag.lower() in lower_tags or tag.lower() in lower_text:
            return f"tag:{tag}"
    for kw in tr.keywords:
        if kw.lower() in lower_text:
            return f"keyword:{kw}"
    for pat in tr.paths:
        for cpath in candidate_paths:
            if fnmatch.fnmatch(cpath.replace("\\", "/"), pat):
                return f"path:{pat}"
    return None


def best_bugfix_workflow(pool: list[SkillManifest]) -> SkillManifest | None:
    workflows = [s for s in pool if s.harness.kind == "workflow"]
    if not workflows:
        return None

    def _score(s: SkillManifest) -> tuple[int, int]:
        blob = f"{s.name} {s.description} {s.when_to_use}".lower()
        hits = sum(1 for h in BUGFIX_HINTS if h in blob)
        return (hits, s.harness.priority)

    workflows.sort(key=_score, reverse=True)
    return workflows[0]


def _to_ref(skill: SkillManifest, *, by: str, score: float = 1.0, reason: str = "") -> SkillRef:
    return SkillRef(
        name=skill.name,
        source=skill.source,
        kind=skill.harness.kind,
        content_hash=skill.content_hash,
        priority=skill.harness.priority,
        applies_to=list(skill.harness.applies_to),
        decided_by=by,  # type: ignore[arg-type]
        score=score,
        reason=reason,
        auto_mode_skip=list(skill.harness.auto_mode_skip),
        max_tokens=skill.harness.max_tokens,
    )


class SkillMatcher:
    def __init__(
        self,
        catalog: SkillCatalog,
        settings: ProjectSkillSettings,
        *,
        semantic_enabled: bool = True,
        min_semantic_score: float = 0.25,
        budget_tokens: int = 8000,
    ) -> None:
        self.catalog = catalog
        self.settings = settings
        self.semantic_enabled = semantic_enabled
        self.min_semantic_score = min_semantic_score
        self.budget_tokens = budget_tokens

    def select(
        self,
        *,
        defect_text: str,
        defect_tags: str = "",
        candidate_paths: list[str] | None = None,
        include_overrides: list[str] | None = None,
        exclude_overrides: list[str] | None = None,
    ) -> list[SkillRef]:
        cand_paths = candidate_paths or []
        excluded = set(exclude_overrides or [])
        pool = [s for s in self.catalog.enabled(self.settings) if s.name not in excluded]
        decided: dict[str, SkillRef] = {}

        # 1. Rule triggers
        for s in pool:
            if hit := _match_rules(s, defect_text, defect_tags, cand_paths):
                decided[s.name] = _to_ref(s, by="rule", score=1.0, reason=hit)

        # 2. Semantic similarity for untriggered skills
        if self.semantic_enabled and defect_text.strip():
            q_vec = compute_sparse_vector(defect_text)
            for s in pool:
                if s.name in decided:
                    continue
                s_vec = compute_sparse_vector(f"{s.name} {s.description} {s.when_to_use}")
                sim = cosine_similarity(q_vec, s_vec)
                if sim >= self.min_semantic_score:
                    decided[s.name] = _to_ref(s, by="semantic", score=round(sim, 3), reason=f"semantic:{sim:.2f}")

        # 3. Single workflow selection
        workflow = self.catalog.pinned_workflow(self.settings) or best_bugfix_workflow(pool)
        if workflow is not None and workflow.name not in excluded:
            decided = {k: v for k, v in decided.items() if v.kind != "workflow"}
            decided[workflow.name] = _to_ref(
                workflow,
                by="pinned" if self.settings.pinned_workflow else "rule",
                score=1.0,
                reason="pinned_workflow" if self.settings.pinned_workflow else "best_bugfix_workflow",
            )

        # 4. Explicit user overrides
        for name in include_overrides or []:
            if s := self.catalog.get(name):
                decided[name] = _to_ref(s, by="user", score=1.0, reason="user_override")

        # 5. Priority sort & budget trimming
        ordered = sorted(decided.values(), key=lambda r: (-r.priority, -r.score, r.name))
        selected: list[SkillRef] = []
        used = 0
        for ref in ordered:
            skill = self.catalog.get(ref.name)
            toks = min(ref.max_tokens, estimate_tokens(skill.body if skill else ""))
            if used + toks > self.budget_tokens and selected:
                continue
            selected.append(ref)
            used += toks
        return selected
