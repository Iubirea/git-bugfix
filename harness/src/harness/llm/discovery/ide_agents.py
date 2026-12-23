"""Read-only ~/.continue & ~/.config/opencode discovery adapters (Section 13.2.1)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import structlog
import yaml

from harness.llm.discovery.base import (
    MAX_DISCOVERY_FILE_BYTES,
    DiscoveredModel,
    DiscoveredProvider,
    DiscoverySnapshot,
    DiscoverySource,
)

logger = structlog.get_logger(__name__)

PROVIDER_DISPLAY_MAP: dict[str, tuple[str, str]] = {
    "openai": ("OpenAI / Codex", "openai_chat"),
    "gemini": ("Google Gemini", "gemini"),
    "google": ("Google Gemini", "gemini"),
    "anthropic": ("Anthropic Claude", "anthropic"),
    "deepseek": ("DeepSeek", "openai_chat"),
    "dashscope": ("通义千问 DashScope", "openai_chat"),
    "siliconflow": ("SiliconFlow 硅基流动", "openai_chat"),
    "openrouter": ("OpenRouter", "openai_chat"),
    "zhipu": ("智谱 GLM", "openai_chat"),
    "moonshot": ("Moonshot Kimi", "openai_chat"),
    "ollama": ("Ollama (本地)", "openai_chat"),
}


class ContinueDirDiscoveryAdapter:
    source_id: DiscoverySource = "continue-local"

    def __init__(self, continue_dir: Path | None = None) -> None:
        self.root = (continue_dir or (Path.home() / ".continue")).expanduser()

    def watch_paths(self) -> list[Path]:
        return [self.root] if self.root.is_dir() else []

    async def discover(self) -> DiscoverySnapshot:
        if not self.root.is_dir():
            return DiscoverySnapshot.empty(self.source_id)

        payload: dict[str, Any] = {}
        for name in ("config.yaml", "config.yml", "config.json"):
            fpath = self.root / name
            if fpath.is_file() and fpath.stat().st_size <= MAX_DISCOVERY_FILE_BYTES:
                try:
                    raw = fpath.read_text(encoding="utf-8-sig")
                    parsed = json.loads(raw) if name.endswith(".json") else yaml.safe_load(raw)
                    if isinstance(parsed, dict):
                        payload = parsed
                        break
                except Exception as exc:
                    logger.warning("continue_dir.parse_failed", file=name, error=str(exc))

        raw_models = payload.get("models")
        if not isinstance(raw_models, list):
            return DiscoverySnapshot.empty(self.source_id)

        providers: dict[str, DiscoveredProvider] = {}
        models: list[DiscoveredModel] = []
        for entry in raw_models:
            if not isinstance(entry, dict):
                continue
            raw_prov = str(entry.get("provider") or "openai").lower()
            pid = "gemini" if raw_prov == "google" else raw_prov
            model_id = str(entry.get("model") or entry.get("name") or "").strip()
            if not model_id:
                continue
            disp, proto = PROVIDER_DISPLAY_MAP.get(pid, (pid.capitalize(), "openai_chat"))
            raw_key = entry.get("apiKey")
            local_key = raw_key.strip() if isinstance(raw_key, str) and raw_key.strip() else None
            providers.setdefault(
                pid,
                DiscoveredProvider(
                    id=pid,
                    display_name=disp,
                    protocol=proto,  # type: ignore[arg-type]
                    base_url=str(entry.get("apiBase") or entry.get("baseUrl") or ""),
                    auth_optional=(pid == "ollama"),
                    source=self.source_id,
                    local_api_key=local_key,
                    account_info="Continue Config Key" if local_key else None,
                ),
            )
            ctx = int(entry.get("contextLength") or entry.get("max_input_tokens") or entry.get("context_window") or 128_000)
            models.append(
                DiscoveredModel(
                    id=model_id,
                    provider_id=pid,
                    display_name=str(entry.get("title") or entry.get("name") or model_id),
                    context_window=ctx,
                    source=self.source_id,
                )
            )
        return DiscoverySnapshot(source=self.source_id, providers=list(providers.values()), models=models)


class OpenCodeDiscoveryAdapter:
    source_id: DiscoverySource = "opencode-local"

    def __init__(self, paths: list[Path] | None = None) -> None:
        self.paths = paths or [
            (Path.home() / ".config" / "opencode" / "opencode.json").expanduser(),
            (Path.home() / ".opencode.json").expanduser(),
        ]

    def watch_paths(self) -> list[Path]:
        watched: list[Path] = []
        for p in self.paths:
            if p.is_dir():
                watched.append(p)
            elif p.exists():
                watched.append(p.parent)
        return watched

    def _resolve_config_files(self) -> list[Path]:
        files: list[Path] = []
        for p in self.paths:
            if p.is_dir():
                for name in ("opencode.json", "opencode.jsonc"):
                    cand = p / name
                    if cand.is_file():
                        files.append(cand)
                        break
            elif p.is_file():
                files.append(p)
        return files

    async def discover(self) -> DiscoverySnapshot:
        providers: dict[str, DiscoveredProvider] = {}
        models: list[DiscoveredModel] = []
        for fpath in self._resolve_config_files():
            if fpath.stat().st_size > MAX_DISCOVERY_FILE_BYTES:
                continue
            try:
                raw_text = fpath.read_text(encoding="utf-8-sig")
                data = json.loads(raw_text)
            except ValueError:
                continue
            prov_map = data.get("provider") if isinstance(data, dict) else None
            if not isinstance(prov_map, dict):
                continue
            for pid, pcfg in prov_map.items():
                if not isinstance(pcfg, dict):
                    continue
                norm_pid = str(pid).lower()
                disp, proto = PROVIDER_DISPLAY_MAP.get(norm_pid, (str(pcfg.get("name") or pid), "openai_chat"))
                opts = pcfg.get("options") if isinstance(pcfg.get("options"), dict) else {}
                raw_key = opts.get("apiKey")
                local_key = raw_key.strip() if isinstance(raw_key, str) and raw_key.strip() else None
                providers.setdefault(
                    norm_pid,
                    DiscoveredProvider(
                        id=norm_pid,
                        display_name=disp,
                        protocol=proto,  # type: ignore[arg-type]
                        base_url=str(opts.get("baseURL") or ""),
                        source=self.source_id,
                        local_api_key=local_key,
                        account_info="OpenCode Config Key" if local_key else None,
                    ),
                )
                for mid, mcfg in (pcfg.get("models") or {}).items():
                    if not isinstance(mcfg, dict):
                        continue
                    limit = mcfg.get("limit") if isinstance(mcfg.get("limit"), dict) else {}
                    models.append(
                        DiscoveredModel(
                            id=str(mid),
                            provider_id=norm_pid,
                            display_name=str(mcfg.get("name") or mid),
                            context_window=int(limit.get("context") or mcfg.get("context_window") or 128_000),
                            source=self.source_id,
                        )
                    )
        return DiscoverySnapshot(source=self.source_id, providers=list(providers.values()), models=models)
