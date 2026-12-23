"""Tests for multi-source dynamic model discovery (.codex, .gemini, .claude, .continue, Ollama) and priority merge."""

from __future__ import annotations

import json
import httpx
import pytest
import respx

from harness.llm.catalog import DynamicModelCatalog
from harness.llm.discovery.claude_dir import ClaudeDirDiscoveryAdapter
from harness.llm.discovery.codex_dir import CodexDirDiscoveryAdapter
from harness.llm.discovery.gemini_dir import GeminiDirDiscoveryAdapter
from harness.llm.discovery.ide_agents import ContinueDirDiscoveryAdapter
from harness.llm.discovery.local_runtime import LocalRuntimeDiscoveryAdapter
from harness.settings import load_settings


@pytest.mark.asyncio
async def test_codex_dir_discovery_and_path_escape_guard(tmp_path) -> None:
    codex_dir = tmp_path / ".codex"
    codex_dir.mkdir()
    (codex_dir / "config.toml").write_text(
        """
model = "gpt-6.3-astra"
model_provider = "openai"
model_catalog_json = "custom_catalog.json"
""",
        encoding="utf-8",
    )
    (codex_dir / "custom_catalog.json").write_text(
        json.dumps(
            {
                "models": [
                    {
                        "slug": "gpt-6.3-astra",
                        "display_name": "GPT-6.3-Astra",
                        "context_window": 272000,
                        "supported_reasoning_levels": [{"effort": "low"}, {"effort": "high"}, {"effort": "ultra"}],
                        "default_reasoning_level": "high",
                    },
                    {
                        "slug": "secret-hidden-model",
                        "visibility": "hide",
                    },
                ]
            }
        ),
        encoding="utf-8",
    )

    adapter = CodexDirDiscoveryAdapter(codex_home=codex_dir)
    snap = await adapter.discover()
    assert snap.healthy
    assert len(snap.models) == 1
    m = snap.models[0]
    assert m.id == "gpt-6.3-astra"
    assert m.context_window == 272000
    assert m.supported_reasoning_efforts == ["low", "high", "ultra"]
    assert m.default_reasoning_effort == "high"

    # Path traversal in model_catalog_json must be ignored
    outside = tmp_path / "outside.json"
    outside.write_text(json.dumps([{"slug": "escaped-model"}]), encoding="utf-8")
    (codex_dir / "config.toml").write_text('model_catalog_json = "../outside.json"\n', encoding="utf-8")
    snap2 = await adapter.discover()
    assert all(mod.id != "escaped-model" for mod in snap2.models)


@pytest.mark.asyncio
@respx.mock
async def test_gemini_and_ollama_discovery_and_catalog_merge(tmp_path) -> None:
    gemini_dir = tmp_path / ".gemini"
    gemini_dir.mkdir()
    (gemini_dir / "settings.json").write_text(json.dumps({"model": "gemini-2.5-pro"}), encoding="utf-8")

    respx.get("https://generativelanguage.googleapis.com/v1beta/models").mock(
        return_value=httpx.Response(
            200,
            json={
                "models": [
                    {
                        "name": "models/gemini-2.5-pro",
                        "displayName": "Gemini 2.5 Pro",
                        "inputTokenLimit": 1048576,
                        "supportedGenerationMethods": ["generateContent"],
                        "thinking": True,
                    },
                    {
                        "name": "models/embedding-001",
                        "supportedGenerationMethods": ["embedContent"],
                    },
                ]
            },
        )
    )
    respx.get("http://127.0.0.1:11434/api/tags").mock(
        return_value=httpx.Response(200, json={"models": [{"name": "qwen2.5-coder:14b"}, {"name": "deepseek-r1:14b"}]})
    )
    respx.get("http://127.0.0.1:8000/v1/models").mock(side_effect=httpx.ConnectError("not running"))
    respx.get("http://127.0.0.1:1234/v1/models").mock(side_effect=httpx.ConnectError("not running"))

    gemini_adapter = GeminiDirDiscoveryAdapter(gemini_home=gemini_dir)
    g_snap = await gemini_adapter.discover(api_key="test-key")
    assert len(g_snap.models) == 1
    assert g_snap.models[0].id == "gemini-2.5-pro"
    assert g_snap.models[0].supported_reasoning_efforts == ["none", "low", "medium", "high"]

    local_adapter = LocalRuntimeDiscoveryAdapter()
    l_snap = await local_adapter.discover()
    assert any(m.id == "qwen2.5-coder:14b" for m in l_snap.models)
    r1 = next(m for m in l_snap.models if m.id == "deepseek-r1:14b")
    assert r1.supported_reasoning_efforts == ["none", "medium", "high"]

    # Merge into DynamicModelCatalog
    settings = load_settings()
    catalog = DynamicModelCatalog(settings, adapters=[local_adapter])
    resp = await catalog.refresh()
    assert any(p.id == "ollama" and p.auth_status == "local_free" and p.available for p in resp.providers)
    assert any(m.provider_id == "ollama" and m.id == "qwen2.5-coder:14b" and m.available for m in resp.models)
    # Unprobed static local provider must not be marked available
    local_prov = next((p for p in resp.providers if p.id == "local"), None)
    assert local_prov is None or not local_prov.available


