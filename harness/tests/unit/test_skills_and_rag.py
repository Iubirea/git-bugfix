"""Tests for Skills discovery/shadowing/zip-slip/matching and RAG incremental indexing & hybrid RRF."""

from __future__ import annotations

import io
import zipfile

import pytest

from harness.rag.indexer import CodeIndex
from harness.rag.retriever import HybridRetriever
from harness.skills.discovery import discover_skills
from harness.skills.importer import SkillImportError, import_skill_bytes
from harness.skills.injector import render_active_skills
from harness.skills.loader import parse_skill_document
from harness.skills.matcher import SkillMatcher
from harness.skills.models import ProjectSkillSettings
from harness.workspace.git_ops import run_git_sync


def test_skill_frontmatter_bom_and_shadowing(tmp_path) -> None:
    repo = tmp_path / "repo"
    (repo / ".agents" / "skills" / "demo-skill").mkdir(parents=True)
    (repo / ".codex" / "skills" / "demo-skill").mkdir(parents=True)
    (repo / ".agents" / "skills" / "demo-skill" / "SKILL.md").write_text(
        "\ufeff---\nname: demo-skill\ndescription: project version\nwhenToUse: fix summary bug\nharness:\n  kind: workflow\n  triggers:\n    keywords: [汇总]\n---\n# Project Body\n",
        encoding="utf-8",
    )
    (repo / ".codex" / "skills" / "demo-skill" / "SKILL.md").write_text(
        "---\nname: demo-skill\ndescription: codex version\n---\n# Codex Body\n",
        encoding="utf-8",
    )

    catalog = discover_skills(repo, user_home=tmp_path / "home")
    winners = [s for s in catalog.all_skills if s.name == "demo-skill" and s.status == "available"]
    shadowed = [s for s in catalog.all_skills if s.name == "demo-skill" and s.status == "shadowed"]
    assert len(winners) == 1 and winners[0].source == "project-agents"
    assert len(shadowed) == 1 and shadowed[0].source == "project-codex"

    matcher = SkillMatcher(catalog, ProjectSkillSettings(mode="all"))
    refs = matcher.select(defect_text="工程汇总金额未刷新")
    assert len(refs) == 1 and refs[0].name == "demo-skill"

    injected = render_active_skills(refs, "code", catalog, auto_mode=True, global_auto_skip=["人工确认方案"])
    assert '<skill name="demo-skill"' in injected
    assert "人工确认方案" in injected


def test_skill_importer_blocks_zip_slip(tmp_path) -> None:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("../evil.md", "boom")
    with pytest.raises(SkillImportError, match="Zip-slip"):
        import_skill_bytes("bad.zip", buf.getvalue(), tmp_path / "skills")


@pytest.mark.asyncio
async def test_rag_incremental_index_and_hybrid_retrieve(tmp_path) -> None:
    repo = tmp_path / "gitrepo"
    repo.mkdir()
    run_git_sync(["init"], repo)
    run_git_sync(["config", "user.email", "test@example.com"], repo)
    run_git_sync(["config", "user.name", "Test"], repo)
    (repo / "summary.py").write_text(
        "def refresh_total_amount(items):\n    return sum(i.price for i in items)\n",
        encoding="utf-8",
    )
    (repo / "other.py").write_text("def unrelated_helper():\n    return 42\n", encoding="utf-8")
    run_git_sync(["add", "."], repo)
    run_git_sync(["commit", "-m", "init"], repo)

    idx = CodeIndex(tmp_path / "index.db")
    stats1 = idx.index_repository("proj-1", repo)
    assert stats1 == {"indexed": 2, "skipped": 0, "removed": 0}
    stats2 = idx.index_repository("proj-1", repo)
    assert stats2 == {"indexed": 0, "skipped": 2, "removed": 0}

    retriever = HybridRetriever(idx)
    hits = await retriever.retrieve("proj-1", "refresh_total_amount price bug", top_k=5)
    assert hits and hits[0].path == "summary.py"
