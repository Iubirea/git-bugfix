"""Complete /api/v1 FastAPI routers (Section 16.2)."""

from __future__ import annotations

import asyncio
import json
import subprocess
import sys
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.responses import PlainTextResponse, StreamingResponse
from pydantic import BaseModel, Field

from harness.api.deps import get_services
from harness.domain.models import CamelModel, DefectView, FileDiffEntry, ProjectView, TaskView
from harness.llm.catalog import CatalogResponse
from harness.services.platform import PlatformServices
from harness.skills.discovery import discover_skills
from harness.skills.importer import SkillImportError, import_skill_bytes
from harness.skills.matcher import SkillMatcher
from harness.skills.models import ProjectSkillSettings
from harness.workspace import git_ops

router = APIRouter(prefix="/api/v1")


# ---------- Request Schemas ----------


class RegisterProjectRequest(CamelModel):
    repo_path: str
    name: str | None = None


class CreateDefectRequest(CamelModel):
    external_id: str | None = None
    title: str
    analysis: str = ""
    tags: str = ""
    note: str = ""
    url: str = ""


class UpdateDefectRequest(CamelModel):
    title: str | None = None
    analysis: str | None = None
    tags: str | None = None
    note: str | None = None
    url: str | None = None


class CreateTaskRequest(CamelModel):
    diagnose_mode: str | None = None
    provider_id: str | None = None
    model_id: str | None = None
    reasoning_effort: str | None = None
    request_id: str | None = None
    auto_run: bool = True


class BatchTasksRequest(CamelModel):
    defect_ids: list[str]
    diagnose_mode: str | None = None
    provider_id: str | None = None
    model_id: str | None = None
    reasoning_effort: str | None = None


class UpdateTaskSettingsRequest(CamelModel):
    provider_id: str | None = None
    model_id: str | None = None
    reasoning_effort: str | None = None
    diagnose_mode: str | None = None


class ResumeTaskRequest(CamelModel):
    text: str


class UpdateProviderKeysRequest(CamelModel):
    api_keys: dict[str, str] = Field(default_factory=dict)


class SkillMatchRequest(CamelModel):
    defect_text: str
    defect_tags: str = ""
    candidate_paths: list[str] = Field(default_factory=list)


class EvalRunRequest(CamelModel):
    suite: str = "core-regression"
    config: dict[str, Any] = Field(default_factory=dict)


# ---------- Health & Metrics ----------


@router.get("/healthz")
async def healthz() -> dict[str, str]:
    return {"status": "ok"}


@router.get("/readyz")
async def readyz(svc: PlatformServices = Depends(get_services)) -> dict[str, Any]:
    snap = svc.catalog.snapshot()
    return {"status": "ready", "providers": len(snap.providers), "models": len(snap.models)}


@router.get("/metrics", response_class=PlainTextResponse)
async def metrics(svc: PlatformServices = Depends(get_services)) -> str:
    snap = svc.catalog.snapshot()
    return (
        "# HELP harness_models_total Total discovered models\n"
        "# TYPE harness_models_total gauge\n"
        f"harness_models_total {len(snap.models)}\n"
        "# HELP harness_providers_total Total discovered providers\n"
        "# TYPE harness_providers_total gauge\n"
        f"harness_providers_total {len(snap.providers)}\n"
    )


# ---------- Projects & Files ----------


@router.get("/projects", response_model=list[ProjectView])
async def list_projects(svc: PlatformServices = Depends(get_services)) -> list[ProjectView]:
    return await svc.list_projects()


@router.post("/projects", response_model=ProjectView, status_code=201)
async def register_project(
    body: RegisterProjectRequest,
    svc: PlatformServices = Depends(get_services),
) -> ProjectView:
    try:
        return await svc.register_project(body.repo_path, name=body.name)
    except Exception as exc:
        raise HTTPException(status_code=400, detail={"code": "INVALID_REPO", "message": str(exc)}) from exc


