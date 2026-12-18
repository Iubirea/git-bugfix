import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { makeTempRepo, runCommand, stubContext } from './helpers.mjs'
import { publicMessage } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/codex.js'
import { Fixer } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/fixer.js'
import { RepoStore, snapshot } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/state.js'
import { appendMessage, displayMessages, readConversation, recentDialogue } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/conversation.js'

test('只采集 CLI 公开回复和命令，不展示内部事件或命令输出', () => {
  const event = (type, item) => publicMessage(JSON.stringify({ type, item }))
  assert.deepEqual(event('item.completed', { type: 'agent_message', text: '正在检查' }), ['assistant', '正在检查'])
  assert.deepEqual(event('item.started', { type: 'command_execution', command: 'git status', aggregated_output: 'private' }), ['tool', 'git status'])
  assert.equal(event('item.completed', { type: 'reasoning', text: 'private' }), undefined)
  assert.equal(event('item.completed', { type: 'command_execution', aggregated_output: 'private' }), undefined)
  assert.equal(publicMessage('invalid'), undefined)
})

test('重导入和重启保留已选权限，未打开的会话等待首次选择', async t => {
  const repo = await makeTempRepo()
  t.after(repo.dispose)
  const store = new RepoStore(stubContext())
  const { record } = await store.ensure(repo.root)
  const rows = ['A', 'B', 'C'].map((key, row) => ({ key, title: key, id: key, row }))
  store.importDefects(record, rows.slice(0, 2))
  record.bugs[0].conversationAccess = 'request'
  record.bugs[1].conversationAccess = 'auto'
  record.settings.chatAccess = 'full'
  store.importDefects(record, rows)
  store.appendTextDefect(record, { title: '新会话' })
  record.settings.chatAccess = 'request'
  await store.save(record)
  const { record: restored } = await new RepoStore(stubContext()).ensure(repo.root)
  assert.deepEqual(restored.bugs.map(bug => bug.conversationAccess), ['request', 'auto', null, null])
})

test('旧记录迁移一次，增量更新有序，重载、重导入、切换缺陷时保留独立历史', async t => {
  const repo = await makeTempRepo()
  t.after(repo.dispose)
  const store = new RepoStore(stubContext())
  const { record } = await store.ensure(repo.root)
  const rows = ['A', 'B'].map(key => ({ key, title: key, id: key, row: 1 }))
  store.importDefects(record, rows)
  const [a, b] = record.bugs
  a.fix.guidance.push({ at: 1, text: '旧要求' })
  a.fix.detail = '旧报告'
  await appendMessage(repo.root, a, 'user', '新要求')
  const first = await readConversation(repo.root, a)
  assert.deepEqual(first.messages.map(m => m.text), ['旧要求', '旧报告', '新要求'])
  assert.equal((await readConversation(repo.root, a, first.version)).messages, undefined)
  const replies = Array.from({ length: 25 }, (_, i) => '第' + i + '条回复')
  await Promise.all(replies.map(text => appendMessage(repo.root, a, 'assistant', text)))
  const update = await readConversation(repo.root, a, first.version)
  assert.equal(update.append, true)
  assert.deepEqual(update.messages.map(m => m.text), replies)
  assert.deepEqual((await readConversation(repo.root, b)).messages, [])
  store.importDefects(record, rows, 'append')
  await store.save(record)
  const reloaded = (await new RepoStore(stubContext()).ensure(repo.root)).record
  assert.equal((await readConversation(repo.root, reloaded.bugs[0])).messages.length, 28)
  assert.ok(!JSON.stringify(snapshot(reloaded)).includes('第24条回复'))
})

async function until(done) {
  for (let i = 0; i < 400; i++) {
    if (done()) return
    await sleep(50)
  }
  assert.fail('修复状态未按预期切换')
}

test('独立任务支持纯提问，拒绝空消息和过期目标，避免重复记录终答', async t => {
  const repo = await makeTempRepo()
  t.after(repo.dispose)
  const ctx = stubContext()
  const store = new RepoStore(ctx)
  const fixer = new Fixer({ ctx, store })
  const request = { cwd: repo.root, sessionId: 'desktop' }
  const record = await fixer.recordFor(request)
  record.settings.baseBranch = 'main'
  const bug = store.appendTextDefect(record, { title: '结算错误' })
  const { key, conversationId } = bug
  const input = { key, conversationId, mode: 'start', text: '如何复现？' }
  let resolve
  const promise = new Promise(done => { resolve = done })
  ctx.get = name => name === 'agents' ? { get: () => ({}) } : ({ startActivation(spec) {
    assert.ok(spec.outputSchema.properties.status)
    assert.notEqual(spec.cwd, repo.root)
    assert.equal(spec.cwd, bug.fix.worktree)
    assert.match(spec.prompt[0].text, /如何复现？/)
    spec.onMessage('assistant', JSON.stringify({ status: 'answered', detail: '打开购物车' }))
    return { result: promise, dispose: async () => {} }
  } })
  await assert.rejects(fixer.sendMessage(request, { ...input, text: ' ' }), /4000/)
  await assert.rejects(fixer.sendMessage(request, { ...input, conversationId: 'previous' }), /已变更/)
  await fixer.sendMessage(request, input)
  await until(() => !!record.runtime.active.get(key)?.activation)
  assert.equal((await fixer.conversation(request, key, conversationId)).mode, 'steer')
  await assert.rejects(fixer.sendMessage(request, input), /状态已变化/)
  resolve({ structured: { status: 'answered', detail: '打开购物车' } })
  await until(() => !record.runtime.active.size && !record.runtime.waiters.size)
  const history = await fixer.conversation(request, key, conversationId)
  assert.equal(history.mode, 'continue')
  assert.deepEqual(history.messages.map(m => m.role), ['user', 'assistant'])
  assert.equal(history.messages[1].text, '打开购物车')
  assert.equal(bug.fix.status, 'idle')
  await fixer.deleteDefect(request, key)
  assert.deepEqual((await readConversation(repo.root, bug)).messages, [])
})