@pytest.mark.asyncio
@respx.mock
async def test_codex_and_claude_cli_auth_auto_detection(tmp_path) -> None:
    respx.get("https://api.anthropic.com/v1/models").mock(
        return_value=httpx.Response(200, json={"data": [{"id": "claude-sonnet-4-20250514", "display_name": "Claude Sonnet 4"}]})
    )
    codex_dir = tmp_path / ".codex"
    codex_dir.mkdir()
    (codex_dir / "config.toml").write_text(
        """
model = "gpt-6.2-sol"
model_provider = "openai_chatgpt_plan"
model_catalog_json = "catalog.json"

[model_providers.openai_chatgpt_plan]
name = "ChatGPT plan"
base_url = "https://proxy.example.com/v1"
wire_api = "responses"
experimental_bearer_token = "tok-codex-test-123"
""",
        encoding="utf-8",
    )
    (codex_dir / "catalog.json").write_text(
        json.dumps(
            {
                "models": [
                    {
                        "slug": "gpt-6.2-sol",
                        "display_name": "GPT-6.2-Sol",
                        "context_window": 500000,
                        "max_context_window": 872000,
                        "effective_context_window_percent": 95,
                        "supported_reasoning_levels": [{"effort": "low"}, {"effort": "high"}],
                        "default_reasoning_level": "low",
                    }
                ]
            }
        ),
        encoding="utf-8",
    )

    claude_dir = tmp_path / ".claude"
    claude_dir.mkdir()
    (claude_dir / "settings.json").write_text(
        json.dumps({"model": "claude-sonnet-4-20250514"}),
        encoding="utf-8",
    )
    (claude_dir / ".credentials.json").write_text(
        json.dumps({"claudeAiOauth": {"accessToken": "oauth-claude-test-456"}}),
        encoding="utf-8",
    )

    settings = load_settings(overrides={"model_discovery": {"reuse_local_api_keys": True}})
    catalog = DynamicModelCatalog(
        settings,
        adapters=[
            CodexDirDiscoveryAdapter(codex_home=codex_dir),
            ClaudeDirDiscoveryAdapter(claude_dir=claude_dir, claude_json=tmp_path / "missing.json"),
        ],
    )
    resp = await catalog.refresh()

    codex_prov = next(p for p in resp.providers if p.id == "codex:openai_chatgpt_plan")
    assert codex_prov.auth_status == "ready"
    assert codex_prov.available is True
    assert codex_prov.account_info == "Codex CLI Token"

    claude_prov = next(p for p in resp.providers if p.id == "anthropic")
    assert claude_prov.auth_status == "ready"
    assert claude_prov.available is True
    assert claude_prov.account_info == "Claude CLI OAuth"

    sol_spec = catalog.get_spec("codex:openai_chatgpt_plan", "gpt-6.2-sol")
    assert sol_spec is not None
    assert sol_spec.ctx == 872000
    assert sol_spec.effective_context_window_percent == 95
    assert sol_spec.api_key == "tok-codex-test-123"


