"""Legacy .codex-git-bugfix/state.json migration utility (Section 7.5)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from harness.db.models import DefectORM, FixTaskORM, GuidanceORM, ProjectORM
from harness.domain.fsm import map_legacy_status
from harness.workspace.git_ops import current_branch, resolve_repo_root


async def migrate_legacy_repo(session: AsyncSession, repo_path: Path | str) -> dict[str, int]:
    """Read-only migration from <repo>/.codex-git-bugfix/state.json into harness DB."""
    repo_root = resolve_repo_root(repo_path)
    state_file = repo_root / ".codex-git-bugfix" / "state.json"
    if not state_file.is_file():
        raise FileNotFoundError(f"Legacy state file not found: {state_file}")

    payload: dict[str, Any] = json.loads(state_file.read_text(encoding="utf-8-sig"))
    existing = await session.scalar(select(ProjectORM).where(ProjectORM.repo_root == str(repo_root)))
    if existing is None:
        existing = ProjectORM(
            name=repo_root.name,
            repo_root=str(repo_root),
            default_branch=current_branch(repo_root),
            settings=payload.get("settings") or {},
        )
        session.add(existing)
        await session.flush()

    migrated_defects = 0
    migrated_tasks = 0
    for idx, bug in enumerate(payload.get("bugs") or [], start=1):
        ext_id = str(bug.get("id") or f"LEGACY-{idx}")
        defect = await session.scalar(
            select(DefectORM).where(DefectORM.project_id == existing.id, DefectORM.external_id == ext_id)
        )
        if defect is None:
            defect = DefectORM(
                project_id=existing.id,
                external_id=ext_id,
                title=str(bug.get("title") or ext_id),
                analysis=str(bug.get("analysis") or bug.get("description") or ""),
                tags=str(bug.get("tags") or ""),
                note=str(bug.get("note") or ""),
                url=str(bug.get("url") or ""),
                order_no=idx,
            )
            session.add(defect)
            await session.flush()
            migrated_defects += 1

        fix = bug.get("fix") or {}
        if fix:
            status = map_legacy_status(fix.get("status"))
            task = FixTaskORM(
                defect_id=defect.id,
                project_id=existing.id,
                status=status.value,
                branch=str(fix.get("branch") or ""),
                worktree=str(fix.get("worktree") or ""),
                base_branch=str(fix.get("baseBranch") or existing.default_branch),
                base_sha=str(fix.get("baseSha") or ""),
                commit_sha=str(fix.get("commitSha") or ""),
                applied_commit_sha=str(fix.get("appliedCommitSha") or ""),
                result_json=fix.get("result") if isinstance(fix.get("result"), dict) else None,
            )
            session.add(task)
            await session.flush()
            migrated_tasks += 1
            for g in fix.get("guidance") or []:
                if isinstance(g, str) and g.strip():
                    session.add(GuidanceORM(task_id=task.id, text=g.strip()))

    await session.commit()
    return {"defects": migrated_defects, "tasks": migrated_tasks}