test('对话详情隐藏内部事件，实时展示并持久化执行步骤，支持增量更新与旧日志兼容', async t => {
  const repo = await makeTempRepo()
  t.after(repo.dispose)
  const ctx = stubContext()
  const store = new RepoStore(ctx)
  const fixer = new Fixer({ ctx, store })
  const request = { cwd: repo.root, sessionId: 'desktop' }
  const record = await fixer.recordFor(request)
  record.settings.baseBranch = 'main'
  const bug = store.appendTextDefect(record, { title: '结算错误' })
  const { key, conversationId } = bug
  const read = cursor => fixer.conversation(request, key, conversationId, cursor)
  for (const role of ['cli', 'prompt', 'brief', 'system', 'reasoning']) {
    await appendMessage(repo.root, bug, role, '隐藏内容')
  }
  await appendMessage(repo.root, bug, 'tool', 'git status')
  await appendMessage(repo.root, bug, 'change', 'update src/cart.js')
  await appendMessage(repo.root, bug, 'assistant', JSON.stringify({
    status: 'needs_confirmation', summary: '摘要', cause: '原因', detail: '请确认金额', verification: '未验证',
  }))
  const first = await read()
  assert.deepEqual(first.messages.map(m => [m.role, m.kind ?? '', m.text, m.status ?? '']), [
    ['step', 'command', 'git status', 'completed'],
    ['step', 'change', 'update src/cart.js', 'completed'],
    ['assistant', '', '请确认金额', ''],
  ])
  assert.equal(first.runningTool, '')
  let resolve
  const promise = new Promise(done => { resolve = done })
  let emit
  ctx.get = name => name === 'agents' ? { get: () => ({}) } : ({ startActivation(spec) {
    emit = spec.onMessage
    emit('assistant', '我先检查结算逻辑。')
    emit('tool', 'git status', 'a', { kind: 'command' })
    emit('tool', 'git diff', 'b', { kind: 'command' })
    return { result: promise, dispose: async () => {} }
  } })
  await fixer.sendMessage(request, { key, conversationId, text: '继续', mode: 'start' })
  await until(() => !!emit)
  const update = await read(first.version)
  assert.equal(update.append, true)
  assert.deepEqual(update.messages.map(m => [m.role, m.id ?? '', m.text, m.status ?? '']), [
    ['user', '', '继续', ''],
    ['assistant', '', '我先检查结算逻辑。', ''],
    ['step', 'a', 'git status', 'running'],
    ['step', 'b', 'git diff', 'running'],
  ])
  assert.equal(update.runningTool, 'git diff')
  emit('tool-end', '', 'b', { kind: 'command', status: 'completed', exitCode: 0, durationMs: 4200 })
  const afterB = await read(update.version)
  assert.equal(afterB.append, true)
  assert.equal(afterB.runningTool, 'git status')
  assert.equal(afterB.messages.length, 1)
  assert.equal(afterB.messages[0].role, 'step-update')
  assert.equal(afterB.messages[0].id, 'b')
  assert.equal(afterB.messages[0].status, 'completed')
  assert.equal(afterB.messages[0].exitCode, 0)
  assert.equal(afterB.messages[0].durationMs, 4200)
  emit('tool-end', '', 'a', { kind: 'command', status: 'failed', exitCode: 1 })
  const afterA = await read(afterB.version)
  assert.equal(afterA.runningTool, '')
  assert.equal(afterA.messages[0].role, 'step-update')
  assert.equal(afterA.messages[0].id, 'a')
  assert.equal(afterA.messages[0].status, 'failed')
  assert.equal(afterA.messages[0].exitCode, 1)
  emit('tool', 'git log', 'c', { kind: 'command' })
  resolve({ structured: { status: 'answered', detail: '已检查。' } })
  for (let i = 0; i < 100 && record.runtime.active.size; i++) await sleep(20)
  const done = await read()
  assert.equal(done.mode, 'continue')
  assert.equal(done.runningTool, '')
  assert.deepEqual(done.messages.map(m => [m.role, m.text, m.status ?? '']), [
    ['step', 'git status', 'completed'],
    ['step', 'update src/cart.js', 'completed'],
    ['assistant', '请确认金额', ''],
    ['user', '继续', ''],
    ['assistant', '我先检查结算逻辑。', ''],
    ['step', 'git status', 'failed'],
    ['step', 'git diff', 'completed'],
    ['step', 'git log', 'completed'],
    ['assistant', '已检查。', ''],
  ])
  const diffStep = done.messages.find(m => m.role === 'step' && m.id === 'b')
  assert.equal(diffStep.durationMs, 4200)
  assert.equal(diffStep.exitCode, 0)
  const rawHistory = (await readConversation(repo.root, bug)).messages
  const dialogue = recentDialogue(rawHistory)
  assert.ok(!dialogue.includes('git diff'))
  assert.ok(!dialogue.includes('隐藏内容'))
  assert.match(dialogue, /已检查。/)
})

