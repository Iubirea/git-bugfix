"""Domain Pydantic models and camelCase API serialization base."""

from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


def to_camel(snake: str) -> str:
    parts = snake.split("_")
    return parts[0] + "".join(p.capitalize() for p in parts[1:])


class CamelModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        from_attributes=True,
    )


class TaskStatus(str, Enum):
    idle = "idle"
    queued = "queued"
    preparing = "preparing"
    running = "running"
    question = "question"
    done = "done"
    applied = "applied"
    merged = "merged"
    resolved = "resolved"
    conflict = "conflict"
    failed = "failed"
    stopped = "stopped"
    discarded = "discarded"


class FixStatus(str, Enum):
    fixed = "fixed"
    needs_confirmation = "needs_confirmation"
    answered = "answered"
    failed = "failed"


class VerificationVerdict(str, Enum):
    passed = "passed"
    failed = "failed"
    skipped = "skipped"
    partial = "partial"


class ContextUsage(CamelModel):
    used_tokens: int = 0
    max_tokens: int = 200_000
    compactions: int = 0
    cached_tokens: int = 0


class FixResult(CamelModel):
    status: FixStatus
    cause: str = Field(default="", description="根因分析")
    change: str = Field(default="", description="修改说明")
    summary: str = Field(default="", description="一句话总结")
    detail: str = Field(default="", description="补充细节/提问内容")
    verification: str = Field(default="", description="验证方式与结果")
    verification_verdict: VerificationVerdict = VerificationVerdict.skipped
    files: list[str] = Field(default_factory=list, description="声明修改的文件")


class AttachmentView(CamelModel):
    id: str
    defect_id: str
    task_id: str | None = None
    scope: Literal["defect", "conversation"] = "defect"
    filename: str
    mime_type: str = "application/octet-stream"
    size_bytes: int = 0
    storage_path: str = ""
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class DefectView(CamelModel):
    id: str
    project_id: str
    external_id: str = ""
    title: str
    analysis: str = ""
    tags: str = ""
    note: str = ""
    url: str = ""
    registered_at: datetime | None = None
    order_no: int = 0
    attachments: list[AttachmentView] = Field(default_factory=list)
    latest_task_id: str | None = None
    latest_status: TaskStatus = TaskStatus.idle


class FollowUpMessage(CamelModel):
    id: str
    task_id: str
    text: str
    mentioned_files: list[str] = Field(default_factory=list)
    mode: Literal["queue", "steer"] = "queue"
    status: Literal["queued", "consumed", "cancelled"] = "queued"
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class ChatMessageView(CamelModel):
    id: str
    role: Literal["user", "assistant", "system", "step"]
    text: str
    mentioned_files: list[str] = Field(default_factory=list)
    attachments: list[AttachmentView] = Field(default_factory=list)
    meta: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class TaskView(CamelModel):
    id: str
    defect_id: str
    project_id: str
    status: TaskStatus = TaskStatus.idle
    branch: str = ""
    worktree: str = ""
    base_branch: str = ""
    base_sha: str = ""
    commit_sha: str = ""
    applied_commit_sha: str = ""
    request_id: str | None = None
    thread_id: str = ""
    diagnose_mode: Literal["auto", "diagnose_first"] = "auto"
    selected_provider: str = ""
    selected_model: str = ""
    reasoning_effort: str = ""
    context_usage: ContextUsage = Field(default_factory=ContextUsage)
    pending_question: str | None = None
    result: FixResult | None = None
    messages: list[ChatMessageView] = Field(default_factory=list)
    follow_ups: list[FollowUpMessage] = Field(default_factory=list)
    error: str | None = None
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class ProjectView(CamelModel):
    id: str
    name: str
    repo_root: str
    default_branch: str = "main"
    current_branch: str = "main"
    branches: list[str] = Field(default_factory=list)
    settings: dict[str, Any] = Field(default_factory=dict)
    active_task_count: int = 0
    defect_count: int = 0
    index_status: str = "idle"
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class DiffHunkLine(CamelModel):
    kind: Literal["context", "add", "del", "gap"]
    old_line: int | None = None
    new_line: int | None = None
    text: str = ""


class FileDiffEntry(CamelModel):
    path: str
    status: str = "M"
    additions: int = 0
    deletions: int = 0
    binary: bool = False
    is_conflict: bool = False
    old_content: str | None = None
    new_content: str | None = None
    unified_diff: str = ""
    lines: list[DiffHunkLine] = Field(default_factory=list)


class RunEventView(CamelModel):
    id: int
    task_id: str | None = None
    project_id: str | None = None
    attempt_no: int = 1
    event_type: str
    payload: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
