"""Local runtime discovery adapter for Ollama / vLLM / LM Studio with strict 1.5s timeout (Section 13.2.1)."""

from __future__ import annotations

import asyncio

import httpx

from harness.llm.discovery.base import (
    DiscoveredModel,
    DiscoveredProvider,
    DiscoverySnapshot,
    DiscoverySource,
)


class LocalRuntimeDiscoveryAdapter:
    source_id: DiscoverySource = "local-runtime"

    def __init__(
        self,
        *,
        ollama_url: str = "http://127.0.0.1:11434",
        vllm_url: str = "http://127.0.0.1:8000/v1",
        lmstudio_url: str = "http://127.0.0.1:1234/v1",
        timeout_s: float = 1.5,
    ) -> None:
        self.ollama_url = ollama_url.rstrip("/")
        self.vllm_url = vllm_url.rstrip("/")
        self.lmstudio_url = lmstudio_url.rstrip("/")
        self.timeout_s = timeout_s

    def watch_paths(self) -> list:
        return []

    async def _probe_ollama(self, client: httpx.AsyncClient) -> tuple[DiscoveredProvider | None, list[DiscoveredModel]]:
        try:
            resp = await client.get(f"{self.ollama_url}/api/tags")
            resp.raise_for_status()
            items = resp.json().get("models", [])
            if not isinstance(items, list) or not items:
                return None, []
            models: list[DiscoveredModel] = []
            for item in items:
                name = str(item.get("name") or "").strip()
                if not name:
                    continue
                is_reasoning = any(k in name.lower() for k in ("r1", "qwq", "thinking", "o1", "o3"))
                ctx_len = int(item.get("context_length") or 32_768)
                models.append(
                    DiscoveredModel(
                        id=name,
                        provider_id="ollama",
                        display_name=name,
                        context_window=ctx_len,
                        supported_reasoning_efforts=["none", "medium", "high"] if is_reasoning else [],
                        default_reasoning_effort="medium" if is_reasoning else None,
                        source=self.source_id,
                    )
                )
            provider = DiscoveredProvider(
                id="ollama",
                display_name="Ollama (本地)",
                protocol="openai_chat",
                base_url=f"{self.ollama_url}/v1",
                auth_optional=True,
                default_model_id=models[0].id if models else None,
                source=self.source_id,
                account_info="本地服务免密",
            )
            return provider, models
        except Exception:
            return None, []

    async def _probe_openai_compat(
        self,
        client: httpx.AsyncClient,
        *,
        provider_id: str,
        display_name: str,
        base_url: str,
    ) -> tuple[DiscoveredProvider | None, list[DiscoveredModel]]:
        try:
            resp = await client.get(f"{base_url}/models")
            resp.raise_for_status()
            items = resp.json().get("data", [])
            if not isinstance(items, list) or not items:
                return None, []
            models = [
                DiscoveredModel(
                    id=str(item["id"]),
                    provider_id=provider_id,
                    display_name=str(item["id"]),
                    context_window=int(
                        item.get("max_model_len") or item.get("context_length") or item.get("context_window") or 32_768
                    ),
                    source=self.source_id,
                )
                for item in items
                if isinstance(item, dict) and item.get("id")
            ]
            provider = DiscoveredProvider(
                id=provider_id,
                display_name=display_name,
                protocol="openai_chat",
                base_url=base_url,
                auth_optional=True,
                default_model_id=models[0].id if models else None,
                source=self.source_id,
                account_info="本地服务免密",
            )
            return provider, models
        except Exception:
            return None, []

    async def discover(self) -> DiscoverySnapshot:
        async with httpx.AsyncClient(timeout=self.timeout_s) as client:
            results = await asyncio.gather(
                self._probe_ollama(client),
                self._probe_openai_compat(client, provider_id="vllm", display_name="vLLM 本地服务", base_url=self.vllm_url),
                self._probe_openai_compat(client, provider_id="lmstudio", display_name="LM Studio", base_url=self.lmstudio_url),
            )
        providers: list[DiscoveredProvider] = []
        models: list[DiscoveredModel] = []
        for prov, mods in results:
            if prov is not None:
                providers.append(prov)
            models.extend(mods)
        return DiscoverySnapshot(source=self.source_id, providers=providers, models=models)
