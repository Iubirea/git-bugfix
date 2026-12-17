# Changelog

## 0.4.1

Based on upstream 0.3.3; adds the defect-export-folder import and a batch of robustness fixes.

- **Export-folder import**: new「导入文件夹」reads a defect export folder (`缺陷列表.xlsx` + `attachments/Bug_<id>_…/`) by local path on the Host, parses the workbook, and attaches every screenshot/archive/document to the matching defect. The workbook's `详细描述`, `附件清单`, `附件目录`, and `首图预览` columns are folded into the defect description. Attachments are copied under `.dsh-git-bugfix/attachments/` and cleaned up with the defect. Caps: 12 attachments per defect, 12 MB each, 40 MB per defect; skipped files are reported.
- **Attachment pipeline generalized**: non-image attachments get a real MIME type (`application/zip`, `.xlsx`, `.docx`, …) served by `/attachment`, shown as file chips in the card, and described separately from screenshots in the fix prompt (`read_image` for images, read/unpack for other files).
- Fix: `drainPendingApplies` and `applyPending` were still defined twice in `lib/fixer.js`; the duplicate definitions are removed.
- Fix: an invalid JSON request body now returns HTTP 400 `invalid-json` instead of bubbling up as 500.
- Fix: the browser tolerates a non-JSON `/state` response instead of surfacing a JSON parse error.
- Fix: header mapping collects exact matches for every field before any substring match, so loose aliases such as `描述` cannot steal `详细描述`.
- Per-defect attachment storage limit raised from 4 to 12.
- Tests: `test/` ships with the package, so `npm test` runs instead of pointing at missing files.

## 0.3.3

- **Codex Subagent Engine Support**: Added an **Execution engine** (`subagentProvider`: `spawn` | `codex`) setting to dispatch fixes, project context briefs, and AI conflict resolution through `@deepseek-ai/dsh-subagent-codex`, omitting `outputSchema`/`agentOptions` for `NO_START_CAPABILITIES` providers and parsing trailing fenced `json` result blocks in `interpretResult`.

## 0.3.2

- **Plugin Detail & Docs**: Expanded `docs/DETAIL.zh.md`, `docs/DETAIL.md`, `locale/*.json`, `README.md`, and `README.en.md` with full feature highlights, quick start, tiered resume budgets, and concurrency notes.
- **CI & Repo Hygiene**: Added `.github/workflows/ci.yml` (`npm run check` + `npm test` on Ubuntu & Windows) and ignored `*.tgz`, `.dsh-bugfix/`, and `.dsh-git-bugfix/` in `.gitignore`.

## 0.3.1

- **Concurrency & Resume Pacing**: Enforce `settings.parallel` globally across batch and manual runs (`continueFix` / `startSingle` / `retry` queue in `preparing` and take priority over queued batch items), and apply a tiered step budget (`≤ 22/28` after 1st guidance, `≤ 30/35` after 2nd+) for `ask_first` continuation rounds.
- **Auto-Review Resilience & UI Polish**: Instruct subagents not to retry blocked writes or request review bypasses in tool arguments, preserve trailing `outputText` details on abnormal exit, fix the batch-start button tooltip, and replace the duplicate `Needs input` hint with a `Ctrl+V` screenshot paste hint.

## 0.3.0

- **Full Lifecycle & Cleanup Feedback**: Merging or resetting `bugfix/*` now deletes all per-defect branches and resets unmerged cards back to `idle`, cleans up orphan worktrees/branches under verified `.dsh-git-bugfix` paths, and surfaces locked-directory failures in a warning banner with **Open folder**, **Retry cleanup**, and **Dismiss**.

## 0.2.0

- Add diagnosis modes, a diagnose-first workflow, per-round project briefs and incremental fix context.
- Add per-defect lifecycle controls, card-wide collapse, and screenshot paste when continuing a fix.

- Restrict worktree and attachment cleanup to verified plugin-owned paths, including symlink checks.
- Preserve unrelated defects when deletion requests run concurrently.
- Isolate screenshot directories by defect key and preserve other files in legacy shared directories.

## 0.1.0

Initial public release of `dsh-git-bugfix`:

- Preserve existing branches and worktrees, with unique names for each fix attempt.
- Safely withdraw empty cherry-picks, including after a restart.
- Report Git status and persistence failures, and allow subsequent persistence retries.
- Limit XLSX decompression to 16 MiB per entry and 64 MiB cumulatively.

- **Import & Editing**: Excel (`.xlsx`), CSV (`.csv`, UTF-8 & GB18030), and plain text import (`Replace` / `Append` modes), inline defect description editing (`editDefect`), and `Ctrl+V` screenshot paste with automatic temporary attachment cleanup (zero local accumulation) and graceful non-vision fallback.
- **Isolated Local Worktrees**: Every defect runs in an isolated temporary worktree under `.dsh-git-bugfix/worktrees/` branched from the selected base branch, with `.git/info/exclude` protection and runtime blocking of `git push` / `fetch` / `pull`.
- **Single Local `bugfix/*` Branch & AI Conflict Resolution**: Automatic templated commits, `cherry-pick` integration, conflict file preview (`<<<<<<< / ======= / >>>>>>>`), AI conflict resolution with optional user guidance, automatic queue drain, `git merge --no-ff` back to the base branch, and per-defect branch cleanup.
- **Queue & Progress Controls**: Withdraw & re-fix (`withdraw`), discard, clear list, live progress (`activity`) with mid-run steering (`continueFix`), pause for clarification (`needs_input`), and compact handled cards.
