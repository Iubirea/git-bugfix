"""Zero-LangChain multi-vendor LLMGateway backed by official openai SDK, openai-agents, and LitellmModel (Section 13 & 27.3)."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, TypeVar

from agents import (
    Agent,
    Model,
    ModelSettings,
    OpenAIChatCompletionsModel,
    OpenAIResponsesModel,
    RunConfig,
    RunResult,
    Runner,
)
from openai import AsyncOpenAI
from openai.types.shared.reasoning import Reasoning
from pydantic import BaseModel
from tenacity import AsyncRetrying, retry_if_exception, stop_after_attempt, wait_random_exponential

from harness.llm.budget import BudgetGuard, BudgetState, estimate_tokens
from harness.llm.catalog import DynamicModelCatalog, ModelSpec
from harness.llm.compaction import build_compaction_filter
from harness.llm.resilience import BreakerSet, RateLimiter, is_fallbackable, is_transient

T = TypeVar("T", bound=BaseModel)


class LLMUnavailable(RuntimeError):
    def __init__(self, role: str) -> None:
        super().__init__(f"No available LLM backend for role '{role}'.")


@dataclass(slots=True)
class CallContext:
    task_id: str
    budget: BudgetState
    model_override: dict[str, Any] | None = None
    reasoning_effort: str | None = None
    on_stream_event: Callable[[Any], Awaitable[None]] | None = None
    on_context_updated: Callable[[dict[str, int]], Awaitable[None]] | None = None

    async def emit_stream_event(self, event: Any) -> None:
        if self.on_stream_event is not None:
            await self.on_stream_event(event)


class LLMGateway:
    """零 LangChain 依赖的统一多厂商网关：原生支撑单轮 Structured Output 与多轮 OpenAI Agents Runner。"""

    def __init__(
        self,
        catalog: DynamicModelCatalog,
        breakers: BreakerSet | None = None,
        limiter: RateLimiter | None = None,
        budget: BudgetGuard | None = None,
        *,
        model_override_factory: Callable[[ModelSpec, str | None], tuple[Model, ModelSettings]] | None = None,
    ) -> None:
        self.catalog = catalog
        self.breakers = breakers or BreakerSet()
        self.limiter = limiter or RateLimiter()
        self.budget = budget or BudgetGuard()
        self._model_override_factory = model_override_factory

    def _openai_client(self, spec: ModelSpec) -> AsyncOpenAI:
        return AsyncOpenAI(
            api_key=spec.api_key or "local-no-key",
            base_url=spec.base_url or None,
            timeout=spec.timeout_s,
            max_retries=0,
        )

    def build_agents_model(self, spec: ModelSpec, reasoning_effort: str | None = None) -> tuple[Model, ModelSettings]:
        if self._model_override_factory is not None:
            return self._model_override_factory(spec, reasoning_effort)

        effort = spec.resolve_effort(reasoning_effort)
        if spec.protocol == "openai_responses":
            model: Model = OpenAIResponsesModel(model=spec.name, openai_client=self._openai_client(spec))
            reasoning_obj = Reasoning(effort=effort) if effort and effort != "none" else None  # type: ignore[arg-type]
            return model, ModelSettings(reasoning=reasoning_obj)
        if spec.protocol == "openai_chat":
            model = OpenAIChatCompletionsModel(model=spec.name, openai_client=self._openai_client(spec))
            extra = (
                {"reasoning_effort": effort}
                if effort and effort != "none" and spec.reasoning_param == "openai_reasoning_effort"
                else None
            )
            return model, ModelSettings(extra_args=extra)
        # Gemini / Anthropic heterogeneous protocols via official LitellmModel extension
        from agents.extensions.models.litellm_model import LitellmModel

        model = LitellmModel(model=f"{spec.provider}/{spec.name}", base_url=spec.base_url or None, api_key=spec.api_key)
        return model, ModelSettings(extra_body=spec.build_vendor_thinking_body(effort))

    async def parse(
        self,
        role: str,
        instructions: str,
        prompt: str,
        schema: type[T],
        *,
        ctx: CallContext,
    ) -> T:
        """单轮结构化输出节点（triage / locate 精筛 / plan / reflect / review / Judge）。"""

        def make_single_turn_agent(model: Model, settings: ModelSettings) -> Agent[None]:
            return Agent(
                name=f"Harness_{role}",
                instructions=instructions,
                model=model,
                model_settings=settings,
                output_type=schema,
            )

        res = await self.run_agent(
            role=role,
            agent_factory=make_single_turn_agent,
            task_input=prompt,
            context=None,
            max_turns=2,
            ctx=ctx,
        )
        return res.final_output_as(schema)

    async def run_agent(
        self,
        role: str,
        agent_factory: Callable[[Model, ModelSettings], Agent[Any]],
        task_input: str,
        context: Any,
        max_turns: int,
        *,
        ctx: CallContext,
    ) -> RunResult:
        """统一承载熔断、限流、重试、跨厂商降级与最新单轮上下文窗口（raw_responses[-1].usage）精确计量。"""
        last_error: Exception | None = None
        route_specs = self.catalog.route(role, override=ctx.model_override)
        for spec in route_specs:
            if self._model_override_factory is None and not spec.available:
                continue
            breaker = self.breakers.get(spec.key)
            if not breaker.allow():
                continue
            model, model_settings = self.build_agents_model(spec, reasoning_effort=ctx.reasoning_effort)
            agent = agent_factory(model, model_settings)
            compaction_filter = build_compaction_filter(spec, ctx.budget)
            try:
                async for attempt in AsyncRetrying(
                    retry=retry_if_exception(is_transient),
                    wait=wait_random_exponential(multiplier=1, max=30),
                    stop=stop_after_attempt(4),
                    reraise=True,
                ):
                    with attempt:
                        est_in = estimate_tokens(task_input)
                        await self.budget.check(ctx.budget, est_in)
                        async with self.limiter.acquire(spec.provider, est_in):
                            async with asyncio.timeout(spec.timeout_s):
                                streamed = Runner.run_streamed(
                                    starting_agent=agent,
                                    input=task_input,
                                    context=context,
                                    max_turns=max_turns,
                                    run_config=RunConfig(
                                        workflow_name=f"bugfix.{role}",
                                        call_model_input_filter=compaction_filter,
                                    ),
                                )
                                async for event in streamed.stream_events():
                                    await ctx.emit_stream_event(event)
                                result = streamed
                breaker.record_success()
                usage_dict = await self.budget.record_agent_run(ctx.budget, spec.ctx, result.raw_responses)
                if ctx.on_context_updated is not None:
                    await ctx.on_context_updated(usage_dict)
                return result
            except Exception as exc:
                breaker.record_failure()
                last_error = exc
                if not is_fallbackable(exc):
                    raise
        raise LLMUnavailable(role) from last_error
