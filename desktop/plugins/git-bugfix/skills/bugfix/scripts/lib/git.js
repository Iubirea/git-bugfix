/**
 * Git plumbing for the defect fixer.
 *
 * Every command is local-only: this module never fetches, pulls, pushes, or
 * contacts a remote, and it never rewrites the repository's configuration.
 * Fixes live on local `bugfix/*` branches in dedicated worktrees; applying one
 * to the user's branch is a local `git cherry-pick` that stops on conflicts so
 * the human can resolve them.
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, readFile, readlink } from 'node:fs/promises'
import path from 'node:path'
import { resolvePluginPath } from './paths.js'

/** Environment every git command starts from: no prompts, no ambient locks. */
const BASE_ENV = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  LC_ALL: 'C.UTF-8',
  LANG: 'C.UTF-8',
}

/** Git subcommands that touch remotes and are globally forbidden. */
const FORBIDDEN_GIT_SUBCOMMANDS = new Set(['push', 'fetch', 'pull'])

/**
 * Extract the git subcommand from an argument list (skipping leading `-c k=v` or `-C dir` flags).
 * @param {string[]} args - git arguments.
 * @returns {string} the subcommand, or empty string.
 */
function gitSubcommand(args) {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '-c' || arg === '-C' || arg === '--git-dir' || arg === '--work-tree') {
      index += 1
      continue
    }
    if (arg.startsWith('-')) continue
    return arg
  }
  return ''
}

/**
 * Format a failed git command's output into a concise operator-facing error,
 * collapsing carriage-return progress overwrites and surfacing timeouts.
 * @param {{ stdout?: string, stderr?: string, timedOut?: boolean }} result - git result.
 * @param {string} fallback - default message when output has no actionable error.
 * @returns {string} readable error message.
 */
export function formatGitError(result, fallback) {
  if (result?.timedOut) return `${fallback}（命令执行超时）`
  const raw = String(result?.stderr ?? '').trim() || String(result?.stdout ?? '').trim()
  if (raw === '') return fallback
  const lines = raw
    .split('\n')
    .map(line => line.split('\r').filter(Boolean).at(-1)?.trim() ?? '')
    .filter(Boolean)
  const meaningful = lines.filter(line => !/^(?:Preparing worktree\b|Updating files:|Checking out files:|HEAD is now at\b)/i.test(line))
  return (meaningful.length > 0 ? meaningful : [fallback]).join('\n')
}

/**
 * Run one git command without a shell.
 * @param {object} options - invocation facts.
 * @param {string} options.cwd - directory to run in.
 * @param {string[]} options.args - git arguments.
 * @param {AbortSignal} [options.signal] - caller cancellation.
 * @param {number} [options.timeoutMs] - hard deadline.
 * @param {number} [options.maxBuffer] - stdout/stderr retention cap.
 * @param {Record<string, string>} [options.env] - extra environment variables.
 * @param {string} [options.input] - optional stdin payload.
 * @returns {Promise<{ code: number, stdout: string, stderr: string, timedOut: boolean }>}
 *   the command result; non-zero exits resolve instead of throwing.
 */
export function git({ cwd, args, signal, timeoutMs = 120000, maxBuffer = 32 * 1024 * 1024, env, input }) {
  const subcommand = gitSubcommand(args)
  if (FORBIDDEN_GIT_SUBCOMMANDS.has(subcommand)) {
    return Promise.reject(new Error(`全局禁止执行 git ${subcommand}，仅允许本地提交`))
  }
  return new Promise((resolve, reject) => {
    const child = execFile('git', args, {
      cwd,
      env: { ...process.env, ...BASE_ENV, ...(env ?? {}) },
      timeout: timeoutMs,
      maxBuffer,
      windowsHide: true,
      signal,
    }, (error, stdout, stderr) => {
      if (error !== null && error !== undefined && typeof error.code !== 'number') {
        // Spawn failures (git missing, cwd gone) are infrastructure faults.
        if (error.killed === true && error.signal !== undefined && error.signal !== null) {
          resolve({ code: 124, stdout: stdout ?? '', stderr: stderr ?? '', timedOut: true })
          return
        }
        reject(error)
        return
      }
      resolve({
        code: typeof error?.code === 'number' ? error.code : 0,
        stdout: stdout ?? '',
        stderr: stderr ?? '',
        timedOut: error?.killed === true,
      })
    })
    if (input !== undefined && child.stdin) {
      child.stdin.end(input)
    }
  })
}

/**
 * Locate the Git repository that owns a directory.
 * @param {string} cwd - a directory, usually the Session working directory.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<null | { root: string, gitDir: string, branch: string, detached: boolean, head: string, headShort: string }>}
 *   repository facts, or null when the directory is not inside a work tree.
 */
