"""LangGraph node implementations bridging PromptRegistry, RAG, Skills, LLMGateway, and CoderRunner (Section 8.3)."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from langgraph.types import interrupt

from harness.agents.runners.coder_runner import CoderRunner
from harness.agents.schemas import (
    AnswerResult,
    FixPlan,
    LocateResult,
    ReflectionResult,
    ReviewResult,
    TriageResult,
)
from harness.agents.state import FixState
from harness.domain.models import FixResult, FixStatus, VerificationVerdict
from harness.llm.budget import BudgetState
from harness.llm.gateway import CallContext, LLMGateway
from harness.prompts.registry import PromptRegistry, sanitize_block
from harness.rag.context_builder import build_retrieved_context
from harness.rag.indexer import CodeIndex
from harness.rag.retriever import HybridRetriever
from harness.skills.discovery import SkillCatalog
from harness.skills.injector import render_active_skills, render_skills_catalog
from harness.skills.matcher import SkillMatcher
from harness.skills.models import ProjectSkillSettings, SkillRef
from harness.tools import WorkspaceContext
from harness.workspace import git_ops
from harness.workspace.sandbox import Workspace


@dataclass(slots=True)
class GraphDependencies:
    gateway: LLMGateway
    prompts: PromptRegistry
    workspace: Workspace
    budget_state: BudgetState
    code_index: CodeIndex | None = None
    skill_catalog: SkillCatalog | None = None
    skill_settings: ProjectSkillSettings | None = None
    commit_template: str = "fix({id}): {title}"
    max_coder_turns: int = 40
    enable_input_guardrail: bool = True
    enable_output_guardrail: bool = True
    on_node_event: Callable[[str, str, dict[str, Any]], Awaitable[None]] | None = None
    on_context_updated: Callable[[dict[str, int]], Awaitable[None]] | None = None

    def make_call_ctx(self, state: FixState) -> CallContext:
        override = state.get("model_override") or None
        effort = override.get("reasoning_effort") if isinstance(override, dict) else None
        return CallContext(
            task_id=state["task_id"],
            budget=self.budget_state,
            model_override=override,
            reasoning_effort=effort,
            on_context_updated=self.on_context_updated,
        )

    async def emit(self, event_type: str, node: str, extra: dict[str, Any] | None = None) -> None:
        if self.on_node_event is not None:
            await self.on_node_event(event_type, node, extra or {})


def _format_defect_block(state: FixState) -> str:
    d = state.get("defect") or {}
    text = (
        f"编号: {d.get('externalId') or d.get('external_id') or ''}\n"
        f"标题: {d.get('title') or ''}\n"
        f"标签: {d.get('tags') or ''}\n"
        f"分析与复现:\n{d.get('analysis') or ''}\n"
        f"备注:\n{d.get('note') or ''}"
    )
    return sanitize_block("defect_data", text)


def _format_guidance_block(state: FixState) -> str:
    items = state.get("guidance") or []
    if not items:
        return ""
    return sanitize_block("user_guidance", "\n---\n".join(str(x) for x in items))


def _skill_slots(deps: GraphDependencies, state: FixState, node: str) -> dict[str, str]:
    if deps.skill_catalog is None or deps.skill_settings is None:
        return {"skills_catalog": "", "active_skills": ""}
    refs = [SkillRef(**s) for s in (state.get("skills") or [])]
    return {
        "skills_catalog": render_skills_catalog(deps.skill_catalog, deps.skill_settings),
        "active_skills": render_active_skills(
            refs,
            node,
            deps.skill_catalog,
            auto_mode=(state.get("diagnose_mode", "auto") == "auto"),
        ),
    }


def build_nodes(deps: GraphDependencies) -> dict[str, Callable[[FixState], Awaitable[dict[str, Any]]]]:
    coder_runner = CoderRunner(
        deps.gateway,
        max_turns=deps.max_coder_turns,
        enable_input_guardrail=deps.enable_input_guardrail,
        enable_output_guardrail=deps.enable_output_guardrail,
    )

    async def intake(state: FixState) -> dict[str, Any]:
        await deps.emit("task.node.started", "intake")
        skills_out: list[dict[str, Any]] = []
        if deps.skill_catalog is not None and deps.skill_settings is not None:
            d = state.get("defect") or {}
            matcher = SkillMatcher(deps.skill_catalog, deps.skill_settings)
            refs = matcher.select(
                defect_text=f"{d.get('title', '')}\n{d.get('analysis', '')}",
                defect_tags=str(d.get("tags") or ""),
                candidate_paths=list(state.get("mentioned_files") or []),
            )
            skills_out = [r.model_dump() for r in refs]
        await deps.emit("task.node.finished", "intake", {"skillsCount": len(skills_out)})
        return {
            "skills": skills_out,
            "iteration": state.get("iteration", 0),
            "review_rounds": state.get("review_rounds", 0),
        }

    async def triage(state: FixState) -> dict[str, Any]:
        await deps.emit("task.node.started", "triage")
        slots = _skill_slots(deps, state, "triage")
        prompt, prompt_ver = deps.prompts.render(
            "triage",
            defect_block=_format_defect_block(state),
            guidance_block=_format_guidance_block(state),
            **slots,
        )
        res = await deps.gateway.parse(
            "triage",
            instructions="你是缺陷分诊专家，请输出严格结构化的 TriageResult。",
            prompt=prompt,
            schema=TriageResult,
            ctx=deps.make_call_ctx(state),
        )
        pending_q = res.question or (
            "请补充以下缺失信息：" + "、".join(res.missing_info) if res.missing_info else None
        )
        await deps.emit("task.node.finished", "triage", {"prompt": prompt_ver, "fixable": res.fixable})
        return {
            "triage": res.model_dump(),
            "pending_question": pending_q if res.missing_info else None,
        }

    async def ask_human(state: FixState) -> dict[str, Any]:
        triage_data = state.get("triage") or {}
        question = (
            state.get("pending_question")
            or triage_data.get("question")
            or "请补充缺陷的复现步骤、预期行为或确认修复计划。"
        )
        await deps.emit("task.question", "ask_human", {"question": question})
        guidance = interrupt({"kind": "question", "question": question})
        plan_confirmed = state.get("plan") is not None and not state.get("plan_confirmed", False)
        return {
            "guidance": [str(guidance)],
            "pending_question": None,
            "plan_confirmed": True if plan_confirmed else state.get("plan_confirmed", False),
        }

    async def answer(state: FixState) -> dict[str, Any]:
        await deps.emit("task.node.started", "answer")
        res = await deps.gateway.parse(
            "triage",
            instructions="该缺陷非代码修复类问题，请直接给出清晰、专业的答复。",
            prompt=_format_defect_block(state),
            schema=AnswerResult,
            ctx=deps.make_call_ctx(state),
        )
        fix_res = FixResult(
            status=FixStatus.answered,
            summary=res.summary or "已完成分析答复",
            detail=res.detail,
            verification_verdict=VerificationVerdict.skipped,
        )
        await deps.emit("task.node.finished", "answer")
        return {"result": fix_res.model_dump(by_alias=True)}

    async def locate(state: FixState) -> dict[str, Any]:
        await deps.emit("task.node.started", "locate")
        d = state.get("defect") or {}
        query = f"{d.get('title', '')}\n{d.get('analysis', '')}"
        mentioned = list(state.get("mentioned_files") or [])

        context_blocks: list[str] = []
        # Inject user @-mentioned files with highest priority
        for rel in mentioned[:8]:
            try:
                content = await deps.workspace.read_lines(rel, 1, 200)
                context_blocks.append(sanitize_block("referenced_file", content, path=rel))
            except Exception:
                continue

        if deps.code_index is not None:
            retriever = HybridRetriever(deps.code_index)
            chunks = await retriever.retrieve(state["project_id"], query, mentioned_files=mentioned, top_k=12)
            if chunks:
                context_blocks.append(build_retrieved_context(chunks, max_tokens=10_000))

        slots = _skill_slots(deps, state, "locate")
        prompt, _ = deps.prompts.render(
            "locate",
            defect_block=_format_defect_block(state),
            context_block="\n\n".join(context_blocks) or "(未检索到额外代码片段)",
            **slots,
        )
        res = await deps.gateway.parse(
            "locate",
            instructions="请精筛与缺陷最相关的候选代码文件与符号。",
            prompt=prompt,
            schema=LocateResult,
            ctx=deps.make_call_ctx(state),
        )
        candidates = [c.model_dump() for c in res.candidates]
        await deps.emit("task.node.finished", "locate", {"candidates": len(candidates)})
        return {"candidates": candidates}

    async def plan(state: FixState) -> dict[str, Any]:
        await deps.emit("task.node.started", "plan")
        slots = _skill_slots(deps, state, "plan")
        cand_json = json.dumps(state.get("candidates") or [], ensure_ascii=False, indent=2)
        prompt, _ = deps.prompts.render(
            "plan",
            defect_block=_format_defect_block(state),
            context_block=sanitize_block("retrieved_context", cand_json, source="candidates"),
            guidance_block=_format_guidance_block(state),
            **slots,
        )
        res = await deps.gateway.parse(
            "plan",
            instructions="请生成最小化、可验证的修复计划 FixPlan。",
            prompt=prompt,
            schema=FixPlan,
            ctx=deps.make_call_ctx(state),
        )
        needs_confirm = (
            state.get("diagnose_mode") == "diagnose_first" and not state.get("plan_confirmed", False)
        ) or res.needs_confirmation
        q = res.question or ("请确认以下修复计划：\n" + "\n".join(f"- {s}" for s in res.steps)) if needs_confirm else None
        await deps.emit("task.node.finished", "plan", {"steps": len(res.steps), "needsConfirmation": needs_confirm})
        return {
            "plan": res.model_dump(),
            "pending_question": q,
        }

    async def code(state: FixState) -> dict[str, Any]:
        iteration = int(state.get("iteration", 0)) + 1
        await deps.emit("task.node.started", "code", {"iteration": iteration})
        slots = _skill_slots(deps, state, "code")
        plan_json = json.dumps(state.get("plan") or {}, ensure_ascii=False, indent=2)
        reflections = state.get("reflections") or []
        instructions, _ = deps.prompts.render(
            "code",
            defect_block=_format_defect_block(state),
            plan_block=sanitize_block("fix_plan", plan_json),
            reflections_block=sanitize_block("reflections", "\n---\n".join(reflections)) if reflections else "",
            guidance_block=_format_guidance_block(state),
            **slots,
        )
        ws_ctx = WorkspaceContext(
            task_id=state["task_id"],
            project_id=state["project_id"],
            workspace=deps.workspace,
            code_index=deps.code_index,
            skill_catalog=deps.skill_catalog,
            skill_settings=deps.skill_settings,
        )
        out = await coder_runner.execute(
            instructions=instructions,
            task_input="请按照系统指令与修复计划定位、修改代码并完成自检，最后输出 CodingOutcome。",
            ws_ctx=ws_ctx,
            call_ctx=deps.make_call_ctx(state),
        )
        out["iteration"] = iteration
        out["budget_exhausted"] = deps.budget_state.exhausted
        await deps.emit(
            "task.node.finished",
            "code",
            {"iteration": iteration, "patchFiles": out.get("patch_files", []), "asked": bool(out.get("pending_question"))},
        )
        return out

    async def verify(state: FixState) -> dict[str, Any]:
        await deps.emit("task.node.started", "verify")
        checks_out: list[dict[str, Any]] = []
        all_passed = True
        if deps.workspace.checks:
            for check_name in deps.workspace.checks:
                res = await deps.workspace.run_check(check_name)
                checks_out.append(
                    {
                        "name": res.name,
                        "passed": res.passed,
                        "returncode": res.returncode,
                        "stdout": res.stdout[:4000],
                        "stderr": res.stderr[:4000],
                    }
                )
                if not res.passed:
                    all_passed = False
                    break
            summary = "全部检查通过" if all_passed else f"检查未通过: {checks_out[-1]['name']}"
        else:
            summary = "未配置项目构建/测试白名单命令，跳过自动验证"
        report = {"passed": all_passed, "summary": summary, "checks": checks_out}
        await deps.emit("task.node.finished", "verify", {"passed": all_passed, "summary": summary})
        return {"verify_reports": [report]}

    async def reflect(state: FixState) -> dict[str, Any]:
        await deps.emit("task.node.started", "reflect")
        last_report = (state.get("verify_reports") or [{}])[-1]
        diffs = await asyncio.to_thread(git_ops.get_task_diffs, deps.workspace.root, deps.workspace.base_sha or "HEAD")
        diff_text = "\n\n".join(d.unified_diff for d in diffs)[:12_000]
        prompt, _ = deps.prompts.render(
            "reflect",
            defect_block=_format_defect_block(state),
            verify_block=sanitize_block("verify_report", json.dumps(last_report, ensure_ascii=False)),
            diff_block=sanitize_block("git_diff", diff_text),
        )
        res = await deps.gateway.parse(
            "reflect",
            instructions="分析验证失败日志并给出明确的下一步代码修正指令。",
            prompt=prompt,
            schema=ReflectionResult,
            ctx=deps.make_call_ctx(state),
        )
        await deps.emit("task.node.finished", "reflect")
        return {"reflections": [f"归因: {res.root_cause}\n修正指令: {res.instruction}"]}

    async def review(state: FixState) -> dict[str, Any]:
        rounds = int(state.get("review_rounds", 0)) + 1
        await deps.emit("task.node.started", "review", {"round": rounds})
        diffs = await asyncio.to_thread(git_ops.get_task_diffs, deps.workspace.root, deps.workspace.base_sha or "HEAD")
        diff_text = "\n\n".join(d.unified_diff for d in diffs)[:16_000]
        slots = _skill_slots(deps, state, "review")
        prompt, _ = deps.prompts.render(
            "review",
            defect_block=_format_defect_block(state),
            plan_block=sanitize_block("fix_plan", json.dumps(state.get("plan") or {}, ensure_ascii=False)),
            diff_block=sanitize_block("git_diff", diff_text),
            **slots,
        )
        res = await deps.gateway.parse(
            "review",
            instructions="作为独立 Critic 审查本次补丁差异，返回 ReviewResult。",
            prompt=prompt,
            schema=ReviewResult,
            ctx=deps.make_call_ctx(state),
        )
        update: dict[str, Any] = {"review": res.model_dump(), "review_rounds": rounds}
        if not res.approve and res.issues:
            update["reflections"] = ["审查意见: " + "；".join(res.issues)]
        await deps.emit("task.node.finished", "review", {"approve": res.approve, "issues": len(res.issues)})
        return update

    async def finalize(state: FixState) -> dict[str, Any]:
        await deps.emit("task.node.started", "finalize")
        if state.get("result") is not None:
            await deps.emit("task.node.finished", "finalize")
            return {}

        d = state.get("defect") or {}
        coder = state.get("coder_summary") or {}
        reports = state.get("verify_reports") or []
        last_verify = reports[-1] if reports else {}
        passed = bool(last_verify.get("passed", True))
        has_checks = bool(last_verify.get("checks"))

        actual_files = await deps.workspace.changed_files()
        summary = coder.get("summary") or f"修复缺陷: {d.get('title', '')}"
        commit_msg = git_ops.render_commit_message(
            deps.commit_template,
            defect_id=str(d.get("externalId") or d.get("external_id") or state["task_id"][:8]),
            title=str(d.get("title") or "bugfix"),
            summary=summary,
        )
        # Idempotent commit in worktree
        await asyncio.to_thread(git_ops.commit_worktree_changes, deps.workspace.root, commit_msg)

        verdict = (
            VerificationVerdict.passed
            if (has_checks and passed)
            else (VerificationVerdict.failed if (has_checks and not passed) else VerificationVerdict.skipped)
        )
        status = FixStatus.fixed if (passed and actual_files) else FixStatus.failed
        fix_res = FixResult(
            status=status,
            cause=coder.get("cause") or "",
            change=coder.get("change") or "",
            summary=summary,
            detail=coder.get("detail") or "",
            verification=str(last_verify.get("summary") or ""),
            verification_verdict=verdict,
            files=actual_files,
        )
        await deps.emit("task.node.finished", "finalize", {"status": fix_res.status.value})
        return {"result": fix_res.model_dump(by_alias=True), "patch_files": actual_files}

    return {
        "intake": intake,
        "triage": triage,
        "ask_human": ask_human,
        "answer": answer,
        "locate": locate,
        "plan": plan,
        "code": code,
        "verify": verify,
        "reflect": reflect,
        "review": review,
        "finalize": finalize,
    }