@router.post("/projects:browse")
async def browse_project_folder() -> dict[str, str | None]:
    """Open native Windows folder picker in local mode."""
    if sys.platform != "win32":
        return {"path": None}

    def _pick() -> str | None:
        script = (
            "Add-Type -AssemblyName System.Windows.Forms; "
            "$dlg = New-Object System.Windows.Forms.FolderBrowserDialog; "
            "$dlg.Description = '选择本地 Git 项目文件夹'; "
            "if ($dlg.ShowDialog() -eq 'OK') { Write-Output $dlg.SelectedPath }"
        )
        proc = subprocess.run(["powershell", "-NoProfile", "-Command", script], capture_output=True, text=True)
        val = proc.stdout.strip()
        return val or None

    picked = await asyncio.to_thread(_pick)
    return {"path": picked}


@router.get("/projects/{project_id}", response_model=ProjectView)
async def get_project(project_id: str, svc: PlatformServices = Depends(get_services)) -> ProjectView:
    try:
        return await svc.get_project(project_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail={"code": "PROJECT_NOT_FOUND", "message": str(exc)}) from exc


@router.patch("/projects/{project_id}/settings", response_model=ProjectView)
async def patch_project_settings(
    project_id: str,
    body: dict[str, Any],
    svc: PlatformServices = Depends(get_services),
) -> ProjectView:
    try:
        return await svc.update_project_settings(project_id, body)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail={"code": "PROJECT_NOT_FOUND", "message": str(exc)}) from exc


@router.post("/projects/{project_id}/index")
async def trigger_project_index(
    project_id: str,
    svc: PlatformServices = Depends(get_services),
) -> dict[str, int]:
    try:
        return await svc.trigger_index(project_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail={"code": "PROJECT_NOT_FOUND", "message": str(exc)}) from exc


@router.get("/projects/{project_id}/files/mentions")
async def file_mentions(
    project_id: str,
    q: str = Query(default=""),
    task_id: str | None = Query(default=None, alias="taskId"),
    svc: PlatformServices = Depends(get_services),
) -> dict[str, Any]:
    try:
        proj = await svc.get_project(project_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail={"code": "PROJECT_NOT_FOUND", "message": str(exc)}) from exc
    target = Path(proj.repo_root)
    if task_id:
        try:
            task = await svc.get_task(task_id)
            if task.worktree and Path(task.worktree).is_dir():
                target = Path(task.worktree)
        except KeyError:
            pass
    items = await asyncio.to_thread(git_ops.list_mentions, target, q, 40)
    return {"items": items}


# ---------- Defects ----------


@router.get("/projects/{project_id}/defects", response_model=list[DefectView])
async def list_defects(project_id: str, svc: PlatformServices = Depends(get_services)) -> list[DefectView]:
    return await svc.list_defects(project_id)


@router.post("/projects/{project_id}/defects", response_model=DefectView, status_code=201)
async def create_defect(
    project_id: str,
    body: CreateDefectRequest,
    svc: PlatformServices = Depends(get_services),
) -> DefectView:
    return await svc.create_defect(project_id, body.model_dump(by_alias=True))


@router.post("/projects/{project_id}/defects/import")
async def import_defects(
    project_id: str,
    file: UploadFile = File(...),
    svc: PlatformServices = Depends(get_services),
) -> dict[str, int]:
    data = await file.read()
    return await svc.import_defects(project_id, file.filename or "defects.csv", data)


@router.patch("/defects/{defect_id}", response_model=DefectView)
async def update_defect(
    defect_id: str,
    body: UpdateDefectRequest,
    svc: PlatformServices = Depends(get_services),
) -> DefectView:
    try:
        return await svc.update_defect(defect_id, body.model_dump(exclude_none=True))
    except KeyError as exc:
        raise HTTPException(status_code=404, detail={"code": "DEFECT_NOT_FOUND", "message": str(exc)}) from exc


# ---------- Tasks & Conversation ----------


@router.post("/defects/{defect_id}/tasks", response_model=TaskView, status_code=202)
async def create_task(
    defect_id: str,
    body: CreateTaskRequest,
    idem_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
    svc: PlatformServices = Depends(get_services),
) -> TaskView:
    try:
        return await svc.enqueue_task(
            defect_id,
            diagnose_mode=body.diagnose_mode,
            provider_id=body.provider_id,
            model_id=body.model_id,
            reasoning_effort=body.reasoning_effort,
            request_id=idem_key or body.request_id,
            auto_run=body.auto_run,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail={"code": "DEFECT_NOT_FOUND", "message": str(exc)}) from exc


