"""FastAPI application factory with lifecycle hooks, session auth, and static frontend hosting (Section 16)."""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from harness.api.deps import AppStateContainer
from harness.api.router import router
from harness.db.session import Database
from harness.llm.budget import BudgetGuard
from harness.llm.catalog import CatalogResponse, DynamicModelCatalog
from harness.llm.gateway import LLMGateway
from harness.observability import configure_observability
from harness.prompts.registry import PromptRegistry
from harness.rag.indexer import CodeIndex
from harness.runtime.events import EventBus
from harness.runtime.scheduler import TaskScheduler
from harness.services.platform import PlatformServices
from harness.settings import HARNESS_ROOT, HarnessSettings, load_settings


def create_app(
    settings: HarnessSettings | None = None,
    *,
    gateway: LLMGateway | None = None,
    catalog: DynamicModelCatalog | None = None,
    session_token: str | None = None,
    enable_file_watch: bool = True,
) -> FastAPI:
    cfg = settings or load_settings()
    configure_observability(disable_vendor_cloud_tracing=cfg.observability.disable_vendor_cloud_tracing)

    data_dir = cfg.storage.resolved_data_dir()
    data_dir.mkdir(parents=True, exist_ok=True)
    db = Database(cfg.storage.resolved_database_url())
    events = EventBus(db)

    async def _on_catalog_updated(snap: CatalogResponse) -> None:
        await events.publish(
            "models.catalog.updated",
            {
                "catalogVersion": snap.catalog_version,
                "providersCount": len(snap.providers),
                "modelsCount": len(snap.models),
                "sources": [s.source for s in snap.discovery_sources if s.model_count > 0],
            },
        )

    cat = catalog or DynamicModelCatalog(cfg, on_updated=_on_catalog_updated)
    gw = gateway or LLMGateway(
        cat,
        budget=BudgetGuard(
            max_tokens_per_task=cfg.budget.max_tokens_per_task,
            max_cost_usd_per_task=cfg.budget.max_cost_usd_per_task,
        ),
    )
    scheduler = TaskScheduler(
        global_parallel=cfg.runtime.global_parallel,
        project_parallel=cfg.runtime.project_parallel,
    )
    prompts = PromptRegistry()
    code_index = CodeIndex(data_dir / "code_index.db")
    services = PlatformServices(
        settings=cfg,
        db=db,
        catalog=cat,
        gateway=gw,
        events=events,
        scheduler=scheduler,
        prompts=prompts,
        code_index=code_index,
    )

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        await db.init()
        await cat.refresh()
        if enable_file_watch:
            cat.start_watching()
        yield
        await cat.stop_watching()
        await scheduler.shutdown()
        await db.close()

    app = FastAPI(title="Bugfix Harness", version="0.1.0", lifespan=lifespan)
    app.state.container = AppStateContainer(services=services, session_token=session_token)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://127.0.0.1:5173",
            "http://localhost:5173",
            f"http://{cfg.server.host}:{cfg.server.port}",
            f"http://localhost:{cfg.server.port}",
        ],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    if session_token:
        @app.middleware("http")
        async def _auth_middleware(request: Request, call_next: Any):
            if request.url.path.startswith("/api/v1/") and request.url.path not in ("/api/v1/healthz", "/api/v1/readyz"):
                auth = request.headers.get("authorization", "")
                query_tok = request.query_params.get("token", "")
                if auth != f"Bearer {session_token}" and query_tok != session_token:
                    return JSONResponse(
                        status_code=401,
                        content={"error": {"code": "UNAUTHORIZED", "message": "Invalid session token", "detail": {}}},
                    )
            return await call_next(request)

    app.include_router(router)

    web_dist = HARNESS_ROOT / "web" / "dist"
    if web_dist.is_dir():
        assets_dir = web_dist / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        @app.get("/{full_path:path}")
        async def serve_spa(full_path: str):
            index_file = web_dist / "index.html"
            if index_file.is_file():
                return FileResponse(str(index_file))
            return JSONResponse({"detail": "Frontend not built yet"}, status_code=404)

    return app
