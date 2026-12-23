"""Read-only ~/.gemini ($GEMINI_CLI_HOME) discovery adapter + /v1beta/models probe (Section 13.2.1 & 27.3)."""

from __future__ import annotations

import json
import os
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


class GeminiDirDiscoveryAdapter:
    """只读解析 ~/.gemini 配置并在凭据/代理可用时探测 Gemini /v1beta/models 动态模型清单。"""

    source_id: DiscoverySource = "gemini-local"

    def __init__(self, gemini_home: Path | None = None, timeout_s: float = 1.5) -> None:
        self.root = (gemini_home or Path(os.environ.get("GEMINI_CLI_HOME", Path.home() / ".gemini"))).expanduser()
        self.timeout_s = timeout_s

    def watch_paths(self) -> list[Path]:
        if not self.root.is_dir():
            return []
        return [self.root]

    async def discover(self, api_key: str | None = None) -> DiscoverySnapshot:
        has_local_dir = self.root.is_dir()
        settings: dict[str, Any] = {}
        if has_local_dir:
            root_real = self.root.resolve()
            for rel in ("settings.json", "config/config.json"):
                f = (root_real / rel).resolve()
                if f.is_file() and f.is_relative_to(root_real) and f.stat().st_size <= MAX_DISCOVERY_FILE_BYTES:
                    try:
                        parsed = json.loads(f.read_text(encoding="utf-8-sig"))
                        if isinstance(parsed, dict):
                            settings.update(parsed)
                    except ValueError as exc:
                        logger.warning("gemini_dir.settings_parse_failed", file=rel, error=str(exc))

        base_url = (
            os.environ.get("GOOGLE_GEMINI_BASE_URL")
            or (settings.get("baseUrl") if isinstance(settings.get("baseUrl"), str) else None)
            or "https://generativelanguage.googleapis.com/v1beta"
        )
        raw_model = settings.get("model")
        default_model = os.environ.get("GEMINI_MODEL") or (
            raw_model.get("name") if isinstance(raw_model, dict) else (raw_model if isinstance(raw_model, str) else None)
        )
        local_key: str | None = None
        account_info: str | None = None
        is_oauth = False
        for key_field in ("apiKey", "geminiApiKey"):
            val = settings.get(key_field)
            if isinstance(val, str) and val.strip():
                local_key = val.strip()
                account_info = "Gemini CLI Key"
                break
        if not local_key and has_local_dir:
            root_real = self.root.resolve()
            oauth_file = (root_real / "oauth_creds.json").resolve()
            if oauth_file.is_file() and oauth_file.is_relative_to(root_real) and oauth_file.stat().st_size <= MAX_DISCOVERY_FILE_BYTES:
                try:
                    odata = json.loads(oauth_file.read_text(encoding="utf-8-sig"))
                    if isinstance(odata, dict) and isinstance(odata.get("access_token"), str) and odata["access_token"].strip():
                        local_key = odata["access_token"].strip()
                        account_info = "Gemini CLI OAuth"
                        is_oauth = True
                except ValueError as exc:
                    logger.debug("gemini_dir.oauth_parse_failed", error=str(exc))

        key = api_key or os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY") or local_key
        if not settings and not key:
            return DiscoverySnapshot.empty(self.source_id)

        models: dict[str, DiscoveredModel] = {}
        if key:
            try:
                headers = {"Authorization": f"Bearer {key}"} if (is_oauth and key == local_key) else {"x-goog-api-key": key}
                async with httpx.AsyncClient(timeout=self.timeout_s) as client:
                    resp = await client.get(f"{base_url.rstrip('/')}/models", headers=headers)
                    resp.raise_for_status()
                    for m in resp.json().get("models", []):
                        if not isinstance(m, dict):
                            continue
                        if "generateContent" not in (m.get("supportedGenerationMethods") or []):
                            continue
                        slug = str(m.get("name") or "").removeprefix("models/")
                        if not slug:
                            continue
                        supports_thinking = bool(m.get("thinking")) or "2.5" in slug or "thinking" in slug
                        models[slug] = DiscoveredModel(
                            id=slug,
                            provider_id="gemini",
                            display_name=str(m.get("displayName") or slug),
                            description=str(m.get("description") or ""),
                            context_window=int(m.get("inputTokenLimit") or 1_048_576),
                            supported_reasoning_efforts=["none", "low", "medium", "high"] if supports_thinking else [],
                            default_reasoning_effort="medium" if supports_thinking else None,
                            reasoning_param="gemini_thinking_budget" if supports_thinking else "",
                            source=self.source_id,
                        )
            except httpx.HTTPStatusError as exc:
                if exc.response.status_code in (401, 403) and key == local_key:
                    logger.debug("gemini_dir.local_key_unauthorized", status=exc.response.status_code)
                    local_key = None
                    account_info = None
            except (httpx.HTTPError, ValueError) as exc:
                logger.debug("gemini_dir.remote_probe_skipped", error=str(exc))

        if has_local_dir:
            root_real = self.root.resolve()
            for cache_file in root_real.glob("**/models*.json"):
                try:
                    resolved = cache_file.resolve()
                    if not resolved.is_relative_to(root_real) or resolved.stat().st_size > MAX_DISCOVERY_FILE_BYTES:
                        continue
                    data = json.loads(resolved.read_text(encoding="utf-8-sig"))
                    items = data if isinstance(data, list) else data.get("models", [])
                    if not isinstance(items, list):
                        continue
                    for item in items:
                        if not isinstance(item, dict):
                            continue
                        slug = str(item.get("id") or item.get("name") or "").removeprefix("models/")
                        if slug and slug not in models:
                            supports_thinking = bool(item.get("thinking")) or "2.5" in slug or "thinking" in slug
                            models[slug] = DiscoveredModel(
                                id=slug,
                                provider_id="gemini",
                                display_name=str(item.get("displayName") or item.get("display_name") or slug),
                                description=str(item.get("description") or ""),
                                context_window=int(item.get("inputTokenLimit") or item.get("contextWindow") or 1_048_576),
                                supported_reasoning_efforts=["none", "low", "medium", "high"] if supports_thinking else [],
                                default_reasoning_effort="medium" if supports_thinking else None,
                                reasoning_param="gemini_thinking_budget" if supports_thinking else "",
                                source=self.source_id,
                            )
                except (OSError, ValueError):
                    continue

        if default_model and default_model not in models:
            models[default_model] = DiscoveredModel(
                id=default_model,
                provider_id="gemini",
                display_name=default_model,
                context_window=1_048_576,
                supported_reasoning_efforts=["none", "low", "medium", "high"],
                default_reasoning_effort="medium",
                reasoning_param="gemini_thinking_budget",
                source=self.source_id,
            )

        provider = DiscoveredProvider(
            id="gemini",
            display_name="Google Gemini",
            protocol="gemini",
            base_url=base_url,
            api_key_env="GEMINI_API_KEY",
            default_model_id=default_model or next(iter(models), "gemini-2.5-pro"),
            source=self.source_id,
            local_api_key=local_key,
            account_info=account_info,
        )
        return DiscoverySnapshot(source=self.source_id, providers=[provider], models=list(models.values()))