export async function resolveRepo(cwd, signal) {
  const resolved = path.resolve(cwd)
  const top = await git({ cwd: resolved, args: ['rev-parse', '--show-toplevel'], signal, timeoutMs: 20000 })
  if (top.code !== 0) return null
  const root = path.resolve(top.stdout.trim())
  const [head, branch] = await Promise.all([
    git({ cwd: root, args: ['rev-parse', 'HEAD'], signal, timeoutMs: 20000 }),
    git({ cwd: root, args: ['symbolic-ref', '--short', '-q', 'HEAD'], signal, timeoutMs: 20000 }),
  ])
  if (head.code !== 0) {
    return { root, gitDir: root, branch: '', detached: true, head: '', headShort: '' }
  }
  const sha = head.stdout.trim()
  const branchName = branch.code === 0 ? branch.stdout.trim() : ''
  const common = await git({ cwd: root, args: ['rev-parse', '--path-format=absolute', '--git-common-dir'], signal, timeoutMs: 20000 })
  return {
    root,
    gitDir: common.code === 0 ? path.resolve(common.stdout.trim()) : root,
    branch: branchName,
    detached: branchName === '',
    head: sha,
    headShort: sha.slice(0, 8),
  }
}

/**
 * Make sure the repository's local exclude file hides the plugin's working
 * directory, so the user's `git status` stays clean without touching a tracked
 * `.gitignore` (which would affect the remote).
 * @param {{ root: string, gitDir: string }} repo - repository facts.
 * @returns {Promise<void>} after the exclude entry exists.
 */
export async function ensureLocalExclude(repo) {
  const excludePath = path.join(repo.gitDir, 'info', 'exclude')
  const marker = '/.codex-git-bugfix/'
  let current = ''
  try {
    current = await readFile(excludePath, 'utf8')
  } catch {
    current = ''
  }
  if (current.split(/\r?\n/).some(line => line.trim() === marker)) return
  const { mkdir, writeFile } = await import('node:fs/promises')
  await mkdir(path.dirname(excludePath), { recursive: true })
  const separator = current === '' || current.endsWith('\n') ? '' : '\n'
  await writeFile(excludePath, `${current}${separator}# git-bugfix isolated worktrees\n${marker}\n`, 'utf8')
}

/**
 * Read the worktree list of a repository.
 * @param {string} root - repository root.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<Array<{ path: string, branch: string, head: string, prunable: boolean }>>} worktrees.
 */
export async function listWorktrees(root, signal) {
  const result = await git({ cwd: root, args: ['worktree', 'list', '--porcelain'], signal, timeoutMs: 30000 })
  if (result.code !== 0) throw new Error(result.stderr.trim() || '无法读取 Git 工作区列表')
  const entries = []
  let current = undefined
  for (const line of result.stdout.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) current = { path: path.resolve(line.slice('worktree '.length)), branch: '', head: '', prunable: false }
    else if (current === undefined) continue
    else if (line.startsWith('HEAD ')) current.head = line.slice(5).trim()
    else if (line.startsWith('branch ')) current.branch = line.slice(7).replace(/^refs\/heads\//, '').trim()
    else if (line.startsWith('prunable')) current.prunable = true
    else if (line === '') {
      entries.push(current)
      current = undefined
    }
  }
  if (current !== undefined) entries.push(current)
  return entries
}

/**
 * Create a worktree on a new local branch, preserving existing branches.
 * @param {object} options - creation facts.
 * @param {string} options.root - repository root.
 * @param {string} options.worktreePath - absolute path for the checkout.
 * @param {string} options.branch - new local branch to create.
 * @param {string} options.baseSha - commit the branch starts from.
 * @param {AbortSignal} [options.signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} the outcome.
 */
export async function createWorktree({ root, worktreePath, branch, baseSha, signal }) {
  await resolvePluginPath(root, worktreePath)
  const existing = await listWorktrees(root, signal)
  const sameBranch = existing.find(entry => entry.branch === branch && entry.path !== path.resolve(root))
  if (sameBranch !== undefined) return { ok: false, message: `分支 ${branch} 已在工作区中使用` }
  const branchCheck = await git({ cwd: root, args: ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], signal, timeoutMs: 20000 })
  if (branchCheck.code === 0) {
    return { ok: false, message: `分支 ${branch} 已存在` }
  }
  const result = await git({
    cwd: root,
    args: ['worktree', 'add', '--quiet', '-b', branch, worktreePath, baseSha],
    signal,
    timeoutMs: 10 * 60 * 1000,
  })
  if (result.code !== 0) return { ok: false, message: formatGitError(result, '创建 worktree 失败') }
  return { ok: true, message: '' }
}

/**
 * Remove a registered plugin-owned worktree checkout.
 * @param {string} root - repository root.
 * @param {string} worktreePath - absolute worktree path.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function removeWorktree(root, worktreePath, signal) {
  const target = await resolvePluginPath(root, worktreePath)
  const registered = await listWorktrees(root, signal)
  if (!registered.some(entry => path.relative(entry.path, target) === '')) throw new Error('工作区未在当前仓库注册')
  const result = await git({ cwd: root, args: ['worktree', 'remove', '--force', target], signal, timeoutMs: 120000 })
  const { existsSync } = await import('node:fs')
  const { rm } = await import('node:fs/promises')
  let lastError = result.code !== 0 ? (result.stderr.trim() || result.stdout.trim() || '') : ''
  if (existsSync(target)) {
    for (const waitMs of [0, 150, 300]) {
      if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs))
      try {
        await rm(target, { recursive: true, force: true })
        lastError = ''
        break
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
      }
    }
  }
  if (result.code !== 0 || existsSync(target)) {
    await git({ cwd: root, args: ['worktree', 'prune'], signal, timeoutMs: 60000 })
  }
  if (!existsSync(target)) return { ok: true, message: '' }
  return { ok: false, message: lastError || '目录被其他程序占用，无法自动删除' }
}

/**
 * Delete a local branch, ignoring a missing branch.
 * @param {string} root - repository root.
 * @param {string} branch - branch name.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function deleteBranch(root, branch, signal) {
  const result = await git({ cwd: root, args: ['branch', '-D', branch], signal, timeoutMs: 30000 })
  if (result.code === 0 || /not found/i.test(result.stderr)) return { ok: true, message: '' }
  return { ok: false, message: result.stderr.trim() || result.stdout.trim() || `无法删除分支 ${branch}` }
}

/**
 * List the repository's local branches.
 * @param {string} root - repository root.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<Array<{ name: string, headShort: string, committedAt: number }>>} local branches.
 */
