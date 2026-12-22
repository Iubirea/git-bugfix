import assert from 'node:assert/strict'
import cp from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { collectDisabledSkillPaths } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/skills.js'
import { runInteractive } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/interactive.js'
import { Fixer } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/fixer.js'
import { RepoStore } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/state.js'
import { makeTempRepo, stubContext } from './helpers.mjs'

function norm(p) {
  const resolved = path.resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

test('collectDisabledSkillPaths 仅禁用未在设置中启用的项目与全局技能（含 worktree 副本）', async t => {
  const repo = await makeTempRepo()
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'bf-skill-iso-'))
  const worktree = path.join(tempRoot, 'wt')
  const fakeCodexHome = path.join(tempRoot, 'codex-home')
  const oldCodexHome = process.env.CODEX_HOME
  t.after(async () => {
    if (oldCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = oldCodexHome
    await repo.dispose()
    await rm(tempRoot, { recursive: true, force: true })
  })

  process.env.CODEX_HOME = fakeCodexHome
  const projAllowed = path.join(repo.root, '.agents', 'skills', 'proj-allowed', 'SKILL.md')
  const projBlocked = path.join(repo.root, '.agents', 'skills', 'proj-blocked', 'SKILL.md')
  const wtAllowed = path.join(worktree, '.agents', 'skills', 'proj-allowed', 'SKILL.md')
  const wtBlocked = path.join(worktree, '.agents', 'skills', 'proj-blocked', 'SKILL.md')
  const globalBlocked = path.join(fakeCodexHome, 'skills', 'global-report', 'SKILL.md')

  for (const file of [projAllowed, projBlocked, wtAllowed, wtBlocked, globalBlocked]) {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, `---\nname: ${path.basename(path.dirname(file))}\ndescription: test\n---\nbody\n`)
  }

  // 1. 未启用任何技能：项目技能（主仓+worktree）和全局技能全部禁用
  const allDisabled = (await collectDisabledSkillPaths({
    repoRoot: repo.root,
    worktree,
    useAllSkills: false,
    selectedPaths: [],
  })).map(norm)
  assert.ok(allDisabled.includes(norm(projAllowed)))
  assert.ok(allDisabled.includes(norm(wtAllowed)))
  assert.ok(allDisabled.includes(norm(projBlocked)))
  assert.ok(allDisabled.includes(norm(wtBlocked)))
  assert.ok(allDisabled.includes(norm(globalBlocked)))

  // 2. 仅启用 proj-allowed：保留 proj-allowed（主仓与 worktree），禁用其他技能
  const partialDisabled = (await collectDisabledSkillPaths({
    repoRoot: repo.root,
    worktree,
    useAllSkills: false,
    selectedPaths: [projAllowed],
  })).map(norm)
  assert.ok(!partialDisabled.includes(norm(projAllowed)))
  assert.ok(!partialDisabled.includes(norm(wtAllowed)))
  assert.ok(partialDisabled.includes(norm(projBlocked)))
  assert.ok(partialDisabled.includes(norm(wtBlocked)))
  assert.ok(partialDisabled.includes(norm(globalBlocked)))

  // 3. 启用全部技能：不禁用任何技能
  const noneDisabled = await collectDisabledSkillPaths({
    repoRoot: repo.root,
    worktree,
    useAllSkills: true,
    selectedPaths: [],
  })
  assert.deepEqual(noneDisabled, [])
})

