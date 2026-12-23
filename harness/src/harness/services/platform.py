"""Application services coordinating DB, Git worktrees, LangGraph checkpointer, RAG, Skills, and EventBus."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

from langgraph.checkpoint.memory import MemorySaver
from langgraph.types import Command
from sqlalchemy import delete, func, select

from harness.agents.graphs.fix_graph import build_fix_graph
from harness.agents.nodes import GraphDependencies
from harness.db.models import (
    AttachmentORM,
    AttemptORM,
    DefectORM,
    EvalRunORM,
    FixTaskORM,
    GuidanceORM,
    ProjectORM,
    RunEventORM,
)
from harness.db.session import Database
from harness.domain.fsm import validate_transition
from harness.domain.models import (
    AttachmentView,
    ChatMessageView,
    ContextUsage,
    DefectView,
    FileDiffEntry,
    FixResult,
    FollowUpMessage,
    ProjectView,
    TaskStatus,
    TaskView,
)
from harness.ingest.importer import parse_defect_file
from harness.llm.budget import BudgetGuard
from harness.llm.catalog import DynamicModelCatalog
from harness.llm.gateway import LLMGateway
from harness.prompts.registry import PromptRegistry
from harness.rag.indexer import CodeIndex
from harness.runtime.events import EventBus
from harness.runtime.scheduler import TaskScheduler
from harness.settings import HarnessSettings
from harness.skills.discovery import discover_skills
from harness.skills.models import ProjectSkillSettings
from harness.workspace import git_ops
from harness.workspace.sandbox import CheckCommandSpec, Workspace


class PlatformServices:
    """Facade holding all platform services and shared singletons."""

    def __init__(
        self,
        settings: HarnessSettings,
        db: Database,
        catalog: DynamicModelCatalog,
        gateway: LLMGateway,
        events: EventBus,
        scheduler: TaskScheduler,
        prompts: PromptRegistry,
        code_index: CodeIndex,
    ) -> None:
        self.settings = settings
        self.db = db
        self.catalog = catalog
        self.gateway = gateway
        self.events = events
        self.scheduler = scheduler
        self.prompts = prompts
        self.code_index = code_index
        self.checkpointer = MemorySaver()
        self._active_graphs: dict[str, Any] = {}
        self._data_dir = settings.storage.resolved_data_dir()
        self._worktrees_dir = self._data_dir / "worktrees"
        self._attachments_dir = self._data_dir / "attachments"
        self._worktrees_dir.mkdir(parents=True, exist_ok=True)
        self._attachments_dir.mkdir(parents=True, exist_ok=True)

    # ---------- Projects ----------

    async def _project_to_view(self, proj: ProjectORM) -> ProjectView:
        repo_path = Path(proj.repo_root)
        cur_branch = proj.default_branch
        branches: list[str] = [proj.default_branch]
        if repo_path.is_dir():
            try:
                cur_branch = await asyncio.to_thread(git_ops.current_branch, repo_path)
                branches = await asyncio.to_thread(git_ops.list_branches, repo_path)
            except Exception:
                pass
        async with self.db.session_factory() as sess:
            defect_count = int(
                (await sess.scalar(select(func.count()).select_from(DefectORM).where(DefectORM.project_id == proj.id))) or 0
            )
            active_count = int(
                (
                    await sess.scalar(
                        select(func.count())
                        .select_from(FixTaskORM)
                        .where(
                            FixTaskORM.project_id == proj.id,
                            FixTaskORM.status.in_(["queued", "preparing", "running", "question"]),
                        )
                    )
                )
                or 0
            )
        return ProjectView(
            id=proj.id,
            name=proj.name,
            repo_root=proj.repo_root,
            default_branch=proj.default_branch,
            current_branch=cur_branch,
            branches=branches,
            settings=proj.settings or {},
            active_task_count=active_count,
            defect_count=defect_count,
            index_status=proj.index_status,
            created_at=proj.created_at,
            updated_at=proj.updated_at,
        )

    async def list_projects(self) -> list[ProjectView]:
        async with self.db.session_factory() as sess:
            rows = (await sess.scalars(select(ProjectORM).order_by(ProjectORM.updated_at.desc()))).all()
        return [await self._project_to_view(r) for r in rows]

    async def register_project(self, repo_path: str, name: str | None = None) -> ProjectView:
        repo_root = await asyncio.to_thread(git_ops.resolve_repo_root, repo_path)
        await asyncio.to_thread(git_ops.ensure_local_exclude, repo_root)
        branch = await asyncio.to_thread(git_ops.current_branch, repo_root)
        async with self.db.session_factory() as sess:
            existing = await sess.scalar(select(ProjectORM).where(ProjectORM.repo_root == str(repo_root)))
            if existing is not None:
                existing.updated_at = datetime.now(timezone.utc)
                await sess.commit()
                await sess.refresh(existing)
                return await self._project_to_view(existing)
            proj = ProjectORM(
                name=name or repo_root.name,
                repo_root=str(repo_root),
                default_branch=branch,
                settings={
                    "commitTemplate": "fix({id}): {title}",
                    "diagnoseMode": self.settings.agent.diagnose_mode,
                    "showContextUsage": self.settings.composer.show_context_usage,
                    "followUpMode": self.settings.composer.follow_up_mode,
                    "skills": {"mode": self.settings.skills.mode, "enabled": [], "excluded": []},
                },
            )
            sess.add(proj)
            await sess.commit()
            await sess.refresh(proj)
        return await self._project_to_view(proj)

    async def get_project(self, project_id: str) -> ProjectView:
        async with self.db.session_factory() as sess:
            proj = await sess.get(ProjectORM, project_id)
            if proj is None:
                raise KeyError(f"Project not found: {project_id}")
        return await self._project_to_view(proj)

    async def update_project_settings(self, project_id: str, patch: dict[str, Any]) -> ProjectView:
        async with self.db.session_factory() as sess:
            proj = await sess.get(ProjectORM, project_id)
            if proj is None:
                raise KeyError(f"Project not found: {project_id}")
            merged = dict(proj.settings or {})
            merged.update(patch)
            proj.settings = merged
            if isinstance(patch.get("defaultBranch"), str) and patch["defaultBranch"].strip():
                proj.default_branch = patch["defaultBranch"].strip()
            await sess.commit()
            await sess.refresh(proj)
        return await self._project_to_view(proj)

    async def trigger_index(self, project_id: str) -> dict[str, int]:
        async with self.db.session_factory() as sess:
            proj = await sess.get(ProjectORM, project_id)
            if proj is None:
                raise KeyError(f"Project not found: {project_id}")
            proj.index_status = "indexing"
            await sess.commit()
            repo_root = Path(proj.repo_root)
        stats = await asyncio.to_thread(self.code_index.index_repository, project_id, repo_root)
        async with self.db.session_factory() as sess:
            proj = await sess.get(ProjectORM, project_id)
            if proj is not None:
                proj.index_status = "ready"
                await sess.commit()
        return stats

    # ---------- Defects ----------

    async def list_defects(self, project_id: str) -> list[DefectView]:
        async with self.db.session_factory() as sess:
            defects = (
                await sess.scalars(
                    select(DefectORM)
                    .where(DefectORM.project_id == project_id)
                    .order_by(DefectORM.order_no.asc(), DefectORM.created_at.desc())
                )
            ).all()
            out: list[DefectView] = []
            for d in defects:
                atts = (
                    await sess.scalars(
                        select(AttachmentORM).where(AttachmentORM.defect_id == d.id, AttachmentORM.scope == "defect")
                    )
                ).all()
                latest_task = await sess.scalar(
                    select(FixTaskORM).where(FixTaskORM.defect_id == d.id).order_by(FixTaskORM.created_at.desc()).limit(1)
                )
                out.append(
                    DefectView(
                        id=d.id,
                        project_id=d.project_id,
                        external_id=d.external_id,
                        title=d.title,
                        analysis=d.analysis,
                        tags=d.tags,
                        note=d.note,
                        url=d.url,
                        registered_at=d.registered_at,
                        order_no=d.order_no,
                        attachments=[AttachmentView.model_validate(a) for a in atts],
                        latest_task_id=latest_task.id if latest_task else None,
                        latest_status=TaskStatus(latest_task.status) if latest_task else TaskStatus.idle,
                    )
                )
            return out

    async def create_defect(self, project_id: str, payload: dict[str, Any]) -> DefectView:
        async with self.db.session_factory() as sess:
            count = int(
                (await sess.scalar(select(func.count()).select_from(DefectORM).where(DefectORM.project_id == project_id)))
                or 0
            )
            d = DefectORM(
                project_id=project_id,
                external_id=str(payload.get("externalId") or payload.get("external_id") or f"DEF-{count + 1:04d}"),
                title=str(payload.get("title") or "未命名缺陷"),
                analysis=str(payload.get("analysis") or ""),
                tags=str(payload.get("tags") or ""),
                note=str(payload.get("note") or ""),
                url=str(payload.get("url") or ""),
                order_no=count + 1,
            )
            sess.add(d)
            await sess.commit()
            await sess.refresh(d)
        return DefectView(
            id=d.id,
            project_id=d.project_id,
            external_id=d.external_id,
            title=d.title,
            analysis=d.analysis,
            tags=d.tags,
            note=d.note,
            url=d.url,
            order_no=d.order_no,
        )

    async def update_defect(self, defect_id: str, patch: dict[str, Any]) -> DefectView:
        async with self.db.session_factory() as sess:
            d = await sess.get(DefectORM, defect_id)
            if d is None:
                raise KeyError(f"Defect not found: {defect_id}")
            for field in ("title", "analysis", "tags", "note", "url"):
                if field in patch and patch[field] is not None:
                    setattr(d, field, str(patch[field]))
            await sess.commit()
            await sess.refresh(d)
            return DefectView(
                id=d.id,
                project_id=d.project_id,
                external_id=d.external_id,
                title=d.title,
                analysis=d.analysis,
                tags=d.tags,
                note=d.note,
                url=d.url,
                order_no=d.order_no,
            )

    async def import_defects(self, project_id: str, filename: str, data: bytes) -> dict[str, int]:
        rows = parse_defect_file(filename, data)
        added = 0
        updated = 0
        async with self.db.session_factory() as sess:
            for row in rows:
                existing = await sess.scalar(
                    select(DefectORM).where(
                        DefectORM.project_id == project_id,
                        DefectORM.external_id == row.external_id,
                    )
                )
                if existing is not None:
                    existing.title = row.title
                    existing.analysis = row.analysis
                    existing.tags = row.tags
                    existing.note = row.note
                    existing.url = row.url
                    updated += 1
                else:
                    sess.add(
                        DefectORM(
                            project_id=project_id,
                            external_id=row.external_id,
                            title=row.title,
                            analysis=row.analysis,
                            tags=row.tags,
                            note=row.note,
                            url=row.url,
                            order_no=row.order_no,
                        )
                    )
                    added += 1
            await sess.commit()
        return {"added": added, "updated": updated, "removed": 0}

    # ---------- Tasks & Conversation ----------

    def _task_to_view(self, task: FixTaskORM) -> TaskView:
        res = FixResult.model_validate(task.result_json) if isinstance(task.result_json, dict) else None
        msgs = [ChatMessageView.model_validate(m) for m in (task.messages_json or [])]
        fups = [FollowUpMessage.model_validate(f) for f in (task.follow_ups_json or [])]
        return TaskView(
            id=task.id,
            defect_id=task.defect_id,
            project_id=task.project_id,
            status=TaskStatus(task.status),
            branch=task.branch,
            worktree=task.worktree,
            base_branch=task.base_branch,
            base_sha=task.base_sha,
            commit_sha=task.commit_sha,
            applied_commit_sha=task.applied_commit_sha,
            request_id=task.request_id,
            thread_id=task.thread_id or task.id,
            diagnose_mode=task.diagnose_mode,  # type: ignore[arg-type]
            selected_provider=task.selected_provider,
            selected_model=task.selected_model,
            reasoning_effort=task.reasoning_effort,
            context_usage=ContextUsage(
                used_tokens=task.context_used_tokens,
                max_tokens=task.context_max_tokens,
                compactions=task.context_compactions,
            ),
            pending_question=task.pending_question,
            result=res,
            messages=msgs,
            follow_ups=fups,
            error=task.error,
            created_at=task.created_at,
            updated_at=task.updated_at,
        )

    async def get_task(self, task_id: str) -> TaskView:
        async with self.db.session_factory() as sess:
            task = await sess.get(FixTaskORM, task_id)
            if task is None:
                raise KeyError(f"Task not found: {task_id}")
        return self._task_to_view(task)

    async def enqueue_task(
        self,
        defect_id: str,
        *,
        diagnose_mode: str | None = None,
        provider_id: str | None = None,
        model_id: str | None = None,
        reasoning_effort: str | None = None,
        request_id: str | None = None,
        auto_run: bool = True,
    ) -> TaskView:
        async with self.db.session_factory() as sess:
            if request_id:
                dup = await sess.scalar(select(FixTaskORM).where(FixTaskORM.request_id == request_id))
                if dup is not None:
                    return self._task_to_view(dup)

            defect = await sess.get(DefectORM, defect_id)
            if defect is None:
                raise KeyError(f"Defect not found: {defect_id}")
            proj = await sess.get(ProjectORM, defect.project_id)
            if proj is None:
                raise KeyError(f"Project not found: {defect.project_id}")

            snap = self.catalog.snapshot()
            sel_prov = provider_id or (proj.settings or {}).get("defaultProviderId") or snap.default_provider_id
            sel_mod = model_id or (proj.settings or {}).get("defaultModelId") or snap.default_model_id
            spec = self.catalog.get_spec(sel_prov, sel_mod)
            max_ctx = spec.ctx if spec else 200_000
            sel_eff = (spec.resolve_effort(reasoning_effort) if spec else reasoning_effort) or ""

            task_id = str(uuid4())
            task = FixTaskORM(
                id=task_id,
                defect_id=defect.id,
                project_id=proj.id,
                status=TaskStatus.queued.value,
                base_branch=proj.default_branch,
                request_id=request_id,
                thread_id=task_id,
                diagnose_mode=diagnose_mode or (proj.settings or {}).get("diagnoseMode") or "auto",
                selected_provider=sel_prov,
                selected_model=sel_mod,
                reasoning_effort=sel_eff,
                context_max_tokens=max_ctx,
            )
            sess.add(task)
            await sess.commit()
            await sess.refresh(task)
            view = self._task_to_view(task)

        await self.events.publish("task.queued", {"status": "queued"}, project_id=view.project_id, task_id=view.id)
        if auto_run:
            self.scheduler.submit(view.id, view.project_id, lambda: self._run_task(view.id))
        return view

    async def update_task_settings(
        self,
        task_id: str,
        *,
        provider_id: str | None = None,
        model_id: str | None = None,
        reasoning_effort: str | None = None,
        diagnose_mode: str | None = None,
    ) -> TaskView:
        async with self.db.session_factory() as sess:
            task = await sess.get(FixTaskORM, task_id)
            if task is None:
                raise KeyError(f"Task not found: {task_id}")
            if provider_id is not None:
                task.selected_provider = provider_id
            if model_id is not None:
                task.selected_model = model_id
            if diagnose_mode is not None:
                task.diagnose_mode = diagnose_mode
            spec = self.catalog.get_spec(task.selected_provider, task.selected_model)
            if spec is not None:
                task.context_max_tokens = spec.ctx
                task.reasoning_effort = spec.resolve_effort(reasoning_effort if reasoning_effort is not None else task.reasoning_effort) or ""
            elif reasoning_effort is not None:
                task.reasoning_effort = reasoning_effort
            await sess.commit()
            await sess.refresh(task)
            view = self._task_to_view(task)

        await self.events.publish(
            "task.context.updated",
            {"contextUsage": view.context_usage.model_dump(by_alias=True)},
            project_id=view.project_id,
            task_id=view.id,
        )
        return view

    async def post_message(
        self,
        task_id: str,
        *,
        text: str,
        mentioned_files: list[str] | None = None,
        uploaded_files: list[tuple[str, str, bytes]] | None = None,
        mode: str = "continue",
        provider_id: str | None = None,
        model_id: str | None = None,
        reasoning_effort: str | None = None,
    ) -> TaskView:
        if provider_id or model_id or reasoning_effort is not None:
            await self.update_task_settings(
                task_id,
                provider_id=provider_id,
                model_id=model_id,
                reasoning_effort=reasoning_effort,
            )

        saved_attachments: list[AttachmentView] = []
        async with self.db.session_factory() as sess:
            task = await sess.get(FixTaskORM, task_id)
            if task is None:
                raise KeyError(f"Task not found: {task_id}")
            for fname, mime, raw in uploaded_files or []:
                att_id = str(uuid4())
                dest = self._attachments_dir / task_id / f"{att_id}_{Path(fname).name}"
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(raw)
                att = AttachmentORM(
                    id=att_id,
                    defect_id=task.defect_id,
                    task_id=task.id,
                    scope="conversation",
                    filename=fname,
                    mime_type=mime or "application/octet-stream",
                    size_bytes=len(raw),
                    storage_path=str(dest),
                )
                sess.add(att)
                saved_attachments.append(AttachmentView.model_validate(att))

            is_active = task.status in (TaskStatus.preparing.value, TaskStatus.running.value)
            if is_active and mode in ("queue", "steer"):
                fup = FollowUpMessage(
                    id=str(uuid4()),
                    task_id=task.id,
                    text=text,
                    mentioned_files=mentioned_files or [],
                    mode="steer" if mode == "steer" else "queue",
                )
                fups = list(task.follow_ups_json or [])
                fups.append(fup.model_dump(mode="json", by_alias=True))
                task.follow_ups_json = fups
            else:
                msg = ChatMessageView(
                    id=str(uuid4()),
                    role="user",
                    text=text,
                    mentioned_files=mentioned_files or [],
                    attachments=saved_attachments,
                )
                msgs = list(task.messages_json or [])
                msgs.append(msg.model_dump(mode="json", by_alias=True))
                task.messages_json = msgs
                sess.add(GuidanceORM(task_id=task.id, text=text, mentioned_files=mentioned_files or []))

            was_question = task.status == TaskStatus.question.value
            await sess.commit()
            await sess.refresh(task)
            view = self._task_to_view(task)

        if was_question:
            return await self.resume_task(task_id, text)
        if view.status in (TaskStatus.idle, TaskStatus.stopped, TaskStatus.failed, TaskStatus.done):
            await self._transition(task_id, TaskStatus.queued)
            self.scheduler.submit(task_id, view.project_id, lambda: self._run_task(task_id))
        return await self.get_task(task_id)

    async def resume_task(self, task_id: str, guidance_text: str) -> TaskView:
        await self._transition(task_id, TaskStatus.running, pending_question=None)
        self.scheduler.submit(task_id, (await self.get_task(task_id)).project_id, lambda: self._run_task(task_id, resume_text=guidance_text))
        return await self.get_task(task_id)

    async def stop_task(self, task_id: str) -> TaskView:
        await self.scheduler.cancel(task_id)
        async with self.db.session_factory() as sess:
            task = await sess.get(FixTaskORM, task_id)
            if task is None:
                raise KeyError(f"Task not found: {task_id}")
            if task.status in ("queued", "preparing", "running", "question"):
                task.status = TaskStatus.stopped.value
                await sess.commit()
                await sess.refresh(task)
            view = self._task_to_view(task)
        await self.events.publish("task.stopped", {"status": "stopped"}, project_id=view.project_id, task_id=view.id)
        return view

    async def retry_task(self, task_id: str) -> TaskView:
        await self.scheduler.cancel(task_id)
        async with self.db.session_factory() as sess:
            task = await sess.get(FixTaskORM, task_id)
            if task is None:
                raise KeyError(f"Task not found: {task_id}")
            proj = await sess.get(ProjectORM, task.project_id)
            if proj and task.worktree:
                await asyncio.to_thread(git_ops.remove_worktree, Path(proj.repo_root), task.worktree, task.branch)
            # Clean conversation-scoped attachments only, preserving scope='defect' attachments!
            await sess.execute(
                delete(AttachmentORM).where(
                    AttachmentORM.task_id == task.id,
                    AttachmentORM.scope == "conversation",
                )
            )
            task.status = TaskStatus.queued.value
            task.worktree = ""
            task.branch = ""
            task.commit_sha = ""
            task.pending_question = None
            task.error = None
            task.result_json = None
            task.messages_json = []
            task.follow_ups_json = []
            task.thread_id = str(uuid4())
            await sess.commit()
            await sess.refresh(task)
            view = self._task_to_view(task)

        self.scheduler.submit(view.id, view.project_id, lambda: self._run_task(view.id))
        return view

    async def discard_task(self, task_id: str) -> TaskView:
        await self.scheduler.cancel(task_id)
        async with self.db.session_factory() as sess:
            task = await sess.get(FixTaskORM, task_id)
            if task is None:
                raise KeyError(f"Task not found: {task_id}")
            proj = await sess.get(ProjectORM, task.project_id)
            if proj and task.worktree:
                await asyncio.to_thread(git_ops.remove_worktree, Path(proj.repo_root), task.worktree, task.branch)
            task.status = TaskStatus.discarded.value
            task.worktree = ""
            task.messages_json = []
            await sess.commit()
            await sess.refresh(task)
            return self._task_to_view(task)

    async def get_task_diffs(self, task_id: str) -> list[FileDiffEntry]:
        task = await self.get_task(task_id)
        if not task.worktree or not Path(task.worktree).is_dir():
            return []
        return await asyncio.to_thread(git_ops.get_task_diffs, Path(task.worktree), task.base_sha or "HEAD")

    async def apply_task(self, task_id: str) -> TaskView:
        async with self.db.session_factory() as sess:
            task = await sess.get(FixTaskORM, task_id)
            if task is None:
                raise KeyError(f"Task not found: {task_id}")
            proj = await sess.get(ProjectORM, task.project_id)
            if proj is None:
                raise KeyError("Project not found")
            if not task.commit_sha:
                raise ValueError("Task has no commit to apply.")
            ok, applied_sha, err = await asyncio.to_thread(git_ops.cherry_pick_commit, Path(proj.repo_root), task.commit_sha)
            if ok:
                task.status = TaskStatus.applied.value
                task.applied_commit_sha = applied_sha or ""
                task.error = None
            else:
                task.status = TaskStatus.conflict.value
                task.error = err
            await sess.commit()
            await sess.refresh(task)
            view = self._task_to_view(task)
        await self.events.publish(
            f"task.{view.status.value}",
            {"status": view.status.value, "appliedCommitSha": view.applied_commit_sha},
            project_id=view.project_id,
            task_id=view.id,
        )
        return view

    async def handle_conflict(self, task_id: str, action: str) -> TaskView:
        async with self.db.session_factory() as sess:
            task = await sess.get(FixTaskORM, task_id)
            if task is None:
                raise KeyError(f"Task not found: {task_id}")
            proj = await sess.get(ProjectORM, task.project_id)
            if proj is None:
                raise KeyError("Project not found")
            repo_root = Path(proj.repo_root)
            if action == "abort":
                await asyncio.to_thread(git_ops.conflict_abort, repo_root)
                task.status = TaskStatus.done.value
                task.error = None
            elif action == "continue":
                ok, sha, err = await asyncio.to_thread(git_ops.conflict_continue, repo_root)
                if ok:
                    task.status = TaskStatus.applied.value
                    task.applied_commit_sha = sha or ""
                    task.error = None
                else:
                    task.error = err
            await sess.commit()
            await sess.refresh(task)
            return self._task_to_view(task)

    async def revert_task(self, task_id: str) -> TaskView:
        async with self.db.session_factory() as sess:
            task = await sess.get(FixTaskORM, task_id)
            if task is None:
                raise KeyError(f"Task not found: {task_id}")
            proj = await sess.get(ProjectORM, task.project_id)
            if proj is None or not task.applied_commit_sha:
                raise ValueError("Task has no applied commit to revert.")
            await asyncio.to_thread(git_ops.revert_commit, Path(proj.repo_root), task.applied_commit_sha)
            task.status = TaskStatus.done.value
            task.applied_commit_sha = ""
            await sess.commit()
            await sess.refresh(task)
            return self._task_to_view(task)

    async def _transition(self, task_id: str, target: TaskStatus, **updates: Any) -> None:
        async with self.db.session_factory() as sess:
            task = await sess.get(FixTaskORM, task_id)
            if task is None:
                return
            current = TaskStatus(task.status)
            validate_transition(current, target)
            task.status = target.value
            for k, v in updates.items():
                setattr(task, k, v)
            await sess.commit()

    async def _run_task(self, task_id: str, *, resume_text: str | None = None) -> None:
        async with self.db.session_factory() as sess:
            task = await sess.get(FixTaskORM, task_id)
            if task is None:
                return
            defect = await sess.get(DefectORM, task.defect_id)
            proj = await sess.get(ProjectORM, task.project_id)
            if defect is None or proj is None:
                return
            repo_root = Path(proj.repo_root)
            project_id = proj.id
            thread_id = task.thread_id or task.id

        try:
            if resume_text is None:
                await self._transition(task_id, TaskStatus.preparing)
                wt_path, branch, base_sha = await asyncio.to_thread(
                    git_ops.create_worktree,
                    repo_root,
                    self._worktrees_dir,
                    project_id=project_id,
                    task_id=task_id,
                    defect_external_id=defect.external_id,
                    base_branch=task.base_branch or proj.default_branch,
                )
                await self._transition(
                    task_id,
                    TaskStatus.running,
                    worktree=str(wt_path),
                    branch=branch,
                    base_sha=base_sha,
                )
            else:
                wt_path = Path(task.worktree)
                base_sha = task.base_sha

            raw_checks = (proj.settings or {}).get("checks") or {}
            checks: dict[str, CheckCommandSpec] = {}
            for cname, ccfg in raw_checks.items():
                if isinstance(ccfg, dict) and isinstance(ccfg.get("cmd"), list):
                    checks[cname] = CheckCommandSpec(cmd=ccfg["cmd"], timeout=int(ccfg.get("timeout", 600)))

            ws = Workspace(wt_path, base_sha=base_sha, checks=checks)
            skill_catalog = discover_skills(repo_root, include_codex_roots=self.settings.skills.include_codex_roots)
            raw_skill_cfg = (proj.settings or {}).get("skills") or {}
            skill_settings = ProjectSkillSettings(**raw_skill_cfg) if isinstance(raw_skill_cfg, dict) else ProjectSkillSettings()
            budget_guard = BudgetGuard(
                max_tokens_per_task=self.settings.budget.max_tokens_per_task,
                max_cost_usd_per_task=self.settings.budget.max_cost_usd_per_task,
            )
            budget_state = budget_guard.new_state(context_max_tokens=task.context_max_tokens)

            async def _on_node_event(ev_type: str, node: str, extra: dict[str, Any]) -> None:
                await self.events.publish(ev_type, {"node": node, **extra}, project_id=project_id, task_id=task_id)

            async def _on_ctx(usage: dict[str, int]) -> None:
                async with self.db.session_factory() as s2:
                    t2 = await s2.get(FixTaskORM, task_id)
                    if t2 is not None:
                        t2.context_used_tokens = usage.get("usedTokens", 0)
                        t2.context_max_tokens = usage.get("maxTokens", t2.context_max_tokens)
                        t2.context_compactions = usage.get("compactions", 0)
                        await s2.commit()
                await self.events.publish("task.context.updated", {"contextUsage": usage}, project_id=project_id, task_id=task_id)

            deps = GraphDependencies(
                gateway=self.gateway,
                prompts=self.prompts,
                workspace=ws,
                budget_state=budget_state,
                code_index=self.code_index,
                skill_catalog=skill_catalog,
                skill_settings=skill_settings,
                commit_template=str((proj.settings or {}).get("commitTemplate") or "fix({id}): {title}"),
                max_coder_turns=self.settings.agent.max_coder_turns,
                enable_input_guardrail=self.settings.agent.guardrails.parallel_input_check,
                enable_output_guardrail=self.settings.agent.guardrails.verify_git_diff_match,
                on_node_event=_on_node_event,
                on_context_updated=_on_ctx,
            )
            graph = build_fix_graph(deps, checkpointer=self.checkpointer)
            self._active_graphs[task_id] = graph
            config = {
                "configurable": {"thread_id": thread_id},
                "recursion_limit": self.settings.agent.recursion_limit,
            }

            if resume_text is not None:
                out_state = await graph.ainvoke(Command(resume=resume_text), config=config)
            else:
                initial_state = {
                    "task_id": task_id,
                    "project_id": project_id,
                    "defect": {
                        "id": defect.id,
                        "externalId": defect.external_id,
                        "title": defect.title,
                        "analysis": defect.analysis,
                        "tags": defect.tags,
                        "note": defect.note,
                    },
                    "mentioned_files": [],
                    "guidance": [],
                    "diagnose_mode": task.diagnose_mode,
                    "model_override": {
                        "provider_id": task.selected_provider,
                        "model_id": task.selected_model,
                        "reasoning_effort": task.reasoning_effort,
                    },
                    "limits": {
                        "max_code_iterations": self.settings.agent.max_code_iterations,
                        "max_review_rounds": self.settings.agent.max_review_rounds,
                        "max_coder_turns": self.settings.agent.max_coder_turns,
                    },
                }
                out_state = await graph.ainvoke(initial_state, config=config)

            # Check if paused at LangGraph interrupt()
            snapshot = await graph.aget_state(config)
            if snapshot.next:
                q_text = out_state.get("pending_question") or "请补充说明以继续修复。"
                if snapshot.tasks:
                    for st_task in snapshot.tasks:
                        if getattr(st_task, "interrupts", None):
                            intr = st_task.interrupts[0]
                            val = getattr(intr, "value", None)
                            if isinstance(val, dict) and val.get("question"):
                                q_text = str(val["question"])
                await self._transition(task_id, TaskStatus.question, pending_question=q_text)
                await self.events.publish("task.question", {"question": q_text}, project_id=project_id, task_id=task_id)
                return

            commit_sha = await asyncio.to_thread(git_ops.head_sha, wt_path)
            res_dict = out_state.get("result")
            async with self.db.session_factory() as s3:
                t3 = await s3.get(FixTaskORM, task_id)
                if t3 is not None:
                    t3.status = TaskStatus.done.value
                    t3.commit_sha = commit_sha if commit_sha != base_sha else ""
                    t3.result_json = res_dict
                    msgs = list(t3.messages_json or [])
                    if isinstance(res_dict, dict):
                        msgs.append(
                            ChatMessageView(
                                id=str(uuid4()),
                                role="assistant",
                                text=str(res_dict.get("summary") or "修复完成"),
                                meta=res_dict,
                            ).model_dump(mode="json", by_alias=True)
                        )
                    t3.messages_json = msgs
                    await s3.commit()
            await self.events.publish("task.done", {"result": res_dict}, project_id=project_id, task_id=task_id)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            async with self.db.session_factory() as s4:
                t4 = await s4.get(FixTaskORM, task_id)
                if t4 is not None:
                    t4.status = TaskStatus.failed.value
                    t4.error = str(exc)
                    await s4.commit()
            await self.events.publish("task.failed", {"error": str(exc)}, project_id=project_id, task_id=task_id)
