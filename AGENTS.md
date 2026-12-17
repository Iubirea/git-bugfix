# Repository Guidelines

## Project Structure & Module Organization

- `desktop/` contains the Windows launcher, installer, tutorial, sample CSV, and distributable Codex plugin. The plugin's implementation lives in `desktop/plugins/git-bugfix/skills/bugfix/scripts/`: `client.js` and `theme.css` provide the UI, `server.js` and `codex.js` handle the local service and Codex integration, and `lib/` contains shared logic. Plugin metadata and assets sit under `desktop/plugins/git-bugfix/`.
- `original/package/` is the upstream DeepSeek Harness package snapshot, with its own `lib/`, `locale/`, `docs/`, and `test/` directories.
- `build/test/` contains desktop and shared regression tests. Other `build/` directories, logs, screenshots, and `dist/` packages are generated or verification artifacts; edit the relevant source rather than packaged copies.

## Harness Commands

Run `node build/smoke.mjs` for isolated local checks before full regression.
Read `docs/ARCHITECTURE.md` before changing entrypoints or module boundaries.
Use `docs/OBSERVABILITY.md` to locate logs and redact diagnostic excerpts.

## Build, Test, and Development Commands

Use Node.js 20 or newer and Git. Run commands from the workspace root unless noted.

- `node --test build/test` runs the desktop regression suite.
- `cd original/package; npm test` runs the upstream package tests; `npm run check` checks its entry points for JavaScript syntax errors.
- `node desktop/launch.mjs` starts the desktop launcher; Windows users can also use the numbered `.cmd` shortcuts in `desktop/`.
- `python build/package.py` creates versioned ZIP packages in `dist/` and extracts a verification copy under `build/`. It can overwrite existing output files.

## Local Plugin Updates

After every code change, run `node desktop/install.mjs` from the workspace root to update this computer's installed Git Bugfix plugin. Verify that the installed plugin reflects the changed files, and report any installation failure. Tell the user to restart ChatGPT / Codex when needed to load the update.

## Coding Style & Naming Conventions

Follow the style of the file being changed. JavaScript uses ES modules, single-quoted strings, and generally omits semicolons; indentation varies between the desktop and upstream code. Use descriptive camelCase for variables and functions, and keep modules focused. Preserve UTF-8 text and existing Chinese user-facing labels. No repository-wide formatter or linter configuration is present.

## Testing Guidelines

Tests use Node's built-in `node:test` and `node:assert/strict`. Name new test files `*.test.mjs` and place them alongside the appropriate suite. Add focused regression coverage for behavioral changes, especially Git worktree, import, and desktop integration behavior. Run an individual file with `node --test build/test/desktop.test.mjs`; run the relevant full suite before submitting. No coverage threshold is specified.

## Commit & Pull Request Guidelines

This workspace has no project Git history available, so no established commit convention can be verified. Use a short, imperative subject describing the change. Pull requests should explain the problem and solution, list verification commands and results, link related issues, and include screenshots for visible UI changes.

