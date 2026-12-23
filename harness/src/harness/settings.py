"""Hierarchical configuration loader backed by pydantic-settings."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Literal

import yaml
from pydantic import BaseModel, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

HARNESS_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_CONFIG_PATH = HARNESS_ROOT / "configs" / "harness.yaml"
DEFAULT_MODELS_PATH = HARNESS_ROOT / "configs" / "models.yaml"


class ServerSettings(BaseModel):
    host: str = "127.0.0.1"
    port: int = 17861


class StorageSettings(BaseModel):
    mode: Literal["local", "server"] = "local"
    data_dir: str = "~/.bugfix-harness"
    database_url: str | None = None

    def resolved_data_dir(self) -> Path:
        return Path(self.data_dir).expanduser().resolve()

    def resolved_database_url(self) -> str:
        if self.database_url:
            return self.database_url
        db_path = self.resolved_data_dir() / "harness.db"
        return f"sqlite+aiosqlite:///{db_path.as_posix()}"

    def resolved_checkpoint_db(self) -> Path:
        return self.resolved_data_dir() / "checkpoints.db"


class RuntimeSettings(BaseModel):
    global_parallel: int = 4
    project_parallel: int = 2
    attempt_timeout_s: int = 3600
    heartbeat_interval_s: int = 15
    lease_ttl_s: int = 60


class GuardrailSettings(BaseModel):
    parallel_input_check: bool = True
    verify_git_diff_match: bool = True


class AgentSettings(BaseModel):
    graph: Literal["pipeline", "supervisor", "best_of_n"] = "pipeline"
    diagnose_mode: Literal["auto", "diagnose_first"] = "auto"
    max_code_iterations: int = 4
    max_review_rounds: int = 2
    max_coder_turns: int = 40
    recursion_limit: int = 60
    guardrails: GuardrailSettings = Field(default_factory=GuardrailSettings)


class BudgetSettings(BaseModel):
    max_tokens_per_task: int = 2_000_000
    max_cost_usd_per_task: float = 3.0


class RagTopKSettings(BaseModel):
    dense: int = 50
    sparse: int = 50
    rerank: int = 15


class RagSettings(BaseModel):
    embedding: str = "BAAI/bge-m3"
    reranker: str = "BAAI/bge-reranker-v2-m3"
    top_k: RagTopKSettings = Field(default_factory=RagTopKSettings)


class SkillSemanticSettings(BaseModel):
    enabled: bool = True
    top_k: int = 5
    min_score: float = 0.45


class SkillSettings(BaseModel):
    mode: Literal["off", "selected", "all"] = "selected"
    extra_roots: list[str] = Field(default_factory=list)
    include_codex_roots: bool = True
    semantic: SkillSemanticSettings = Field(default_factory=SkillSemanticSettings)
    llm_judge: bool = False
    budget_ratio: float = 0.10
    auto_mode_skip: list[str] = Field(
        default_factory=lambda: ["人工确认方案", "写外部台账", "通读无关文档"]
    )


class ComposerSettings(BaseModel):
    show_context_usage: bool = True
    follow_up_mode: Literal["queue", "steer"] = "queue"
    max_attachments: int = 12
    max_upload_mib: int = 20
    max_input_chars: int = 4000


class DiscoverySourceToggle(BaseModel):
    enabled: bool = True
    paths: list[str] = Field(default_factory=list)


class LocalRuntimeEndpoints(BaseModel):
    ollama: str = "http://127.0.0.1:11434"
    vllm: str = "http://127.0.0.1:8000/v1"
    lmstudio: str = "http://127.0.0.1:1234/v1"


class LocalRuntimeSourceToggle(BaseModel):
    enabled: bool = True
    endpoints: LocalRuntimeEndpoints = Field(default_factory=LocalRuntimeEndpoints)


class ModelDiscoverySources(BaseModel):
    codex: DiscoverySourceToggle = Field(
        default_factory=lambda: DiscoverySourceToggle(enabled=True, paths=["~/.codex"])
    )
    gemini: DiscoverySourceToggle = Field(
        default_factory=lambda: DiscoverySourceToggle(enabled=True, paths=["~/.gemini"])
    )
    claude: DiscoverySourceToggle = Field(
        default_factory=lambda: DiscoverySourceToggle(
            enabled=True, paths=["~/.claude", "~/.claude.json"]
        )
    )
    continue_ide: DiscoverySourceToggle = Field(
        default_factory=lambda: DiscoverySourceToggle(enabled=True, paths=["~/.continue"]),
        alias="continue",
    )
    opencode: DiscoverySourceToggle = Field(
        default_factory=lambda: DiscoverySourceToggle(
            enabled=True, paths=["~/.config/opencode", "~/.opencode.json"]
        )
    )
    local_runtime: LocalRuntimeSourceToggle = Field(default_factory=LocalRuntimeSourceToggle)

    model_config = {"populate_by_name": True}


class ModelDiscoverySettings(BaseModel):
    enabled: bool = True
    watch_local_files: bool = True
    remote_refresh_ttl_s: int = 600
    probe_timeout_ms: int = 1500
    reuse_local_api_keys: bool = True
    sources: ModelDiscoverySources = Field(default_factory=ModelDiscoverySources)


class AudioSettings(BaseModel):
    stt_provider: Literal["openai", "local", "disabled"] = "openai"
    stt_model: str = "gpt-4o-mini-transcribe"
    language: str = "zh"


class LangfuseSettings(BaseModel):
    enabled: bool = False
    host: str = "http://127.0.0.1:3000"


class ObservabilitySettings(BaseModel):
    disable_vendor_cloud_tracing: bool = True
    langfuse: LangfuseSettings = Field(default_factory=LangfuseSettings)


class HarnessSettings(BaseSettings):
    """Top-level platform settings with YAML + env override."""

    model_config = SettingsConfigDict(
        env_prefix="HARNESS_",
        env_nested_delimiter="__",
        extra="ignore",
    )

    server: ServerSettings = Field(default_factory=ServerSettings)
    storage: StorageSettings = Field(default_factory=StorageSettings)
    runtime: RuntimeSettings = Field(default_factory=RuntimeSettings)
    agent: AgentSettings = Field(default_factory=AgentSettings)
    budget: BudgetSettings = Field(default_factory=BudgetSettings)
    rag: RagSettings = Field(default_factory=RagSettings)
    skills: SkillSettings = Field(default_factory=SkillSettings)
    composer: ComposerSettings = Field(default_factory=ComposerSettings)
    model_discovery: ModelDiscoverySettings = Field(default_factory=ModelDiscoverySettings)
    audio: AudioSettings = Field(default_factory=AudioSettings)
    observability: ObservabilitySettings = Field(default_factory=ObservabilitySettings)
    models_config_path: str = str(DEFAULT_MODELS_PATH)


def _deep_merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    merged = dict(base)
    for key, val in override.items():
        if isinstance(val, dict) and isinstance(merged.get(key), dict):
            merged[key] = _deep_merge(merged[key], val)
        else:
            merged[key] = val
    return merged


def _load_yaml_file(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {}
    raw = yaml.safe_load(path.read_text(encoding="utf-8-sig"))
    return raw if isinstance(raw, dict) else {}


def load_settings(
    config_path: Path | None = None,
    user_config_path: Path | None = None,
    overrides: dict[str, Any] | None = None,
) -> HarnessSettings:
    """Load merged settings: defaults -> user config -> overrides -> env vars."""
    data = _load_yaml_file(config_path or DEFAULT_CONFIG_PATH)
    resolved_user = user_config_path or (Path.home() / ".bugfix-harness" / "config.yaml")
    data = _deep_merge(data, _load_yaml_file(resolved_user))
    if overrides:
        data = _deep_merge(data, overrides)
    return HarnessSettings(**data)