test('displayMessages 合并同批步骤并计算耗时，增量轮询输出 step-update', () => {
  const full = displayMessages([
    { role: 'tool', text: 'npm test', at: 1000, meta: { id: 's1', kind: 'command' } },
    { role: 'tool-end', text: '', at: 5500, meta: { id: 's1', kind: 'command', status: 'completed', exitCode: 0 } },
    { role: 'tool', text: 'server.search', at: 6000, meta: { id: 's2', kind: 'mcp' } },
    { role: 'tool-end', text: '', at: 7200, meta: { id: 's2', kind: 'mcp', status: 'failed' } },
    { role: 'tool', text: 'legacy cmd', at: 8000 },
    { role: 'reasoning', text: 'secret', at: 8100 },
  ], { runningIds: new Set() })
  assert.equal(full.length, 3)
  assert.equal(full[0].durationMs, 4500)
  assert.equal(full[0].exitCode, 0)
  assert.equal(full[0].status, 'completed')
  assert.equal(full[1].kind, 'mcp')
  assert.equal(full[1].status, 'failed')
  assert.equal(full[1].durationMs, 1200)
  assert.equal(full[2].text, 'legacy cmd')
  assert.equal(full[2].status, 'completed')

  const incremental = displayMessages([
    { role: 'tool-end', text: '', at: 9500, meta: { id: 's1', status: 'completed', exitCode: 0, durationMs: 3000 } },
  ], { runningIds: new Set(), append: true })
  assert.deepEqual(incremental, [
    { role: 'step-update', id: 's1', status: 'completed', exitCode: 0, durationMs: 3000, at: 9500 },
  ])
})

async function taskFixture(t, edit) {
  const repo = await makeTempRepo()
  t.after(repo.dispose)
  const ctx = stubContext()
  const turns = []
  ctx.get = name => name === 'agents' ? { get: () => ({}) } : {
    startActivation(spec) {
      turns.push(spec)
      return {
        result: edit(spec).then(() => ({ structured: { status: 'fixed', summary: '已修改', detail: '完成' } })),
        dispose: async () => {},
      }
    },
  }
  const store = new RepoStore({ ctx })
  const fixer = new Fixer({ ctx, store, autoBrief: false })
  const request = { cwd: repo.root, sessionId: 'desktop' }
  const record = await fixer.recordFor(request)
  record.settings.baseBranch = 'main'
  record.settings.parallel = 2
  const add = title => store.appendTextDefect(record, { title })
  const git = async (...args) => (await runCommand('git', args, repo.root)).stdout.trim()
  const send = async (bug, text) => {
    const { key, conversationId } = bug
    const { mode } = await fixer.conversation(request, key, conversationId)
    await fixer.sendMessage(request, { key, conversationId, text, mode })
    await until(() => !record.runtime.active.has(key) && !record.runtime.waiters.has(key))
    await record.saveChain
  }
  return { ...repo, request, record, fixer, add, git, send, turns }
}

test('两个对话并发写入独立 worktree，串行提交到本地基线，续聊只提交增量', async t => {
  const { record, add, git, send, turns, root } = await taskFixture(t, async spec => {
    const message = spec.prompt[0].text.match(/<user_guidance>\n([^\n]*)\n<\/user_guidance>/)[1]
    await until(() => turns.length >= 2)
    await writeFile(path.join(spec.cwd, message[0] + '.txt'), message)
  })
  const a = add('任务 A')
  const b = add('任务 B')
  await Promise.all([send(a, 'A1'), send(b, 'B1')])
  for (const bug of [a, b]) {
    assert.equal(bug.fix.status, 'merged', bug.fix.error)
    assert.ok(bug.fix.appliedCommitSha)
    assert.equal(bug.fix.worktree, '')
    assert.equal(bug.fix.branch, '')
  }
  assert.notEqual(turns[0].cwd, turns[1].cwd)
  assert.notEqual(turns[0].conversation.id, turns[1].conversation.id)
  assert.ok(turns.every(turn => turn.cwd !== root && !existsSync(turn.cwd)))
  await send(a, 'A2')
  assert.equal(a.fix.status, 'merged', a.fix.error)
  assert.equal(turns[2].conversation.id, a.conversationId)
  assert.match(turns[2].prompt[0].text, /A1/)
  assert.equal(await git('branch', '--list', 'bugfix/*'), '')
  assert.equal(await git('show', 'main:A.txt'), 'A2')
  assert.equal(await git('show', 'main:B.txt'), 'B1')
  assert.equal(await git('rev-list', '--count', 'main'), '4')
  assert.equal(await git('status', '--porcelain'), '')
  assert.equal(await git('rev-parse', 'main'), a.fix.appliedCommitSha)
  assert.equal(record.integration, null)
})

test('基线有未提交内容时保留任务提交，继续修改后仍可手动审查合并', async t => {
  let value = '第一版'
  const { add, git, send, root, fixer, request } = await taskFixture(t, async spec => {
    await writeFile(path.join(spec.cwd, 'README.md'), value)
  })
  const bug = add('更新说明')
  await writeFile(path.join(root, 'README.md'), '本地修改')
  await send(bug, '改说明')
  assert.equal(bug.fix.status, 'pending', bug.fix.error)
  assert.equal(await readFile(path.join(root, 'README.md'), 'utf8'), '本地修改')
  assert.equal(await git('rev-list', '--count', 'main'), '1')
  await fixer.updateSettings(request, { autoApply: false })
  value = '第二版'
  await send(bug, '继续完善')
  assert.equal(bug.fix.status, 'done', bug.fix.error)
  assert.equal(await git('rev-list', '--count', bug.fix.branch), '2')
  await git('restore', 'README.md')
  await fixer.merge(request, bug.key)
  assert.equal(bug.fix.status, 'merged', bug.fix.error)
  assert.equal(await git('rev-parse', 'main'), bug.fix.appliedCommitSha)
  assert.equal(await git('show', 'main:README.md'), value)
})

