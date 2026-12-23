"""LangGraph + OpenAI Agents SDK end-to-end graph replay test using a deterministic ScriptedAgentsModel."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

import pytest
from agents import Model, ModelResponse, ModelSettings, Usage
from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command
from openai.types.responses import (
    ResponseCompletedEvent,
    ResponseFunctionToolCall,
    ResponseOutputMessage,
    ResponseOutputText,
)

from harness.agents.graphs.fix_graph import build_fix_graph
from harness.agents.nodes import GraphDependencies
from harness.llm.budget import BudgetGuard
from harness.llm.catalog import DynamicModelCatalog
from harness.llm.gateway import LLMGateway
from harness.prompts.registry import PromptRegistry
from harness.settings import load_settings
from harness.workspace.git_ops import run_git_sync
from harness.workspace.sandbox import CheckCommandSpec, Workspace


class ScriptedAgentsModel(Model):
    """Deterministic openai-agents Model stub for zero-cost offline LangGraph + Runner replay tests."""

    def __init__(self, responses: list[list[Any]]) -> None:
        self._responses = list(responses)
        self.calls = 0

    def _next_output(self) -> list[Any]:
        self.calls += 1
        return self._responses.pop(0)

    async def get_response(self, *args: Any, **kwargs: Any) -> ModelResponse:
        return ModelResponse(
            output=self._next_output(),
            usage=Usage(requests=1, input_tokens=120, output_tokens=40, total_tokens=160),
            response_id=f"resp_{self.calls}",
        )

    async def stream_response(self, *args: Any, **kwargs: Any) -> AsyncIterator[Any]:
        from openai.types.responses import Response

        output = self._next_output()
        resp = Response(
            id=f"resp_{self.calls}",
            created_at=0,
            error=None,
            incomplete_details=None,
            instructions=None,
            metadata={},
            model="scripted-model",
            object="response",
            output=output,
            parallel_tool_calls=True,
            temperature=0.0,
            tool_choice="auto",
            tools=[],
            top_p=1.0,
            usage={
                "input_tokens": 120,
                "input_tokens_details": {"cached_tokens": 20, "cache_write_tokens": 0},
                "output_tokens": 40,
                "output_tokens_details": {"reasoning_tokens": 0},
                "total_tokens": 160,
            },
        )
        yield ResponseCompletedEvent(type="response.completed", response=resp, sequence_number=1)


def _text_msg(payload: dict[str, Any]) -> list[Any]:
    return [
        ResponseOutputMessage(
            id="msg_1",
            type="message",
            role="assistant",
            status="completed",
            content=[ResponseOutputText(type="output_text", text=json.dumps(payload, ensure_ascii=False), annotations=[])],
        )
    ]


def _tool_call(call_id: str, name: str, args: dict[str, Any]) -> ResponseFunctionToolCall:
    return ResponseFunctionToolCall(
        id=f"fc_{call_id}",
        call_id=call_id,
        type="function_call",
        name=name,
        arguments=json.dumps(args, ensure_ascii=False),
    )


@pytest.mark.asyncio
async def test_fix_graph_pipeline_with_hitl_and_coder_tools(tmp_path) -> None:
    # Create a real temporary Git repo
    repo = tmp_path / "repo"
    repo.mkdir()
    run_git_sync(["init"], repo)
    run_git_sync(["config", "user.email", "dev@example.com"], repo)
    run_git_sync(["config", "user.name", "Dev"], repo)
    (repo / "calc.py").write_text("def add(a, b):\n    return a - b\n", encoding="utf-8")
    run_git_sync(["add", "."], repo)
    run_git_sync(["commit", "-m", "initial buggy calc"], repo)

    scripted = ScriptedAgentsModel(
        [
            # 1. triage -> missing info triggers LangGraph interrupt()
            _text_msg({"category": "code_bug", "fixable": True, "missing_info": ["期望加法还是减法"], "question": "确认 add 应返回 a + b 吗？"}),
            # 2. triage after resume -> fixable
            _text_msg({"category": "code_bug", "fixable": True, "missing_info": []}),
            # 3. locate
            _text_msg({"candidates": [{"path": "calc.py", "symbol": "add", "start_line": 1, "end_line": 2, "reason": "减号错误"}]}),
            # 4. plan
            _text_msg({"steps": ["修改 calc.py 中的减号为加号"], "files": ["calc.py"], "risk": "low"}),
            # 5. coder turn 1: read_file
            [_tool_call("c1", "read_file", {"path": "calc.py", "start_line": 1, "end_line": 10})],
            # 6. coder turn 2: edit_file
            [_tool_call("c2", "edit_file", {"path": "calc.py", "search": "return a - b", "replace": "return a + b"})],
            # 7. coder turn 3: CodingOutcome
            _text_msg({"status": "fixed", "cause": "符号写反", "change": "将 a - b 改为 a + b", "summary": "修复 add 运算符错误", "files": ["calc.py"]}),
            # 8. review -> approve
            _text_msg({"approve": True, "issues": [], "feedback": "最小修改，通过"}),
        ]
    )

    settings = load_settings()
    catalog = DynamicModelCatalog(settings, adapters=[])
    await catalog.refresh()
    gateway = LLMGateway(catalog, model_override_factory=lambda _s, _e: (scripted, ModelSettings()))
    ws = Workspace(
        repo,
        checks={"test": CheckCommandSpec(cmd=["python", "-c", "import calc; assert calc.add(2, 3) == 5"], timeout=10)},
    )
    budget_state = BudgetGuard().new_state()
    deps = GraphDependencies(
        gateway=gateway,
        prompts=PromptRegistry(),
        workspace=ws,
        budget_state=budget_state,
    )
    graph = build_fix_graph(deps, checkpointer=MemorySaver())
    config = {"configurable": {"thread_id": "task-hitl-1"}}

    # First run pauses at ask_human interrupt()
    await graph.ainvoke(
        {
            "task_id": "task-hitl-1",
            "project_id": "proj-1",
            "defect": {"externalId": "BUG-1", "title": "add 返回错误", "analysis": "add(2,3) 应为 5"},
            "mentioned_files": [],
            "guidance": [],
            "diagnose_mode": "auto",
            "limits": {"max_code_iterations": 2, "max_review_rounds": 1},
        },
        config=config,
    )
    snap = await graph.aget_state(config)
    assert snap.next  # Paused at interrupt

    # Resume with human guidance -> completes locate, plan, code, verify, review, finalize
    final_state = await graph.ainvoke(Command(resume="是的，返回 a + b"), config=config)
    assert final_state["result"]["status"] == "fixed"
    assert "calc.py" in final_state["result"]["files"]
    assert "return a + b" in (repo / "calc.py").read_text(encoding="utf-8")
    assert budget_state.context_used_tokens == 160
