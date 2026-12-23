"""Asyncio task scheduler with global/per-project concurrency semaphores, cancellation, and checkpoint recovery (Section 14)."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

import structlog

logger = structlog.get_logger(__name__)


class TaskScheduler:
    """In-process async worker pool with global & per-project concurrency limits."""

    def __init__(self, *, global_parallel: int = 4, project_parallel: int = 2) -> None:
        self.global_sem = asyncio.Semaphore(max(1, global_parallel))
        self.project_parallel = max(1, project_parallel)
        self._project_sems: dict[str, asyncio.Semaphore] = {}
        self._running_tasks: dict[str, asyncio.Task[Any]] = {}

    def _project_sem(self, project_id: str) -> asyncio.Semaphore:
        if project_id not in self._project_sems:
            self._project_sems[project_id] = asyncio.Semaphore(self.project_parallel)
        return self._project_sems[project_id]

    def is_running(self, task_id: str) -> bool:
        t = self._running_tasks.get(task_id)
        return t is not None and not t.done()

    def submit(
        self,
        task_id: str,
        project_id: str,
        coro_factory: Callable[[], Awaitable[Any]],
    ) -> asyncio.Task[Any]:
        if self.is_running(task_id):
            return self._running_tasks[task_id]

        async def _runner() -> Any:
            try:
                async with self.global_sem:
                    async with self._project_sem(project_id):
                        return await coro_factory()
            except asyncio.CancelledError:
                logger.info("scheduler.task_cancelled", task_id=task_id)
                raise
            except Exception as exc:
                logger.exception("scheduler.task_failed", task_id=task_id, error=str(exc))
            finally:
                self._running_tasks.pop(task_id, None)

        task = asyncio.create_task(_runner(), name=f"harness-task-{task_id}")
        self._running_tasks[task_id] = task
        return task

    async def cancel(self, task_id: str) -> bool:
        t = self._running_tasks.get(task_id)
        if t is None or t.done():
            return False
        t.cancel()
        try:
            await t
        except (asyncio.CancelledError, Exception):
            pass
        return True

    async def shutdown(self) -> None:
        for tid in list(self._running_tasks.keys()):
            await self.cancel(tid)