test('自动应用从设置的 main 创建任务并提交，保持检出的其他分支不变', async t => {
  const { record, add, git, send, fixer, request, root } = await taskFixture(t, async spec => {
    assert.equal((await readFile(path.join(spec.cwd, 'README.md'), 'utf8')).trim(), '# fixture')
    await writeFile(path.join(spec.cwd, 'README.md'), '修复完成')
  })
  assert.equal(record.settings.baseBranch, 'main')
  await git('switch', '-c', 'feature/cart')
  await writeFile(path.join(root, 'README.md'), '当前分支内容')
  await git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-am', 'feature')
  assert.equal((await fixer.getState(request)).settings.baseBranch, 'main')
  const bug = add('购物车任务')
  await send(bug, '修改')
  assert.equal(bug.fix.status, 'merged', bug.fix.error)
  assert.equal(bug.fix.baseBranch, 'main')
  assert.equal(await git('branch', '--show-current'), 'feature/cart')
  assert.equal(await git('show', 'main:README.md'), '修复完成')
  assert.equal(await git('show', 'feature/cart:README.md'), '当前分支内容')
  assert.equal(await git('rev-parse', 'main'), bug.fix.appliedCommitSha)
})

test('任务运行时切换分支或检出游离 HEAD 仍只更新配置的基线', async t => {
  const { add, git, send, turns } = await taskFixture(t, async spec => {
    await writeFile(path.join(spec.cwd, 'README.md'), '仅工作区修改' + turns.length)
    if (turns.length === 1) await git('switch', '-c', 'another')
  })
  const original = await git('rev-parse', 'HEAD')
  const bug = add('切换分支')
  await send(bug, '改说明')
  assert.equal(bug.fix.status, 'merged', bug.fix.error)
  assert.equal(await git('rev-parse', 'main'), bug.fix.appliedCommitSha)
  assert.equal(await git('rev-parse', 'another'), original)
  await git('switch', '--detach')
  await send(add('游离'), '修改')
  assert.equal(await git('rev-parse', 'HEAD'), original)
  assert.equal(await git('show', 'main:README.md'), '仅工作区修改2')
})

test('自动修复立即启动所选缺陷的独立对话，排队时也可查看请求', async t => {
  const { add, record, fixer, request, turns } = await taskFixture(t, async spec => {
    await writeFile(path.join(spec.cwd, spec.conversation.id + '.txt'), '完成')
  })
  const bugs = [add('缺陷甲'), add('缺陷乙')]
  const other = add('未选中')
  const view = bug => fixer.conversation(request, bug.key, bug.conversationId)
  const state = await fixer.startBatch(request, { keys: bugs.map(bug => bug.key), parallel: 1 })
  try {
    assert.ok(state.batch.queuedKeys.includes(bugs[1].key))
    assert.equal((await view(bugs[1])).queued, true)
    for (const bug of bugs) {
      assert.deepEqual((await view(bug)).messages[0], { role: 'user', text: '自动修复：' + bug.title })
    }
    assert.deepEqual((await view(other)).messages, [])
  } finally {
    await record.runtime.batchPromise
  }
  assert.deepEqual(turns.map(spec => spec.conversation.id), bugs.map(bug => bug.conversationId))
  assert.equal(new Set(turns.map(spec => spec.cwd)).size, 2)
  assert.equal((await view(bugs[1])).queued, false)
})

test('批量修复要求明确选择基线，不能自动使用检出的分支', async t => {
  const { add, git, record, fixer, request } = await taskFixture(t, async spec => {
    await writeFile(path.join(spec.cwd, 'release.txt'), '本地提交')
  })
  record.settings.baseBranch = ''
  await git('switch', '-c', 'v1.2.3.4')
  const bug = add('修复发布版')
  await assert.rejects(fixer.startBatch(request), /设置.*基线分支/)
  await fixer.updateSettings(request, { baseBranch: 'v1.2.3.4' })
  await fixer.startBatch(request)
  await record.runtime.batchPromise
  assert.equal(bug.fix.status, 'merged', bug.fix.error)
  assert.equal(await git('show', 'v1.2.3.4:release.txt'), '本地提交')
  assert.equal(await git('rev-list', '--count', 'main'), '1')
  const data = await fixer.conversation(request, bug.key, bug.conversationId)
  assert.equal(data.baseBranch, 'v1.2.3.4')
  assert.equal(data.landed, await git('rev-parse', 'HEAD'))
})

test('并发任务有冲突时仅保留待合入提交，实际分支无冲突标记', async t => {
  const { add, git, send, turns } = await taskFixture(t, async spec => {
    await until(() => turns.length >= 2)
    await writeFile(path.join(spec.cwd, 'README.md'), spec.conversation.id)
  })
  const bugs = [add('同文件 A'), add('同文件 B')]
  await Promise.all(bugs.map(bug => send(bug, '修改')))
  assert.deepEqual(bugs.map(bug => bug.fix.status).sort(), ['merged', 'pending'])
  const pending = bugs.find(bug => bug.fix.status === 'pending').fix
  assert.match(pending.error, /冲突文件.*README.md/)
  assert.equal(await git('rev-parse', pending.branch), pending.commitSha)
  assert.ok(existsSync(pending.worktree))
  assert.doesNotMatch(await git('worktree', 'list'), /pick-/)
  assert.equal(await git('show', 'main:README.md'), bugs.find(bug => bug.fix.status === 'merged').conversationId)
  assert.equal(await git('status', '--porcelain'), '')
})

