"""Safe Git repository & worktree operations (Section 15)."""

from __future__ import annotations

import asyncio
import fnmatch
import os
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import uuid4

from harness.domain.models import DiffHunkLine, FileDiffEntry

EXCLUDED_BUILD_DIRS = frozenset(
    {"bin", "obj", "dist", "node_modules", ".git", ".bugfix-harness", ".codex-git-bugfix", "__pycache__", ".venv"}
)
EXCLUDED_BUILD_EXTS = frozenset({".exe", ".dll", ".pdb", ".pyc", ".pyo", ".so", ".dylib"})


class GitError(RuntimeError):
    def __init__(self, message: str, returncode: int = 1, stdout: str = "", stderr: str = "") -> None:
        super().__init__(message)
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr


@dataclass(slots=True)
class GitResult:
    returncode: int
    stdout: str
    stderr: str


def is_excluded_build_file(rel_path: str) -> bool:
    norm = rel_path.replace("\\", "/").strip("/")
    parts = [p.lower() for p in norm.split("/") if p]
    if any(p in EXCLUDED_BUILD_DIRS for p in parts[:-1]):
        return True
    if parts and parts[-1] in EXCLUDED_BUILD_DIRS:
        return True
    suffix = Path(norm).suffix.lower()
    return suffix in EXCLUDED_BUILD_EXTS


def render_commit_message(
    template: str,
    *,
    defect_id: str,
    title: str,
    summary: str = "",
) -> str:
    tpl = template.strip() or "fix({id}): {title}"
    msg = (
        tpl.replace("{id}", defect_id or "bugfix")
        .replace("{title}", title.strip())
        .replace("{summary}", summary.strip() or title.strip())
    )
    return msg.strip()


def sanitize_branch_segment(raw: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "-", raw.strip()).strip("-.")
    return (cleaned[:40] or "defect").lower()


def _git_env() -> dict[str, str]:
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    env["GIT_OPTIONAL_LOCKS"] = "0"
    return env


def run_git_sync(args: list[str], cwd: Path | str, *, check: bool = True, retries: int = 3) -> GitResult:
    """Execute git with list args (never shell=True) and limited Windows lock retry."""
    last_res: GitResult | None = None
    for attempt in range(retries):
        proc = subprocess.run(
            ["git", *args],
            cwd=str(cwd),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=_git_env(),
        )
        res = GitResult(proc.returncode, proc.stdout, proc.stderr)
        last_res = res
        if proc.returncode == 0:
            return res
        lower_err = (proc.stderr or "").lower()
        if ("index.lock" in lower_err or "permission denied" in lower_err) and attempt < retries - 1:
            import time

            time.sleep(0.2 * (attempt + 1))
            continue
        break
    assert last_res is not None
    if check and last_res.returncode != 0:
        raise GitError(
            f"git {' '.join(args)} failed: {last_res.stderr.strip() or last_res.stdout.strip()}",
            returncode=last_res.returncode,
            stdout=last_res.stdout,
            stderr=last_res.stderr,
        )
    return last_res


async def run_git(args: list[str], cwd: Path | str, *, check: bool = True, retries: int = 3) -> GitResult:
    return await asyncio.to_thread(run_git_sync, args, cwd, check=check, retries=retries)


def resolve_repo_root(path: Path | str) -> Path:
    target = Path(path).expanduser().resolve()
    if not target.exists():
        raise GitError(f"Path does not exist: {target}")
    cwd = target if target.is_dir() else target.parent
    res = run_git_sync(["rev-parse", "--show-toplevel"], cwd)
    root = Path(res.stdout.strip()).resolve()
    # Require at least one commit
    head = run_git_sync(["rev-parse", "--verify", "HEAD"], root, check=False)
    if head.returncode != 0:
        raise GitError(f"Git repository has no commits yet: {root}")
    return root


def ensure_local_exclude(repo_root: Path, patterns: tuple[str, ...] = (".bugfix-harness/",)) -> None:
    res = run_git_sync(["rev-parse", "--git-common-dir"], repo_root)
    git_dir = Path(res.stdout.strip())
    if not git_dir.is_absolute():
        git_dir = (repo_root / git_dir).resolve()
    exclude = git_dir / "info" / "exclude"
    exclude.parent.mkdir(parents=True, exist_ok=True)
    existing = exclude.read_text(encoding="utf-8") if exclude.is_file() else ""
    lines = existing.splitlines()
    changed = False
    for pat in patterns:
        if pat not in lines:
            lines.append(pat)
            changed = True
    if changed:
        exclude.write_text("\n".join(lines) + "\n", encoding="utf-8")


def current_branch(repo_root: Path) -> str:
    res = run_git_sync(["rev-parse", "--abbrev-ref", "HEAD"], repo_root)
    return res.stdout.strip() or "HEAD"


def list_branches(repo_root: Path) -> list[str]:
    res = run_git_sync(["for-each-ref", "--format=%(refname:short)", "refs/heads"], repo_root)
    return [line.strip() for line in res.stdout.splitlines() if line.strip()]


