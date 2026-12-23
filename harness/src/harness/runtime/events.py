"""In-process asyncio event bus with DB-backed Last-Event-ID replay for SSE (Section 14.3)."""

from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select

from harness.db.models import RunEventORM
from harness.db.session import Database


@dataclass(slots=True)
class BusEvent:
    id: int
    event_type: str
    payload: dict[str, Any]
    project_id: str | None = None
    task_id: str | None = None


class EventBus:
    def __init__(self, db: Database) -> None:
        self.db = db
        self._subscribers: set[asyncio.Queue[BusEvent]] = set()

    async def publish(
        self,
        event_type: str,
        payload: dict[str, Any],
        *,
        project_id: str | None = None,
        task_id: str | None = None,
        attempt_no: int = 1,
    ) -> BusEvent:
        enriched = {"type": event_type, "ts": int(time.time()), **payload}
        if task_id and "taskId" not in enriched:
            enriched["taskId"] = task_id
        if project_id and "projectId" not in enriched:
            enriched["projectId"] = project_id

        async with self.db.session_factory() as sess:
            row = RunEventORM(
                task_id=task_id,
                project_id=project_id,
                attempt_no=attempt_no,
                event_type=event_type,
                payload=enriched,
            )
            sess.add(row)
            await sess.commit()
            await sess.refresh(row)
            ev = BusEvent(
                id=row.id,
                event_type=event_type,
                payload=enriched,
                project_id=project_id,
                task_id=task_id,
            )

        for q in list(self._subscribers):
            try:
                q.put_nowait(ev)
            except asyncio.QueueFull:
                pass
        return ev

    async def replay_since(self, last_event_id: int, *, project_id: str | None = None) -> list[BusEvent]:
        async with self.db.session_factory() as sess:
            stmt = select(RunEventORM).where(RunEventORM.id > last_event_id).order_by(RunEventORM.id.asc()).limit(200)
            if project_id:
                stmt = stmt.where((RunEventORM.project_id == project_id) | (RunEventORM.project_id.is_(None)))
            rows = (await sess.scalars(stmt)).all()
        return [
            BusEvent(
                id=r.id,
                event_type=r.event_type,
                payload=r.payload,
                project_id=r.project_id,
                task_id=r.task_id,
            )
            for r in rows
        ]

    async def subscribe(
        self,
        *,
        project_id: str | None = None,
        last_event_id: int | None = None,
    ) -> AsyncIterator[BusEvent]:
        if last_event_id is not None:
            for old in await self.replay_since(last_event_id, project_id=project_id):
                yield old

        q: asyncio.Queue[BusEvent] = asyncio.Queue(maxsize=256)
        self._subscribers.add(q)
        try:
            while True:
                ev = await q.get()
                if project_id and ev.project_id and ev.project_id != project_id:
                    continue
                yield ev
        finally:
            self._subscribers.discard(q)
