"""Strict task state machine (Section 7.2)."""

from __future__ import annotations

from harness.domain.models import TaskStatus


class InvalidTransition(ValueError):
    """Raised when an illegal task status transition is attempted."""

    def __init__(self, current: TaskStatus, target: TaskStatus) -> None:
        self.current = current
        self.target = target
        super().__init__(f"Invalid task transition: {current.value} -> {target.value}")


ALLOWED_TRANSITIONS: dict[TaskStatus, frozenset[TaskStatus]] = {
    TaskStatus.idle: frozenset({TaskStatus.queued, TaskStatus.discarded}),
    TaskStatus.queued: frozenset({TaskStatus.preparing, TaskStatus.stopped, TaskStatus.failed, TaskStatus.discarded}),
    TaskStatus.preparing: frozenset({TaskStatus.running, TaskStatus.stopped, TaskStatus.failed, TaskStatus.queued}),
    TaskStatus.running: frozenset(
        {
            TaskStatus.question,
            TaskStatus.done,
            TaskStatus.failed,
            TaskStatus.stopped,
            TaskStatus.queued,
        }
    ),
    TaskStatus.question: frozenset({TaskStatus.running, TaskStatus.stopped, TaskStatus.failed, TaskStatus.discarded}),
    TaskStatus.failed: frozenset({TaskStatus.queued, TaskStatus.discarded}),
    TaskStatus.stopped: frozenset({TaskStatus.queued, TaskStatus.discarded}),
    TaskStatus.done: frozenset({TaskStatus.applied, TaskStatus.conflict, TaskStatus.discarded, TaskStatus.queued, TaskStatus.resolved}),
    TaskStatus.conflict: frozenset({TaskStatus.applied, TaskStatus.done, TaskStatus.discarded}),
    TaskStatus.applied: frozenset({TaskStatus.merged, TaskStatus.resolved, TaskStatus.done}),
    TaskStatus.merged: frozenset({TaskStatus.resolved}),
    TaskStatus.resolved: frozenset(),
    TaskStatus.discarded: frozenset({TaskStatus.queued}),
}

LEGACY_STATUS_MAP: dict[str, TaskStatus] = {
    "idle": TaskStatus.idle,
    "pending": TaskStatus.queued,
    "queued": TaskStatus.queued,
    "preparing": TaskStatus.preparing,
    "running": TaskStatus.running,
    "question": TaskStatus.question,
    "done": TaskStatus.done,
    "applied": TaskStatus.applied,
    "merged": TaskStatus.merged,
    "resolved": TaskStatus.resolved,
    "conflict": TaskStatus.conflict,
    "failed": TaskStatus.failed,
    "stopped": TaskStatus.stopped,
    "discarded": TaskStatus.discarded,
}


def can_transition(current: TaskStatus, target: TaskStatus) -> bool:
    if current == target:
        return True
    return target in ALLOWED_TRANSITIONS.get(current, frozenset())


def validate_transition(current: TaskStatus, target: TaskStatus) -> TaskStatus:
    if not can_transition(current, target):
        raise InvalidTransition(current, target)
    return target


def map_legacy_status(raw: str | None) -> TaskStatus:
    if not raw:
        return TaskStatus.idle
    return LEGACY_STATUS_MAP.get(raw.strip().lower(), TaskStatus.idle)
