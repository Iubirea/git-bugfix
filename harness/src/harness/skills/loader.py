"""SKILL.md + YAML frontmatter parser with BOM & legacy field compatibility (Section 12.2)."""

from __future__ import annotations

import hashlib
import re
from pathlib import Path
from typing import Any

import yaml

from harness.skills.models import SkillHarnessConfig, SkillManifest, SkillSource

MAX_SKILL_FILE_BYTES = 512 * 1024
FRONTMATTER_RE = re.compile(r"\A---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\Z)", re.DOTALL)


def sanitize_skill_entry_name(raw: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._\-\u4e00-\u9fff]+", "-", raw.strip()).strip("-.")
    return cleaned[:80] or "unnamed-skill"


def parse_skill_document(text: str, *, path: Path, source: SkillSource, root_dir: Path) -> SkillManifest:
    # Strip UTF-8 BOM if present
    raw = text.lstrip("\ufeff")
    content_hash = hashlib.sha256(raw.encode("utf-8")).hexdigest()
    fallback_name = path.parent.name if path.name.upper() == "SKILL.MD" else path.stem

    match = FRONTMATTER_RE.match(raw)
    fm_data: dict[str, Any] = {}
    body = raw
    if match:
        body = raw[match.end() :].strip()
        try:
            loaded = yaml.safe_load(match.group(1))
            if isinstance(loaded, dict):
                fm_data = loaded
            elif loaded is not None:
                return SkillManifest(
                    name=fallback_name,
                    source=source,
                    path=str(path),
                    root_dir=str(root_dir),
                    content_hash=content_hash,
                    status="invalid",
                    error="Frontmatter must be a YAML mapping.",
                )
        except yaml.YAMLError as exc:
            return SkillManifest(
                name=fallback_name,
                source=source,
                path=str(path),
                root_dir=str(root_dir),
                content_hash=content_hash,
                status="invalid",
                error=f"Invalid YAML frontmatter: {exc}",
            )

    name = str(fm_data.get("name") or fallback_name).strip()
    description = str(fm_data.get("description") or "").strip()
    when_to_use = str(fm_data.get("when_to_use") or fm_data.get("whenToUse") or "").strip()

    harness_raw = fm_data.get("harness") or {}
    if not isinstance(harness_raw, dict):
        return SkillManifest(
            name=name,
            description=description,
            when_to_use=when_to_use,
            source=source,
            path=str(path),
            root_dir=str(root_dir),
            content_hash=content_hash,
            status="invalid",
            error="'harness' frontmatter section must be an object.",
        )

    try:
        harness_cfg = SkillHarnessConfig(**harness_raw)
    except Exception as exc:
        return SkillManifest(
            name=name,
            description=description,
            when_to_use=when_to_use,
            source=source,
            path=str(path),
            root_dir=str(root_dir),
            content_hash=content_hash,
            status="invalid",
            error=f"Invalid harness config: {exc}",
        )

    return SkillManifest(
        name=name,
        description=description,
        when_to_use=when_to_use,
        source=source,
        path=str(path),
        root_dir=str(root_dir),
        content_hash=content_hash,
        status="available",
        harness=harness_cfg,
        body=body,
    )


def load_skill_file(path: Path, *, source: SkillSource, root_dir: Path) -> SkillManifest:
    if path.stat().st_size > MAX_SKILL_FILE_BYTES:
        fallback_name = path.parent.name if path.name.upper() == "SKILL.MD" else path.stem
        return SkillManifest(
            name=fallback_name,
            source=source,
            path=str(path),
            root_dir=str(root_dir),
            status="invalid",
            error=f"Skill file exceeds 512 KB limit ({path.stat().st_size} bytes).",
        )
    text = path.read_text(encoding="utf-8", errors="replace")
    return parse_skill_document(text, path=path, source=source, root_dir=root_dir)
