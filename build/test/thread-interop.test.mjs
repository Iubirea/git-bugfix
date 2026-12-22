import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { appendFile, mkdir, readFile, writeFile, utimes } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import { makeTempRepo } from './helpers.mjs'
import { replyItem, until } from './interop-helpers.mjs'
import { serve } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'
import { codexBin, cliEnv } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/codex.js'
import { CodexSessionClient, clientBusy } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/codex-client.js'
import { runInteractive } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/interactive.js'
import { threadMessages, threadPage } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/conversation.js'

test('线程投影按 item 去重，增量替换流式回答，只输出公开步骤', () => {
  const turn = { id: 't', items: [
    { type: 'userMessage', id: 'a', content: [{ type: 'text', text: '提问' }, { type: 'image', url: 'private' }] },
    { type: 'reasoning', id: 'r', text: 'private' },
    { type: 'commandExecution', id: 'c', command: 'git status', aggregatedOutput: 'private', status: 'inProgress' },
    { type: 'agentMessage', id: 'm', text: '回' },
  ] }
  const first = threadMessages('id', [turn])
  assert.equal(first.messages.length, 3)
  assert.ok(!JSON.stringify(first).includes('private'))
  const live = { turnId: 't', items: new Map([
    ['c', { ...turn.items[2], status: 'completed', exitCode: 0 }],
    ['m', { ...turn.items[3], text: '回答' }],
  ]) }
  const next = threadMessages('id', [turn], live)
  const page = threadPage(next, first.version, first)
  assert.equal(page.replaceFrom, 1)
  assert.equal(page.messages[0].status, 'completed')
  assert.equal(page.messages[1].text, '回答')
  assert.deepEqual(threadPage(next, next.version), { version: next.version })
})

test('同一线程等待文件事件，生成中隐藏临时中断，真实停止仍可见', async t => {
  const repo = await makeTempRepo()
  t.after(() => repo.dispose())
  const home = path.join(repo.root, '.git')
  await mkdir(path.join(home, 'sessions'))
  const file = path.join(home, 'sessions', 'rollout-id.jsonl')
  const event = type => JSON.stringify({ type: 'event_msg', payload: { type, turn_id: 'current' } }) + '\n'
  await writeFile(file, event('task_started'))
  const client = new CodexSessionClient({ env: { CODEX_HOME: home } })
  t.after(() => client.close())
  const turns = ['prior', 'current'].map(id => ({ id, status: 'interrupted', items: [] }))
  client.request = async (method, params) => {
    if (method === 'thread/read') return { thread: { id: 'id', cwd: repo.root, path: file } }
    if (method === 'thread/queue/list') return { data: [] }
    return { data: params.limit === 1 ? turns.slice(-1) : turns }
  }
  const current = await client.read('id', repo.root)
  assert.equal(current.busy, true)
  assert.equal(current.messages.length, 1)
  const waiting = client.waitForChange('id', current.version)
  const alsoWaiting = client.waitForChange('id', current.version)
  assert.equal(client.waiters.size, 1)
  await appendFile(file, event('turn_aborted'))
  await Promise.all([waiting, alsoWaiting])
  assert.equal(client.waiters.size, 0)
  const stopped = await client.read('id', repo.root)
  assert.equal(stopped.busy, false)
  assert.equal(stopped.messages.length, 2)
})

