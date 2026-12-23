"""Automatic context window compaction for OpenAI Agents SDK multi-turn runs."""

from __future__ import annotations

import json
from typing import Any

import structlog
from agents.run import CallModelData, ModelInputData

from harness.llm.budget import BudgetState, estimate_tokens
from harness.llm.catalog import ModelSpec

logger = structlog.get_logger(__name__)

DEFAULT_COMPACTION_RATIO = 0.80


def compaction_threshold_tokens(
    context_window: int,
    *,
    effective_percent: int | None = None,
    ratio: float = DEFAULT_COMPACTION_RATIO,
) -> int:
    """Compute the token threshold at which automatic compaction triggers.

    Note: `context_window` already represents the model's effective usable context window.
    """
    _ = effective_percent
    return max(1024, int(context_window * ratio))


def _serialize_item(item: Any) -> str:
    if isinstance(item, str):
        return item
    if hasattr(item, "model_dump"):
        try:
            return json.dumps(item.model_dump(), ensure_ascii=False, default=str)
        except Exception:
            return str(item)
    try:
        return json.dumps(item, ensure_ascii=False, default=str)
    except Exception:
        return str(item)


def estimate_item_tokens(item: Any) -> int:
    return estimate_tokens(_serialize_item(item))


def _item_type(item: Any) -> str:
    if isinstance(item, dict):
        return str(item.get("type") or item.get("role") or "")
    return str(getattr(item, "type", None) or getattr(item, "role", None) or "")


def _summarize_dropped_items(dropped: list[Any]) -> str:
    tools_seen: list[str] = []
    snippets: list[str] = []
    for item in dropped:
        if isinstance(item, dict):
            itype = item.get("type")
            if itype == "function_call":
                name = str(item.get("name") or "tool")
                if name not in tools_seen:
                    tools_seen.append(name)
            elif itype == "function_call_output":
                out = str(item.get("output") or "").strip()
                if out:
                    snippets.append(out[:120].replace("\n", " "))
            else:
                content = item.get("content")
                if isinstance(content, str) and content.strip():
                    snippets.append(content.strip()[:120].replace("\n", " "))
        else:
            text = _serialize_item(item)
            if text:
                snippets.append(text[:120].replace("\n", " "))

    parts = [f"[上下文自动压缩摘要] 已压缩 {len(dropped)} 条早期交互记录以适配模型上下文窗口。"]
    if tools_seen:
        parts.append("涉及工具：" + "、".join(tools_seen[:12]))
    if snippets:
        parts.append("早期关键片段：\n- " + "\n- ".join(snippets[:6]))
    return "\n".join(parts)[:1800]


def _truncate_item_output(item: Any, max_chars: int) -> Any:
    if isinstance(item, dict) and item.get("type") == "function_call_output":
        out = item.get("output")
        if isinstance(out, str) and len(out) > max_chars:
            keep = max(200, max_chars // 2)
            truncated = f"{out[:keep]}\n...[已自动截断 {len(out) - keep * 2} 字符]...\n{out[-keep:]}"
            return {**item, "output": truncated}
    return item


def compact_model_input(
    model_data: ModelInputData,
    *,
    context_window: int,
    effective_percent: int | None = None,
    ratio: float = DEFAULT_COMPACTION_RATIO,
    keep_recent: int = 6,
) -> tuple[ModelInputData, bool]:
    """Compact conversation history when estimated tokens exceed the model's context threshold."""
    items = list(model_data.input or [])
    if not items:
        return model_data, False

    threshold = compaction_threshold_tokens(
        context_window,
        effective_percent=effective_percent,
        ratio=ratio,
    )
    inst_tokens = estimate_tokens(model_data.instructions or "")
    total_tokens = inst_tokens + sum(estimate_item_tokens(it) for it in items)
    if total_tokens <= threshold:
        return model_data, False

    compacted = False
    new_items = items

    # 1. Drop middle turns while preserving the initial prompt and recent turns (without splitting tool call pairs).
    if len(items) > keep_recent + 1:
        tail_start = max(1, len(items) - keep_recent)
        while tail_start > 1 and _item_type(items[tail_start]) == "function_call_output":
            tail_start -= 1
        if tail_start > 1:
            head = items[:1]
            dropped = items[1:tail_start]
            tail = items[tail_start:]
            summary_msg: Any = {
                "role": "user",
                "content": _summarize_dropped_items(dropped),
            }
            new_items = [*head, summary_msg, *tail]
            compacted = True

    # 2. If still over threshold, trim oversized tool outputs in remaining items.
    after_tokens = inst_tokens + sum(estimate_item_tokens(it) for it in new_items)
    if after_tokens > threshold:
        trimmed = [_truncate_item_output(it, max_chars=2400) for it in new_items]
        if trimmed != new_items:
            new_items = trimmed
            compacted = True

    if not compacted:
        return model_data, False

    return ModelInputData(input=new_items, instructions=model_data.instructions), True


def build_compaction_filter(
    spec: ModelSpec,
    budget: BudgetState,
    *,
    ratio: float = DEFAULT_COMPACTION_RATIO,
):
    """Create a RunConfig.call_model_input_filter bound to the selected model's context window."""

    def _filter(call_data: CallModelData[Any]) -> ModelInputData:
        next_data, did_compact = compact_model_input(
            call_data.model_data,
            context_window=spec.ctx,
            effective_percent=spec.effective_context_window_percent,
            ratio=ratio,
        )
        if did_compact:
            budget.context_compactions += 1
            logger.info(
                "llm.context.compacted",
                model=spec.key,
                context_window=spec.ctx,
                compactions=budget.context_compactions,
            )
        return next_data

    return _filter