def head_sha(repo_root: Path, ref: str = "HEAD") -> str:
    res = run_git_sync(["rev-parse", ref], repo_root)
    return res.stdout.strip()


def pending_operation(repo_root: Path) -> str | None:
    res = run_git_sync(["rev-parse", "--git-dir"], repo_root)
    git_dir = Path(res.stdout.strip())
    if not git_dir.is_absolute():
        git_dir = (repo_root / git_dir).resolve()
    if (git_dir / "CHERRY_PICK_HEAD").exists():
        return "cherry-pick"
    if (git_dir / "MERGE_HEAD").exists():
        return "merge"
    if (git_dir / "REBASE_HEAD").exists() or (git_dir / "rebase-merge").exists():
        return "rebase"
    return None


def create_worktree(
    repo_root: Path,
    worktrees_root: Path,
    *,
    project_id: str,
    task_id: str,
    defect_external_id: str,
    base_branch: str | None = None,
) -> tuple[Path, str, str]:
    """Create isolated worktree & bugfix/<defect>-<short> branch. Returns (worktree_path, branch, base_sha)."""
    base = base_branch or current_branch(repo_root)
    sha = head_sha(repo_root, base)
    short = task_id.split("-")[0][:8] if task_id else uuid4().hex[:8]
    branch = f"bugfix/{sanitize_branch_segment(defect_external_id or task_id)}-{short}"
    wt_path = (worktrees_root / project_id / task_id).resolve()
    wt_path.parent.mkdir(parents=True, exist_ok=True)
    if wt_path.exists():
        run_git_sync(["worktree", "remove", "--force", str(wt_path)], repo_root, check=False)
    run_git_sync(["worktree", "add", "-B", branch, str(wt_path), sha], repo_root)
    return wt_path, branch, sha


def remove_worktree(repo_root: Path, worktree_path: Path | str, branch: str | None = None) -> None:
    if worktree_path:
        wt = Path(worktree_path)
        if wt.exists():
            run_git_sync(["worktree", "remove", "--force", str(wt)], repo_root, check=False)
    run_git_sync(["worktree", "prune"], repo_root, check=False)
    if branch and branch.startswith("bugfix/"):
        run_git_sync(["branch", "-D", branch], repo_root, check=False)


def prune_worktrees(repo_root: Path) -> None:
    run_git_sync(["worktree", "prune"], repo_root, check=False)


def list_tracked_files(repo_or_wt: Path, pattern: str | None = None, limit: int = 200) -> list[str]:
    res = run_git_sync(["ls-files"], repo_or_wt)
    files = [line.strip() for line in res.stdout.splitlines() if line.strip() and not is_excluded_build_file(line.strip())]
    if pattern:
        pat = pattern.lower()
        files = [f for f in files if fnmatch.fnmatch(f.lower(), pat) or pat in f.lower()]
    return files[:limit]


def list_mentions(repo_or_wt: Path, query: str = "", limit: int = 40) -> list[dict[str, str]]:
    """Return tracked files and parent directories matching query for @ mention autocomplete."""
    res = run_git_sync(["ls-files"], repo_or_wt)
    files = [line.strip() for line in res.stdout.splitlines() if line.strip() and not is_excluded_build_file(line.strip())]
    dirs: set[str] = set()
    for f in files:
        parts = f.split("/")
        for i in range(1, len(parts)):
            dirs.add("/".join(parts[:i]) + "/")
    q = query.strip().lower()
    items: list[dict[str, str]] = []
    for d in sorted(dirs):
        if not q or q in d.lower():
            items.append({"path": d, "kind": "dir"})
    for f in files:
        if not q or q in f.lower():
            items.append({"path": f, "kind": "file"})
    # Prefer prefix matches
    if q:
        items.sort(key=lambda x: (0 if x["path"].lower().startswith(q) else 1, 0 if x["kind"] == "dir" else 1, x["path"]))
    return items[:limit]


def changed_files(worktree_path: Path, base_sha: str | None = None) -> list[str]:
    status = run_git_sync(["status", "--porcelain"], worktree_path)
    out: list[str] = []
    seen: set[str] = set()
    for line in status.stdout.splitlines():
        if not line.strip():
            continue
        raw = line[3:].strip()
        if " -> " in raw:
            raw = raw.split(" -> ", 1)[1].strip()
        raw = raw.strip('"')
        if raw and not is_excluded_build_file(raw) and raw not in seen:
            seen.add(raw)
            out.append(raw)
    if base_sha:
        diff = run_git_sync(["diff", "--name-only", base_sha, "HEAD"], worktree_path, check=False)
        for line in diff.stdout.splitlines():
            p = line.strip()
            if p and not is_excluded_build_file(p) and p not in seen:
                seen.add(p)
                out.append(p)
    return out


