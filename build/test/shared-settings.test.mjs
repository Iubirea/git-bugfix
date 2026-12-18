import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { makeTempRepo, runCommand, stubContext } from './helpers.mjs'
import { Fixer } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/fixer.js'
import { RepoStore } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/state.js'

test('跨项目共享修复设置，保留各自基线和技能，运行中不切换提交策略', async t => {
  const a = await makeTempRepo()
  t.after(a.dispose)
  const b = await makeTempRepo()
  t.after(b.dispose)
  await runCommand('git', ['branch', 'review'], a.root)
  const globalConfigDir = path.join(a.root, '.git', 'config-dir')
  function worker() {
    const ctx = stubContext()
    return new Fixer({ ctx, store: new RepoStore({ ctx }), globalConfigDir, autoBrief: false })
  }
  const first = worker()
  const second = worker()
  const left = { cwd: a.root, sessionId: 'a' }
  const right = { cwd: b.root, sessionId: 'b' }
  const legacy = (await first.store.ensure(a.root)).record
  legacy.settings.commitTemplate = 'legacy {id}'
  await first.store.save(legacy)
  await first.recordFor(left)
  assert.equal((await second.recordFor(right)).settings.commitTemplate, 'legacy {id}')
  await first.updateSettings(left, { baseBranch: 'review', useAllSkills: true, chatAccess: 'full', parallel: 3 })
  await second.updateSettings(right, { baseBranch: 'main', useAllSkills: false })
  await Promise.all([
    first.updateSettings(left, { verify: true, codexModel: 'test-model', codexReasoningEffort: 'high', autoApply: false }),
    second.updateSettings(right, { diagnoseMode: 'thorough', commitTemplate: 'test {id}', subagentProvider: 'codex' }),
  ])
  const expected = { autoApply: false, verify: true, codexModel: 'test-model', codexReasoningEffort: 'high', diagnoseMode: 'thorough',
    commitTemplate: 'test {id}', subagentProvider: 'codex' }
  assert.deepEqual(JSON.parse(await readFile(path.join(globalConfigDir, 'repair-settings.json'), 'utf8')), expected)
  for (const [request, branch, all] of [[left, 'review', true], [right, 'main', false]]) {
    const { settings } = await worker().recordFor(request)
    for (const [key, value] of Object.entries(expected)) assert.equal(settings[key], value)
    assert.equal(settings.baseBranch, branch)
    assert.equal(settings.useAllSkills, all)
    assert.equal(settings.chatAccess, 'full')
    assert.equal(settings.parallel, 3)
  }
  const running = await first.recordFor(left)
  running.batch.running = true
  await second.updateSettings(right, { autoApply: true })
  assert.equal((await first.recordFor(left)).settings.autoApply, false)
  running.batch.running = false
  assert.equal((await first.recordFor(left)).settings.autoApply, true)
  await second.updateSettings(right, { autoApply: false })
  assert.equal((await first.getState(left)).settings.baseBranch, 'review')
})