export async function listLocalBranches(root, signal) {
  const result = await git({
    cwd: root,
    args: ['for-each-ref', '--format=%(refname:strip=2)%00%(objectname:short)%00%(committerdate:unix)', 'refs/heads'],
    signal,
    timeoutMs: 30000,
  })
  if (result.code !== 0) return []
  const branches = []
  for (const line of result.stdout.split(/\r?\n/)) {
    if (line === '') continue
    const [name, headShort, seconds] = line.split('\u0000')
    if (name === undefined || name === '') continue
    branches.push({
      name,
      headShort: headShort ?? '',
      committedAt: Number(seconds) > 0 ? Number(seconds) * 1000 : 0,
    })
  }
  return branches.sort((left, right) => right.committedAt - left.committedAt || left.name.localeCompare(right.name, 'en'))
}

/**
 * Resolve one local branch's current commit.
 * @param {string} root - repository root.
 * @param {string} branch - branch name.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ sha: string, short: string } | null>} the head commit, or null when the branch is missing.
 */
export async function branchHead(root, branch, signal) {
  const result = await git({ cwd: root, args: ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], signal, timeoutMs: 20000 })
  if (result.code !== 0) return null
  const sha = result.stdout.trim()
  if (sha === '') return null
  return { sha, short: sha.slice(0, 8) }
}

/**
 * Check out an existing local branch in a new worktree (only when no other
 * worktree currently holds it).
 * @param {object} options - creation facts.
 * @param {string} options.root - repository root.
 * @param {string} options.worktreePath - absolute checkout path.
 * @param {string} options.branch - existing local branch to check out.
 * @param {AbortSignal} [options.signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function createApplyWorktree({ root, worktreePath, branch, signal }) {
  await resolvePluginPath(root, worktreePath)
  const result = await git({
    cwd: root,
    args: ['worktree', 'add', '--quiet', worktreePath, branch],
    signal,
    timeoutMs: 10 * 60 * 1000,
  })
  if (result.code !== 0) return { ok: false, message: formatGitError(result, '创建应用 worktree 失败') }
  return { ok: true, message: '' }
}

/**
 * Apply one fix commit onto the current local branch of a worktree with
 * `git cherry-pick`, stopping on conflicts.
 * @param {string} cwd - the worktree whose branch receives the fix.
 * @param {string} sha - fix commit.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, conflict: string[], message: string }>} outcome.
 */
export async function cherryPick(cwd, sha, signal) {
  const result = await git({ cwd, args: ['-c','user.name=Git Bugfix','-c','user.email=git-bugfix@localhost','cherry-pick', '--no-edit', sha], signal, timeoutMs: 10 * 60 * 1000 })
  if (result.code === 0) return { ok: true, conflict: [], message: '' }
  const conflict = await conflictedFiles(cwd, signal)
  const message = (result.stderr.trim() || result.stdout.trim() || 'git cherry-pick 失败')
    .split(/\r?\n/).slice(0, 12).join('\n')
  return { ok: false, conflict, message }
}