test('修复中发送消息后在同一工作区续修，并保留每轮 AI 回复和用户补充', async t => {
  const repo = await makeTempRepo()
  t.after(repo.dispose)
  const ctx = stubContext()
  const turns = []
  const startActivation = spec => {
    turns.push(spec)
    spec.onMessage('prompt', spec.prompt[0].text)
    if (turns.length === 1) {
      spec.onMessage('assistant', '已定位到结算函数')
      return {
        result: new Promise(resolve => spec.signal.addEventListener('abort', () => resolve({ stopReason: 'aborted' }))),
        dispose: async () => {},
      }
    }
    const structured = { status: 'needs_confirmation', summary: '待确认', detail: '请确认金额' }
    spec.onMessage('assistant', JSON.stringify(structured))
    return { result: Promise.resolve({ structured }), dispose: async () => {} }
  }
  ctx.get = name => name === 'agents' ? { get: () => ({}) } : { startActivation }
  const store = new RepoStore({ ctx })
  const fixer = new Fixer({ ctx, store, autoBrief: false })
  const request = { cwd: repo.root, sessionId: 'desktop' }
  const record = await fixer.recordFor(request)
  record.settings.baseBranch = 'main'
  const bug = store.appendTextDefect(record, { title: '结算错误' })
  const { key, conversationId } = bug
  const input = { key, conversationId, mode: 'continue', text: '注意空列表' }
  await fixer.startSingle(request, key)
  await until(() => turns.length === 1)
  await assert.rejects(fixer.continueFix(request, key, input.text, [], 'removed'), /缺陷已变更/)
  await fixer.sendMessage(request, { ...input, mode: 'steer' })
  await until(() => !record.runtime.active.size && !record.runtime.waiters.size)
  assert.equal(bug.fix.status, 'question')
  await fixer.sendMessage(request, { ...input, text: '空列表为零' })
  await until(() => !record.runtime.active.size && !record.runtime.waiters.size)
  await record.saveChain
  assert.equal(turns.length, 3)
  assert.equal(new Set(turns.map(spec => spec.cwd)).size, 1)
  assert.match(turns[2].prompt[0].text, /已定位到结算函数/)
  assert.match(turns[2].prompt[0].text, /注意空列表/)
  assert.match(turns[2].prompt[0].text, /空列表为零/)
  const { messages } = await readConversation(repo.root, bug)
  assert.deepEqual(messages.filter(m => m.role === 'user').map(m => m.text), ['注意空列表', '空列表为零'])
  assert.deepEqual(messages.filter(m => m.role === 'user').map(m => m.source), [undefined, undefined])
  assert.equal(messages.filter(m => m.role === 'assistant').length, 3)
})

test('文件占用导致自动编译失败不标修复失败，worktree 提交跳过 bin 下 dll，手动完成后 cherry-pick 到当前分支', async t => {
  const repo = await makeTempRepo()
  t.after(repo.dispose)
  const ctx = stubContext()
  ctx.get = name => name === 'agents' ? { get: () => ({}) } : {
    startActivation(spec) {
      return {
        result: (async () => {
          await mkdir(path.join(spec.cwd, 'src'), { recursive: true })
          await mkdir(path.join(spec.cwd, 'bin', 'Debug'), { recursive: true })
          await writeFile(path.join(spec.cwd, 'src', 'fix.js'), 'export const step = 1\n')
          await writeFile(path.join(spec.cwd, 'bin', 'Debug', 'App.dll'), 'binary-dll')
          return {
            structured: {
              status: 'failed',
              summary: '代码已改但编译被占用',
              detail: 'MSB3021: 无法复制 App.dll，文件被占用导致自动编译失败',
              verification: '自动编译失败：文件被占用',
            },
          }
        })(),
        dispose: async () => {},
      }
    },
  }
  const store = new RepoStore({ ctx })
  const fixer = new Fixer({ ctx, store, autoBrief: false })
  const request = { cwd: repo.root, sessionId: 'desktop' }
  const record = await fixer.recordFor(request)
  record.settings.baseBranch = 'main'
  const bug = store.appendTextDefect(record, { title: '修复编译被占用场景' })
  const git = async (...args) => (await runCommand('git', args, repo.root)).stdout.trim()

  await fixer.sendMessage(request, { key: bug.key, conversationId: bug.conversationId, mode: 'start', text: '开始修复' })
  await until(() => !record.runtime.active.has(bug.key) && !record.runtime.waiters.has(bug.key))
  await record.saveChain

  assert.equal(bug.fix.status, 'question', '文件占用导致编译失败不应标记为 failed')
  assert.ok(bug.fix.worktree && bug.fix.worktree !== repo.root)
  assert.ok(bug.fix.commitSha, 'worktree 内的代码改动应已提交')
  const wtFiles = (await git('show', '--name-only', '--pretty=format:', bug.fix.commitSha)).split(/\r?\n/).filter(Boolean)
  assert.deepEqual(wtFiles, ['src/fix.js'])
  assert.equal(await git('rev-list', '--count', 'main'), '1', '未手动完成前不应合入当前分支')

  // 主仓库存在 bin/obj 构建产物时也不应阻塞 cherry-pick 合入
  await mkdir(path.join(repo.root, 'bin', 'Debug'), { recursive: true })
  await writeFile(path.join(repo.root, 'bin', 'Debug', 'Running.dll'), 'locked-dll')

  // 用户在 worktree 中继续手动修改并新增文件，同时产生 bin 下 dll
  await writeFile(path.join(bug.fix.worktree, 'src', 'fix.js'), 'export const step = 2\n')
  await writeFile(path.join(bug.fix.worktree, 'src', 'manual.js'), 'export const manual = true\n')
  await mkdir(path.join(bug.fix.worktree, 'bin', 'Release'), { recursive: true })
  await writeFile(path.join(bug.fix.worktree, 'bin', 'Release', 'Tool.dll'), 'release-dll')

  await fixer.markFixed(request, bug.key)
  assert.equal(bug.fix.status, 'merged')
  assert.equal(bug.fix.appliedBy, 'manual')
  assert.equal(await git('rev-parse', 'main'), bug.fix.appliedCommitSha)
  assert.equal(await git('show', 'main:src/fix.js'), 'export const step = 2')
  assert.equal(await git('show', 'main:src/manual.js'), 'export const manual = true')
  const landedFiles = (await git('show', '--name-only', '--pretty=format:', 'HEAD')).split(/\r?\n/).filter(Boolean)
  assert.deepEqual(landedFiles.sort(), ['src/fix.js', 'src/manual.js'])
})