test('runInteractive 在新建和续聊时都会通过 skills.config 禁用未启用技能', async t => {
  const realSpawn = cp.spawn
  cp.spawn = (bin, args, opts) => {
    assert.equal(args[0], 'app-server')
    return realSpawn(process.execPath, ['-e', `
      const emit = value => console.log(JSON.stringify(value))
      const threadId = 'thread-skills'
      let received
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { id, method, params } = JSON.parse(line)
        if (method === 'initialize') emit({ id, result: {} })
        if (method === 'thread/start' || method === 'thread/resume') {
          received = { method, config: params.config }
          emit({ id, result: { ...params, thread: { id: threadId }, sandbox: { type: 'workspaceWrite', networkAccess: false } } })
        }
        if (method === 'turn/start') {
          emit({ id, result: {} })
          emit({ method: 'item/completed', params: { threadId, item: { type: 'agentMessage', text: JSON.stringify(received) } } })
          emit({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } })
        }
      })
    `], opts)
  }
  syncBuiltinESMExports()
  t.after(() => {
    cp.spawn = realSpawn
    syncBuiltinESMExports()
  })

  const disabledSkillPaths = ['C:\\skills\\report\\SKILL.md', 'C:\\skills\\other\\SKILL.md']
  for (const threadId of ['', 'thread-skills']) {
    const result = await runInteractive({
      cwd: process.cwd(),
      signal: AbortSignal.timeout(5000),
      access: 'request',
      input: 'hello',
      schema: {},
      disabledSkillPaths,
      conversation: { threadId, onThread() {}, requestApproval: () => false },
    }, 'codex', process.env)
    assert.equal(result.method, threadId ? 'thread/resume' : 'thread/start')
    assert.deepEqual(result.config['skills.config'], [
      { path: 'C:\\skills\\report\\SKILL.md', enabled: false },
      { path: 'C:\\skills\\other\\SKILL.md', enabled: false },
    ])
  }
})

test('对话详情发送消息时向 Codex 传递未启用技能的禁用清单', async t => {
  const repo = await makeTempRepo()
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'bf-chat-skill-'))
  const fakeCodexHome = path.join(tempRoot, 'codex-home')
  const oldCodexHome = process.env.CODEX_HOME
  t.after(async () => {
    if (oldCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = oldCodexHome
    await repo.dispose()
    await rm(tempRoot, { recursive: true, force: true })
  })

  process.env.CODEX_HOME = fakeCodexHome
  const unconfiguredSkill = path.join(fakeCodexHome, 'skills', 'unconfigured-report', 'SKILL.md')
  await mkdir(path.dirname(unconfiguredSkill), { recursive: true })
  await writeFile(unconfiguredSkill, '---\nname: 造价报表配置技能\ndescription: 未勾选的全局技能\n---\nbody\n')

  let capturedSpec = null
  const ctx = stubContext()
  const services = {
    agents: { get: () => ({}) },
    subagents: {
      async startActivation(spec) {
        capturedSpec = spec
        return {
          childId: 'child-1',
          name: 'Codex CLI',
          result: Promise.resolve({
            stopReason: 'completed',
            structured: { status: 'answered', cause: '', change: '', summary: '已回复', detail: 'ok', files: [], verification: '未验证' },
          }),
          async dispose() {},
        }
      },
    },
  }
  ctx.get = name => services[name]
  const store = new RepoStore({ ctx, logger: ctx.logger })
  const fixer = new Fixer({ ctx, store })
  const request = { sessionId: 's', cwd: repo.root }

  await fixer.updateSettings(request, { baseBranch: 'main', subagentProvider: 'codex', manageSkills: true, useAllSkills: false, skillPaths: [] })
  const imported = await fixer.importText(request, { title: '24清单序号不递增', content: '报表序号不对' })
  const bug = imported.bug

  await fixer.sendMessage(request, {
    key: bug.key,
    conversationId: bug.conversationId,
    mode: 'start',
    text: '先排查序号原因',
  })
  const { record } = await store.ensure(repo.root)
  for (let i = 0; i < 400 && (record.runtime.waiters.size || record.runtime.active.size); i++) await delay(50)
  await record.saveChain
  assert.equal(record.runtime.active.size + record.runtime.waiters.size, 0)

  assert.ok(capturedSpec, '应触发 Codex 执行')
  assert.ok(
    capturedSpec.disabledSkillPaths.map(norm).includes(norm(unconfiguredSkill)),
    '未配置的全局技能必须加入 disabledSkillPaths',
  )
  assert.match(capturedSpec.prompt[0].text, /本次未启用任何项目或全局 skill/)
})
