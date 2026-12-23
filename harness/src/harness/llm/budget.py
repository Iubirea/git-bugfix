"""Cumulative task budget guard and single-turn context window usage tracker (Section 13.7)."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


class BudgetExceededError(RuntimeError):
    """Raised when a task exhausts its token or cost budget."""


def estimate_tokens(text: str) -> int:
    if not text:
        return 0
    return max(1, len(text) // 3)


@dataclass(slots=True)
class BudgetState:
    max_tokens_per_task: int = 2_000_000
    max_cost_usd_per_task: float = 3.0
    total_tokens_in: int = 0
    total_tokens_out: int = 0
    total_cost_usd: float = 0.0
    # Single-turn window usage (latest call only, NOT thread-cumulative)
    context_used_tokens: int = 0
    context_max_tokens: int = 200_000
    context_compactions: int = 0
    cached_tokens: int = 0

    @property
    def total_tokens(self) -> int:
        return self.total_tokens_in + self.total_tokens_out

    @property
    def exhausted(self) -> bool:
        return (
            self.total_tokens >= self.max_tokens_per_task
            or self.total_cost_usd >= self.max_cost_usd_per_task
        )

    def to_context_usage_dict(self) -> dict[str, int]:
        return {
            "usedTokens": self.context_used_tokens,
            "maxTokens": self.context_max_tokens,
            "compactions": self.context_compactions,
            "cachedTokens": self.cached_tokens,
        }


class BudgetGuard:
    def __init__(self, max_tokens_per_task: int = 2_000_000, max_cost_usd_per_task: float = 3.0) -> None:
        self.max_tokens_per_task = max_tokens_per_task
        self.max_cost_usd_per_task = max_cost_usd_per_task

    def new_state(self, context_max_tokens: int = 200_000) -> BudgetState:
        return BudgetState(
            max_tokens_per_task=self.max_tokens_per_task,
            max_cost_usd_per_task=self.max_cost_usd_per_task,
            context_max_tokens=context_max_tokens,
        )

    async def check(self, state: BudgetState, estimated_input: int = 0) -> None:
        if state.total_tokens + estimated_input > state.max_tokens_per_task:
            raise BudgetExceededError(
                f"Task token budget exhausted ({state.total_tokens}/{state.max_tokens_per_task})"
            )
        if state.total_cost_usd >= state.max_cost_usd_per_task:
            raise BudgetExceededError(
                f"Task cost budget exhausted (${state.total_cost_usd:.3f}/${state.max_cost_usd_per_task:.2f})"
            )

    async def record_agent_run(
        self,
        state: BudgetState,
        context_max_tokens: int,
        raw_responses: list[Any],
    ) -> dict[str, int]:
        """Update cumulative totals and single-turn context window from raw_responses[-1].usage."""
        state.context_max_tokens = context_max_tokens
        latest_in = 0
        latest_out = 0
        latest_cached = 0
        for resp in raw_responses:
            usage = getattr(resp, "usage", None)
            if usage is None:
                continue
            inp = int(getattr(usage, "input_tokens", 0) or 0)
            out = int(getattr(usage, "output_tokens", 0) or 0)
            details = getattr(usage, "input_tokens_details", None)
            cached = int(getattr(details, "cached_tokens", 0) or 0) if details is not None else 0
            state.total_tokens_in += inp
            state.total_tokens_out += out
            latest_in = inp
            latest_out = out
            latest_cached = cached

        if raw_responses:
            # Single-turn window metric: latest call input + output
            state.context_used_tokens = latest_in + latest_out
            state.cached_tokens = latest_cached
            # Approximate blended cost ($3/1M in, $12/1M out)
            state.total_cost_usd = (state.total_tokens_in * 3.0 + state.total_tokens_out * 12.0) / 1_000_000.0
        return state.to_context_usage_dict()