// Replay commits in memory using `git merge-tree --write-tree` (Git 2.38+) to
// avoid checking out thousands of files into a temporary worktree on apply.
async function cherryPickInMemory(root, commits, ontoSha, targetBranch) {
  let onto = ontoSha
  for (const sha of commits) {
    const rev = await git({ cwd: root, args: ['rev-list', '--parents', '-n', '1', sha] })
    if (rev.code !== 0) return { supported: false }
    const parents = rev.stdout.trim().split(/\s+/).slice(1)
    if (parents.length !== 1) return { supported: false }
    const parent = parents[0]
    const meta = await git({
      cwd: root,
      args: ['show', '-s', '--format=%an%x00%ae%x00%ad%x00%B', '--date=raw', sha],
    })
    if (meta.code !== 0) return { supported: false }
    const parts = meta.stdout.split('\u0000')
    if (parts.length < 4) return { supported: false }
    const [authorName, authorEmail, authorDate, ...rest] = parts
    const message = rest.join('\u0000').replace(/\r?\n$/, '')
    const merge = await git({
      cwd: root,
      args: ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', `--merge-base=${parent}`, onto, sha],
      timeoutMs: 120000,
    })
    if (merge.code === 1) {
      const conflict = [...new Set(merge.stdout.split('\u0000').slice(1).filter(Boolean))]
      if (conflict.length > 0) {
        throw new Error(`应用到基线分支 ${targetBranch} 时发生冲突，已保留任务提交。冲突文件：${conflict.join('、')}`)
      }
      return { supported: false }
    }
    if (merge.code !== 0) return { supported: false }
    const treeSha = merge.stdout.split('\u0000')[0]?.trim() ?? ''
    if (!/^[0-9a-f]{40,64}$/i.test(treeSha)) return { supported: false }
    const ontoTree = await git({ cwd: root, args: ['rev-parse', `${onto}^{tree}`] })
    if (ontoTree.code !== 0) return { supported: false }
    if (treeSha === ontoTree.stdout.trim()) {
      throw new Error('没有可应用的新改动，目标基线可能已包含该提交')
    }
    const commit = await git({
      cwd: root,
      args: ['commit-tree', treeSha, '-p', onto],
      input: message,
      env: {
        GIT_AUTHOR_NAME: authorName || 'Git Bugfix',
        GIT_AUTHOR_EMAIL: authorEmail || 'git-bugfix@localhost',
        GIT_AUTHOR_DATE: authorDate,
        GIT_COMMITTER_NAME: 'Git Bugfix',
        GIT_COMMITTER_EMAIL: 'git-bugfix@localhost',
      },
    })
    if (commit.code !== 0 || !commit.stdout.trim()) return { supported: false }
    onto = commit.stdout.trim()
  }
  return { supported: true, landed: onto }
}

// Prepare every commit in memory when Git supports `merge-tree --write-tree`,
// falling back to a detached checkout. Only publish a complete pick sequence,
// and only if the selected local branch still points at the same tip.
export async function applyTaskCommits(root, { baseSha, commitSha }, target, staging) {
  if (!baseSha || !commitSha) throw new Error('缺少任务基线或修复提交，请检查任务工作区')
  const range = await git({ cwd: root, args: ['rev-list', '--reverse', `${baseSha}..${commitSha}`, '--'] })
  if (range.code || !range.stdout.trim()) throw new Error('任务提交与基线之间没有可应用的提交，请检查任务分支')
  const commits = range.stdout.trim().split(/\r?\n/)
  let landed = ''
  const inMemory = await cherryPickInMemory(root, commits, target.sha, target.branch)
  if (inMemory.supported) {
    landed = inMemory.landed
  } else {
    await resolvePluginPath(root, staging, 'apply')
    const checkout = await git({
      cwd: root,
      args: ['worktree', 'add', '--quiet', '--detach', staging, target.sha],
      timeoutMs: 10 * 60 * 1000,
    })
    if (checkout.code) throw new Error(formatGitError(checkout, '创建临时应用工作区失败'))
    for (const sha of commits) {
      const pick = await cherryPick(staging, sha)
      if (!pick.ok) {
        throw new Error(pick.conflict.length
          ? `应用到基线分支 ${target.branch} 时发生冲突，已保留任务提交。冲突文件：${pick.conflict.join('、')}`
          : pick.message)
      }
    }
    landed = await headSha(staging)
    if (!landed) throw new Error('无法读取临时工作区提交')
  }
  const ref = `refs/heads/${target.branch}`
  const occupants = (await listWorktrees(root)).filter(item => item.branch === target.branch)
  if (occupants.length > 1) throw new Error('多个工作区检出了基线分支，请检查后重试')
  let result
  if (occupants.length) {
    const cwd = occupants[0].path
    const [operation, status, branch, head] = await Promise.all([
      pendingOperation(cwd), worktreeStatus(cwd, undefined, { includeUntracked: false }),
      git({ cwd, args: ['symbolic-ref', '-q', 'HEAD'] }), headSha(cwd),
    ])
    if (branch.stdout.trim() !== ref || head !== target.sha) {
      throw new Error(`基线分支 ${target.branch} 的检出分支或提交已变化，请重试`)
    }
    if (operation) throw new Error(`基线分支 ${target.branch} 的工作区有未完成的 Git 操作（${operation}），请处理后重试`)
    const dirty = status.entries.filter(entry => !isExcludedBuildFile(entry.path))
    if (dirty.length) {
      const files = dirty.slice(0, 5).map(entry => entry.path).join('、')
      throw new Error(`基线分支 ${target.branch} 的工作区有未提交的跟踪文件改动：${files}${dirty.length > 5 ? ' 等' : ''}。请处理后重试`)
    }
    // Let Git reject files that the merge would overwrite, including ignored files.
    result = await git({
      cwd,
      args: ['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', '--no-edit', landed],
      timeoutMs: 10 * 60 * 1000,
    })
  } else {
    result = await git({ cwd: root, args: ['update-ref', ref, landed, target.sha] })
  }
  if (result.code) throw new Error(formatGitError(result, '更新基线分支失败'))
  return landed
}

/**
 * Continue an in-progress cherry-pick in one worktree.
 * @param {string} cwd - worktree directory.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, skipped?: boolean, message: string }>} outcome.
 */