test('关闭自动合入且基线分支未检出时，worktree 手动提交完成后仍 cherry-pick 到设置的基线分支', async t => {
  const repo = await makeTempRepo()
  t.after(repo.dispose)
  const git = async (...args) => (await runCommand('git', args, repo.root)).stdout.trim()
  await git('branch', 'release/v1')
  await git('switch', '-c', 'other')

  const ctx = stubContext()
  ctx.get = name => name === 'agents' ? { get: () => ({}) } : {
    startActivation(spec) {
      return {
        result: (async () => {
          await writeFile(path.join(spec.cwd, 'fix-release.txt'), 'from-ai\n')
          return { structured: { status: 'needs_confirmation', summary: '待确认', detail: '请确认' } }
        })(),
        dispose: async () => {},
      }
    },
  }
  const store = new RepoStore({ ctx })
  const fixer = new Fixer({ ctx, store, autoBrief: false })
  const request = { cwd: repo.root, sessionId: 'desktop' }
  const record = await fixer.recordFor(request)
  await fixer.updateSettings(request, { autoApply: false, baseBranch: 'release/v1' })
  const bug = store.appendTextDefect(record, { title: '发布分支手动修复' })

  await fixer.sendMessage(request, { key: bug.key, conversationId: bug.conversationId, mode: 'start', text: '修复' })
  await until(() => !record.runtime.active.has(bug.key) && !record.runtime.waiters.has(bug.key))
  await record.saveChain
  assert.equal(bug.fix.baseBranch, 'release/v1')
  assert.ok(bug.fix.commitSha)

  // 用户在 worktree 中手动再提交一次
  await writeFile(path.join(bug.fix.worktree, 'manual-extra.txt'), 'manual\n')
  await runCommand('git', ['add', 'manual-extra.txt'], bug.fix.worktree)
  await runCommand('git', ['-c', 'user.name=User', '-c', 'user.email=user@localhost', 'commit', '-m', 'manual tweak'], bug.fix.worktree)

  await fixer.markFixed(request, bug.key)
  assert.equal(bug.fix.status, 'merged')
  assert.equal(await git('show', 'release/v1:fix-release.txt'), 'from-ai')
  assert.equal(await git('show', 'release/v1:manual-extra.txt'), 'manual')
  assert.equal(await git('rev-list', '--count', 'other'), '1', '不应改动非基线分支')
})

test('确认重新修复后初始化对话详情上下文，清空旧消息/线程/用量与对话附件并保留缺陷自身附件', async t => {
  const repo = await makeTempRepo()
  t.after(repo.dispose)
  const turns = []
  const oldThreadId = '11111111-1111-4111-8111-111111111111'
  const newThreadId = '22222222-2222-4222-8222-222222222222'
  const ctx = stubContext()
  ctx.get = name => name === 'agents' ? { get: () => ({}) } : {
    startActivation(spec) {
      const index = turns.length
      turns.push(spec)
      return {
        childId: index === 0 ? oldThreadId : newThreadId,
        name: 'codex',
        result: (async () => {
          await spec.conversation.onThread(index === 0 ? oldThreadId : newThreadId)
          if (index === 0) {
            spec.conversation.onContext({ usedTokens: 12000, maxTokens: 200000 })
            return {
              structured: {
                status: 'needs_confirmation',
                cause: '旧根因说明',
                change: '旧改动说明',
                summary: '旧摘要',
                detail: '旧回复内容，需要确认',
              },
            }
          }
          return {
            structured: {
              status: 'needs_confirmation',
              summary: '新一轮摘要',
              detail: '新一轮回复内容',
            },
          }
        })(),
        dispose: async () => {},
      }
    },
  }
  const store = new RepoStore({ ctx })
  const fixer = new Fixer({ ctx, store, autoBrief: false })
  const request = { cwd: repo.root, sessionId: 'desktop' }
  const record = await fixer.recordFor(request)
  await fixer.updateSettings(request, { autoApply: false, baseBranch: 'main' })
  const bug = store.appendTextDefect(record, { title: '重修清空上下文测试' })
  await fixer.saveBugImages(repo.root, bug, [{
    name: 'defect.png',
    mime: 'image/png',
    dataBase64: Buffer.from('pngdata').toString('base64'),
  }])
  assert.equal(bug.fix.attachments.length, 1)
  const defectAttachmentPath = bug.fix.attachments[0].path
  const oldConversationId = bug.conversationId

  await fixer.setConversationAccess(request, { key: bug.key, conversationId: oldConversationId, access: 'full' })
  await fixer.sendMessage(request, {
    key: bug.key,
    conversationId: oldConversationId,
    mode: 'start',
    text: '第一轮提问',
    files: [{ name: 'chat-note.txt', dataBase64: Buffer.from('hello').toString('base64') }],
  })
  await until(() => !record.runtime.active.has(bug.key) && !record.runtime.waiters.has(bug.key))
  await record.saveChain

  const oldLogPath = path.join(repo.root, '.codex-git-bugfix', 'conversations', oldConversationId + '.jsonl')
  const chatAttachment = bug.fix.attachments.find(att => att.path.includes(`/attachments/${oldConversationId}/`))
  assert.ok(existsSync(oldLogPath))
  assert.ok(chatAttachment)
  assert.ok(existsSync(path.join(repo.root, chatAttachment.path)))
  const beforeView = await fixer.conversation(request, bug.key, oldConversationId)
  assert.equal(beforeView.threadId, oldThreadId)
  assert.equal(beforeView.contextUsage.usedTokens, 12000)
  assert.ok(beforeView.messages.some(m => m.text.includes('第一轮提问')))

  await fixer.retry(request, bug.key)
  await until(() => turns.length === 2 && !record.runtime.active.has(bug.key) && !record.runtime.waiters.has(bug.key))
  await record.saveChain

  assert.notEqual(bug.conversationId, oldConversationId)
  assert.equal(existsSync(oldLogPath), false)
  assert.equal(existsSync(path.join(repo.root, chatAttachment.path)), false)
  assert.deepEqual(bug.fix.attachments.map(att => att.path), [defectAttachmentPath])
  assert.ok(existsSync(path.join(repo.root, defectAttachmentPath)))
  assert.equal(bug.conversationAccess, null)
  assert.equal(turns[1].conversation.threadId, '')
  assert.deepEqual(bug.fix.guidance, [])
  assert.equal(existsSync(path.dirname(path.join(repo.root, chatAttachment.path))), false)
  await turns[0].conversation.onThread(oldThreadId)
  turns[0].onMessage('assistant', '上一轮迟到回复')
  assert.equal(bug.desktopThreadId, newThreadId)
  assert.doesNotMatch(turns[1].prompt[0].text, /第一轮提问|旧回复内容|旧根因说明|旧改动说明|chat-note\.txt/)

  await assert.rejects(fixer.conversation(request, bug.key, oldConversationId), { code: 'unknown-bug' })
  const afterView = await fixer.conversation(request, bug.key, bug.conversationId)
  assert.equal(afterView.threadId, newThreadId)
  assert.equal(afterView.contextUsage?.usedTokens ?? null, null)
  assert.equal(afterView.messages.some(m => /第一轮提问|旧回复内容|旧根因说明|旧改动说明/.test(m.text)), false)
  assert.ok(afterView.messages.some(m => m.text.includes('新一轮回复内容')))
})