@pytest.mark.asyncio
@respx.mock
async def test_opencode_dir_and_claude_1m_context_window(tmp_path) -> None:
    respx.get("https://api.anthropic.com/v1/models").mock(
        return_value=httpx.Response(200, json={"data": []})
    )
    from harness.llm.discovery.ide_agents import OpenCodeDiscoveryAdapter

    opencode_dir = tmp_path / "opencode"
    opencode_dir.mkdir()
    (opencode_dir / "opencode.json").write_text(
        json.dumps(
            {
                "provider": {
                    "mimo": {
                        "options": {"baseURL": "https://api.mimo.example/v1", "apiKey": "sk-mimo-test"},
                        "models": {
                            "mimo-v2.5-pro": {"name": "mimo-v2.5-pro", "limit": {"context": 1048576}},
                        },
                    }
                }
            }
        ),
        encoding="utf-8",
    )

    claude_json = tmp_path / ".claude.json"
    claude_json.write_text(
        json.dumps(
            {
                "primaryApiKey": "sk-ant-test",
                "additionalModelOptionsCache": [
                    {"value": "claude-fable-5-1[1m]", "label": "Fable", "description": "1M context"}
                ],
            }
        ),
        encoding="utf-8",
    )

    settings = load_settings(overrides={"model_discovery": {"reuse_local_api_keys": True}})
    catalog = DynamicModelCatalog(
        settings,
        adapters=[
            OpenCodeDiscoveryAdapter(paths=[opencode_dir]),
            ClaudeDirDiscoveryAdapter(claude_dir=tmp_path / "missing-claude", claude_json=claude_json),
        ],
    )
    resp = await catalog.refresh()

    mimo_spec = catalog.get_spec("mimo", "mimo-v2.5-pro")
    assert mimo_spec is not None
    assert mimo_spec.available is True
    assert mimo_spec.ctx == 1048576

    fable_spec = catalog.get_spec("anthropic", "claude-fable-5-1[1m]")
    assert fable_spec is not None
    assert fable_spec.available is True
    assert fable_spec.ctx == 1_000_000


def test_automatic_context_compaction_triggers_and_increments_counter() -> None:
    from agents.run import CallModelData, ModelInputData
    from harness.llm.budget import BudgetState
    from harness.llm.catalog import ModelSpec
    from harness.llm.compaction import build_compaction_filter

    spec = ModelSpec(
        key="openai/test-small",
        provider="openai",
        provider_name="OpenAI",
        name="test-small",
        display_name="Test Small",
        protocol="openai_responses",
        base_url="https://api.openai.com/v1",
        api_key="k",
        auth_status="ready",
        source="codex-local",
        ctx=4000,
        available=True,
    )
    budget = BudgetState(context_max_tokens=spec.ctx)
    filt = build_compaction_filter(spec, budget)

    items = [{"role": "user", "content": "Initial bug description"}]
    for idx in range(10):
        items.append({"type": "function_call", "call_id": f"c{idx}", "name": "read_file", "arguments": "{}"})
        items.append({"type": "function_call_output", "call_id": f"c{idx}", "output": "x" * 1500})

    out = filt(CallModelData(model_data=ModelInputData(input=items, instructions="sys"), agent=None, context=None))  # type: ignore[arg-type]
    assert budget.context_compactions == 1
    assert len(out.input) < len(items)
    assert out.input[0]["content"] == "Initial bug description"
    assert "[上下文自动压缩摘要]" in out.input[1]["content"]
