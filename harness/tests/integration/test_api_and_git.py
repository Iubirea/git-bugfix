"""API & Git worktree integration tests via httpx AsyncClient."""

from __future__ import annotations

import httpx
import pytest

from harness.llm.catalog import DynamicModelCatalog
from harness.main import create_app
from harness.settings import load_settings
from harness.workspace.git_ops import run_git_sync


@pytest.mark.asyncio
async def test_api_projects_defects_mentions_and_models(tmp_path) -> None:
    repo = tmp_path / "sample-repo"
    repo.mkdir()
    run_git_sync(["init"], repo)
    run_git_sync(["config", "user.email", "test@example.com"], repo)
    run_git_sync(["config", "user.name", "Test"], repo)
    (repo / "src").mkdir()
    (repo / "src" / "main.py").write_text("print('hi')\n", encoding="utf-8")
    run_git_sync(["add", "."], repo)
    run_git_sync(["commit", "-m", "init"], repo)

    settings = load_settings(
        overrides={
            "storage": {
                "data_dir": str(tmp_path / "data"),
                "database_url": f"sqlite+aiosqlite:///{(tmp_path / 'data' / 'test.db').as_posix()}",
            },
            "model_discovery": {"enabled": False, "watch_local_files": False},
        }
    )
    catalog = DynamicModelCatalog(settings, adapters=[])
    app = create_app(settings, catalog=catalog, enable_file_watch=False)

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # 1. Register project
            r_proj = await client.post("/api/v1/projects", json={"repoPath": str(repo)})
            assert r_proj.status_code == 201
            pid = r_proj.json()["id"]

            # 2. File mentions (@ autocomplete)
            r_men = await client.get(f"/api/v1/projects/{pid}/files/mentions?q=main")
            assert r_men.status_code == 200
            assert any(item["path"] == "src/main.py" for item in r_men.json()["items"])

            # 3. Import defects CSV
            csv_bytes = "缺陷编号,缺陷标题,缺陷描述,标签\nBUG-101,导出失败,点击导出报错,报表\n".encode("utf-8")
            r_imp = await client.post(
                f"/api/v1/projects/{pid}/defects/import",
                files={"file": ("bugs.csv", csv_bytes, "text/csv")},
            )
            assert r_imp.status_code == 200
            assert r_imp.json()["added"] == 1

            # 4. Create task with idempotency key (autoRun=False for API contract check)
            defects = (await client.get(f"/api/v1/projects/{pid}/defects")).json()
            did = defects[0]["id"]
            r_t1 = await client.post(
                f"/api/v1/defects/{did}/tasks",
                headers={"Idempotency-Key": "idem-001"},
                json={"autoRun": False, "providerId": "gemini", "modelId": "gemini-2.5-pro", "reasoningEffort": "high"},
            )
            r_t2 = await client.post(
                f"/api/v1/defects/{did}/tasks",
                headers={"Idempotency-Key": "idem-001"},
                json={"autoRun": False},
            )
            assert r_t1.status_code == 202
            assert r_t1.json()["id"] == r_t2.json()["id"]
            tid = r_t1.json()["id"]
            assert r_t1.json()["contextUsage"]["maxTokens"] == 1048576

            # 5. Update session model settings -> maxTokens updates dynamically
            r_patch = await client.patch(
                f"/api/v1/tasks/{tid}/settings",
                json={"providerId": "deepseek", "modelId": "deepseek-chat", "reasoningEffort": "high"},
            )
            assert r_patch.status_code == 200
            assert r_patch.json()["contextUsage"]["maxTokens"] == 128000
            assert r_patch.json()["reasoningEffort"] == ""  # deepseek-chat has no reasoning efforts

            # 6. Models catalog & write-only API key update
            r_models = await client.get("/api/v1/models")
            assert r_models.status_code == 200
            assert len(r_models.json()["providers"]) >= 5
            r_keys = await client.put("/api/v1/settings/models", json={"apiKeys": {"gemini": "fake-key"}})
            assert r_keys.status_code == 200
            gem_prov = next(p for p in r_keys.json()["providers"] if p["id"] == "gemini")
            assert gem_prov["authStatus"] == "ready"
            assert "fake-key" not in r_keys.text