@router.post("/projects/{project_id}/tasks:batch", response_model=list[TaskView], status_code=202)
async def batch_create_tasks(
    project_id: str,
    body: BatchTasksRequest,
    svc: PlatformServices = Depends(get_services),
) -> list[TaskView]:
    out: list[TaskView] = []
    for did in body.defect_ids:
        out.append(
            await svc.enqueue_task(
                did,
                diagnose_mode=body.diagnose_mode,
                provider_id=body.provider_id,
                model_id=body.model_id,
                reasoning_effort=body.reasoning_effort,
            )
        )
    return out


@router.get("/tasks/{task_id}", response_model=TaskView)
async def get_task(task_id: str, svc: PlatformServices = Depends(get_services)) -> TaskView:
    try:
        return await svc.get_task(task_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail={"code": "TASK_NOT_FOUND", "message": str(exc)}) from exc


@router.patch("/tasks/{task_id}/settings", response_model=TaskView)
async def patch_task_settings(
    task_id: str,
    body: UpdateTaskSettingsRequest,
    svc: PlatformServices = Depends(get_services),
) -> TaskView:
    try:
        return await svc.update_task_settings(
            task_id,
            provider_id=body.provider_id,
            model_id=body.model_id,
            reasoning_effort=body.reasoning_effort,
            diagnose_mode=body.diagnose_mode,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail={"code": "TASK_NOT_FOUND", "message": str(exc)}) from exc


@router.post("/tasks/{task_id}/messages", response_model=TaskView)
async def post_task_message(
    task_id: str,
    request: Request,
    svc: PlatformServices = Depends(get_services),
) -> TaskView:
    content_type = request.headers.get("content-type", "")
    text = ""
    mentioned: list[str] = []
    mode = "continue"
    provider_id: str | None = None
    model_id: str | None = None
    reasoning_effort: str | None = None
    uploads: list[tuple[str, str, bytes]] = []

    if "multipart/form-data" in content_type:
        form = await request.form()
        text = str(form.get("text") or "")
        raw_mentions = form.get("mentionedFiles")
        if isinstance(raw_mentions, str) and raw_mentions.strip():
            try:
                mentioned = json.loads(raw_mentions)
            except ValueError:
                mentioned = [m.strip() for m in raw_mentions.split(",") if m.strip()]
        mode = str(form.get("mode") or "continue")
        provider_id = str(form.get("providerId")) if form.get("providerId") else None
        model_id = str(form.get("modelId")) if form.get("modelId") else None
        reasoning_effort = str(form.get("reasoningEffort")) if form.get("reasoningEffort") is not None else None
        for item in form.getlist("files"):
            if hasattr(item, "read"):
                raw = await item.read()
                uploads.append((getattr(item, "filename", "file"), getattr(item, "content_type", "application/octet-stream"), raw))
    else:
        body = await request.json()
        text = str(body.get("text") or "")
        mentioned = list(body.get("mentionedFiles") or [])
        mode = str(body.get("mode") or "continue")
        provider_id = body.get("providerId")
        model_id = body.get("modelId")
        reasoning_effort = body.get("reasoningEffort")

    try:
        return await svc.post_message(
            task_id,
            text=text,
            mentioned_files=mentioned,
            uploaded_files=uploads,
            mode=mode,
            provider_id=provider_id,
            model_id=model_id,
            reasoning_effort=reasoning_effort,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail={"code": "TASK_NOT_FOUND", "message": str(exc)}) from exc


@router.post("/tasks/{task_id}/resume", response_model=TaskView)
async def resume_task(
    task_id: str,
    body: ResumeTaskRequest,
    svc: PlatformServices = Depends(get_services),
) -> TaskView:
    return await svc.resume_task(task_id, body.text)


@router.post("/tasks/{task_id}/stop", response_model=TaskView)
async def stop_task(task_id: str, svc: PlatformServices = Depends(get_services)) -> TaskView:
    return await svc.stop_task(task_id)


