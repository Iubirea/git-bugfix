"""Multi-source skill discovery with priority shadowing & project realpath containment (Section 12.3)."""

from __future__ import annotations

import os
from pathlib import Path

from harness.skills.loader import load_skill_file
from harness.skills.models import SOURCE_PRIORITY, ProjectSkillSettings, SkillManifest, SkillSource

PROJECT_SOURCES: frozenset[SkillSource] = frozenset({"project-agents", "project-harness", "project-codex"})


def _scan_root(
    root: Path,
    source: SkillSource,
    *,
    repo_root_real: Path | None = None,
) -> list[SkillManifest]:
    if not root.is_dir():
        return []
    found: list[SkillManifest] = []
    for entry in sorted(root.iterdir(), key=lambda p: p.name.lower()):
        if entry.name.startswith("."):
            continue
        candidate: Path | None = None
        if entry.is_dir():
            skill_md = entry / "SKILL.md"
            if skill_md.is_file():
                candidate = skill_md
        elif entry.is_file() and entry.suffix.lower() == ".md":
            candidate = entry
        if candidate is None:
            continue

        resolved = candidate.resolve()
        if source in PROJECT_SOURCES and repo_root_real is not None:
            if not resolved.is_relative_to(repo_root_real):
                found.append(
                    SkillManifest(
                        name=entry.stem,
                        source=source,
                        path=str(candidate),
                        root_dir=str(root),
                        status="invalid",
                        error="Project skill symlink escapes repository root.",
                    )
                )
                continue

        found.append(load_skill_file(resolved, source=source, root_dir=root))
    return found


class SkillCatalog:
    def __init__(self, skills: list[SkillManifest] | None = None) -> None:
        self._skills: list[SkillManifest] = skills or []

    @property
    def all_skills(self) -> list[SkillManifest]:
        return list(self._skills)

    def get(self, name: str) -> SkillManifest | None:
        for s in self._skills:
            if s.name == name and s.status in ("available", "enabled", "active"):
                return s
        return None

    def enabled(self, settings: ProjectSkillSettings) -> list[SkillManifest]:
        if settings.mode == "off":
            return []
        excluded = set(settings.excluded)
        enabled_set = set(settings.enabled)
        out: list[SkillManifest] = []
        for s in self._skills:
            if s.status not in ("available", "enabled", "active"):
                continue
            if s.name in excluded:
                continue
            if settings.mode == "all" or s.name in enabled_set:
                out.append(s)
        return out

    def pinned_workflow(self, settings: ProjectSkillSettings) -> SkillManifest | None:
        if not settings.pinned_workflow:
            return None
        s = self.get(settings.pinned_workflow)
        return s


def discover_skills(
    repo_root: Path | None = None,
    *,
    include_codex_roots: bool = True,
    extra_roots: list[str] | None = None,
    user_home: Path | None = None,
) -> SkillCatalog:
    home = (user_home or Path.home()).expanduser()
    repo_real = repo_root.resolve() if repo_root is not None else None

    roots: list[tuple[SkillSource, Path]] = []
    if repo_real is not None:
        roots.append(("project-agents", repo_real / ".agents" / "skills"))
        roots.append(("project-harness", repo_real / ".bugfix-harness" / "skills"))
        if include_codex_roots:
            roots.append(("project-codex", repo_real / ".codex" / "skills"))

    roots.append(("user", home / ".bugfix-harness" / "skills"))
    roots.append(("global-agents", home / ".agents" / "skills"))
    if include_codex_roots:
        codex_home = Path(os.environ.get("CODEX_HOME", home / ".codex")).expanduser()
        roots.append(("global-codex", codex_home / "skills"))

    for extra in extra_roots or []:
        roots.append(("user", Path(extra).expanduser()))

    raw_skills: list[SkillManifest] = []
    for source, root in roots:
        raw_skills.extend(_scan_root(root, source, repo_root_real=repo_real))

    # Resolve shadowing by SOURCE_PRIORITY (lower integer = higher priority)
    raw_skills.sort(key=lambda s: (SOURCE_PRIORITY.get(s.source, 99), s.name.lower()))
    winners: dict[str, SkillManifest] = {}
    for s in raw_skills:
        if s.status == "invalid":
            continue
        if s.name in winners:
            s.status = "shadowed"
            s.shadowed_by = f"{winners[s.name].source}:{winners[s.name].path}"
        else:
            winners[s.name] = s

    return SkillCatalog(raw_skills)