def commit_worktree_changes(worktree_path: Path, message: str) -> str | None:
    """Stage non-excluded changes and commit idempotently. Returns commit SHA or None if nothing to commit."""
    files = changed_files(worktree_path)
    if not files:
        return None
    for f in files:
        run_git_sync(["add", "--", f], worktree_path)
    staged = run_git_sync(["diff", "--cached", "--name-only"], worktree_path)
    if not staged.stdout.strip():
        return None
    run_git_sync(["commit", "-m", message], worktree_path)
    return head_sha(worktree_path)


def cherry_pick_commit(repo_root: Path, commit_sha: str) -> tuple[bool, str | None, str]:
    """Cherry-pick commit onto repo_root HEAD. Returns (ok, applied_sha, message)."""
    if op := pending_operation(repo_root):
        raise GitError(f"Repository has pending git operation: {op}")
    res = run_git_sync(["cherry-pick", commit_sha], repo_root, check=False)
    if res.returncode == 0:
        return True, head_sha(repo_root), ""
    return False, None, res.stderr.strip() or res.stdout.strip()


def conflict_continue(repo_root: Path) -> tuple[bool, str | None, str]:
    op = pending_operation(repo_root)
    if op == "cherry-pick":
        res = run_git_sync(["cherry-pick", "--continue", "--no-edit"], repo_root, check=False)
    elif op == "merge":
        res = run_git_sync(["merge", "--continue", "--no-edit"], repo_root, check=False)
    else:
        return False, None, "No pending cherry-pick or merge operation."
    if res.returncode == 0:
        return True, head_sha(repo_root), ""
    return False, None, res.stderr.strip() or res.stdout.strip()


def conflict_abort(repo_root: Path) -> None:
    op = pending_operation(repo_root)
    if op == "cherry-pick":
        run_git_sync(["cherry-pick", "--abort"], repo_root, check=False)
    elif op == "merge":
        run_git_sync(["merge", "--abort"], repo_root, check=False)


def revert_commit(repo_root: Path, commit_sha: str) -> str:
    if op := pending_operation(repo_root):
        raise GitError(f"Repository has pending git operation: {op}")
    run_git_sync(["revert", "--no-edit", commit_sha], repo_root)
    return head_sha(repo_root)


def parse_unified_diff_lines(unified: str) -> list[DiffHunkLine]:
    lines: list[DiffHunkLine] = []
    old_no = 0
    new_no = 0
    hunk_re = re.compile(r"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@")
    for raw in unified.splitlines():
        if raw.startswith(("diff --git", "index ", "--- ", "+++ ")):
            continue
        m = hunk_re.match(raw)
        if m:
            old_no = int(m.group(1))
            new_no = int(m.group(2))
            lines.append(DiffHunkLine(kind="gap", text=raw))
            continue
        if raw.startswith("+"):
            lines.append(DiffHunkLine(kind="add", old_line=None, new_line=new_no, text=raw[1:]))
            new_no += 1
        elif raw.startswith("-"):
            lines.append(DiffHunkLine(kind="del", old_line=old_no, new_line=None, text=raw[1:]))
            old_no += 1
        elif raw.startswith(" "):
            lines.append(DiffHunkLine(kind="context", old_line=old_no, new_line=new_no, text=raw[1:]))
            old_no += 1
            new_no += 1
    return lines


def get_task_diffs(worktree_path: Path, base_sha: str) -> list[FileDiffEntry]:
    if not worktree_path.is_dir():
        return []
    files = changed_files(worktree_path, base_sha=base_sha)
    entries: list[FileDiffEntry] = []
    for path in files:
        diff_res = run_git_sync(["diff", base_sha, "--", path], worktree_path, check=False)
        unified = diff_res.stdout
        old_res = run_git_sync(["show", f"{base_sha}:{path}"], worktree_path, check=False)
        old_content = old_res.stdout if old_res.returncode == 0 else ""
        file_path = worktree_path / path
        new_content = file_path.read_text(encoding="utf-8", errors="replace") if file_path.is_file() else ""
        lines = parse_unified_diff_lines(unified)
        adds = sum(1 for ln in lines if ln.kind == "add")
        dels = sum(1 for ln in lines if ln.kind == "del")
        status = "A" if old_res.returncode != 0 and file_path.is_file() else ("D" if not file_path.is_file() else "M")
        entries.append(
            FileDiffEntry(
                path=path,
                status=status,
                additions=adds,
                deletions=dels,
                old_content=old_content,
                new_content=new_content,
                unified_diff=unified,
                lines=lines,
            )
        )
    return entries


def git_log_for_file(repo_or_wt: Path, rel_path: str, max_count: int = 10) -> str:
    res = run_git_sync(
        ["log", f"-n{max_count}", "--pretty=format:%h %ad %an %s", "--date=short", "--", rel_path],
        repo_or_wt,
        check=False,
    )
    return res.stdout.strip()


def git_blame_lines(repo_or_wt: Path, rel_path: str, start_line: int, end_line: int) -> str:
    res = run_git_sync(
        ["blame", f"-L{max(1, start_line)},{max(start_line, end_line)}", "--", rel_path],
        repo_or_wt,
        check=False,
    )
    return res.stdout.strip()
