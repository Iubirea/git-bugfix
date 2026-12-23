"""Versioned Jinja2 Prompt registry and safe data-block sanitizer (Section 11)."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml
from jinja2 import Environment, FileSystemLoader, StrictUndefined

DEFAULT_TEMPLATES_DIR = Path(__file__).resolve().parent / "templates"


def sanitize_block(tag: str, content: str, *, max_chars: int = 32_000, **attrs: Any) -> str:
    """Wrap untrusted text in an XML-like data block, escaping closing tags to prevent tag injection."""
    text = (content or "").replace("\r\n", "\n")
    if len(text) > max_chars:
        text = text[: max_chars - 40] + f"\n... [truncated {len(text) - max_chars + 40} chars]"
    # Escape closing tag variants like </defect_data>
    pattern = re.compile(rf"</\s*{re.escape(tag)}\s*>", re.IGNORECASE)
    text = pattern.sub(f"&lt;/{tag}&gt;", text)
    attr_parts = []
    for k, v in attrs.items():
        if v is None or v == "":
            continue
        safe_v = str(v).replace('"', "&quot;").replace("\n", " ")
        attr_parts.append(f'{k}="{safe_v}"')
    attr_str = (" " + " ".join(attr_parts)) if attr_parts else ""
    return f"<{tag}{attr_str}>\n{text}\n</{tag}>"


@dataclass(slots=True)
class PromptMeta:
    id: str
    version: int
    template_path: Path
    label: str = "production"
    model_family: list[str] = field(default_factory=list)
    inputs: list[str] = field(default_factory=list)
    output_schema: str = ""
    owner: str = "bugfix-team"
    changelog: str = ""


class PromptRegistry:
    """Loads versioned Jinja2 templates + *.meta.yaml from prompts/templates/."""

    def __init__(self, templates_dir: Path | None = None) -> None:
        self.templates_dir = templates_dir or DEFAULT_TEMPLATES_DIR
        self._env = Environment(
            loader=FileSystemLoader(str(self.templates_dir)),
            autoescape=False,
            trim_blocks=True,
            lstrip_blocks=True,
            undefined=StrictUndefined,
        )
        self._env.filters["sanitize_block"] = sanitize_block
        self._metas: dict[tuple[str, int], PromptMeta] = {}
        self.reload()

    def reload(self) -> None:
        self._metas.clear()
        if not self.templates_dir.is_dir():
            return
        for meta_file in self.templates_dir.rglob("*.meta.yaml"):
            raw = yaml.safe_load(meta_file.read_text(encoding="utf-8-sig")) or {}
            pid = str(raw.get("id") or meta_file.parent.name)
            ver = int(raw.get("version") or 1)
            j2_name = meta_file.name.replace(".meta.yaml", ".j2")
            j2_path = meta_file.with_name(j2_name)
            if not j2_path.is_file():
                continue
            self._metas[(pid, ver)] = PromptMeta(
                id=pid,
                version=ver,
                template_path=j2_path,
                label=str(raw.get("label") or "production"),
                model_family=list(raw.get("model_family") or []),
                inputs=list(raw.get("inputs") or []),
                output_schema=str(raw.get("output_schema") or ""),
                owner=str(raw.get("owner") or "bugfix-team"),
                changelog=str(raw.get("changelog") or ""),
            )

    def list_prompts(self) -> list[dict[str, Any]]:
        return [
            {
                "id": m.id,
                "version": m.version,
                "label": m.label,
                "modelFamily": m.model_family,
                "outputSchema": m.output_schema,
                "owner": m.owner,
                "changelog": m.changelog,
            }
            for m in sorted(self._metas.values(), key=lambda x: (x.id, -x.version))
        ]

    def get_latest(self, prompt_id: str, version: int | None = None) -> PromptMeta:
        if version is not None and (prompt_id, version) in self._metas:
            return self._metas[(prompt_id, version)]
        candidates = [m for (pid, _), m in self._metas.items() if pid == prompt_id]
        if not candidates:
            raise KeyError(f"Prompt not found: {prompt_id}")
        candidates.sort(key=lambda m: (0 if m.label == "production" else 1, -m.version))
        return candidates[0]

    def render(self, prompt_id: str, *, version: int | None = None, **kwargs: Any) -> tuple[str, str]:
        meta = self.get_latest(prompt_id, version=version)
        rel = meta.template_path.relative_to(self.templates_dir).as_posix()
        tpl = self._env.get_template(rel)
        kwargs.setdefault("skills_catalog", "")
        kwargs.setdefault("active_skills", "")
        rendered = tpl.render(**kwargs)
        return rendered, f"{meta.id}@{meta.version}"
