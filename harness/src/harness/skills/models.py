"""Skills domain models (Section 12.2 & 12.11)."""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from harness.domain.models import CamelModel

SkillKind = Literal["workflow", "knowledge", "convention", "checklist"]
SkillSource = Literal[
    "project-agents",
    "project-harness",
    "project-codex",
    "user",
    "global-agents",
    "global-codex",
    "team",
    "builtin",
]
SkillStatus = Literal["discovered", "available", "enabled", "active", "shadowed", "invalid", "deprecated"]

SOURCE_PRIORITY: dict[SkillSource, int] = {
    "project-agents": 1,
    "project-harness": 2,
    "project-codex": 3,
    "user": 4,
    "global-agents": 5,
    "global-codex": 6,
    "team": 7,
    "builtin": 8,
}


class SkillTriggers(CamelModel):
    tags: list[str] = Field(default_factory=list)
    paths: list[str] = Field(default_factory=list)
    keywords: list[str] = Field(default_factory=list)
    languages: list[str] = Field(default_factory=list)


class SkillHarnessConfig(CamelModel):
    version: int = 1
    kind: SkillKind = "knowledge"
    applies_to: list[str] = Field(default_factory=lambda: ["triage", "plan", "code", "review"])
    triggers: SkillTriggers = Field(default_factory=SkillTriggers)
    priority: int = 50
    max_tokens: int = 6000
    tools: list[str] | None = None
    checks: list[str] = Field(default_factory=list)
    auto_mode_skip: list[str] = Field(default_factory=list)


class SkillManifest(CamelModel):
    name: str
    description: str = ""
    when_to_use: str = ""
    source: SkillSource = "user"
    path: str = ""
    root_dir: str = ""
    content_hash: str = ""
    status: SkillStatus = "available"
    error: str | None = None
    shadowed_by: str | None = None
    harness: SkillHarnessConfig = Field(default_factory=SkillHarnessConfig)
    body: str = ""


class SkillRef(CamelModel):
    name: str
    source: SkillSource
    kind: SkillKind = "knowledge"
    content_hash: str
    priority: int = 50
    applies_to: list[str] = Field(default_factory=lambda: ["triage", "plan", "code", "review"])
    decided_by: Literal["rule", "semantic", "llm", "user", "pinned"] = "rule"
    score: float = 1.0
    reason: str = ""
    auto_mode_skip: list[str] = Field(default_factory=list)
    max_tokens: int = 6000


class ProjectSkillSettings(CamelModel):
    mode: Literal["off", "selected", "all"] = "selected"
    enabled: list[str] = Field(default_factory=list)
    pinned_workflow: str | None = None
    excluded: list[str] = Field(default_factory=list)