test('丢弃修复后初始化对话详情上下文，清空旧消息/线程/用量/权限与引导', async t => {
  const repo = await makeTempRepo()
  t.after(repo.dispose)
  const oldThreadId = '33333333-3333-4333-8333-333333333333'
  const ctx = stubContext()
  ctx.get = name => name === 'agents' ? { get: () => ({}) } : {
    startActivation(spec) {
      return {
        childId: oldThreadId,
        name: 'codex',
        result: (async () => {
          await spec.conversation.onThread(oldThreadId)
          spec.conversation.onContext({ usedTokens: 9800, maxTokens: 200000 })
          return {
            structured: {
              status: 'needs_confirmation',
              cause: '待丢弃根因',
              change: '待丢弃改动',
              summary: '待丢弃摘要',
              detail: '待丢弃的回复详情',
            },
          }
        })(),
        dispose: async () => {},
      }
    },
  }
  const store = new RepoStore({ ctx })
  const fixer = new Fixer({ ctx, store, autoBrief: false })
  const request = { cwd: repo.root, sessionId: 'desktop' }
  const record = await fixer.recordFor(request)
  await fixer.updateSettings(request, { autoApply: false, baseBranch: 'main' })
  const bug = store.appendTextDefect(record, { title: '丢弃清空上下文测试' })
  const oldConversationId = bug.conversationId

  await fixer.saveBugImages(repo.root, bug, [{ name: 'kept.png', mime: 'image/png', dataBase64: 'YQ==' }])
  const kept = bug.fix.attachments[0]
  await fixer.setConversationAccess(request, { key: bug.key, conversationId: oldConversationId, access: 'auto' })
  await fixer.sendMessage(request, {
    key: bug.key,
    conversationId: oldConversationId,
    mode: 'start',
    text: '丢弃前的提问',
    files: [{ name: 'remove.txt', dataBase64: 'Yg==' }],
  })
  await until(() => !record.runtime.active.has(bug.key) && !record.runtime.waiters.has(bug.key))
  await record.saveChain

  const oldLogPath = path.join(repo.root, '.codex-git-bugfix', 'conversations', oldConversationId + '.jsonl')
  assert.ok(existsSync(oldLogPath))
  assert.equal(bug.fix.guidance.length, 1)

  const chatDir = path.dirname(path.join(repo.root, bug.fix.attachments[1].path))
  assert.ok(existsSync(chatDir))
  Object.assign(bug.fix, { appliedAt: 42, mergedAt: 45, appliedBy: 'auto', appliedWithoutCommit: true })
  await fixer.discard(request, bug.key)
  assert.equal(existsSync(chatDir), false)
  assert.deepEqual(bug.fix.attachments, [kept])
  assert.ok(existsSync(path.join(repo.root, kept.path)))
  assert.equal(bug.fix.appliedAt + bug.fix.mergedAt, 0)
  assert.equal(bug.fix.appliedBy, '')
  assert.equal(bug.fix.appliedWithoutCommit, false)
  assert.deepEqual(bug.fix.checkoutBaseline, [])
  await assert.rejects(fixer.discard(request, bug.key, oldConversationId), { code: 'unknown-bug' })

  assert.notEqual(bug.conversationId, oldConversationId)
  assert.equal(existsSync(oldLogPath), false)
  assert.equal(bug.desktopThreadId, '')
  assert.equal(bug.contextUsage, null)
  assert.equal(bug.conversationAccess, null)
  assert.deepEqual(bug.fix.guidance, [])
  assert.equal(bug.fix.status, 'idle')

  await assert.rejects(fixer.conversation(request, bug.key, oldConversationId), { code: 'unknown-bug' })
  const afterView = await fixer.conversation(request, bug.key, bug.conversationId)
  assert.equal(afterView.mode, 'start')
  assert.equal(afterView.threadId, '')
  assert.equal(afterView.contextUsage, null)
  assert.deepEqual(afterView.messages, [])
})

