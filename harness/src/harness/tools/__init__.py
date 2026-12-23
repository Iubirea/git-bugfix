"""OpenAI Agents SDK @function_tool suite with strongly-typed RunContextWrapper[WorkspaceContext] (Section 9)."""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from agents import RunContextWrapper, function_tool

from harness.rag.indexer import CodeIndex
from harness.rag.retriever import HybridRetriever
from harness.skills.discovery import SkillCatalog
from harness.skills.models import ProjectSkillSettings
from harness.workspace import git_ops
from harness.workspace.sandbox import Workspace, truncate_output


@dataclass(slots=True)
class WorkspaceContext:
    task_id: str
    project_id: str
    workspace: Workspace
    max_changed_files: int = 12
    code_index: CodeIndex | None = None
    skill_catalog: SkillCatalog | None = None
    skill_settings: ProjectSkillSettings | None = None
    pending_question: str | None = None
    tool_calls_log: list[dict[str, Any]] = field(default_factory=list)


@function_tool
async def list_files(ctx: RunContextWrapper[WorkspaceContext], pattern: str = "") -> str:
    """列出当前 worktree 中的 Git 受控文件（最多 200 条，排除构建产物）。"""
    files = await asyncio.to_thread(git_ops.list_tracked_files, ctx.context.workspace.root, pattern or None, 200)
    ctx.context.tool_calls_log.append({"tool": "list_files", "pattern": pattern, "count": len(files)})
    return "\n".join(files) if files else "(no matching tracked files)"


@function_tool
async def search_code(ctx: RunContextWrapper[WorkspaceContext], query: str, mode: str = "regex") -> str:
    """在仓库中搜索代码。mode 支持 regex / semantic / symbol。"""
    ws = ctx.context.workspace
    if mode in ("semantic", "symbol") and ctx.context.code_index is not None:
        retriever = HybridRetriever(ctx.context.code_index)
        chunks = await retriever.retrieve(ctx.context.project_id, query, top_k=10)
        lines = [f"{c.path}:{c.start_line}-{c.end_line} [{c.symbol}] (score={c.score:.3f})" for c in chunks]
        return "\n".join(lines) if lines else "(no semantic matches)"

    # Regex search across git-tracked files
    files = await asyncio.to_thread(git_ops.list_tracked_files, ws.root, None, 2000)
    try:
        rx = re.compile(query, re.IGNORECASE)
    except re.error:
        rx = re.compile(re.escape(query), re.IGNORECASE)

    hits: list[str] = []
    for rel in files:
        if len(hits) >= 60:
            break
        try:
            fpath = ws.resolve(rel)
            if not fpath.is_file() or fpath.stat().st_size > 512 * 1024:
                continue
            text = fpath.read_text(encoding="utf-8", errors="replace")
            for idx, line in enumerate(text.splitlines(), start=1):
                if rx.search(line):
                    hits.append(f"{rel}:{idx}: {line.strip()[:200]}")
                    if len(hits) >= 60:
                        break
        except Exception:
            continue
    ctx.context.tool_calls_log.append({"tool": "search_code", "query": query, "mode": mode, "hits": len(hits)})
    return "\n".join(hits) if hits else "(no matches)"


@function_tool
async def read_file(
    ctx: RunContextWrapper[WorkspaceContext],
    path: str,
    start_line: int = 1,
    end_line: int = 200,
) -> str:
    """按行号区间读取文件（单次最多 400 行），编辑文件前必须先读取。"""
    ctx.context.tool_calls_log.append({"tool": "read_file", "path": path, "start_line": start_line, "end_line": end_line})
    return await ctx.context.workspace.read_lines(path, start_line=start_line, end_line=end_line)


@function_tool
async def find_symbol(ctx: RunContextWrapper[WorkspaceContext], name: str) -> str:
    """在索引符号表中查找类/函数定义与位置。"""
    if ctx.context.code_index is None:
        return "(code index not initialized)"
    rows = await asyncio.to_thread(ctx.context.code_index.lookup_symbols, ctx.context.project_id, [name], 20)
    if not rows:
        return f"(symbol '{name}' not found)"
    return "\n".join(f"{r['path']}:{r['start_line']}-{r['end_line']} {r['symbol']}" for r in rows)


@function_tool
async def get_call_graph(ctx: RunContextWrapper[WorkspaceContext], symbol: str) -> str:
    """查询指定符号的调用者（callers）与被调者（callees）。"""
    if ctx.context.code_index is None:
        return "(code index not initialized)"
    graph = await asyncio.to_thread(ctx.context.code_index.call_graph_neighbors, ctx.context.project_id, symbol)
    callers = [f"{c['path']}:{c['start_line']} {c['symbol']}" for c in graph["callers"]]
    callees = [f"{c['path']}:{c['start_line']} {c['symbol']}" for c in graph["callees"]]
    return f"Callers:\n" + ("\n".join(callers) or "(none)") + "\n\nCallees:\n" + ("\n".join(callees) or "(none)")


