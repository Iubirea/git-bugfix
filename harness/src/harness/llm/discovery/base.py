"""Base types and normalization helpers for multi-source dynamic model discovery (Section 13.2)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

REASONING_ORDER: tuple[str, ...] = (
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "ultra",
    "persistent",
)

DiscoverySource = Literal[
    "codex-local",
    "gemini-local",
    "claude-local",
    "continue-local",
    "opencode-local",
    "local-runtime",
    "platform-config",
]

ProviderProtocol = Literal["openai_chat", "openai_responses", "gemini", "anthropic"]
AuthStatus = Literal["ready", "missing_key", "local_free"]

MAX_DISCOVERY_FILE_BYTES = 10 * 1024 * 1024  # 10 MiB


def normalize_efforts(raw: Any) -> list[str]:
    """Normalize supported_reasoning_levels from strings or dicts into ordered canonical effort list."""
    if not raw or not isinstance(raw, list):
        return []
    found: list[str] = []
    seen: set[str] = set()
    for item in raw:
        val: str | None = None
        if isinstance(item, str):
            val = item.strip().lower()
        elif isinstance(item, dict):
            v = item.get("effort") or item.get("level") or item.get("id")
            if isinstance(v, str):
                val = v.strip().lower()
        if val and val in REASONING_ORDER and val not in seen:
            seen.add(val)
            found.append(val)
    found.sort(key=lambda e: REASONING_ORDER.index(e))
    return found


@dataclass(slots=True)
class DiscoveredProvider:
    id: str
    display_name: str
    protocol: ProviderProtocol
    base_url: str
    api_key_env: str = ""
    auth_optional: bool = False
    default_model_id: str | None = None
    source: DiscoverySource = "platform-config"
    local_api_key: str | None = None
    account_info: str | None = None


@dataclass(slots=True)
class DiscoveredModel:
    id: str
    provider_id: str
    display_name: str
    source: DiscoverySource
    description: str = ""
    context_window: int = 200_000
    effective_context_window_percent: int | None = None
    tools: bool = True
    structured: bool = True
    supported_reasoning_efforts: list[str] = field(default_factory=list)
    default_reasoning_effort: str | None = None
    reasoning_param: str = ""


@dataclass(slots=True)
class DiscoverySnapshot:
    source: DiscoverySource
    providers: list[DiscoveredProvider] = field(default_factory=list)
    models: list[DiscoveredModel] = field(default_factory=list)
    healthy: bool = True
    stale: bool = False
    error: str | None = None

    @classmethod
    def empty(cls, source: DiscoverySource, *, healthy: bool = True, error: str | None = None) -> DiscoverySnapshot:
        return cls(source=source, providers=[], models=[], healthy=healthy, error=error)


class ModelDiscoveryAdapter(Protocol):
    source_id: DiscoverySource

    async def discover(self) -> DiscoverySnapshot: ...
