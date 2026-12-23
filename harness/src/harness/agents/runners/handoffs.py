"""Optional Supervisor/Handoffs multi-specialist agent orchestration inside LangGraph (Section 8.5)."""

from __future__ import annotations

from typing import Any

from agents import Agent
from agents.agent import StopAtTools

from harness.agents.schemas import CodingOutcome
from harness.tools import CODER_TOOLS, WorkspaceContext, find_symbol, get_call_graph, list_files, read_file, search_code


def build_supervisor_agent(model: Any, model_settings: Any, instructions: str) -> Agent[WorkspaceContext]:
    """Supervisor pattern using OpenAI Agents SDK native Handoffs (Locator -> Coder -> Critic)."""
    locator = Agent[WorkspaceContext](
        name="BugfixLocator",
        handoff_description="定位缺陷相关的源文件、符号与调用链",
        instructions="使用只读工具定位与缺陷直接相关的文件和符号，然后交回主控或编码专家。",
        model=model,
        model_settings=model_settings,
        tools=[list_files, search_code, read_file, find_symbol, get_call_graph],
    )
    coder = Agent[WorkspaceContext](
        name="BugfixCoderSpecialist",
        handoff_description="在 worktree 中执行最小化代码修改与自检",
        instructions=instructions,
        model=model,
        model_settings=model_settings,
        tools=CODER_TOOLS,
        tool_use_behavior=StopAtTools(stop_at_tool_names=["ask_user"]),
        output_type=CodingOutcome,
    )
    return Agent[WorkspaceContext](
        name="BugfixSupervisor",
        instructions="协调定位专家与编码专家完成跨模块复杂缺陷修复，最终由编码专家输出 CodingOutcome。",
        model=model,
        model_settings=model_settings,
        handoffs=[locator, coder],
        output_type=CodingOutcome,
    )