test('客户端长时间等待文件审批时保持运行，仅同步路径，结束或撤销后清除提示', async t => {
  const repo = await makeTempRepo()
  t.after(() => repo.dispose())
  const home = path.join(repo.root, '.git')
  await mkdir(path.join(home, 'sessions'))
  const file = path.join(home, 'sessions', 'rollout-id.jsonl')
  const event = (type, payload) => JSON.stringify({ type, payload }) + '\n'
  await writeFile(file, event('event_msg', { type: 'task_started', turn_id: 't' }) +
    event('response_item', { type: 'custom_tool_call', call_id: 'patch', name: 'exec',
      input: 'text(await tools.apply_patch(`*** Begin Patch\n*** Update File: Print/报表.cs\n@@\n+private\n*** End Patch`))' }))
  await utimes(file, 1, 1)
  const client = new CodexSessionClient({ env: { CODEX_HOME: home } })
  t.after(() => client.close())
  const thread = { id: 'id', cwd: repo.root, path: file, status: { type: 'notLoaded' } }
  const turn = { id: 't', status: 'interrupted', completedAt: null, items: [
    { id: 'c', type: 'commandExecution', command: 'dir', status: 'failed', aggregatedOutput: 'CreateProcessWithLogonW failed: 1920 private' },
  ] }
  client.request = async method => method === 'thread/read' ? { thread } : { data: method === 'thread/queue/list' ? [] : [turn] }
  const page = await client.read('id', repo.root)
  assert.equal(page.busy, true)
  assert.equal(page.sandboxFailure, true)
  assert.equal(page.approval.external, true)
  assert.equal(page.approval.inferred, true)
  assert.equal(page.approval.details, 'Print/报表.cs  +1 −0')
  assert.ok(!JSON.stringify([page.approval, page.messages]).includes('private'))
  assert.equal(page.messages.length, 1)
  await assert.rejects(client.assertIdle('id', repo.root), /客户端中运行/)
  await appendFile(file, event('response_item', { type: 'custom_tool_call_output', call_id: 'patch' }))
  assert.equal((await client.read('id', repo.root)).approval, undefined)
  thread.status = { type: 'active', activeFlags: ['waitingOnApproval'] }
  assert.equal((await client.read('id', repo.root)).approval.external, true)
  thread.status = { type: 'notLoaded' }
  await appendFile(file, event('event_msg', { type: 'turn_aborted', turn_id: 't' }))
  const stopped = await client.read('id', repo.root)
  assert.equal(stopped.busy, false)
  assert.equal(stopped.approval, undefined)
  assert.equal(stopped.messages.at(-1).text, '本轮已停止。')
})

test('共享连接仅展示当前线程当前轮次的流式消息，完成后以正式记录为准', async () => {
  const client = new CodexSessionClient({ env: {}, socket: 'shared' })
  const cwd = process.cwd()
  const turn = { id: 'turn', status: 'inProgress', items: [] }
  client.request = async method => {
    if (method === 'thread/read') return { thread: { id: 'id', cwd } }
    return { data: method === 'thread/queue/list' ? [] : [turn] }
  }
  const initial = await client.read('id', cwd)
  const waiting = client.waitForChange('id', initial.version)
  const notify = (method, params) => client.receive({ method, params: { threadId: 'id', ...params } })
  notify('turn/started', { turn })
  await waiting
  for (const params of [{ delta: '一' }, { threadId: 'other', delta: '错误' }, { turnId: 'old', delta: '错误' }, { delta: '二' }]) {
    notify('item/agentMessage/delta', { turnId: 'turn', itemId: 'm', ...params })
  }
  assert.deepEqual((await client.read('id', cwd)).messages.map(item => item.text), ['一二'])
  turn.status = 'completed'
  turn.items = [{ id: 'm', type: 'agentMessage', text: '一二三' }]
  notify('turn/completed', { turn })
  const result = await client.read('id', cwd)
  assert.equal(result.busy, false)
  assert.deepEqual(result.messages.map(item => item.text), ['一二三'])
})

test('详情和后台恢复失败均不分叉、不改绑、不重发', async () => {
  const client = new CodexSessionClient({ env: {}, socket: 'fixture' })
  client.assertIdle = async () => ({ thread: {}, facts: { settings: { access: 'read' } } })
  const calls = []
  let conflict = false
  client.request = async method => {
    calls.push(method)
    throw Object.assign(Error('无法恢复'), { writerConflict: conflict })
  }
  const conversation = { client, threadId: 'id', fromChat: true }
  const run = access => runInteractive({ conversation, access, input: 'test', signal: new AbortController().signal })
  await assert.rejects(run(), /无法恢复/)
  conflict = true
  conversation.fromChat = false
  await assert.rejects(run(), /无法恢复/)
  conversation.fromChat = true
  conversation.manageSkills = true
  await assert.rejects(run('read'), /无法恢复/)
  assert.deepEqual(calls, ['thread/resume', 'thread/resume', 'thread/resume'])
})