@router.post("/tasks/{task_id}/retry", response_model=TaskView)
async def retry_task(task_id: str, svc: PlatformServices = Depends(get_services)) -> TaskView:
    return await svc.retry_task(task_id)


@router.post("/tasks/{task_id}/discard", response_model=TaskView)
async def discard_task(task_id: str, svc: PlatformServices = Depends(get_services)) -> TaskView:
    return await svc.discard_task(task_id)


@router.get("/tasks/{task_id}/diff", response_model=list[FileDiffEntry])
async def get_task_diff(task_id: str, svc: PlatformServices = Depends(get_services)) -> list[FileDiffEntry]:
    return await svc.get_task_diffs(task_id)


@router.post("/tasks/{task_id}/apply", response_model=TaskView)
async def apply_task(task_id: str, svc: PlatformServices = Depends(get_services)) -> TaskView:
    try:
        return await svc.apply_task(task_id)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail={"code": "TASK_CONFLICT", "message": str(exc)}) from exc


@router.post("/tasks/{task_id}/conflict:{action}", response_model=TaskView)
async def conflict_action(task_id: str, action: str, svc: PlatformServices = Depends(get_services)) -> TaskView:
    if action not in ("continue", "abort", "ai-resolve"):
        raise HTTPException(status_code=400, detail={"code": "INVALID_ACTION", "message": f"Unsupported action: {action}"})
    return await svc.handle_conflict(task_id, action)


@router.post("/tasks/{task_id}/revert", response_model=TaskView)
async def revert_task(task_id: str, svc: PlatformServices = Depends(get_services)) -> TaskView:
    try:
        return await svc.revert_task(task_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"code": "REVERT_FAILED", "message": str(exc)}) from exc


# ---------- Dynamic Models & Audio STT ----------


@router.get("/models", response_model=CatalogResponse)
async def get_models(svc: PlatformServices = Depends(get_services)) -> CatalogResponse:
    return svc.catalog.snapshot()


@router.post("/models:refresh", response_model=CatalogResponse)
async def refresh_models(svc: PlatformServices = Depends(get_services)) -> CatalogResponse:
    return await svc.catalog.refresh()


@router.get("/settings/models")
async def get_model_settings(svc: PlatformServices = Depends(get_services)) -> dict[str, Any]:
    snap = svc.catalog.snapshot()
    return {
        "discovery": svc.settings.model_discovery.model_dump(),
        "providers": [p.model_dump(by_alias=True) for p in snap.providers],
    }


@router.put("/settings/models")
async def update_model_settings(
    body: UpdateProviderKeysRequest,
    svc: PlatformServices = Depends(get_services),
) -> CatalogResponse:
    """Write-only API key storage; keys are never returned to clients."""
    for pid, key in body.api_keys.items():
        svc.catalog.set_api_key(pid, key)
    return await svc.catalog.refresh()


@router.post("/audio/transcriptions")
async def transcribe_audio(
    file: UploadFile = File(...),
    language: str = Form(default="zh"),
    svc: PlatformServices = Depends(get_services),
) -> dict[str, str]:
    """Backend voice transcription fallback via AsyncOpenAI.audio.transcriptions or faster-whisper."""
    audio_cfg = svc.settings.audio
    if audio_cfg.stt_provider == "disabled":
        raise HTTPException(status_code=503, detail={"code": "STT_DISABLED", "message": "语音转写未启用"})
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail={"code": "EMPTY_AUDIO", "message": "音频文件为空"})

    if audio_cfg.stt_provider == "openai":
        spec = svc.catalog.get_spec("openai", "gpt-5.4") or next(iter(svc.catalog._specs.values()), None)
        if spec is None or not spec.api_key:
            raise HTTPException(
                status_code=503,
                detail={"code": "STT_KEY_MISSING", "message": "未配置 OpenAI 密钥，无法调用云端语音转写"},
            )
        from openai import AsyncOpenAI

        client = AsyncOpenAI(api_key=spec.api_key, base_url=spec.base_url or None)
        resp = await client.audio.transcriptions.create(
            model=audio_cfg.stt_model,
            file=(file.filename or "audio.webm", raw, file.content_type or "audio/webm"),
            language=language or audio_cfg.language,
        )
        return {"text": getattr(resp, "text", "") or ""}

    raise HTTPException(status_code=501, detail={"code": "STT_LOCAL_UNAVAILABLE", "message": "本地 faster-whisper 未安装"})


