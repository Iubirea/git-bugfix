"""Workspace path guard, read-before-edit enforcement, and whitelisted command runner (Section 9.2)."""

from __future__ import annotations

import asyncio
import fnmatch
import os
import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from harness.workspace import git_ops

DEFAULT_SENSITIVE_PATTERNS = (
    ".env",
    ".env.*",
    "*.pem",
    "*.key",
    "*.p12",
    "*.pfx",
    "id_rsa*",
    "id_ed25519*",
    "secrets.yaml",
    "secrets.json",
)

SECRET_ENV_PATTERNS = (
    "API_KEY",
    "SECRET",
    "TOKEN",
    "PASSWORD",
    "CREDENTIAL",
    "AUTH",
)

REDACT_REGEX = re.compile(
    r"(?i)(sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{16,})"
)


class WorkspaceSecurityError(PermissionError):
    """Raised when a path escape, sensitive file access, or unapproved command is attempted."""


class WorkspaceEditError(ValueError):
    """Raised when an edit fails read-before-edit or unique-match constraints."""


def redact_secrets(text: str) -> str:
    return REDACT_REGEX.sub("[REDACTED]", text)


def truncate_output(text: str, max_chars: int = 12_000) -> str:
    cleaned = redact_secrets(text)
    if len(cleaned) <= max_chars:
        return cleaned
    head = cleaned[: max_chars // 2]
    tail = cleaned[-(max_chars // 2) :]
    return f"{head}\n\n... [truncated {len(cleaned) - max_chars} chars] ...\n\n{tail}"


@dataclass(slots=True)
class CheckCommandSpec:
    cmd: list[str]
    timeout: int = 600


@dataclass(slots=True)
class CheckExecutionResult:
    name: str
    passed: bool
    returncode: int
    stdout: str
    stderr: str
    timed_out: bool = False


class Workspace:
    """Sandboxed view over a task's Git worktree."""

    def __init__(
        self,
        root: Path | str,
        *,
        base_sha: str = "",
        checks: dict[str, CheckCommandSpec] | None = None,
        sensitive_patterns: tuple[str, ...] = DEFAULT_SENSITIVE_PATTERNS,
    ) -> None:
        self.root = Path(root).expanduser().resolve()
        self.base_sha = base_sha
        self.checks = checks or {}
        self.sensitive_patterns = sensitive_patterns
        self._read_files: set[Path] = set()

    def resolve(self, rel_path: str) -> Path:
        raw = rel_path.strip().replace("\\", "/")
        if not raw:
            raise WorkspaceSecurityError("Empty path is not allowed.")
        candidate = (self.root / raw).resolve()
        if not candidate.is_relative_to(self.root):
            raise WorkspaceSecurityError(f"Path escapes workspace root: {rel_path}")
        rel = candidate.relative_to(self.root)
        parts = rel.parts
        if parts and parts[0].lower() == ".git":
            raise WorkspaceSecurityError(f"Access to .git is forbidden: {rel_path}")
        name = candidate.name.lower()
        for pat in self.sensitive_patterns:
            if fnmatch.fnmatch(name, pat.lower()):
                raise WorkspaceSecurityError(f"Access to sensitive file is forbidden: {rel_path}")
        return candidate

    def mark_read(self, target: Path) -> None:
        self._read_files.add(target.resolve())

    def require_read(self, target: Path) -> None:
        if target.resolve() not in self._read_files:
            rel = target.resolve().relative_to(self.root).as_posix()
            raise WorkspaceEditError(f"File must be read before editing: {rel}")

    async def read_lines(self, rel_path: str, start_line: int = 1, end_line: int = 200) -> str:
        target = self.resolve(rel_path)
        if not target.is_file():
            raise FileNotFoundError(f"File not found: {rel_path}")
        self.mark_read(target)
        start = max(1, start_line)
        end = min(start + 399, max(start, end_line))
        text = await asyncio.to_thread(target.read_text, encoding="utf-8", errors="replace")
        all_lines = text.splitlines()
        selected = all_lines[start - 1 : end]
        numbered = [f"{idx}: {line}" for idx, line in enumerate(selected, start=start)]
        header = f"# {rel_path} (lines {start}-{min(end, len(all_lines))} of {len(all_lines)})"
        return header + "\n" + "\n".join(numbered)

    async def replace_unique(self, target: Path, search: str, replace: str) -> str:
        self.require_read(target)
        if not search:
            raise WorkspaceEditError("search text must be non-empty.")
        content = await asyncio.to_thread(target.read_text, encoding="utf-8")
        count = content.count(search)
        if count == 0:
            raise WorkspaceEditError(f"search block not found in {target.relative_to(self.root).as_posix()}")
        if count > 1:
            raise WorkspaceEditError(
                f"search block matched {count} times (must be unique) in {target.relative_to(self.root).as_posix()}"
            )
        updated = content.replace(search, replace, 1)
        await asyncio.to_thread(target.write_text, updated, encoding="utf-8")
        return f"Updated {target.relative_to(self.root).as_posix()} successfully."

    async def create_file(self, rel_path: str, content: str) -> str:
        target = self.resolve(rel_path)
        if target.exists():
            raise WorkspaceEditError(f"File already exists: {rel_path}")
        target.parent.mkdir(parents=True, exist_ok=True)
        await asyncio.to_thread(target.write_text, content, encoding="utf-8")
        self.mark_read(target)
        return f"Created {rel_path} ({len(content)} chars)."

    async def apply_patch(self, diff_text: str) -> str:
        def _apply() -> subprocess.CompletedProcess[str]:
            return subprocess.run(
                ["git", "apply", "--whitespace=nowarn", "-"],
                cwd=str(self.root),
                input=diff_text,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
            )

        proc = await asyncio.to_thread(_apply)
        if proc.returncode != 0:
            raise WorkspaceEditError(f"git apply failed: {proc.stderr.strip() or proc.stdout.strip()}")
        return "Patch applied successfully."

    async def changed_files(self) -> list[str]:
        return await asyncio.to_thread(git_ops.changed_files, self.root, self.base_sha or None)

    def _safe_subprocess_env(self) -> dict[str, str]:
        env: dict[str, str] = {}
        for k, v in os.environ.items():
            upper = k.upper()
            if any(pat in upper for pat in SECRET_ENV_PATTERNS):
                continue
            env[k] = v
        env["GIT_TERMINAL_PROMPT"] = "0"
        return env

    async def run_check(self, name: str) -> CheckExecutionResult:
        if name not in self.checks:
            raise WorkspaceSecurityError(
                f"Check '{name}' is not in project whitelist ({sorted(self.checks.keys())})."
            )
        spec = self.checks[name]
        if not spec.cmd:
            raise WorkspaceSecurityError(f"Check '{name}' has an empty command.")

        def _exec() -> CheckExecutionResult:
            try:
                proc = subprocess.run(
                    spec.cmd,
                    cwd=str(self.root),
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=spec.timeout,
                    env=self._safe_subprocess_env(),
                )
                return CheckExecutionResult(
                    name=name,
                    passed=proc.returncode == 0,
                    returncode=proc.returncode,
                    stdout=truncate_output(proc.stdout),
                    stderr=truncate_output(proc.stderr),
                )
            except subprocess.TimeoutExpired as exc:
                return CheckExecutionResult(
                    name=name,
                    passed=False,
                    returncode=-1,
                    stdout=truncate_output(str(exc.stdout or "")),
                    stderr=f"Command timed out after {spec.timeout}s",
                    timed_out=True,
                )

        return await asyncio.to_thread(_exec)
