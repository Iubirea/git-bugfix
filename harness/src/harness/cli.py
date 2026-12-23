"""Typer CLI entrypoint: harness serve / migrate-legacy / smoke (Section 6 & 24)."""

from __future__ import annotations

import asyncio
import secrets
import threading
import webbrowser
from pathlib import Path

import typer
import uvicorn

from harness.db.session import Database
from harness.ingest.legacy import migrate_legacy_repo
from harness.main import create_app
from harness.settings import load_settings

app = typer.Typer(name="harness", help="Bugfix Harness - Python AI Defect Fixing Platform")


@app.command()
def serve(
    host: str = typer.Option("127.0.0.1", help="Bind host"),
    port: int = typer.Option(17861, help="Bind port"),
    open_browser: bool = typer.Option(False, "--open", help="Open Web UI in browser"),
    auth: bool = typer.Option(False, "--auth", help="Enable random Bearer session token"),
) -> None:
    """Start the Bugfix Harness FastAPI server."""
    settings = load_settings(overrides={"server": {"host": host, "port": port}})
    token = secrets.token_urlsafe(24) if auth else None
    fastapi_app = create_app(settings, session_token=token)
    url = f"http://{host}:{port}" + (f"/?token={token}" if token else "")
    typer.echo(f"Bugfix Harness listening at {url}")
    if open_browser:
        threading.Timer(1.2, webbrowser.open, args=(url,)).start()
    uvicorn.run(fastapi_app, host=host, port=port, log_level="info")


@app.command("migrate-legacy")
def migrate_legacy(
    repo: Path = typer.Option(..., "--repo", exists=True, file_okay=False, help="Git repository path"),
) -> None:
    """Read-only migration from <repo>/.codex-git-bugfix/state.json into harness DB."""
    settings = load_settings()

    async def _run() -> dict[str, int]:
        db = Database(settings.storage.resolved_database_url())
        await db.init()
        try:
            async with db.session_factory() as sess:
                return await migrate_legacy_repo(sess, repo)
        finally:
            await db.close()

    stats = asyncio.run(_run())
    typer.echo(f"Migrated {stats['defects']} defects and {stats['tasks']} tasks from {repo}")


@app.command()
def smoke() -> None:
    """Run an isolated in-memory API & model catalog smoke check."""
    import httpx

    settings = load_settings(overrides={"storage": {"database_url": "sqlite+aiosqlite:///:memory:"}})
    fastapi_app = create_app(settings, enable_file_watch=False)

    async def _check() -> None:
        async with fastapi_app.router.lifespan_context(fastapi_app):
            transport = httpx.ASGITransport(app=fastapi_app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                r1 = await client.get("/api/v1/healthz")
                assert r1.status_code == 200
                r2 = await client.get("/api/v1/models")
                assert r2.status_code == 200
                data = r2.json()
                typer.echo(
                    f"Smoke OK: {len(data['providers'])} providers, {len(data['models'])} models, version={data['catalogVersion']}"
                )

    asyncio.run(_check())


if __name__ == "__main__":
    app()
