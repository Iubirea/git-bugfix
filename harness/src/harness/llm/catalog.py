"""Dynamic model catalog aggregator with priority merge, watchfiles hot-reload, and routing (Section 13.2-13.3)."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import structlog
import yaml
from watchfiles import awatch

from harness.domain.models import CamelModel
from harness.llm.discovery.base import (
    REASONING_ORDER,
    AuthStatus,
    DiscoveredModel,
    DiscoveredProvider,
    DiscoverySnapshot,
    DiscoverySource,
    ProviderProtocol,
    normalize_efforts,
)
from harness.llm.discovery.claude_dir import ClaudeDirDiscoveryAdapter
from harness.llm.discovery.codex_dir import CodexDirDiscoveryAdapter
from harness.llm.discovery.gemini_dir import GeminiDirDiscoveryAdapter
from harness.llm.discovery.ide_agents import ContinueDirDiscoveryAdapter, OpenCodeDiscoveryAdapter
from harness.llm.discovery.local_runtime import LocalRuntimeDiscoveryAdapter
from harness.settings import HarnessSettings

logger = structlog.get_logger(__name__)

# Priority (higher wins): user_override (4) > local AI dir (3) > remote/local runtime (2) > platform-config (1)
SOURCE_PRIORITY: dict[DiscoverySource, int] = {
    "platform-config": 1,
    "local-runtime": 2,
    "continue-local": 3,
    "opencode-local": 3,
    "claude-local": 3,
    "gemini-local": 3,
    "codex-local": 3,
}


@dataclass(slots=True)
class ModelSpec:
    key: str  # provider_id/model_id
    provider: str
    provider_name: str
    name: str
    display_name: str
    protocol: ProviderProtocol
    base_url: str
    api_key: str | None
    auth_status: AuthStatus
    source: DiscoverySource
    description: str = ""
    ctx: int = 200_000
    effective_context_window_percent: int | None = None
    available: bool = False
    account_info: str | None = None
    tools: bool = True
    structured: bool = True
    supported_reasoning_efforts: list[str] = field(default_factory=list)
    default_reasoning_effort: str | None = None
    reasoning_param: str = ""
    timeout_s: float = 180.0

    def resolve_effort(self, requested: str | None) -> str | None:
        efforts = self.supported_reasoning_efforts
        if not efforts:
            return None
        if len(efforts) == 1:
            return efforts[0]
        if requested and requested in efforts:
            return requested
        if self.default_reasoning_effort and self.default_reasoning_effort in efforts:
            return self.default_reasoning_effort
        if requested and requested in REASONING_ORDER:
            target_idx = REASONING_ORDER.index(requested)
            return min(efforts, key=lambda e: abs(REASONING_ORDER.index(e) - target_idx))
        return efforts[0]

    def build_vendor_thinking_body(self, effort: str | None) -> dict[str, Any] | None:
        if not effort:
            return None
        if self.protocol == "gemini":
            budgets = {"none": 0, "low": 2048, "medium": 8192, "high": 24576}
            return {"thinking_config": {"thinking_budget": budgets.get(effort, 8192)}}
        if self.protocol == "anthropic":
            if effort == "none":
                return None
            budgets = {"low": 2048, "medium": 8192, "high": 16384, "max": 32768}
            return {"thinking": {"type": "enabled", "budget_tokens": budgets.get(effort, 8192)}}
        return None


class ProviderCatalogItem(CamelModel):
    id: str
    display_name: str
    protocol: ProviderProtocol
    sources: list[DiscoverySource]
    auth_status: AuthStatus
    available: bool = False
    account_info: str | None = None
    default_model_id: str | None = None
    model_count: int = 0


class ModelCatalogItem(CamelModel):
    id: str
    provider_id: str
    provider_name: str
    display_name: str
    source: DiscoverySource
    description: str = ""
    context_window: int = 200_000
    available: bool = False
    supported_reasoning_efforts: list[str] = []
    default_reasoning_effort: str | None = None


class DiscoverySourceStatus(CamelModel):
    source: DiscoverySource
    healthy: bool = True
    stale: bool = False
    model_count: int = 0
    error: str | None = None


class CatalogResponse(CamelModel):
    catalog_version: str
    default_provider_id: str
    default_model_id: str
    providers: list[ProviderCatalogItem]
    models: list[ModelCatalogItem]
    discovery_sources: list[DiscoverySourceStatus]


class DynamicModelCatalog:
    """Aggregates static models.yaml + local AI directories + local runtimes with hot-reload."""

    def __init__(
        self,
        settings: HarnessSettings,
        *,
        adapters: list[Any] | None = None,
        on_updated: Callable[[CatalogResponse], Awaitable[None]] | None = None,
    ) -> None:
        self.settings = settings
        self._on_updated = on_updated
        self._user_api_keys: dict[str, str] = {}
        self._routes: dict[str, dict[str, Any]] = {}
        self._providers: dict[str, ProviderCatalogItem] = {}
        self._provider_meta: dict[str, DiscoveredProvider] = {}
        self._specs: dict[str, ModelSpec] = {}
        self._source_statuses: list[DiscoverySourceStatus] = []
        self._catalog_version = "sha:init"
        self._watch_task: asyncio.Task[None] | None = None
        self._stop_event = asyncio.Event()

        if adapters is not None:
            self._adapters = adapters
        else:
            self._adapters = self._build_default_adapters()

    def _build_default_adapters(self) -> list[Any]:
        cfg = self.settings.model_discovery
        if not cfg.enabled:
            return []
        timeout_s = max(0.3, cfg.probe_timeout_ms / 1000.0)
        adapters: list[Any] = []
        if cfg.sources.codex.enabled:
            codex_path = Path(cfg.sources.codex.paths[0]) if cfg.sources.codex.paths else None
            adapters.append(CodexDirDiscoveryAdapter(codex_home=codex_path))
        if cfg.sources.gemini.enabled:
            gemini_path = Path(cfg.sources.gemini.paths[0]) if cfg.sources.gemini.paths else None
            adapters.append(GeminiDirDiscoveryAdapter(gemini_home=gemini_path, timeout_s=timeout_s))
        if cfg.sources.claude.enabled:
            claude_dir = Path(cfg.sources.claude.paths[0]) if cfg.sources.claude.paths else None
            claude_json = Path(cfg.sources.claude.paths[1]) if len(cfg.sources.claude.paths) > 1 else None
            adapters.append(ClaudeDirDiscoveryAdapter(claude_dir=claude_dir, claude_json=claude_json, timeout_s=timeout_s))
        if cfg.sources.continue_ide.enabled:
            cpath = Path(cfg.sources.continue_ide.paths[0]) if cfg.sources.continue_ide.paths else None
            adapters.append(ContinueDirDiscoveryAdapter(continue_dir=cpath))
        if cfg.sources.opencode.enabled:
            opaths = [Path(p).expanduser() for p in cfg.sources.opencode.paths] if cfg.sources.opencode.paths else None
            adapters.append(OpenCodeDiscoveryAdapter(paths=opaths))
        if cfg.sources.local_runtime.enabled:
            ep = cfg.sources.local_runtime.endpoints
            adapters.append(
                LocalRuntimeDiscoveryAdapter(
                    ollama_url=ep.ollama,
                    vllm_url=ep.vllm,
                    lmstudio_url=ep.lmstudio,
                    timeout_s=timeout_s,
                )
            )
        return adapters

    def set_api_key(self, provider_id: str, api_key: str) -> None:
        """Write-only API key update; never returned to frontend."""
        if api_key.strip():
            self._user_api_keys[provider_id] = api_key.strip()
        else:
            self._user_api_keys.pop(provider_id, None)

    def _resolve_api_key(
        self,
        prov: DiscoveredProvider,
        sources: list[DiscoverySource] | None = None,
    ) -> tuple[str | None, AuthStatus, str | None]:
        src_list = sources or [prov.source]
        if prov.id in self._user_api_keys:
            return self._user_api_keys[prov.id], "ready", "手动配置 Key"
        if prov.api_key_env and os.environ.get(prov.api_key_env):
            return os.environ[prov.api_key_env], "ready", f"环境变量 {prov.api_key_env}"
        if self.settings.model_discovery.reuse_local_api_keys and prov.local_api_key:
            return prov.local_api_key, "ready", prov.account_info or "CLI 自动识别"
        if prov.auth_optional:
            if "local-runtime" in src_list:
                return None, "local_free", prov.account_info or "本地服务免密"
            return None, "missing_key", None
        return None, "missing_key", None

    def _load_static_models_yaml(self) -> DiscoverySnapshot:
        path = Path(self.settings.models_config_path)
        if not path.is_file():
            return DiscoverySnapshot.empty("platform-config")
        raw = yaml.safe_load(path.read_text(encoding="utf-8-sig")) or {}
        self._routes = raw.get("routes") or {}
        providers: list[DiscoveredProvider] = []
        for pid, pcfg in (raw.get("providers") or {}).items():
            if not isinstance(pcfg, dict):
                continue
            providers.append(
                DiscoveredProvider(
                    id=str(pid),
                    display_name=str(pcfg.get("display_name") or pid),
                    protocol=pcfg.get("protocol", "openai_chat"),
                    base_url=str(pcfg.get("base_url") or ""),
                    api_key_env=str(pcfg.get("api_key_env") or ""),
                    auth_optional=bool(pcfg.get("auth_optional", False)),
                    source="platform-config",
                )
            )
        models: list[DiscoveredModel] = []
        for _, mcfg in (raw.get("models") or {}).items():
            if not isinstance(mcfg, dict):
                continue
            pid = str(mcfg.get("provider") or "openai")
            mid = str(mcfg.get("name") or "")
            if not mid:
                continue
            efforts = normalize_efforts(mcfg.get("supported_reasoning_efforts") or [])
            default_eff = mcfg.get("default_reasoning_effort")
            models.append(
                DiscoveredModel(
                    id=mid,
                    provider_id=pid,
                    display_name=str(mcfg.get("display_name") or mid),
                    description=str(mcfg.get("description") or ""),
                    context_window=int(mcfg.get("ctx") or 200_000),
                    tools=bool(mcfg.get("tools", True)),
                    structured=bool(mcfg.get("structured", True)),
                    supported_reasoning_efforts=efforts,
                    default_reasoning_effort=default_eff if default_eff in efforts else (efforts[0] if efforts else None),
                    reasoning_param=str(mcfg.get("reasoning_param") or ""),
                    source="platform-config",
                )
            )
        return DiscoverySnapshot(source="platform-config", providers=providers, models=models)

    async def refresh(self) -> CatalogResponse:
        static_snap = self._load_static_models_yaml()
        adapter_snaps: list[DiscoverySnapshot] = []
        if self._adapters:
            results = await asyncio.gather(*(a.discover() for a in self._adapters), return_exceptions=True)
            for adapter, res in zip(self._adapters, results):
                if isinstance(res, Exception):
                    logger.warning("model_discovery.adapter_failed", source=adapter.source_id, error=str(res))
                    adapter_snaps.append(DiscoverySnapshot.empty(adapter.source_id, healthy=False, error=str(res)))
                else:
                    adapter_snaps.append(res)

        all_snaps = [static_snap, *adapter_snaps]
        merged_providers: dict[str, DiscoveredProvider] = {}
        provider_sources: dict[str, list[DiscoverySource]] = {}
        merged_models: dict[tuple[str, str], tuple[int, DiscoveredModel]] = {}
        source_statuses: list[DiscoverySourceStatus] = []

        for snap in all_snaps:
            source_statuses.append(
                DiscoverySourceStatus(
                    source=snap.source,
                    healthy=snap.healthy,
                    stale=snap.stale,
                    model_count=len(snap.models),
                    error=snap.error,
                )
            )
            prio = SOURCE_PRIORITY.get(snap.source, 1)
            for prov in snap.providers:
                provider_sources.setdefault(prov.id, [])
                if snap.source not in provider_sources[prov.id]:
                    provider_sources[prov.id].append(snap.source)
                existing_p = merged_providers.get(prov.id)
                if existing_p is None or prio >= SOURCE_PRIORITY.get(existing_p.source, 1):
                    merged_providers[prov.id] = DiscoveredProvider(
                        id=prov.id,
                        display_name=prov.display_name or (existing_p.display_name if existing_p else prov.id),
                        protocol=prov.protocol,
                        base_url=prov.base_url or (existing_p.base_url if existing_p else ""),
                        api_key_env=prov.api_key_env or (existing_p.api_key_env if existing_p else ""),
                        auth_optional=prov.auth_optional or (existing_p.auth_optional if existing_p else False),
                        default_model_id=prov.default_model_id or (existing_p.default_model_id if existing_p else None),
                        source=snap.source,
                        local_api_key=prov.local_api_key or (existing_p.local_api_key if existing_p else None),
                        account_info=prov.account_info or (existing_p.account_info if existing_p else None),
                    )

            for mod in snap.models:
                key = (mod.provider_id, mod.id)
                prev = merged_models.get(key)
                if prev is None or prio >= prev[0]:
                    merged_models[key] = (prio, mod)

        specs: dict[str, ModelSpec] = {}
        model_counts: dict[str, int] = {}
        for (pid, mid), (_, mod) in merged_models.items():
            prov = merged_providers.get(pid)
            if prov is None:
                prov = DiscoveredProvider(
                    id=pid,
                    display_name=pid.capitalize(),
                    protocol="openai_chat",
                    base_url="",
                    source=mod.source,
                )
                merged_providers[pid] = prov
                provider_sources.setdefault(pid, [mod.source])
            p_sources = provider_sources.get(pid, [prov.source])
            api_key, auth_status, account_info = self._resolve_api_key(prov, p_sources)
            is_available = auth_status in ("ready", "local_free")
            composite = f"{pid}/{mid}"
            specs[composite] = ModelSpec(
                key=composite,
                provider=pid,
                provider_name=prov.display_name,
                name=mid,
                display_name=mod.display_name,
                protocol=prov.protocol,
                base_url=prov.base_url,
                api_key=api_key,
                auth_status=auth_status,
                source=mod.source,
                description=mod.description,
                ctx=mod.context_window,
                effective_context_window_percent=mod.effective_context_window_percent,
                available=is_available,
                account_info=account_info,
                tools=mod.tools,
                structured=mod.structured,
                supported_reasoning_efforts=list(mod.supported_reasoning_efforts),
                default_reasoning_effort=mod.default_reasoning_effort,
                reasoning_param=mod.reasoning_param,
            )
            model_counts[pid] = model_counts.get(pid, 0) + 1

        provider_items: dict[str, ProviderCatalogItem] = {}
        for pid, prov in merged_providers.items():
            p_sources = provider_sources.get(pid, [prov.source])
            _, auth_status, account_info = self._resolve_api_key(prov, p_sources)
            mcount = model_counts.get(pid, 0)
            provider_items[pid] = ProviderCatalogItem(
                id=pid,
                display_name=prov.display_name,
                protocol=prov.protocol,
                sources=p_sources,
                auth_status=auth_status,
                available=(mcount > 0 and auth_status in ("ready", "local_free")),
                account_info=account_info,
                default_model_id=prov.default_model_id,
                model_count=mcount,
            )

        self._provider_meta = merged_providers
        self._providers = provider_items
        self._specs = specs
        self._source_statuses = source_statuses

        digest_payload = json.dumps(
            {
                "providers": sorted(provider_items.keys()),
                "models": sorted(specs.keys()),
            },
            sort_keys=True,
        )
        new_version = "sha:" + hashlib.sha256(digest_payload.encode()).hexdigest()[:12]
        changed = new_version != self._catalog_version
        self._catalog_version = new_version

        response = self.snapshot()
        if changed and self._on_updated is not None:
            await self._on_updated(response)
        return response

    def snapshot(self) -> CatalogResponse:
        providers = sorted(
            self._providers.values(),
            key=lambda p: (0 if p.available else 1, 0 if p.model_count > 0 else 1, p.display_name.lower()),
        )
        models = [
            ModelCatalogItem(
                id=s.name,
                provider_id=s.provider,
                provider_name=s.provider_name,
                display_name=s.display_name,
                source=s.source,
                description=s.description,
                context_window=s.ctx,
                available=s.available,
                supported_reasoning_efforts=list(s.supported_reasoning_efforts),
                default_reasoning_effort=s.default_reasoning_effort,
            )
            for s in self._specs.values()
        ]
        available_providers = [p for p in providers if p.available]
        if available_providers:
            cli_first = next(
                (p for p in available_providers if any(s != "platform-config" for s in p.sources)),
                available_providers[0],
            )
            default_provider_id = cli_first.id
        else:
            default_provider_id = "openai" if "openai" in self._providers else (providers[0].id if providers else "openai")
        default_model_id = (
            self._providers[default_provider_id].default_model_id
            if default_provider_id in self._providers and self._providers[default_provider_id].default_model_id
            else next((m.id for m in models if m.provider_id == default_provider_id), models[0].id if models else "")
        )
        return CatalogResponse(
            catalog_version=self._catalog_version,
            default_provider_id=default_provider_id,
            default_model_id=default_model_id,
            providers=providers,
            models=models,
            discovery_sources=list(self._source_statuses),
        )

    def get_spec(self, provider_id: str, model_id: str) -> ModelSpec | None:
        return self._specs.get(f"{provider_id}/{model_id}")

    def route(self, role: str, override: dict[str, Any] | None = None) -> list[ModelSpec]:
        chain: list[ModelSpec] = []
        seen: set[str] = set()

        def _add(key: str) -> None:
            if key in self._specs and key not in seen:
                seen.add(key)
                chain.append(self._specs[key])

        if override and override.get("provider_id") and override.get("model_id"):
            _add(f"{override['provider_id']}/{override['model_id']}")
        elif override and override.get("model_id"):
            for k, spec in self._specs.items():
                if spec.name == override["model_id"]:
                    _add(k)
                    break

        route_cfg = self._routes.get(role) or self._routes.get("code") or {}
        if primary := route_cfg.get("primary"):
            _add(str(primary))
        for fb in route_cfg.get("fallbacks") or []:
            _add(str(fb))

        if not chain and self._specs:
            chain.append(next(iter(self._specs.values())))
        return chain

    def start_watching(self) -> None:
        if not self.settings.model_discovery.watch_local_files or self._watch_task is not None:
            return
        watch_dirs: list[Path] = []
        cfg_path = Path(self.settings.models_config_path)
        if cfg_path.parent.is_dir():
            watch_dirs.append(cfg_path.parent)
        for adapter in self._adapters:
            if hasattr(adapter, "watch_paths"):
                for p in adapter.watch_paths():
                    if Path(p).exists():
                        watch_dirs.append(Path(p))
        if not watch_dirs:
            return
        self._stop_event.clear()
        self._watch_task = asyncio.create_task(self._watch_loop(watch_dirs))

    async def _watch_loop(self, watch_dirs: list[Path]) -> None:
        watched_names = {
            "config.toml",
            "auth.json",
            "models_cache.json",
            "settings.json",
            ".claude.json",
            ".credentials.json",
            "oauth_creds.json",
            "opencode.json",
            "opencode.jsonc",
            "config.yaml",
            "config.yml",
            "config.json",
            "models.yaml",
        }

        def _is_relevant_change(_change: Any, path_str: str) -> bool:
            name = Path(path_str).name.lower()
            return name in watched_names or ("catalog" in name and name.endswith(".json"))

        try:
            async for _changes in awatch(
                *watch_dirs,
                watch_filter=_is_relevant_change,
                debounce=500,
                stop_event=self._stop_event,
            ):
                try:
                    await self.refresh()
                except Exception as exc:
                    logger.warning("model_discovery.watch_refresh_failed", error=str(exc))
        except asyncio.CancelledError:
            return

    async def stop_watching(self) -> None:
        self._stop_event.set()
        if self._watch_task is not None:
            self._watch_task.cancel()
            try:
                await self._watch_task
            except asyncio.CancelledError:
                pass
            self._watch_task = None
