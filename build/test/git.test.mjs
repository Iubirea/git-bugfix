/**
 * Git plumbing: remote commands stay blocked, worktrees and cherry-picks work.
 */

import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import {
  changedFiles,
  checkoutBaseline,
  repairFiles,
  cherryPick,
  commitAll,
  createWorktree,
  ensureLocalExclude,
  git,
  headSha,
  isExcludedBuildFile,
  removeWorktree,
  resolveRepo,
} from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/git.js'
import { makeTempRepo } from './helpers.mjs'

test('远端命令被全局拦截', async () => {
  await assert.rejects(() => git({ cwd: process.cwd(), args: ['push', 'origin', 'main'] }), /全局禁止执行 git push/)
  await assert.rejects(() => git({ cwd: process.cwd(), args: ['-c', 'user.name=x', 'fetch'] }), /全局禁止执行 git fetch/)
  await assert.rejects(() => git({ cwd: process.cwd(), args: ['pull'] }), /全局禁止执行 git pull/)
})

test('解析仓库事实并写入本地 exclude', async () => {
  const repo = await makeTempRepo()
  try {
    const facts = await resolveRepo(repo.root)
    assert.equal(facts.branch, 'main')
    assert.equal(facts.detached, false)
    await ensureLocalExclude(facts)
    const exclude = await readFile(path.join(repo.root, '.git', 'info', 'exclude'), 'utf8')
    assert.match(exclude, /\/\.codex-git-bugfix\//)
    assert.equal(exclude.match(/\/\.codex-git-bugfix\//g).length, 1, '写入两次应保持一行')
    await ensureLocalExclude(facts)
    const again = await readFile(path.join(repo.root, '.git', 'info', 'exclude'), 'utf8')
    assert.equal(again.match(/\/\.codex-git-bugfix\//g).length, 1)
  } finally {
    await repo.dispose()
  }
})

test('worktree 改动可提交并 cherry-pick 回主分支', async () => {
  const repo = await makeTempRepo()
  const worktree = path.join(repo.root, '.codex-git-bugfix', 'worktrees', 'bug-1')
  try {
    const base = await headSha(repo.root)
    const created = await createWorktree({ root: repo.root, worktreePath: worktree, branch: 'bugfix/bug-1', baseSha: base })
    assert.equal(created.ok, true)
    assert.ok(created.ok)

    await writeFile(path.join(worktree, 'fix.txt'), 'fixed\n', 'utf8')
    const files = await changedFiles(worktree, base)
    assert.deepEqual(files.map(file => file.path), ['fix.txt'])
    assert.equal(files[0].untracked, true)

    const committed = await commitAll(worktree, 'fix(bug-1): test')
    assert.equal(committed.ok, true)
    assert.ok(committed.sha.length > 0)

    const picked = await cherryPick(repo.root, committed.sha)
    assert.equal(picked.ok, true)
    assert.equal((await readFile(path.join(repo.root, 'fix.txt'), 'utf8')).trim(), 'fixed')
  } finally {
    await removeWorktree(repo.root, worktree).catch(() => {})
    await repo.dispose()
  }
})

test('重复分支名不会被复用', async () => {
  const repo = await makeTempRepo()
  const worktree = path.join(repo.root, '.codex-git-bugfix', 'worktrees', 'bug-2')
  try {
    const base = await headSha(repo.root)
    const first = await createWorktree({ root: repo.root, worktreePath: worktree, branch: 'bugfix/bug-2', baseSha: base })
    assert.equal(first.ok, true)
    const second = await createWorktree({
      root: repo.root,
      worktreePath: path.join(repo.root, '.codex-git-bugfix', 'worktrees', 'bug-2b'),
      branch: 'bugfix/bug-2',
      baseSha: base,
    })
    assert.equal(second.ok, false)
    assert.match(second.message, /已存在|已在工作区中使用/)
  } finally {
    await removeWorktree(repo.root, worktree).catch(() => {})
    await repo.dispose()
  }
})

test('修复前已有的文件不计入展示，同样行数的真实修改和新增文件可以复核', async () => {
  const repo = await makeTempRepo()
  try {
    const file = path.join(repo.root, 'setup.txt')
    await writeFile(file, 'before\n')
    const fix = { worktree: repo.root, baseSha: await headSha(repo.root), files: [],
      checkoutBaseline: await checkoutBaseline(repo.root) }
    await writeFile(path.join(repo.root, 'new.txt'), 'added\n')
    const visible = async () => (await repairFiles(fix)).filter(item => !item.preExisting).map(item => item.path)
    assert.deepEqual(await visible(), ['new.txt'])
    await writeFile(file, 'edited\n')
    assert.deepEqual(await visible(), ['new.txt', 'setup.txt'])
  } finally {
    await repo.dispose()
  }
})

test('commitAll 提交改动与新增代码文件，但跳过 bin 下 dll/pdb/exe 与 obj 产物', async () => {
  const repo = await makeTempRepo()
  const worktree = path.join(repo.root, '.codex-git-bugfix', 'worktrees', 'bug-bin')
  try {
    await mkdir(path.join(repo.root, 'bin'), { recursive: true })
    await writeFile(path.join(repo.root, 'bin', 'Tracked.dll'), 'v1')
    await git({ cwd: repo.root, args: ['add', 'bin/Tracked.dll'] })
    await git({ cwd: repo.root, args: ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-m', 'add dll'] })
    const base = await headSha(repo.root)
    const created = await createWorktree({ root: repo.root, worktreePath: worktree, branch: 'bugfix/bug-bin', baseSha: base })
    assert.equal(created.ok, true)

    await mkdir(path.join(worktree, 'src'), { recursive: true })
    await mkdir(path.join(worktree, 'bin', 'Debug'), { recursive: true })
    await mkdir(path.join(worktree, 'obj', 'Debug'), { recursive: true })
    await writeFile(path.join(worktree, 'src', 'fix.js'), 'export const fixed = true\n', 'utf8')
    await writeFile(path.join(worktree, 'bin', 'Tracked.dll'), 'v2')
    await writeFile(path.join(worktree, 'bin', 'Debug', 'App.dll'), 'dll-bytes')
    await writeFile(path.join(worktree, 'bin', 'Debug', 'App.pdb'), 'pdb-bytes')
    await writeFile(path.join(worktree, 'obj', 'Debug', 'Gen.g.cs'), '// generated')

    assert.equal(isExcludedBuildFile('bin/Tracked.dll'), true)
    assert.equal(isExcludedBuildFile('bin/Debug/App.dll', { untracked: true }), true)
    assert.equal(isExcludedBuildFile('obj/Debug/Gen.g.cs', { untracked: true }), true)
    assert.equal(isExcludedBuildFile('src/fix.js', { untracked: true }), false)

    const committed = await commitAll(worktree, 'fix(bug-bin): only code')
    assert.equal(committed.ok, true)
    const committedFiles = (await git({ cwd: worktree, args: ['show', '--name-only', '--pretty=format:', committed.sha] }))
      .stdout.trim().split(/\r?\n/).filter(Boolean)
    assert.deepEqual(committedFiles, ['src/fix.js'])
  } finally {
    await removeWorktree(repo.root, worktree).catch(() => {})
    await repo.dispose()
  }
})
