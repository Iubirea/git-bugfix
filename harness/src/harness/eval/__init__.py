"""Evaluation harness: JSONL datasets, metrics (Resolve Rate, file F1), and runner (Section 18)."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


@dataclass(slots=True)
class EvalCase:
    id: str
    repo: str
    base_sha: str
    defect: dict[str, Any]
    checks: list[str] = field(default_factory=list)
    expected: dict[str, Any] = field(default_factory=dict)


def load_eval_dataset(path: Path) -> list[EvalCase]:
    cases: list[EvalCase] = []
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line:
            continue
        raw = json.loads(line)
        cases.append(
            EvalCase(
                id=str(raw["id"]),
                repo=str(raw.get("repo") or ""),
                base_sha=str(raw.get("base_sha") or "HEAD"),
                defect=dict(raw.get("defect") or {}),
                checks=list(raw.get("checks") or []),
                expected=dict(raw.get("expected") or {}),
            )
        )
    return cases


def compute_file_f1(predicted: list[str], expected: list[str]) -> float:
    pred_set = {p.replace("\\", "/") for p in predicted}
    exp_set = {e.replace("\\", "/") for e in expected}
    if not pred_set and not exp_set:
        return 1.0
    if not pred_set or not exp_set:
        return 0.0
    inter = len(pred_set & exp_set)
    prec = inter / len(pred_set)
    rec = inter / len(exp_set)
    return (2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0


def aggregate_metrics(case_results: list[dict[str, Any]]) -> dict[str, float]:
    total = len(case_results) or 1
    resolved = sum(1 for r in case_results if r.get("resolved"))
    avg_f1 = sum(float(r.get("file_f1", 0.0)) for r in case_results) / total
    avg_tokens = sum(float(r.get("tokens", 0)) for r in case_results) / total
    return {
        "totalCases": float(len(case_results)),
        "resolveRate": round(resolved / total, 4),
        "avgFileF1": round(avg_f1, 4),
        "avgTokens": round(avg_tokens, 1),
    }
