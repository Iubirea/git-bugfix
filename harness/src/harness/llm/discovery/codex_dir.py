"""Read-only ~/.codex ($CODEX_HOME) discovery adapter (Section 13.2.1 & 27.3)."""

from __future__ import annotations

import json
import os
import tomllib
from pathlib import Path
from typing import Any

import structlog

from harness.llm.discovery.base import (
    MAX_DISCOVERY_FILE_BYTES,
    DiscoveredModel,
    DiscoveredProvider,
    DiscoverySnapshot,
    DiscoverySource,
    normalize_efforts,
)

logger = structlog.get_logger(__name__)


def _infer_provider_id(active_key: str, base_url: str) -> str:
    lower_key = active_key.lower()
    lower_url = base_url.lower()
    if lower_key in ("openai", "openai_chatgpt_plan") and (not base_url or "api.openai.com" in lower_url):
        return "openai"
    if "deepseek" in lower_url or "deepseek" in lower_key:
        return "deepseek"
    if "generativelanguage.googleapis.com" in lower_url or "gemini" in lower_key:
        return "gemini"
    if "anthropic.com" in lower_url or "claude" in lower_key:
        return "anthropic"
    return f"codex:{active_key}"


class CodexDirDiscoveryAdapter:
    """只读解析 ~/.codex ($CODEX_HOME) 下的 config.toml、自定义 model_catalog_json 与 models_cache.json。"""

    source_id: DiscoverySource = "codex-local"

    def __init__(self, codex_home: Path | None = None) -> None:
        self.root = (codex_home or Path(os.environ.get("CODEX_HOME", Path.home() / ".codex"))).expanduser()

    def watch_paths(self) -> list[Path]:
        if not self.root.is_dir():
            return []
        return [self.root]

    async def discover(self) -> DiscoverySnapshot:
        if not self.root.is_dir():
            return DiscoverySnapshot.empty(self.source_id)

        root_real = self.root.resolve()
        cfg: dict[str, Any] = {}
        cfg_file = root_real / "config.toml"
        if cfg_file.is_file():
            try:
                if cfg_file.stat().st_size <= MAX_DISCOVERY_FILE_BYTES:
                    cfg = tomllib.loads(cfg_file.read_text(encoding="utf-8-sig"))
            except Exception as exc:
                logger.warning("codex_dir.config_parse_failed", error=str(exc))
                return DiscoverySnapshot.empty(self.source_id, healthy=False, error=f"Invalid config.toml: {exc}")

        auth_api_key: str | None = None
        auth_access_token: str | None = None
        auth_mode: str | None = None
        auth_file = root_real / "auth.json"
        if auth_file.is_file() and auth_file.resolve().is_relative_to(root_real):
            try:
                if auth_file.stat().st_size <= MAX_DISCOVERY_FILE_BYTES:
                    auth_data = json.loads(auth_file.read_text(encoding="utf-8-sig"))
                    if isinstance(auth_data, dict):
                        raw_k = auth_data.get("OPENAI_API_KEY")
                        if isinstance(raw_k, str) and raw_k.strip():
                            auth_api_key = raw_k.strip()
                        raw_mode = auth_data.get("auth_mode")
                        if isinstance(raw_mode, str) and raw_mode.strip():
                            auth_mode = raw_mode.strip()
                        tokens = auth_data.get("tokens")
                        if isinstance(tokens, dict):
                            raw_tok = tokens.get("access_token")
                            if isinstance(raw_tok, str) and raw_tok.strip():
                                auth_access_token = raw_tok.strip()
            except Exception as exc:
                logger.debug("codex_dir.auth_parse_failed", error=str(exc))

        def _extract_provider_auth(p_table: dict[str, Any], is_primary: bool) -> tuple[str | None, str | None]:
            for field in ("experimental_bearer_token", "bearer_token", "api_key"):
                val = p_table.get(field)
                if isinstance(val, str) and val.strip():
                    return val.strip(), "Codex CLI Token"
            requires_auth = p_table.get("requires_openai_auth", True)
            if is_primary or requires_auth:
                if auth_api_key:
                    return auth_api_key, "Codex CLI API Key"
                if auth_access_token and requires_auth is not False:
                    label = f"Codex OAuth ({auth_mode})" if auth_mode else "Codex OAuth"
                    return auth_access_token, label
            return None, None

        active_provider_key = str(cfg.get("model_provider") or "openai")
        raw_providers = cfg.get("model_providers") or {}
        if not isinstance(raw_providers, dict):
            raw_providers = {}

        providers: list[DiscoveredProvider] = []
        p_cfg = raw_providers.get(active_provider_key) or {}
        if not isinstance(p_cfg, dict):
            p_cfg = {}

        base_url = str(p_cfg.get("base_url") or "https://api.openai.com/v1")
        provider_id = _infer_provider_id(active_provider_key, base_url)
        default_model = cfg.get("model") if isinstance(cfg.get("model"), str) else None
        primary_key, primary_acct = _extract_provider_auth(p_cfg, is_primary=True)
        primary_provider = DiscoveredProvider(
            id=provider_id,
            display_name=str(
                p_cfg.get("name") or ("OpenAI / Codex" if provider_id == "openai" else f"Codex · {active_provider_key}")
            ),
            protocol="openai_responses" if p_cfg.get("wire_api", "responses") == "responses" else "openai_chat",
            base_url=base_url,
            api_key_env=str(p_cfg.get("env_key") or "OPENAI_API_KEY"),
            default_model_id=default_model,
            source=self.source_id,
            local_api_key=primary_key,
            account_info=primary_acct,
        )
        providers.append(primary_provider)

        # Also register any additional [model_providers.*] entries
        for pkey, pval in raw_providers.items():
            if pkey == active_provider_key or not isinstance(pval, dict):
                continue
            p_url = str(pval.get("base_url") or "https://api.openai.com/v1")
            pid = _infer_provider_id(str(pkey), p_url)
            if any(p.id == pid for p in providers):
                continue
            extra_key, extra_acct = _extract_provider_auth(pval, is_primary=False)
            providers.append(
                DiscoveredProvider(
                    id=pid,
                    display_name=str(pval.get("name") or f"Codex · {pkey}"),
                    protocol="openai_responses" if pval.get("wire_api", "responses") == "responses" else "openai_chat",
                    base_url=p_url,
                    api_key_env=str(pval.get("env_key") or "OPENAI_API_KEY"),
                    source=self.source_id,
                    local_api_key=extra_key,
                    account_info=extra_acct,
                )
            )

        # Merge model_catalog_json (with realpath escape guard) and models_cache.json
        catalog_files: list[Path] = []
        custom_cat = cfg.get("model_catalog_json")
        if isinstance(custom_cat, str) and custom_cat.strip():
            candidate = (root_real / custom_cat).resolve()
            if candidate.is_file() and candidate.is_relative_to(root_real):
                catalog_files.append(candidate)
            else:
                logger.warning("codex_dir.catalog_path_rejected", path=custom_cat)

        cache_file = root_real / "models_cache.json"
        if cache_file.is_file() and cache_file.resolve().is_relative_to(root_real):
            catalog_files.append(cache_file.resolve())

        models: dict[str, DiscoveredModel] = {}
        for fpath in catalog_files:
            try:
                if fpath.stat().st_size > MAX_DISCOVERY_FILE_BYTES:
                    continue
                payload = json.loads(fpath.read_text(encoding="utf-8-sig"))
            except Exception as exc:
                logger.warning("codex_dir.catalog_parse_failed", file=fpath.name, error=str(exc))
                continue

            items = payload if isinstance(payload, list) else (payload.get("models") or payload.get("data") or [])
            if not isinstance(items, list):
                continue
            for item in items:
                if not isinstance(item, dict):
                    continue
                slug = item.get("slug") or item.get("model") or item.get("id")
                if not isinstance(slug, str) or not slug.strip():
                    continue
                if item.get("hidden") or item.get("visibility") == "hide":
                    continue
                efforts = normalize_efforts(
                    item.get("supported_reasoning_levels") or item.get("supportedReasoningEfforts") or []
                )
                raw_default = item.get("default_reasoning_level") or item.get("defaultReasoningEffort")
                default_effort = raw_default if isinstance(raw_default, str) and raw_default in efforts else (
                    efforts[0] if efforts else None
                )
                raw_eff_pct = item.get("effective_context_window_percent")
                eff_pct = int(raw_eff_pct) if isinstance(raw_eff_pct, (int, float)) and 0 < raw_eff_pct <= 100 else None
                cfg_ctx = cfg.get("model_context_window")
                fallback_ctx = int(cfg_ctx) if isinstance(cfg_ctx, (int, float)) and cfg_ctx > 0 else 200_000
                resolved_ctx = int(item.get("max_context_window") or item.get("context_window") or fallback_ctx)
                models.setdefault(
                    slug,
                    DiscoveredModel(
                        id=slug,
                        provider_id=provider_id,
                        display_name=str(item.get("display_name") or item.get("displayName") or slug),
                        description=str(item.get("description") or ""),
                        context_window=resolved_ctx,
                        effective_context_window_percent=eff_pct,
                        supported_reasoning_efforts=efforts,
                        default_reasoning_effort=default_effort,
                        reasoning_param="openai_reasoning_effort" if efforts else "",
                        source=self.source_id,
                    ),
                )

        if default_model and default_model not in models:
            cfg_effort = cfg.get("model_reasoning_effort")
            cfg_ctx = cfg.get("model_context_window")
            fallback_ctx = int(cfg_ctx) if isinstance(cfg_ctx, (int, float)) and cfg_ctx > 0 else 200_000
            efforts = ["low", "medium", "high"]
            models[default_model] = DiscoveredModel(
                id=default_model,
                provider_id=provider_id,
                display_name=default_model,
                context_window=fallback_ctx,
                supported_reasoning_efforts=efforts,
                default_reasoning_effort=cfg_effort if cfg_effort in efforts else "medium",
                reasoning_param="openai_reasoning_effort",
                source=self.source_id,
            )

        return DiscoverySnapshot(source=self.source_id, providers=providers, models=list(models.values()))
