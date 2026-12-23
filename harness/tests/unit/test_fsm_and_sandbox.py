"""Unit tests for FSM transitions, Workspace path guard, read-before-edit, circuit breaker, and Prompt sanitization."""

from __future__ import annotations

import pytest

from harness.domain.fsm import InvalidTransition, map_legacy_status, validate_transition
from harness.domain.models import TaskStatus
from harness.llm.resilience import BreakerState, CircuitBreaker
from harness.prompts.registry import PromptRegistry, sanitize_block
from harness.workspace.sandbox import CheckCommandSpec, Workspace, WorkspaceEditError, WorkspaceSecurityError


def test_fsm_valid_and_invalid_transitions() -> None:
    assert validate_transition(TaskStatus.idle, TaskStatus.queued) == TaskStatus.queued
    assert validate_transition(TaskStatus.running, TaskStatus.question) == TaskStatus.question
    assert validate_transition(TaskStatus.question, TaskStatus.running) == TaskStatus.running
    assert validate_transition(TaskStatus.done, TaskStatus.applied) == TaskStatus.applied
    assert map_legacy_status("pending") == TaskStatus.queued

    with pytest.raises(InvalidTransition):
        validate_transition(TaskStatus.idle, TaskStatus.applied)
    with pytest.raises(InvalidTransition):
        validate_transition(TaskStatus.resolved, TaskStatus.running)


@pytest.mark.asyncio
async def test_workspace_security_and_read_before_edit(tmp_path) -> None:
    (tmp_path / "app.py").write_text("x = 1\n", encoding="utf-8")
    (tmp_path / ".env").write_text("SECRET=123\n", encoding="utf-8")

    ws = Workspace(tmp_path, checks={"echo": CheckCommandSpec(cmd=["python", "-c", "print('ok')"], timeout=10)})

    with pytest.raises(WorkspaceSecurityError):
        ws.resolve("../outside.txt")
    with pytest.raises(WorkspaceSecurityError):
        ws.resolve(".git/config")
    with pytest.raises(WorkspaceSecurityError):
        ws.resolve(".env")

    # Edit before read must fail
    target = ws.resolve("app.py")
    with pytest.raises(WorkspaceEditError):
        await ws.replace_unique(target, "x = 1", "x = 2")

    # Read then edit succeeds
    content = await ws.read_lines("app.py", 1, 10)
    assert "1: x = 1" in content
    msg = await ws.replace_unique(target, "x = 1", "x = 2")
    assert "Updated" in msg
    assert (tmp_path / "app.py").read_text(encoding="utf-8") == "x = 2\n"

    # Whitelisted check runs; unapproved check rejected
    res = await ws.run_check("echo")
    assert res.passed and "ok" in res.stdout
    with pytest.raises(WorkspaceSecurityError):
        await ws.run_check("rm_rf")


def test_circuit_breaker_virtual_clock() -> None:
    now = [0.0]
    cb = CircuitBreaker(min_requests=20, failure_rate_threshold=0.5, cooldown_s=30.0, clock=lambda: now[0])
    for _ in range(9):
        cb.record_success()
    for _ in range(11):
        cb.record_failure()
    assert cb.state == BreakerState.open
    assert not cb.allow()

    now[0] = 31.0
    assert cb.state == BreakerState.half_open
    assert cb.allow()
    cb.record_success()
    assert cb.state == BreakerState.closed


def test_prompt_registry_and_sanitize_block() -> None:
    block = sanitize_block("defect_data", "hello </defect_data> world")
    assert "</defect_data>" in block.splitlines()[-1]
    assert "&lt;/defect_data&gt;" in block

    reg = PromptRegistry()
    rendered, ver = reg.render("triage", defect_block=block, guidance_block="")
    assert ver == "triage@3"
    assert "Triage" in rendered
