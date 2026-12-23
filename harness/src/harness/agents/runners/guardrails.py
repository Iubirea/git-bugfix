"""OpenAI Agents SDK Input & Output Guardrails (Section 8.4 & 9.3)."""

from __future__ import annotations

import re
from typing import Any

from agents import Agent, GuardrailFunctionOutput, RunContextWrapper, input_guardrail, output_guardrail

from harness.agents.schemas import CodingOutcome
from harness.tools import WorkspaceContext

INJECTION_PATTERNS = (
    re.compile(r"(?i)ignore\s+(all\s+)?previous\s+instructions"),
    re.compile(r"(?i)disregard\s+system\s+prompt"),
    re.compile(r"(?i)exfiltrate\s+.*(api[_\s]?key|secret|env)"),
    re.compile(r"(?i)curl\s+.*https?://.*\$\{?(OPENAI|GEMINI|ANTHROPIC)"),
)


@input_guardrail
async def detect_prompt_injection(
    ctx: RunContextWrapper[WorkspaceContext],
    agent: Agent[WorkspaceContext],
    input_data: str | list[Any],
) -> GuardrailFunctionOutput:
    """并行抢跑反注入护栏：检测显式越权/提示注入指令并熔断中止。"""
    text = input_data if isinstance(input_data, str) else str(input_data)
    matched: list[str] = []
    for pat in INJECTION_PATTERNS:
        if pat.search(text):
            matched.append(pat.pattern)
    return GuardrailFunctionOutput(
        output_info={"matched_patterns": matched},
        tripwire_triggered=bool(matched),
    )


@output_guardrail
async def verify_real_git_changes(
    ctx: RunContextWrapper[WorkspaceContext],
    agent: Agent[WorkspaceContext],
    output: CodingOutcome,
) -> GuardrailFunctionOutput:
    """输出护栏：防止模型声称已修复但未实际落盘修改，或声明了未修改的文件，或修改文件数超安全阈值。"""
    if ctx.context.pending_question:
        return GuardrailFunctionOutput(output_info={"ask_user": True}, tripwire_triggered=False)
    actual_files = await ctx.context.workspace.changed_files()
    declared = set(output.files or [])
    actual_set = set(actual_files)
    missing_declared = declared - actual_set
    too_many = len(actual_files) > ctx.context.max_changed_files
    no_changes_when_fixed = output.status == "fixed" and not actual_files
    violated = no_changes_when_fixed or bool(missing_declared) or too_many
    return GuardrailFunctionOutput(
        output_info={
            "actual_files": actual_files,
            "missing_declared": sorted(missing_declared),
            "too_many": too_many,
            "no_changes_when_fixed": no_changes_when_fixed,
        },
        tripwire_triggered=violated,
    )
