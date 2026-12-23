"""LangGraph outer stateful fix graph with Checkpointer, HITL interrupt(), and Best-of-N Send fan-out (Section 8 & 27.1)."""

from __future__ import annotations

from typing import Any

from langgraph.graph import END, START, StateGraph
from langgraph.types import RetryPolicy, Send

from harness.agents.nodes import GraphDependencies, build_nodes
from harness.agents.state import FixState


def route_after_triage(state: FixState) -> str:
    t = state.get("triage") or {}
    if t.get("missing_info"):
        return "ask_human"
    if not t.get("fixable", True):
        return "answer"
    return "locate"


def route_after_plan(state: FixState) -> str:
    if state.get("pending_question"):
        return "ask_human"
    return "code"


def route_after_ask_human(state: FixState) -> str:
    if state.get("plan") is not None and state.get("plan_confirmed", False):
        return "code"
    if state.get("triage") is not None and not (state.get("triage") or {}).get("missing_info"):
        return "plan"
    return "triage"


def route_after_code(state: FixState) -> str:
    if state.get("pending_question"):
        return "ask_human"
    return "verify"


def route_after_verify(state: FixState) -> str:
    reports = state.get("verify_reports") or []
    report = reports[-1] if reports else {"passed": True}
    if report.get("passed", True):
        return "review"
    limits = state.get("limits") or {}
    max_iters = int(limits.get("max_code_iterations", 4))
    if int(state.get("iteration", 0)) < max_iters and not state.get("budget_exhausted", False):
        return "reflect"
    return "finalize"


def route_after_review(state: FixState) -> str:
    rev = state.get("review") or {"approve": True}
    limits = state.get("limits") or {}
    max_rounds = int(limits.get("max_review_rounds", 2))
    if rev.get("approve", True) or int(state.get("review_rounds", 0)) >= max_rounds:
        return "finalize"
    return "code"


def fan_out_best_of_n(state: FixState, temperatures: list[float] | None = None) -> list[Send]:
    """LangGraph Send API fan-out helper for Parallel Best-of-N candidate generation (Section 8.5)."""
    temps = temperatures or [0.1, 0.4, 0.7]
    return [Send("code_candidate", {**state, "candidate_id": idx, "temperature": t}) for idx, t in enumerate(temps)]


def build_fix_graph(deps: GraphDependencies, checkpointer: Any = None):
    llm_retry = RetryPolicy(max_attempts=2, initial_interval=0.5, backoff_factor=2.0, jitter=True)
    node_map = build_nodes(deps)

    g = StateGraph(FixState)
    g.add_node("intake", node_map["intake"])
    g.add_node("triage", node_map["triage"], retry_policy=llm_retry)
    g.add_node("ask_human", node_map["ask_human"])
    g.add_node("answer", node_map["answer"], retry_policy=llm_retry)
    g.add_node("locate", node_map["locate"], retry_policy=llm_retry)
    g.add_node("plan", node_map["plan"], retry_policy=llm_retry)
    g.add_node("code", node_map["code"])
    g.add_node("verify", node_map["verify"])
    g.add_node("reflect", node_map["reflect"], retry_policy=llm_retry)
    g.add_node("review", node_map["review"], retry_policy=llm_retry)
    g.add_node("finalize", node_map["finalize"])

    g.add_edge(START, "intake")
    g.add_edge("intake", "triage")
    g.add_conditional_edges("triage", route_after_triage, ["ask_human", "answer", "locate"])
    g.add_conditional_edges("ask_human", route_after_ask_human, ["triage", "plan", "code"])
    g.add_edge("locate", "plan")
    g.add_conditional_edges("plan", route_after_plan, ["ask_human", "code"])
    g.add_conditional_edges("code", route_after_code, ["ask_human", "verify"])
    g.add_conditional_edges("verify", route_after_verify, ["review", "reflect", "finalize"])
    g.add_edge("reflect", "code")
    g.add_conditional_edges("review", route_after_review, ["finalize", "code"])
    g.add_edge("answer", "finalize")
    g.add_edge("finalize", END)

    return g.compile(checkpointer=checkpointer)
