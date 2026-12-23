"""Read-only ~/.claude discovery adapter + Anthropic /v1/models probe (Section 13.2.1)."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

import httpx
import structlog

from harness.llm.discovery.base import (
    MAX_DISCOVERY_FILE_BYTES,
    DiscoveredModel,
    DiscoveredProvider,
    DiscoverySnapshot,
    DiscoverySource,
)

logger = structlog.get_logger(__name__)

_CTX_SUFFIX_RE = re.compile(r"\[(\d+(?:\.\d+)?)\s*([kKmM])\]")


def _infer_claude_context_window(model_id: str, fallback: int = 200_000) -> int:
    match = _CTX_SUFFIX_RE.search(model_id)
    if not match:
        return fallback
    value = float(match.group(1))
    unit = match.group(2).lower()
    return int(value * (1_000_000 if unit == "m" else 1_000))


class ClaudeDirDiscoveryAdapter:
    source_id: DiscoverySource = "claude-local"

    def __init__(self, claude_dir: Path | None = None, claude_json: Path | None = None, timeout_s: float = 1.5) -> None:
        self.root = (claude_dir or (Path.home() / ".claude")).expanduser()
        self.claude_json = (claude_json or (Path.home() / ".claude.json")).expanduser()
        self.timeout_s = timeout_s

    def watch_paths(self) -> list[Path]:
        paths: list[Path] = []
        if self.root.is_dir():
            paths.append(self.root)
        if self.claude_json.is_file():
            paths.append(self.claude_json)
        return paths

    async def discover(self, api_key: str | None = None) -> DiscoverySnapshot:
        settings: dict[str, Any] = {}
        has_local = False
        for candidate in (self.root / "settings.json", self.claude_json):
            if candidate.is_file() and candidate.stat().st_size <= MAX_DISCOVERY_FILE_BYTES:
                has_local = True
                try:
                    data = json.loads(candidate.read_text(encoding="utf-8-sig"))
                    if isinstance(data, dict):
                        settings.update(data)
                except ValueError as exc:
                    logger.warning("claude_dir.parse_failed", file=candidate.name, error=str(exc))

        env_cfg = settings.get("env") if isinstance(settings.get("env"), dict) else {}
        base_url = (
            os.environ.get("ANTHROPIC_BASE_URL")
            or env_cfg.get("ANTHROPIC_BASE_URL")
            or "https://api.anthropic.com"
        )

        # Auto-detect Claude CLI credentials (~/.claude/.credentials.json & settings.json)
        local_key: str | None = None
        account_info: str | None = None
        for env_field in ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"):
            val = env_cfg.get(env_field)
            if isinstance(val, str) and val.strip():
                local_key = val.strip()
                account_info = f"Claude CLI ({env_field})"
                break
        if not local_key:
            for top_field in ("primaryApiKey", "apiKey"):
                val = settings.get(top_field)
                if isinstance(val, str) and val.strip():
                    local_key = val.strip()
                    account_info = "Claude CLI Key"
                    break
        creds_file = self.root / ".credentials.json"
        if not local_key and creds_file.is_file() and creds_file.stat().st_size <= MAX_DISCOVERY_FILE_BYTES:
            try:
                creds = json.loads(creds_file.read_text(encoding="utf-8-sig"))
                if isinstance(creds, dict):
                    oauth = creds.get("claudeAiOauth")
                    if isinstance(oauth, dict) and isinstance(oauth.get("accessToken"), str) and oauth["accessToken"].strip():
                        local_key = oauth["accessToken"].strip()
                        account_info = "Claude CLI OAuth"
                    elif isinstance(creds.get("apiKey"), str) and creds["apiKey"].strip():
                        local_key = creds["apiKey"].strip()
                        account_info = "Claude CLI Key"
            except ValueError as exc:
                logger.debug("claude_dir.credentials_parse_failed", error=str(exc))

        key = api_key or os.environ.get("ANTHROPIC_API_KEY") or os.environ.get("ANTHROPIC_AUTH_TOKEN") or local_key
        if not has_local and not key:
            return DiscoverySnapshot.empty(self.source_id)

        models: dict[str, DiscoveredModel] = {}
        declared_models = [
            settings.get("model"),
            env_cfg.get("ANTHROPIC_MODEL"),
            env_cfg.get("ANTHROPIC_DEFAULT_SONNET_MODEL"),
            env_cfg.get("ANTHROPIC_DEFAULT_OPUS_MODEL"),
            env_cfg.get("ANTHROPIC_DEFAULT_HAIKU_MODEL"),
        ]
        extra_opts = settings.get("additionalModelOptionsCache")
        extra_meta: dict[str, tuple[str, str]] = {}
        if isinstance(extra_opts, list):
            for opt in extra_opts:
                if isinstance(opt, dict) and isinstance(opt.get("value"), str) and opt["value"].strip():
                    val = opt["value"].strip()
                    declared_models.append(val)
                    extra_meta[val] = (str(opt.get("label") or val), str(opt.get("description") or ""))
        default_model: str | None = None
        for m in declared_models:
            if isinstance(m, str) and m.strip():
                slug = m.strip()
                if default_model is None:
                    default_model = slug
                supports_thinking = (
                    "3-7" in slug
                    or "3.7" in slug
                    or "claude-4" in slug
                    or "sonnet-4" in slug
                    or "opus-4" in slug
                    or "fable" in slug
                )
                disp_name, desc = extra_meta.get(slug, (slug, ""))
                models.setdefault(
                    slug,
                    DiscoveredModel(
                        id=slug,
                        provider_id="anthropic",
                        display_name=disp_name,
                        description=desc,
                        context_window=_infer_claude_context_window(slug, 200_000),
                        supported_reasoning_efforts=["none", "low", "medium", "high", "max"] if supports_thinking else [],
                        default_reasoning_effort="medium" if supports_thinking else None,
                        reasoning_param="anthropic_thinking_budget" if supports_thinking else "",
                        source=self.source_id,
                    ),
                )

        if key:
            try:
                async with httpx.AsyncClient(timeout=self.timeout_s) as client:
                    resp = await client.get(
                        f"{base_url.rstrip('/')}/v1/models",
                        headers={"x-api-key": key, "anthropic-version": "2023-06-01"},
                    )
                    resp.raise_for_status()
                    for item in resp.json().get("data", []):
                        slug = item.get("id")
                        if not isinstance(slug, str) or not slug:
                            continue
                        supports_thinking = "3-7" in slug or "sonnet-4" in slug or "opus-4" in slug
                        models[slug] = DiscoveredModel(
                            id=slug,
                            provider_id="anthropic",
                            display_name=str(item.get("display_name") or slug),
                            context_window=int(item.get("max_input_tokens") or item.get("context_window") or 200_000),
                            supported_reasoning_efforts=["none", "low", "medium", "high", "max"] if supports_thinking else [],
                            default_reasoning_effort="medium" if supports_thinking else None,
                            reasoning_param="anthropic_thinking_budget" if supports_thinking else "",
                            source=self.source_id,
                        )
            except httpx.HTTPStatusError as exc:
                if exc.response.status_code in (401, 403) and key == local_key:
                    logger.debug("claude_dir.local_key_unauthorized", status=exc.response.status_code)
                    local_key = None
                    account_info = None
            except (httpx.HTTPError, ValueError):
                pass

        provider = DiscoveredProvider(
            id="anthropic",
            display_name="Anthropic Claude",
            protocol="anthropic",
            base_url=str(base_url),
            api_key_env="ANTHROPIC_API_KEY",
            default_model_id=default_model or next(iter(models), None),
            source=self.source_id,
            local_api_key=local_key,
            account_info=account_info,
        )
        return DiscoverySnapshot(source=self.source_id, providers=[provider], models=list(models.values()))