// Two real app-servers, isolated CODEX_HOME and a loopback Responses fixture.
// Opt in on machines with the native CLI, without needing a user account.
test('工作台与独立 Codex 进程双向同步，重启后续聊、复核和停止', { skip: !process.env.BUGFIX_TEST_CODEX }, async t => {
  const repo = await makeTempRepo()
  const home = path.join(repo.root, '.git', 'codex-home')
  await mkdir(home)
  let calls = 0, pause = false
  const http = createServer((req, res) => {
    req.resume()
    if (pause) return
    calls++
    const item = { type: 'message', id: 'msg' + calls, role: 'assistant', content: [{ type: 'output_text', text: '回复 ' + calls }] }
    replyItem(res, item)
  })
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve))
  await writeFile(path.join(home, 'config.toml'), [
    'model="gpt-5.4"', 'model_provider="fixture"', '[model_providers.fixture]', 'name="fixture"',
    'base_url="http://127.0.0.1:' + http.address().port + '/v1"', 'wire_api="responses"',
  ].join('\n'))
  const bin = codexBin()
  const make = () => new CodexSessionClient({ bin, env: { ...cliEnv(bin), CODEX_HOME: home, GIT_ALLOW_PROTOCOL: 'file' }, cwd: repo.root, socket: '' })
  const desktop = make()
  let url, worker
  const start = async () => {
    worker = make()
    const session = await serve(repo.root, undefined, { globalConfigDir: home, codexClient: worker })
    url = session.url
  }
  const api = async (route, body) => {
    const res = await fetch(url + 'api/git-bugfix/' + route, body ? { method: 'POST', body: JSON.stringify(body) } : {})
    const data = await res.json()
    assert.equal(data.ok, true, route + ' ' + data.error)
    return data
  }
  const shutdown = async () => {
    await until(async () => (await fetch(url + 'shutdown', { method: 'POST' })).ok)
    await delay(350)
  }
  t.after(async () => {
    desktop.close()
    if (url) {
      await api('stop', {}).catch(() => {})
      await shutdown().catch(() => {})
    }
    http.closeAllConnections()
    http.close()
    await repo.dispose()
  })
  await start()
  await api('settings', { baseBranch: 'main', autoApply: false })
  const { bug: { key, conversationId } } = await api('import-text', { content: '互通测试' })
  const target = { key, conversationId }
  const read = () => api('conversation?' + new URLSearchParams(target))
  const getBug = async () => (await api('state')).state.bugs[0]
  const idle = async () => until(async () => {
    const bug = await getBug()
    assert.notEqual(bug.fix.status, 'failed', bug.fix.error)
    return !['preparing', 'running'].includes(bug.fix.status) && bug
  })
  await api('message', { ...target, text: '第一条', mode: 'start' })
  const { desktopThreadId: threadId, threadCwd: cwd, fix } = await idle()
  assert.equal(fix.status, 'question')
  assert.equal(fix.worktree, cwd)
  assert.equal(existsSync(path.join(repo.root, '.codex-git-bugfix', 'conversations', conversationId + '.jsonl')), false)
  const first = await desktop.read(threadId, cwd)
  assert.deepEqual(first.messages.map(m => m.text), ['第一条', '回复 1'])
  const saved = JSON.parse(await readFile(path.join(repo.root, '.codex-git-bugfix', 'state.json')))
  assert.equal(saved.bugs[0].threadCwd, cwd)
  assert.equal(saved.bugs[0].desktopThreadId, threadId)
  const catalog = await api('models')
  const selected = catalog.models.find(model => model.supportedReasoningEfforts?.includes('low'))
  assert.ok(selected, '模型目录应包含测试模型')
  await api('thread-settings', { ...target, threadId, codexModel: selected.id, codexReasoningEffort: 'low' })
  assert.equal((await read()).threadSettings.effort, 'low')
  await delay(3400)
  assert.equal((await desktop.read(threadId, cwd)).settings.effort, 'low')
  await desktop.request('thread/resume', { threadId, cwd, excludeTurns: true })
  pause = true
  const { turn } = await desktop.request('turn/start', { threadId, input: [{ type: 'text', text: '客户端占用', text_elements: [] }] })
  const live = await until(async () => {
    const page = await read()
    return page.external && page.messages?.some(item => item.text === '客户端占用') && page
  })
  assert.ok(!live.messages.some(item => item.text === '本轮已停止。'))
  const snapshot = await getBug()
  assert.equal(snapshot.external, true)
  assert.equal(snapshot.fix.status, 'running')
  await assert.rejects(api('message', { ...target, text: '不能并发', mode: 'continue' }), /客户端中运行/)
  await desktop.request('turn/interrupt', { threadId, turnId: turn.id })
  await until(async () => !(await read()).external)
  pause = false
  await writeFile(path.join(cwd, 'from-client.txt'), '桌面改动')
  await desktop.request('turn/start', { threadId, input: [{ type: 'text', text: '第二条', text_elements: [] }], effort: 'high', serviceTier: 'priority' })
  const second = await until(async () => {
    const page = await read()
    return page.messages?.some(item => item.text === '回复 2') && !page.external && page
  })
  assert.equal(second.threadSettings.effort, 'high')
  assert.equal(second.threadSettings.serviceTier, 'priority')
  assert.equal(second.status, 'done')
  assert.ok((await getBug()).fix.files.some(file => file.path === 'from-client.txt'))
  desktop.close()
  await shutdown()
  await start()
  await api('message', { ...target, text: '第三条', mode: 'continue' })
  assert.equal((await idle()).desktopThreadId, threadId)
  assert.deepEqual((await desktop.read(threadId, cwd)).messages.map(m => m.text),
    ['第一条', '回复 1', '客户端占用', '本轮已停止。', '第二条', '回复 2', '第三条', '回复 3'])
  await api('merge', { key })
  const merged = await getBug()
  assert.equal(merged.fix.status, 'merged')
  assert.equal(merged.fix.worktree, cwd)
  assert.equal(await readFile(path.join(repo.root, 'from-client.txt'), 'utf8'), '桌面改动')
  pause = true
  await api('message', { ...target, text: '停止测试', mode: 'continue' })
  const turnId = await until(async () => (await read()).turnId)
  await api('interrupt', { ...target, turnId })
  assert.equal((await idle()).fix.status, 'stopped')
  await api('settings', { baseBranch: 'main', autoApply: true })
  await delay(3400)
  await desktop.request('thread/resume', { threadId, cwd, excludeTurns: true })
  await writeFile(path.join(cwd, 'from-client.txt'), '第二次客户端改动')
  pause = false
  await desktop.request('turn/start', { threadId, input: [{ type: 'text', text: '合入增量', text_elements: [] }] })
  await until(async () => (await read()).status === 'done')
  assert.equal(await readFile(path.join(repo.root, 'from-client.txt'), 'utf8'), '桌面改动')
  desktop.close()
  await api('merge', { key })
  assert.equal(await readFile(path.join(repo.root, 'from-client.txt'), 'utf8'), '第二次客户端改动')
  assert.equal((await getBug()).desktopThreadId, threadId)

  // Recreate the legacy stuck error without submitting the user's old text.
  await shutdown()
  const stateFile = path.join(repo.root, '.codex-git-bugfix', 'state.json')
  const prior = JSON.parse(await readFile(stateFile))
  Object.assign(prior.bugs[0].fix, { status: 'failed', error: clientBusy })
  await writeFile(stateFile, JSON.stringify(prior))
  await start()
  assert.equal((await read()).status, 'merged')
  await desktop.request('thread/resume', { threadId, cwd, excludeTurns: true })
  const before = calls
  // An existing desktop queue must remain visible and must never be replayed locally.
  await worker.request('thread/queue/add', {
    threadId, input: [{ type: 'text', text: '客户端保持打开', text_elements: [] }], clientUserMessageId: crypto.randomUUID(),
  })
  const queued = await until(async () => {
    const page = await read()
    return page.external && page.pendingClientMessage && page
  })
  assert.equal(queued.pendingClientMessage, '客户端保持打开')
  assert.equal(queued.status, 'queued')
  await assert.rejects(api('message', { ...target, text: '不能重复', mode: 'continue' }), /排队/)
  const updates = api('conversation?' + new URLSearchParams({ ...target, cursor: queued.version, wait: '1' }))
  await until(async () => worker.waiters.has(threadId))
  // Mirrors the desktop's codex://threads/wake handler on the actual owner.
  await desktop.request('thread/resume', { threadId, cwd, excludeTurns: true })
  await updates
  const received = await until(async () => {
    const page = await read()
    return !page.external && page.messages.at(-1)?.text === '回复 ' + (before + 1) && page
  })
  assert.equal(received.status, 'merged')
  assert.equal(calls, before + 1)
  assert.equal(received.messages.filter(item => item.text === '客户端保持打开').length, 1)
  assert.deepEqual((await desktop.read(threadId, cwd)).messages, received.messages)
  if (process.platform === 'win32') {
    assert.equal(received.desktopLocked, true)
    await assert.rejects(api('message', { ...target, text: '不分叉', mode: 'continue' }), /原会话仍被/)
    assert.equal((await getBug()).desktopThreadId, threadId)
    assert.equal(calls, before + 1)
  }
  desktop.close()
  await until(async () => !(await read()).desktopLocked)
  await api('message', { ...target, text: '在详情中继续', mode: 'continue' })
  const resumed = await idle()
  assert.equal(resumed.desktopThreadId, threadId)
  assert.equal(resumed.threadCwd, cwd)
  const history = (await read()).messages
  assert.equal(history.at(-2).text, '在详情中继续')
  assert.equal(history.filter(m => m.text === '在详情中继续').length, 1)
  assert.equal(history[0].text, '第一条')
  assert.equal(calls, before + 2)
  await delay(3400)
  const id = threadId
  await desktop.request('thread/resume', { threadId: id, cwd, excludeTurns: true })
  pause = true
  const remote = await desktop.request('turn/start', { threadId: id, input: [{ type: 'text', text: '客户端接续', text_elements: [] }] })
  await until(async () => {
    const page = await read()
    return page.external && page.mode === 'external' && page.messages.some(m => m.text === '客户端接续')
  })
  await desktop.request('turn/interrupt', { threadId: id, turnId: remote.turn.id })
  await until(async () => (await read()).status === 'stopped')
})

