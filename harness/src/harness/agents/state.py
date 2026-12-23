"""Pure JSON/Pydantic-serializable LangGraph FixState (zero vendor/LangChain message objects) (Section 8.2)."""

from __future__ import annotations

import operator
from typing import Annotated, Any, Literal, TypedDict


class ModelOverride(TypedDict, total=False):
    provider_id: str
    model_id: str
    reasoning_effort: str


class GraphLimits(TypedDict, total=False):
    max_code_iterations: int
    max_review_rounds: int
    max_coder_turns: int


class FixState(TypedDict, total=False):
    # Input
    task_id: str
    project_id: str
    defect: dict[str, Any]
    attachments: list[dict[str, Any]]
    mentioned_files: Annotated[list[str], operator.add]
    model_override: ModelOverride | None
    skills: list[dict[str, Any]]
    guidance: Annotated[list[str], operator.add]
    diagnose_mode: Literal["auto", "diagnose_first"]
    # Process
    triage: dict[str, Any] | None
    candidates: list[dict[str, Any]]
    plan: dict[str, Any] | None
    plan_confirmed: bool
    coder_trace_ref: str | None
    coder_summary: dict[str, Any] | None
    reflections: Annotated[list[str], operator.add]
    pending_question: str | None
    patch_files: list[str]
    verify_reports: Annotated[list[dict[str, Any]], operator.add]
    review: dict[str, Any] | None
    # Control
    iteration: int
    review_rounds: int
    limits: GraphLimits
    budget_exhausted: bool
    # Output
    result: dict[str, Any] | None
    error: str | None
