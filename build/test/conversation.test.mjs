import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { makeTempRepo, runCommand, stubContext } from './helpers.mjs'
import { publicMessage } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/codex.js'
import { Fixer } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/fixer.js'
import { RepoStore, snapshot } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/state.js'
import { appendMessage, readConversation } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/conversation.js'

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

test('对话详情只返回公开正文，实时命令随任务变化，不重放历史命令', async t => {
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
  for (const role of ['cli', 'prompt', 'brief', 'tool', 'system', 'reasoning', 'change']) {
    await appendMessage(repo.root, bug, role, '隐藏内容')
  }
  await appendMessage(repo.root, bug, 'assistant', JSON.stringify({
    status: 'needs_confirmation', summary: '摘要', cause: '原因', detail: '请确认金额', verification: '未验证',
  }))
  const first = await read()
  assert.deepEqual(first.messages, [{ role: 'assistant', text: '请确认金额' }])
  assert.equal(first.runningTool, '')
  let resolve
  const promise = new Promise(done => { resolve = done })
  let emit
  ctx.get = name => name === 'agents' ? { get: () => ({}) } : ({ startActivation(spec) {
    emit = spec.onMessage
    emit('assistant', '我先检查结算逻辑。')
    emit('tool', 'git status', 'a')
    emit('tool', 'git diff', 'b')
    return { result: promise, dispose: async () => {} }
  } })
  await fixer.sendMessage(request, { key, conversationId, text: '继续', mode: 'start' })
  await until(() => !!emit)
  const update = await read(first.version)
  assert.equal(update.append, true)
  assert.deepEqual(update.messages.map(m => m.text), ['继续', '我先检查结算逻辑。'])
  assert.equal(update.runningTool, 'git diff')
  emit('tool-end', '', 'b')
  const running = await read(update.version)
  assert.equal(running.messages, undefined)
  assert.equal(running.runningTool, 'git status')
  emit('tool-end', '', 'a')
  assert.equal((await read(update.version)).runningTool, '')
  emit('tool', 'git log', 'c')
  resolve({ structured: { status: 'answered', detail: '已检查。' } })
  for (let i = 0; i < 100 && record.runtime.active.size; i++) await sleep(20)
  const done = await read()
  assert.equal(done.mode, 'continue')
  assert.equal(done.runningTool, '')
  assert.deepEqual(done.messages.map(m => m.text), ['请确认金额', '继续', '我先检查结算逻辑。', '已检查。'])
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
    assert.notEqual(bug.fix.worktree, root)
  }
  assert.notEqual(a.fix.worktree, b.fix.worktree)
  assert.notEqual(a.fix.branch, b.fix.branch)
  assert.notEqual(turns[0].conversation.id, turns[1].conversation.id)
  await assert.rejects(readFile(path.join(a.fix.worktree, 'B.txt')), /ENOENT/)
  await assert.rejects(readFile(path.join(b.fix.worktree, 'A.txt')), /ENOENT/)
  const first = a.fix.worktree
  await send(a, 'A2')
  assert.equal(a.fix.status, 'merged', a.fix.error)
  assert.equal(first, a.fix.worktree)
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
  assert.equal(bug.fix.status, 'applied', bug.fix.error)
  await fixer.integrate(request)
  assert.equal(await git('show', 'main:README.md'), value)
})

test('即使设置里保存了 main，也只从项目当前分支创建任务并在该分支提交', async t => {
  const { record, add, git, send, fixer, request, root } = await taskFixture(t, async spec => {
    assert.equal((await readFile(path.join(spec.cwd, 'README.md'), 'utf8')).trim(), '当前分支内容')
    await writeFile(path.join(spec.cwd, 'README.md'), '修复完成')
  })
  assert.equal(record.settings.baseBranch, 'main')
  await git('switch', '-c', 'feature/cart')
  await writeFile(path.join(root, 'README.md'), '当前分支内容')
  await git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-am', 'feature')
  assert.equal((await fixer.getState(request)).settings.baseBranch, 'feature/cart')
  const bug = add('购物车任务')
  await send(bug, '修改')
  assert.equal(bug.fix.status, 'merged', bug.fix.error)
  assert.equal(bug.fix.baseBranch, 'feature/cart')
  assert.equal(await git('branch', '--show-current'), 'feature/cart')
  assert.equal(await git('show', 'main:README.md'), '# fixture')
  assert.equal(await git('show', 'feature/cart:README.md'), '修复完成')
  assert.equal(await git('rev-parse', 'HEAD'), bug.fix.appliedCommitSha)
})

test('任务运行时切换分支不会向任一项目分支写入，游离 HEAD 下禁止自动提交', async t => {
  const { add, git, send, turns } = await taskFixture(t, async spec => {
    await writeFile(path.join(spec.cwd, 'README.md'), '仅工作区修改')
    await git('switch', '-c', 'another')
  })
  const original = await git('rev-parse', 'HEAD')
  const bug = add('切换分支')
  await send(bug, '改说明')
  assert.equal(bug.fix.status, 'pending', bug.fix.error)
  assert.match(bug.fix.error, /切换/)
  assert.equal(await git('rev-parse', 'main'), original)
  assert.equal(await git('rev-parse', 'another'), original)
  assert.equal(await git('show', bug.fix.commitSha + ':README.md'), '仅工作区修改')
  await git('switch', '--detach')
  await assert.rejects(send(add('游离'), '修改'), /检出本地分支/)
  assert.equal(turns.length, 1)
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

test('批量修复默认跟随检出的发布分支，无需预设分支名', async t => {
  const { add, git, record, fixer, request } = await taskFixture(t, async spec => {
    await writeFile(path.join(spec.cwd, 'release.txt'), '本地提交')
  })
  record.settings.baseBranch = ''
  await git('switch', '-c', 'v1.2.3.4')
  const bug = add('修复发布版')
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
  assert.match(bugs.find(bug => bug.fix.status === 'pending').fix.error, /冲突/)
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