export async function continueCherryPickIn(cwd, signal) {
  const result = await git({
    cwd,
    args: ['-c', 'user.name=Git Bugfix', '-c', 'user.email=git-bugfix@localhost', 'commit', '--no-edit'],
    signal,
    timeoutMs: 10 * 60 * 1000,
  })
  if (result.code === 0) return { ok: true, message: '' }
  const combined = `${result.stderr}\n${result.stdout}`
  if (/previous cherry-pick is now empty|nothing to commit, working tree clean/i.test(combined)) {
    const skipped = await git({ cwd, args: ['cherry-pick', '--skip'], signal, timeoutMs: 120000 })
    if (skipped.code === 0) return { ok: true, skipped: true, message: '' }
    return { ok: false, message: (skipped.stderr.trim() || skipped.stdout.trim() || '继续合并失败').split(/\r?\n/).slice(0, 12).join('\n') }
  }
  return { ok: false, message: (result.stderr.trim() || result.stdout.trim() || '继续合并失败').split(/\r?\n/).slice(0, 12).join('\n') }
}

/**
 * Abort an in-progress cherry-pick in one worktree.
 * @param {string} cwd - worktree directory.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function abortCherryPickIn(cwd, signal) {
  const result = await git({ cwd, args: ['cherry-pick', '--abort'], signal, timeoutMs: 120000 })
  if (result.code === 0) return { ok: true, message: '' }
  return { ok: false, message: result.stderr.trim() || '中止合并失败' }
}

/**
 * Merge one local branch into the current branch of a worktree with
 * `git merge --no-ff`, keeping the branch's commits and creating one merge
 * commit. Stops on conflicts in the standard merge state.
 * @param {string} cwd - worktree whose branch receives the merge.
 * @param {string} branch - branch to merge in.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, conflict: string[], message: string }>} outcome.
 */
export async function mergeBranch(cwd, branch, signal) {
  const result = await git({ cwd, args: ['-c','user.name=Git Bugfix','-c','user.email=git-bugfix@localhost','merge', '--no-ff', '--no-edit', branch], signal, timeoutMs: 10 * 60 * 1000 })
  if (result.code === 0) return { ok: true, conflict: [], message: '' }
  const conflict = await conflictedFiles(cwd, signal)
  const message = (result.stderr.trim() || result.stdout.trim() || 'git merge 失败')
    .split(/\r?\n/).slice(0, 12).join('\n')
  return { ok: false, conflict, message }
}

/**
 * Continue an in-progress merge in one worktree.
 * @param {string} cwd - worktree directory.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function continueMergeIn(cwd, signal) {
  const result = await git({
    cwd,
    args: ['-c', 'user.name=Git Bugfix', '-c', 'user.email=git-bugfix@localhost', 'commit', '--no-edit'],
    signal,
    timeoutMs: 10 * 60 * 1000,
  })
  if (result.code === 0) return { ok: true, message: '' }
  return { ok: false, message: (result.stderr.trim() || result.stdout.trim() || '继续合并失败').split(/\r?\n/).slice(0, 12).join('\n') }
}

/**
 * Abort an in-progress merge in one worktree.
 * @param {string} cwd - worktree directory.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function abortMergeIn(cwd, signal) {
  const result = await git({ cwd, args: ['merge', '--abort'], signal, timeoutMs: 120000 })
  if (result.code === 0) return { ok: true, message: '' }
  return { ok: false, message: result.stderr.trim() || '中止合并失败' }
}

/**
 * Read working-tree status of a worktree.
 * @param {string} cwd - worktree path.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @param {{ includeUntracked?: boolean }} [options] - whether to enumerate untracked files.
 * @returns {Promise<{ clean: boolean, entries: Array<{ status: string, path: string }> }>} status facts.
 */
export async function worktreeStatus(cwd, signal, { includeUntracked = true } = {}) {
  const untracked = includeUntracked ? 'all' : 'no'
  const result = await git({ cwd, args: ['status', '--porcelain=v1', '-z', `--untracked-files=${untracked}`], signal, timeoutMs: 60000 })
  if (result.code !== 0) throw new Error(result.stderr.trim() || '无法读取 Git 工作区状态')
  const entries = []
  const parts = result.stdout.split('\u0000')
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]
    if (part.length < 4) continue
    const status = part.slice(0, 2)
    const file = part.slice(3)
    entries.push({ status, path: file })
    // A rename entry is followed by its source path.
    if (status.includes('R') || status.includes('C')) index += 1
  }
  return { clean: entries.length === 0, entries }
}

/**
 * Count lines of a file for untracked-file statistics.
 * @param {string} file - absolute file path.
 * @returns {Promise<number|null>} line count, null for binary files, or 0 for unreadable files.
 */
async function countLines(file) {
  try {
    const text = await readFile(file, 'utf8')
    if (text.includes('\0')) return null
    if (text === '') return 0
    return text.split(/\r?\n/).length - (text.endsWith('\n') ? 1 : 0)
  } catch {
    return 0
  }
}

// Only fingerprint paths already dirty after checkout. Comparing contents
// catches edits with identical line counts and ignores timestamp-only changes.
async function checkoutFingerprint(file) {
  try {
    const stat = await lstat(file)
    const hash = createHash('sha256').update(String(stat.mode))
    if (stat.isSymbolicLink()) return hash.update(await readlink(file)).digest('hex')
    if (stat.isFile()) return hash.update(await readFile(file)).digest('hex')
  } catch (error) {
    if (error.code === 'ENOENT') return 'missing'
  }
  return null
}

