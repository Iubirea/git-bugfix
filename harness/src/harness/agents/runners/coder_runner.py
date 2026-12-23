"""Inner OpenAI Agents SDK CoderRunner with StopAtTools(['ask_user']) and Guardrails (Section 8.4 & 27.2)."""

from __future__ import annotations

from typing import Any

from agents import Agent
from agents.agent import StopAtTools

from harness.agents.runners.guardrails import detect_prompt_injection, verify_real_git_changes
from harness.agents.schemas import CodingOutcome
from harness.llm.gateway import CallContext, LLMGateway
from harness.tools import CODER_TOOLS, WorkspaceContext


class CoderRunner:
    """在 LangGraph `code` 节点内部运行的高频工具调用执行器（OpenAI Agents SDK）。"""

    def __init__(
        self,
        gateway: LLMGateway,
        *,
        max_turns: int = 40,
        enable_input_guardrail: bool = True,
        enable_output_guardrail: bool = True,
    ) -> None:
        self.gateway = gateway
        self.max_turns = max_turns
        self.enable_input_guardrail = enable_input_guardrail
        self.enable_output_guardrail = enable_output_guardrail

    async def execute(
        self,
        *,
        instructions: str,
        task_input: str,
        ws_ctx: WorkspaceContext,
        call_ctx: CallContext,
    ) -> dict[str, Any]:
        input_guards = [detect_prompt_injection] if self.enable_input_guardrail else []
        output_guards = [verify_real_git_changes] if self.enable_output_guardrail else []

        def build_agent(model: Any, model_settings: Any) -> Agent[WorkspaceContext]:
            return Agent[WorkspaceContext](
                name="BugfixCoder",
                instructions=instructions,
                model=model,
                model_settings=model_settings,
                tools=CODER_TOOLS,
                tool_use_behavior=StopAtTools(stop_at_tool_names=["ask_user"]),
                input_guardrails=input_guards,
                output_guardrails=output_guards,
                output_type=CodingOutcome,
            )

        run_result = await self.gateway.run_agent(
            role="code",
            agent_factory=build_agent,
            task_input=task_input,
            context=ws_ctx,
            max_turns=self.max_turns,
            ctx=call_ctx,
        )

        if ws_ctx.pending_question:
            return {
                "pending_question": ws_ctx.pending_question,
                "patch_files": await ws_ctx.workspace.changed_files(),
            }

        raw_out = run_result.final_output
        if isinstance(raw_out, CodingOutcome):
            outcome = raw_out
        elif isinstance(raw_out, dict):
            outcome = CodingOutcome(**raw_out)
        else:
            outcome = CodingOutcome(
                status="fixed",
                summary=str(raw_out)[:240],
                change=str(raw_out),
            )

        actual_files = await ws_ctx.workspace.changed_files()
        if not outcome.files and actual_files:
            outcome.files = actual_files

        return {
            "patch_files": actual_files,
            "pending_question": None,
            "coder_summary": outcome.model_dump(),
        }
