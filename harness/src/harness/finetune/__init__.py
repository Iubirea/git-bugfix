"""Data flywheel trajectory collector and SFT/DPO dataset builder (Section 19)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from harness.workspace.sandbox import redact_secrets


def build_sft_jsonl(accepted_trajectories: list[dict[str, Any]], output_path: Path) -> int:
    """Export redacted, deduplicated SFT chat samples from accepted fix tasks."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    seen_defects: set[str] = set()
    written = 0
    with output_path.open("w", encoding="utf-8") as fh:
        for traj in accepted_trajectories:
            did = str(traj.get("defect_id") or "")
            if did and did in seen_defects:
                continue
            seen_defects.add(did)
            sample = {
                "messages": [
                    {"role": "system", "content": "你是资深缺陷修复工程师，输出根因分析与最小化补丁。"},
                    {"role": "user", "content": redact_secrets(str(traj.get("prompt") or ""))},
                    {"role": "assistant", "content": redact_secrets(str(traj.get("completion") or ""))},
                ],
                "lineage": {"task_id": traj.get("task_id"), "project_id": traj.get("project_id")},
            }
            fh.write(json.dumps(sample, ensure_ascii=False) + "\n")
            written += 1
    return written


def build_dpo_jsonl(preference_pairs: list[dict[str, Any]], output_path: Path) -> int:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    written = 0
    with output_path.open("w", encoding="utf-8") as fh:
        for pair in preference_pairs:
            row = {
                "prompt": redact_secrets(str(pair.get("prompt") or "")),
                "chosen": redact_secrets(str(pair.get("chosen") or "")),
                "rejected": redact_secrets(str(pair.get("rejected") or "")),
            }
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
            written += 1
    return written