test('撤回重修仅在撤回成功后轮换会话，清理聊天附件并保留缺陷图片', async t => {
  const { add, root, record, request, fixer, git } = await taskFixture(t, async () => {})
  const bug = add('旧版已合入')
  const { key, conversationId } = bug
  const worktree = path.join(root, '.codex-git-bugfix', 'branches', 'review')
  await git('worktree', 'add', '-b', 'bugfix/review', worktree, 'main')
  await writeFile(path.join(worktree, 'README.md'), '待撤回')
  await git('-C', worktree, '-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-am', 'review')
  record.integration = { status: 'active', branch: 'bugfix/review', baseBranch: 'main', worktree }
  await fixer.saveBugImages(root, bug, [{ name: 'keep.png', mime: 'image/png', dataBase64: 'YQ==' }])
  const kept = bug.fix.attachments[0]
  await fixer.attachChatFiles(record, bug, [{ name: 'remove.txt', dataBase64: 'Yg==' }], '说明', 'start')
  const chatDir = path.dirname(path.join(root, bug.fix.attachments[1].path))
  await appendMessage(root, bug, 'user', '旧会话')
  const log = path.join(root, '.codex-git-bugfix', 'conversations', conversationId + '.jsonl')
  Object.assign(bug, { desktopThreadId: conversationId, conversationAccess: 'full', contextUsage: { usedTokens: 42 } })
  Object.assign(bug.fix, { status: 'applied', appliedCommitSha: await git('rev-parse', 'bugfix/review'),
    cause: '旧原因', change: '旧改动', guidance: [{ text: '旧引导' }], checkoutBaseline: [['x', 'y']] })
  await writeFile(path.join(worktree, 'README.md'), '未提交')
  await assert.rejects(fixer.withdraw(request, key), { code: 'integration-busy' })
  assert.equal(bug.conversationId, conversationId)
  assert.ok(existsSync(log) && existsSync(chatDir))
  await git('-C', worktree, 'restore', 'README.md')
  const state = await fixer.withdraw(request, key, conversationId)
  assert.equal(state.counts.idle, 1)
  assert.equal(await git('rev-parse', 'bugfix/review'), await git('rev-parse', 'main'))
  assert.notEqual(bug.conversationId, conversationId)
  assert.equal(existsSync(log), false)
  assert.equal(existsSync(chatDir), false)
  assert.deepEqual(bug.fix.attachments, [kept])
  assert.ok(existsSync(path.join(root, kept.path)))
  assert.deepEqual([bug.desktopThreadId, bug.contextUsage, bug.conversationAccess], ['', null, null])
  assert.deepEqual(bug.fix.guidance, [])
  assert.deepEqual(bug.fix.checkoutBaseline, [])
  await assert.rejects(fixer.conversation(request, key, conversationId), { code: 'unknown-bug' })
  assert.deepEqual((await fixer.conversation(request, key, bug.conversationId)).messages, [])
})

test('修复中、排队和冲突时拒绝重置并保留旧会话', async t => {
  const { add, root, record, request, fixer } = await taskFixture(t, async () => {})
  const bug = add('保护状态')
  const { key, conversationId } = bug
  await appendMessage(root, bug, 'user', '保留')
  for (const block of ['active', 'waiters', 'merge']) {
    if (block === 'merge') record.merge = { key }
    else record.runtime[block] = new Map([[key, {}]])
    for (const action of ['retry', 'discard', 'withdraw']) {
      await assert.rejects(fixer[action](request, key), /修复|冲突/)
      assert.equal(bug.conversationId, conversationId)
      assert.equal((await readConversation(root, bug)).messages[0].text, '保留')
    }
    if (block === 'merge') record.merge = null
    else record.runtime[block].clear()
  }
})

test('旧版已丢弃的残留会话允许再次确认清理，加载和取消不改动原日志', async t => {
  const repo = await makeTempRepo()
  t.after(repo.dispose)
  const ctx = stubContext()
  const store = new RepoStore({ ctx })
  const { record } = await store.ensure(repo.root)
  const bug = store.appendTextDefect(record, { title: '旧版停止后已丢弃' })
  const other = store.appendTextDefect(record, { title: '普通待修复' })
  await appendMessage(repo.root, bug, 'error', '修复已被停止')
  await appendMessage(repo.root, other, 'assistant', '保留此回复')
  bug.fix.discardedAt = Date.now()
  await store.save(record)
  const fixer = new Fixer({ ctx, store: new RepoStore({ ctx }), autoBrief: false })
  const request = { cwd: repo.root, sessionId: 'desktop' }
  const { bugs } = await fixer.recordFor(request)
  assert.equal(bugs[0].fix.hasDiscardedConversation, true)
  assert.ok(!bugs[1].fix.hasDiscardedConversation)
  assert.equal((await fixer.conversation(request, bug.key, bug.conversationId)).messages[0].text, '修复已被停止')
  await fixer.discard(request, bug.key, bug.conversationId)
  const restored = (await new RepoStore({ ctx }).ensure(repo.root)).record
  assert.ok(!restored.bugs[0].fix.hasDiscardedConversation)
  assert.notEqual(restored.bugs[0].conversationId, bug.conversationId)
  assert.deepEqual((await readConversation(repo.root, restored.bugs[0])).messages, [])
  assert.equal((await readConversation(repo.root, restored.bugs[1])).messages[0].text, '保留此回复')
})