@function_tool
async def git_log(ctx: RunContextWrapper[WorkspaceContext], path: str) -> str:
    """查看指定文件的近期 Git 提交记录。"""
    ctx.context.workspace.resolve(path)
    out = await asyncio.to_thread(git_ops.git_log_for_file, ctx.context.workspace.root, path)
    return out or "(no git history)"


@function_tool
async def git_blame(ctx: RunContextWrapper[WorkspaceContext], path: str, start_line: int, end_line: int) -> str:
    """查看指定文件行区间的 git blame 上下文。"""
    ctx.context.workspace.resolve(path)
    out = await asyncio.to_thread(git_ops.git_blame_lines, ctx.context.workspace.root, path, start_line, end_line)
    return truncate_output(out or "(no blame info)", max_chars=6000)


@function_tool
async def edit_file(
    ctx: RunContextWrapper[WorkspaceContext],
    path: str,
    search: str,
    replace: str,
) -> str:
    """精确替换文件中唯一出现的 search 文本，必须完整保留原有缩进与换行风格。"""
    ws = ctx.context.workspace
    target = ws.resolve(path)
    ws.require_read(target)
    ctx.context.tool_calls_log.append({"tool": "edit_file", "path": path})
    return await ws.replace_unique(target, search, replace)


@function_tool
async def create_file(ctx: RunContextWrapper[WorkspaceContext], path: str, content: str) -> str:
    """在工作区内创建新文件（受路径守卫与黑名单约束）。"""
    ctx.context.tool_calls_log.append({"tool": "create_file", "path": path})
    return await ctx.context.workspace.create_file(path, content)


@function_tool
async def apply_patch(ctx: RunContextWrapper[WorkspaceContext], diff: str) -> str:
    """应用 unified diff 补丁到当前 worktree。"""
    ctx.context.tool_calls_log.append({"tool": "apply_patch"})
    return await ctx.context.workspace.apply_patch(diff)


@function_tool
async def run_check(ctx: RunContextWrapper[WorkspaceContext], name: str) -> str:
    """执行项目白名单中配置的命名检查命令（如 build / test / lint），不可传入任意 shell 参数。"""
    res = await ctx.context.workspace.run_check(name)
    ctx.context.tool_calls_log.append({"tool": "run_check", "name": name, "passed": res.passed})
    status = "PASSED" if res.passed else f"FAILED (code={res.returncode})"
    return f"[{name}] {status}\nSTDOUT:\n{res.stdout}\nSTDERR:\n{res.stderr}"


@function_tool
async def load_skill(ctx: RunContextWrapper[WorkspaceContext], name: str) -> str:
    """按需加载已启用技能的完整正文（渐进式披露 L2）。"""
    if ctx.context.skill_catalog is None or ctx.context.skill_settings is None:
        return "Skill system is not enabled for this task."
    enabled_names = {s.name for s in ctx.context.skill_catalog.enabled(ctx.context.skill_settings)}
    if name not in enabled_names:
        return f"Permission denied: skill '{name}' is not enabled."
    skill = ctx.context.skill_catalog.get(name)
    if skill is None:
        return f"Skill '{name}' not found."
    return truncate_output(skill.body, max_chars=16_000)


@function_tool
async def read_skill_resource(ctx: RunContextWrapper[WorkspaceContext], name: str, rel_path: str) -> str:
    """读取已启用技能目录下的 references/ 或 examples/ 资源文件（L3）。"""
    if ctx.context.skill_catalog is None or ctx.context.skill_settings is None:
        return "Skill system is not enabled for this task."
    enabled_names = {s.name for s in ctx.context.skill_catalog.enabled(ctx.context.skill_settings)}
    if name not in enabled_names:
        return f"Permission denied: skill '{name}' is not enabled."
    skill = ctx.context.skill_catalog.get(name)
    if skill is None or not skill.path:
        return f"Skill '{name}' not found."
    skill_dir = Path(skill.path).parent.resolve()
    target = (skill_dir / rel_path).resolve()
    if not target.is_relative_to(skill_dir) or not target.is_file():
        return f"Resource '{rel_path}' not found or outside skill directory."
    return truncate_output(target.read_text(encoding="utf-8", errors="replace"), max_chars=12_000)


@function_tool
async def ask_user(ctx: RunContextWrapper[WorkspaceContext], question: str) -> str:
    """当关键业务口径或复现条件不明确时，向开发者提出明确问题并挂起等待补充。"""
    ctx.context.pending_question = question.strip()
    ctx.context.tool_calls_log.append({"tool": "ask_user", "question": ctx.context.pending_question})
    return f"Question registered for human clarification: {ctx.context.pending_question}"


CODER_TOOLS = [
    list_files,
    search_code,
    read_file,
    find_symbol,
    get_call_graph,
    git_log,
    git_blame,
    edit_file,
    create_file,
    apply_patch,
    run_check,
    load_skill,
    read_skill_resource,
    ask_user,
]

__all__ = ["CODER_TOOLS", "WorkspaceContext", "ask_user", "edit_file", "read_file", "run_check"]