export async function checkoutBaseline(cwd, signal) {
  const { entries } = await worktreeStatus(cwd, signal)
  const baseline = []
  for (const entry of entries) {
    const digest = await checkoutFingerprint(path.join(cwd, entry.path))
    if (digest) baseline.push([entry.path, digest])
  }
  return baseline
}

export async function repairFiles(fix, declaredFiles = []) {
  const files = await changedFiles(fix.worktree, fix.baseSha)
  const declared = new Set(declaredFiles.map(file => path.normalize(file).split(path.sep).join('/')))
  for (const file of fix.files) if (file.declared) declared.add(file.path)
  const baseline = new Map(fix.checkoutBaseline)
  for (const file of files) {
    if (declared.has(file.path)) file.declared = true
    if (baseline.has(file.path) && baseline.get(file.path) === await checkoutFingerprint(path.join(fix.worktree, file.path))) {
      file.preExisting = true
    }
  }
  return files
}

/**
 * Summarize a fix's changed files with line counts.
 * @param {string} cwd - worktree path.
 * @param {string} baseSha - commit the worktree started from.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<Array<{ path: string, display: string, added: number, deleted: number, binary: boolean, untracked: boolean }>>}
 *   changed files; `path` is relative to the worktree.
 */
export async function changedFiles(cwd, baseSha, signal) {
  const tracked = await git({ cwd, args: ['diff', '--numstat', '-z', '--no-renames', baseSha, '--'], signal, timeoutMs: 120000 })
  const files = new Map()
  if (tracked.code === 0) {
    for (const line of tracked.stdout.split('\u0000')) {
      if (line === '') continue
      const [addedText, deletedText, ...rest] = line.split('\t')
      const display = rest.join('\t')
      if (display === '') continue
      const binary = addedText === '-' || deletedText === '-'
      files.set(display, {
        path: display,
        display,
        added: binary ? 0 : Number(addedText) || 0,
        deleted: binary ? 0 : Number(deletedText) || 0,
        binary,
        untracked: false,
      })
    }
  }
  const status = await worktreeStatus(cwd, signal)
  for (const entry of status.entries) {
    if (files.has(entry.path)) continue
    if (!entry.status.includes('?') && !entry.status.includes('A')) continue
    const lines = await countLines(path.join(cwd, entry.path))
    files.set(entry.path, {
      path: entry.path,
      display: entry.path,
      added: lines ?? 0,
      deleted: 0,
      binary: lines === null,
      untracked: true,
    })
  }
  return [...files.values()].sort((left, right) => left.display.localeCompare(right.display))
}

/**
 * Parse a unified diff into hunks for browser rendering.
 * @param {string} patch - unified diff text for one file.
 * @returns {Array<{ oldStart: number, oldLines: number, newStart: number, newLines: number, lines: string[] }>} hunks.
 */
function parseHunks(patch) {
  const hunks = []
  let current = undefined
  for (const line of patch.split(/\r?\n/)) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (header !== null) {
      current = {
        oldStart: Number(header[1]),
        oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newLines: header[4] === undefined ? 1 : Number(header[4]),
        lines: [],
      }
      hunks.push(current)
      continue
    }
    if (current !== undefined && (line.startsWith(' ') || line.startsWith('+') || line.startsWith('-') || line.startsWith('\\'))) {
      current.lines.push(line)
    }
  }
  return hunks
}

/**
 * Read one file's comparison between the worktree base and its fix commit.
 * @param {string} cwd - worktree path.
 * @param {string} baseSha - base commit.
 * @param {string} headSha - fix commit (or worktree HEAD).
 * @param {string} file - worktree-relative path.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ kind: 'text', path: string, added: number, deleted: number, hunks: Array<object> } | { kind: 'binary', path: string } | { kind: 'missing', path: string }>}
 *   the comparison.
 */
export async function fileDiff(cwd, baseSha, headSha, file, signal) {
  const range = headSha !== '' ? [baseSha, headSha] : [baseSha]
  const stat = await git({
    cwd,
    args: ['diff', '--numstat', '--no-renames', ...range, '--', file],
    signal,
    timeoutMs: 60000,
  })
  const statLine = stat.stdout.split(/\r?\n/).find(line => line !== '') ?? ''
  const [addedText, deletedText] = statLine.split('\t')
  if (addedText === '-' || deletedText === '-') return { kind: 'binary', path: file }
  const patch = await git({
    cwd,
    args: ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=3', ...range, '--', file],
    signal,
    timeoutMs: 120000,
    maxBuffer: 8 * 1024 * 1024,
  })
  if (patch.code !== 0) return { kind: 'missing', path: file }
  const hunks = parseHunks(patch.stdout)
  if (hunks.length === 0 && patch.stdout.trim() === '') {
    if (headSha === '') {
      const untracked = await git({
        cwd,
        args: ['ls-files', '--others', '--exclude-standard', '-z', '--', file],
        signal,
        timeoutMs: 20000,
      })
      if (untracked.code === 0 && untracked.stdout.split('\u0000').includes(file)) {
        try {
          const bytes = await readFile(path.join(cwd, file))
          if (bytes.includes(0)) return { kind: 'binary', path: file }
          const text = bytes.toString('utf8')
          const rawLines = text === '' ? [] : text.split(/\r?\n/)
          if (text.endsWith('\n') && rawLines[rawLines.length - 1] === '') rawLines.pop()
          return {
            kind: 'text',
            path: file,
            added: rawLines.length,
            deleted: 0,
            hunks: rawLines.length === 0
              ? []
              : [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: rawLines.length, lines: rawLines.map(line => `+${line}`) }],
          }
        } catch {
          return { kind: 'missing', path: file }
        }
      }
    }
    return { kind: 'missing', path: file }
  }
  return {
    kind: 'text',
    path: file,
    added: Number(addedText) || 0,
    deleted: Number(deletedText) || 0,
    hunks,
  }
}