# ---------- SSE Events ----------


@router.get("/events")
async def sse_events(
    project_id: str | None = Query(default=None, alias="projectId"),
    last_event_id: Annotated[str | None, Header(alias="Last-Event-ID")] = None,
    svc: PlatformServices = Depends(get_services),
) -> StreamingResponse:
    since_id = int(last_event_id) if (last_event_id and last_event_id.isdigit()) else None

    async def _stream():
        yield "retry: 3000\n\n"
        async for ev in svc.events.subscribe(project_id=project_id, last_event_id=since_id):
            data = json.dumps(ev.payload, ensure_ascii=False)
            yield f"id: {ev.id}\nevent: {ev.event_type}\ndata: {data}\n\n"

    return StreamingResponse(_stream(), media_type="text/event-stream")


# ---------- Prompts ----------


@router.get("/prompts")
async def list_prompts(svc: PlatformServices = Depends(get_services)) -> list[dict[str, Any]]:
    return svc.prompts.list_prompts()


# ---------- Skills ----------


@router.get("/projects/{project_id}/skills")
async def list_project_skills(
    project_id: str,
    svc: PlatformServices = Depends(get_services),
) -> dict[str, Any]:
    proj = await svc.get_project(project_id)
    catalog = discover_skills(Path(proj.repo_root), include_codex_roots=svc.settings.skills.include_codex_roots)
    raw_cfg = (proj.settings or {}).get("skills") or {}
    skill_cfg = ProjectSkillSettings(**raw_cfg) if isinstance(raw_cfg, dict) else ProjectSkillSettings()
    return {
        "settings": skill_cfg.model_dump(by_alias=True),
        "skills": [s.model_dump(by_alias=True, exclude={"body"}) for s in catalog.all_skills],
    }


@router.post("/projects/{project_id}/skills:rescan")
async def rescan_project_skills(project_id: str, svc: PlatformServices = Depends(get_services)) -> dict[str, Any]:
    return await list_project_skills(project_id, svc)


@router.put("/projects/{project_id}/skills/settings")
async def update_project_skill_settings(
    project_id: str,
    body: ProjectSkillSettings,
    svc: PlatformServices = Depends(get_services),
) -> ProjectView:
    return await svc.update_project_settings(project_id, {"skills": body.model_dump(by_alias=True)})


@router.post("/projects/{project_id}/skills:import")
async def import_project_skill(
    project_id: str,
    scope: str = Form(default="project"),
    file: UploadFile = File(...),
    svc: PlatformServices = Depends(get_services),
) -> dict[str, str]:
    proj = await svc.get_project(project_id)
    target_root = (
        Path(proj.repo_root) / ".agents" / "skills"
        if scope == "project"
        else Path.home() / ".bugfix-harness" / "skills"
    )
    try:
        dest = import_skill_bytes(file.filename or "skill.md", await file.read(), target_root)
    except SkillImportError as exc:
        raise HTTPException(status_code=400, detail={"code": "SKILL_IMPORT_ERROR", "message": str(exc)}) from exc
    return {"importedPath": str(dest)}


@router.post("/projects/{project_id}/skills:match")
async def dry_run_skill_match(
    project_id: str,
    body: SkillMatchRequest,
    svc: PlatformServices = Depends(get_services),
) -> list[dict[str, Any]]:
    proj = await svc.get_project(project_id)
    catalog = discover_skills(Path(proj.repo_root), include_codex_roots=svc.settings.skills.include_codex_roots)
    raw_cfg = (proj.settings or {}).get("skills") or {}
    skill_cfg = ProjectSkillSettings(**raw_cfg) if isinstance(raw_cfg, dict) else ProjectSkillSettings()
    matcher = SkillMatcher(catalog, skill_cfg)
    refs = matcher.select(
        defect_text=body.defect_text,
        defect_tags=body.defect_tags,
        candidate_paths=body.candidate_paths,
    )
    return [r.model_dump(by_alias=True) for r in refs]
