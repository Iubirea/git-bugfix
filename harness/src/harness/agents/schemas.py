"""Structured Pydantic schemas exchanged between LangGraph nodes and OpenAI Agents SDK (Section 8)."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class TriageResult(BaseModel):
    category: Literal["code_bug", "config", "data", "requirement", "question"] = "code_bug"
    fixable: bool = True
    missing_info: list[str] = Field(default_factory=list)
    severity: Literal["low", "medium", "high", "critical"] = "medium"
    question: str = ""
    rationale: str = ""


class CodeCandidate(BaseModel):
    path: str
    symbol: str = ""
    start_line: int = 1
    end_line: int = 1
    reason: str = ""


class LocateResult(BaseModel):
    candidates: list[CodeCandidate] = Field(default_factory=list)
    summary: str = ""


class FixPlan(BaseModel):
    steps: list[str] = Field(default_factory=list)
    files: list[str] = Field(default_factory=list)
    risk: Literal["low", "medium", "high"] = "low"
    test_strategy: str = ""
    needs_confirmation: bool = False
    question: str = ""


class CodingOutcome(BaseModel):
    status: Literal["fixed", "needs_confirmation", "failed"] = "fixed"
    cause: str = ""
    change: str = ""
    summary: str = ""
    detail: str = ""
    files: list[str] = Field(default_factory=list)


class VerifyReport(BaseModel):
    passed: bool = True
    summary: str = ""
    checks: list[dict] = Field(default_factory=list)


class ReflectionResult(BaseModel):
    root_cause: str = ""
    instruction: str = ""


class ReviewResult(BaseModel):
    approve: bool = True
    issues: list[str] = Field(default_factory=list)
    feedback: str = ""


class AnswerResult(BaseModel):
    summary: str = ""
    detail: str = ""