const EXCLUDED_BIN_EXT = /\.(dll|pdb|exe|cache|obj|ilk|exp|lib|winmd|pri|nupkg|snupkg|deps\.json|runtimeconfig\.json|vshost\.exe|vshost\.exe\.manifest)$/i

/**
 * Check whether a worktree-relative path is a build artifact (e.g. dll/pdb/exe under bin/ or obj/)
 * that should not be committed as part of a defect fix.
 * @param {string} filePath - worktree-relative path.
 * @param {{ untracked?: boolean }} [options] - file status hints.
 * @returns {boolean} true when the file should be skipped during commit.
 */
export function isExcludedBuildFile(filePath, { untracked = false } = {}) {
  const normalized = String(filePath ?? '').replace(/\\/g, '/')
  if (/(^|\/)obj\//i.test(normalized)) return true
  if (/(^|\/)bin\//i.test(normalized)) {
    if (EXCLUDED_BIN_EXT.test(normalized)) return true
    if (untracked && (/(^|\/)bin\/(Debug|Release)\//i.test(normalized) || /(^|\/)运行目录\((Debug|Release)\)\/.*\/bin\//i.test(normalized))) {
      return true
    }
  }
  return false
}

/**
 * Commit changes inside the task worktree, excluding build artifacts (such as bin/*.dll).
 * Amend only an unmerged task commit.
 * @param {string} cwd - worktree path.
 * @param {string} message - commit message.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @param {boolean} [amend=false] - whether to amend the existing unmerged task commit.
 * @param {{ excludePaths?: string[], skipIfClean?: boolean }} [options] - staging options.
 * @returns {Promise<{ ok: boolean, sha: string, message: string, empty?: boolean, skipped?: boolean }>} outcome.
 */
export async function commitAll(cwd, message, signal, amend = false, options = {}) {
  // Keep all pre-merge revisions of a task in a single cherry-pickable commit.
  const status = await worktreeStatus(cwd, signal)
  const excluded = new Set(Array.isArray(options.excludePaths) ? options.excludePaths : [])
  const filesToStage = []
  const filesToUnstage = []
  for (const entry of status.entries) {
    const untracked = entry.status.includes('?')
    if (excluded.has(entry.path) || isExcludedBuildFile(entry.path, { untracked })) {
      if (!untracked && entry.status[0] !== ' ') filesToUnstage.push(entry.path)
      continue
    }
    filesToStage.push(entry.path)
  }
  for (let i = 0; i < filesToUnstage.length; i += 100) {
    await git({ cwd, args: ['reset', 'HEAD', '--', ...filesToUnstage.slice(i, i + 100)], signal, timeoutMs: 60000 })
  }
  if (filesToStage.length === 0) {
    if (amend && options.skipIfClean === true) {
      return { ok: true, sha: await headSha(cwd, signal), skipped: true, message: '' }
    }
    const cached = await git({ cwd, args: ['diff', '--cached', '--quiet'], signal, timeoutMs: 30000 })
    if (cached.code === 0) {
      if (amend) {
        return { ok: true, sha: await headSha(cwd, signal), skipped: true, message: '' }
      }
      return { ok: false, empty: true, sha: '', message: '没有可提交的代码改动' }
    }
  }
  for (let i = 0; i < filesToStage.length; i += 100) {
    const add = await git({ cwd, args: ['add', '-A', '--', ...filesToStage.slice(i, i + 100)], signal, timeoutMs: 120000 })
    if (add.code !== 0) return { ok: false, sha: '', message: add.stderr.trim() || 'git add 失败' }
  }
  const commitArgs = ['commit', ...(amend ? ['--amend'] : []), '-m', message]
  const commit = await git({ cwd, args: commitArgs, signal, timeoutMs: 120000 })
  if (commit.code === 0) {
    const head = await git({ cwd, args: ['rev-parse', 'HEAD'], signal, timeoutMs: 20000 })
    return { ok: true, sha: head.stdout.trim(), message: '' }
  }
  // A fresh clone may carry no committer identity; use a local fallback that
  // never touches the repository configuration.
  const fallback = await git({
    cwd,
    args: ['-c', 'user.name=Git Bugfix', '-c', 'user.email=git-bugfix@localhost', ...commitArgs],
    signal,
    timeoutMs: 120000,
  })
  if (fallback.code !== 0) return { ok: false, sha: '', message: commit.stderr.trim() || fallback.stderr.trim() || 'git commit 失败' }
  const head = await git({ cwd, args: ['rev-parse', 'HEAD'], signal, timeoutMs: 20000 })
  return { ok: true, sha: head.stdout.trim(), message: '' }
}

/**
 * Read an in-progress operation that a merge (cherry-pick) would collide with.
 * @param {string} root - repository root.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<'' | 'cherry-pick' | 'merge' | 'revert' | 'rebase'>} the pending operation.
 */
export async function pendingOperation(root, signal) {
  for (const [kind, ref] of [['cherry-pick', 'CHERRY_PICK_HEAD'], ['merge', 'MERGE_HEAD'], ['revert', 'REVERT_HEAD'], ['rebase', 'rebase-merge']]) {
    const result = await git({ cwd: root, args: ['rev-parse', '--verify', '--quiet', ref], signal, timeoutMs: 20000 })
    if (result.code === 0) return kind
  }
  return ''
}

/**
 * Stage specific resolved files in a worktree.
 * @param {string} cwd - worktree directory.
 * @param {string[]} files - worktree-relative paths.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function stageFiles(cwd, files, signal) {
  if (!Array.isArray(files) || files.length === 0) return { ok: true, message: '' }
  const result = await git({ cwd, args: ['add', '--', ...files], signal, timeoutMs: 60000 })
  if (result.code === 0) return { ok: true, message: '' }
  return { ok: false, message: result.stderr.trim() || 'git add 失败' }
}

/**
 * Read the current HEAD commit SHA of a worktree.
 * @param {string} cwd - worktree directory.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<string>} full 40-char SHA, or empty string.
 */
export async function headSha(cwd, signal) {
  const result = await git({ cwd, args: ['rev-parse', 'HEAD'], signal, timeoutMs: 20000 })
  return result.code === 0 ? result.stdout.trim() : ''
}

/**
 * Reset a clean worktree back by one commit (used when withdrawing the tip commit).
 * @param {string} cwd - worktree directory.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function resetBackOne(cwd, signal) {
  const result = await git({ cwd, args: ['reset', '--hard', 'HEAD~1'], signal, timeoutMs: 60000 })
  if (result.code === 0) return { ok: true, message: '' }
  return { ok: false, message: result.stderr.trim() || 'git reset 失败' }
}

/**
 * Revert one commit in a clean worktree; aborts automatically on conflicts so
 * the branch stays clean.
 * @param {string} cwd - worktree directory.
 * @param {string} sha - commit SHA to revert.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export async function revertCommit(cwd, sha, signal) {
  const result = await git({
    cwd,
    args: ['-c', 'user.name=Git Bugfix', '-c', 'user.email=git-bugfix@localhost', 'revert', '--no-edit', sha],
    signal,
    timeoutMs: 120000,
  })
  if (result.code === 0) return { ok: true, message: '' }
  await git({ cwd, args: ['revert', '--abort'], signal, timeoutMs: 30000 }).catch(() => {})
  return { ok: false, message: (result.stderr.trim() || result.stdout.trim() || 'git revert 失败').split(/\r?\n/).slice(0, 8).join('\n') }
}

/**
 * List unmerged paths in the repository.
 * @param {string} root - repository root.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<string[]>} conflicted paths.
 */
export async function conflictedFiles(root, signal) {
  const result = await git({ cwd: root, args: ['diff', '--name-only', '--diff-filter=U', '-z'], signal, timeoutMs: 60000 })
  if (result.code !== 0) return []
  return result.stdout.split('\u0000').filter(item => item !== '')
}

/**
 * Apply one fix commit onto the current local branch with `git cherry-pick`.
 * The command is local-only and stops on conflicts, leaving the repository in
 * the standard cherry-pick state for the human to resolve.
 * @param {string} root - repository root.
 * @param {string} sha - fix commit.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, conflict: string[], message: string }>} outcome.
 */
export function applyFixCommit(root, sha, signal) {
  return cherryPick(root, sha, signal)
}

/**
 * Continue an in-progress cherry-pick after the human resolved conflicts.
 * @param {string} root - repository root.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export function continueCherryPick(root, signal) {
  return continueCherryPickIn(root, signal)
}

/**
 * Abort an in-progress cherry-pick.
 * @param {string} root - repository root.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ ok: boolean, message: string }>} outcome.
 */
export function abortCherryPick(root, signal) {
  return abortCherryPickIn(root, signal)
}

/**
 * Read the current branch and whether the working tree is clean.
 * @param {string} root - repository root.
 * @param {AbortSignal} [signal] - caller cancellation.
 * @returns {Promise<{ branch: string, detached: boolean, clean: boolean }>} branch facts.
 */
export async function branchState(root, signal) {
  const [branch, status] = await Promise.all([
    git({ cwd: root, args: ['symbolic-ref', '--short', '-q', 'HEAD'], signal, timeoutMs: 20000 }),
    worktreeStatus(root, signal),
  ])
  return {
    branch: branch.code === 0 ? branch.stdout.trim() : '',
    detached: branch.code !== 0,
    clean: status.clean,
  }
}