test('详情回复 1 时文件审批只在详情操作，客户端回复时只有客户端能决定', {
  skip: !process.env.BUGFIX_TEST_CODEX || process.platform !== 'win32',
}, async t => {
  const { chromium } = await import('playwright-core')
  const repo = await makeTempRepo()
  const home = path.join(repo.root, '.git', 'fixture')
  await mkdir(home)
  // A minimal offline catalog enables real apply_patch approval RPCs in the CLI.
  const catalog = path.join(home, 'models.json')
  await writeFile(catalog, JSON.stringify({ models: [{
    slug: 'gpt-5.4', display_name: 'Fixture', description: 'Fixture', default_reasoning_level: 'low',
    supported_reasoning_levels: [{ effort: 'low', description: 'Low' }], shell_type: 'unified_exec',
    visibility: 'list', supported_in_api: true, priority: 1, base_instructions: 'Fixture',
    support_verbosity: false, apply_patch_tool_type: 'freeform',
    truncation_policy: { mode: 'tokens', limit: 10000 }, experimental_supported_tools: [],
  }] }))
  let patch, calls = 0
  const http = createServer((req, res) => {
    req.resume()
    calls++
    const item = patch ? { type: 'custom_tool_call', name: 'apply_patch', id: 'patch_' + calls,
      call_id: 'call_' + calls, status: 'completed', input: '*** Begin Patch\n*** Add File: ' + patch + '\n+fixture\n*** End Patch\n' }
      : { type: 'message', id: 'msg' + calls, role: 'assistant', content: [{ type: 'output_text', text: '回复 ' + calls }] }
    patch = undefined
    replyItem(res, item)
  })
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve))
  await writeFile(path.join(home, 'config.toml'), [
    'model_catalog_json=' + JSON.stringify(catalog), 'sandbox_mode="read-only"', 'approval_policy="on-request"',
    'model="gpt-5.4"', 'model_provider="fixture"', '[model_providers.fixture]', 'name="fixture"',
    'base_url="http://127.0.0.1:' + http.address().port + '/v1"', 'wire_api="responses"',
  ].join('\n'))
  const bin = codexBin()
  const make = () => new CodexSessionClient({ bin, env: { ...cliEnv(bin), CODEX_HOME: home, GIT_ALLOW_PROTOCOL: 'file' }, cwd: repo.root, socket: '' })
  const desktop = make()
  const worker = make()
  const { url } = await serve(repo.root, undefined, { globalConfigDir: home, codexClient: worker })
  const api = async (route, body) => (await fetch(url + 'api/git-bugfix/' + route, body && {
    method: 'POST', body: JSON.stringify(body),
  })).json()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  t.after(async () => {
    await browser.close()
    desktop.listeners.clear()
    desktop.close()
    await api('stop', {})
    await until(async () => (await fetch(url + 'shutdown', { method: 'POST' })).ok)
    // The browser can leave an outstanding long poll. Wait for server.close
    // to release the CLI working directory before removing the Windows repo.
    await until(() => worker.disposed)
    http.closeAllConnections()
    http.close()
    await delay(350)
    assert.equal(worker.child, undefined)
    await repo.dispose()
  })
  await api('settings', { baseBranch: 'main', autoApply: false })
  const { bug: { key, conversationId } } = await api('import-text', { content: '审批归属测试' })
  const target = { key, conversationId }
  const read = () => api('conversation?' + new URLSearchParams(target))
  assert.ok((await api('message', { ...target, text: '请确认选项', access: 'read', mode: 'start' })).ok)
  const first = await until(async () => {
    const p = await read()
    assert.ok(p.ok, p.error)
    assert.notEqual(p.status, 'failed', p.error)
    return p.status === 'question' && p
  })
  const cwd = (await api('state')).state.bugs[0].threadCwd
  await delay(3400)
  await desktop.request('thread/resume', { threadId: first.threadId, cwd, excludeTurns: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(12000)
  await page.goto(url)
  await page.locator('[data-bug-key="' + key + '"]').getByRole('button', { name: '对话详情', exact: true }).click()
  await page.locator('.chat-log').getByText('回复 1', { exact: true }).waitFor()
  const input = page.getByLabel('发送给 AI 的消息')
  patch = 'detail.txt'
  await input.fill('1')
  await page.locator('.chat-binding').waitFor()
  await input.press('Enter')
  assert.equal(await input.inputValue(), '1')
  assert.equal(calls, 1)
  desktop.close()
  await page.locator('.chat-binding').waitFor({ state: 'hidden' })
  await input.press('Enter')
  const dialog = page.getByRole('dialog', { name: '请求修改文件' })
  await dialog.waitFor()
  const local = await read()
  assert.equal(local.external, false)
  assert.equal(local.threadId, first.threadId)
  assert.ok(local.approval.id)
  assert.equal(local.clientApproval, undefined)
  assert.match(await dialog.innerText(), /detail\.txt/)
  assert.equal(await page.locator('.chat-client-status').count(), 0)
  if (process.env.APPROVAL_SCREENSHOT) await page.locator('.chat-composer').screenshot({ path: process.env.APPROVAL_SCREENSHOT })
  await dialog.getByRole('button', { name: '批准', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await until(async () => (await read()).status === 'done')
  assert.equal((await readFile(path.join(cwd, 'detail.txt'), 'utf8')).trim(), 'fixture')
  assert.equal(calls, 3)

  await delay(3400)
  const threadId = local.threadId
  await desktop.request('thread/resume', { threadId, cwd, excludeTurns: true })
  let decide
  desktop.listeners.set(threadId, {
    matches: () => true, notify() {}, reject: assert.fail,
    approve: async (event, send) => {
      assert.equal(event.method, 'item/fileChange/requestApproval')
      decide = () => send({ id: event.id, result: { decision: 'decline' } })
    },
  })
  patch = 'desktop.txt'
  await desktop.request('turn/start', { threadId, input: [{ type: 'text', text: '客户端回复', text_elements: [] }] })
  await until(() => decide)
  await page.locator('.chat-client-status').waitFor()
  const remote = await read()
  assert.equal(remote.external, true)
  assert.equal(remote.approval, undefined)
  assert.match(remote.clientApproval.details, /desktop\.txt/)
  assert.equal(await dialog.count(), 0)
  assert.equal((await api('approval', { ...target, id: local.approval.id, allow: true })).code, 'expired-approval')
  decide()
  await until(async () => !(await read()).external)
  assert.equal(existsSync(path.join(cwd, 'desktop.txt')), false)
  assert.equal(calls, 5)
})
