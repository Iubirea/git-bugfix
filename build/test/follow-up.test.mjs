import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import cp from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { makeTempRepo, stubContext } from './helpers.mjs'
import { serve } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'
import { RepoStore } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/state.js'
import { runInteractive } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/interactive.js'
import { runApi } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/openai.js'

async function fixture(t) {
  const repo = await makeTempRepo()
  const turns = []
  const steers = []
  const threadId = randomUUID()
  const { url } = await serve(repo.root, spec => {
    let finish
    const result = new Promise(resolve => {
      finish = () => resolve({ structured: { status: 'answered', detail: '已检查' } })
      spec.signal.addEventListener('abort', finish, { once: true })
    })
    spec.conversation.setSteer(async text => { steers.push(text) })
    turns.push({ spec, finish })
    return { result, dispose: async () => {} }
  }, { globalConfigDir: path.join(repo.root, '.git', 'preferences') })
  const api = async (route, body) => (await fetch(url + 'api/git-bugfix/' + route,
    body ? { method: 'POST', body: JSON.stringify(body) } : {})).json()
  t.after(async () => {
    await api('stop', {})
    for (let i = 0; i < 120; i++) {
      if ((await fetch(url + 'shutdown', { method: 'POST' })).ok) break
      await delay(50)
    }
    await repo.dispose()
  })
  await api('settings', { baseBranch: 'main', autoApply: false })
  const { bug: { key, conversationId } } = await api('import-text', { content: '对话测试' })
  const target = { key, conversationId }
  const view = () => api('conversation?' + new URLSearchParams(target))
  const send = (text, mode, options) => api('message', { ...target, text, mode, ...options })
  const manage = (id, action) => api('follow-up', { ...target, id, action })
  return { repo, url, turns, steers, threadId, api, target, view, send, manage }
}

async function until(check) {
  for (let i = 0; i < 400; i++) {
    if (await check()) return
    await delay(50)
  }
  assert.fail('等待对话超时')
}

test('项目编辑器偏好持久化，压缩后清空旧读数并保存新用量', async t => {
  const { repo, api, view, send, turns, threadId } = await fixture(t)
  const { settings } = (await api('state')).state
  assert.equal(settings.showContextUsage, true)
  assert.equal(settings.followUpMode, 'queue')
  assert.equal((await api('settings', { showContextUsage: 1 })).code, 'bad-context-setting')
  assert.equal((await api('settings', { followUpMode: 'invalid' })).code, 'bad-follow-up')
  assert.ok((await send('开始', 'start')).ok)
  await until(() => turns.length)
  assert.ok((await api('settings', { showContextUsage: false, followUpMode: 'steer' })).ok)
  const { conversation } = turns[0].spec
  await conversation.onThread(threadId)
  conversation.onContext({ usedTokens: 115000, maxTokens: 475000 })
  assert.equal((await view()).contextUsage.usedTokens, 115000)
  conversation.onContext({ compacted: true })
  assert.deepEqual((await view()).contextUsage, { usedTokens: null, maxTokens: 475000, compactions: 1 })
  conversation.onContext({ usedTokens: 1234 })
  turns[0].finish()
  await until(async () => (await view()).mode === 'continue')
  const { record } = await new RepoStore(stubContext()).ensure(repo.root)
  assert.equal(record.settings.showContextUsage, false)
  assert.equal(record.settings.followUpMode, 'steer')
  assert.deepEqual(record.bugs[0].contextUsage, { usedTokens: 1234, maxTokens: 475000, compactions: 1 })
})

test('排队按序续聊并隔离附件，删除及转引导只处理一次，实时引导不中断', async t => {
  const { turns, steers, threadId, send, view, manage } = await fixture(t)
  await send('开始', 'start')
  await until(() => turns.length)
  await turns[0].spec.conversation.onThread(threadId)
  const files = [{ name: '备注.txt', dataBase64: 'YQ==' }]
  assert.ok((await send('先检查', 'followUp', { access: 'auto' })).ok)
  await send('不发送', 'queue', { files })
  await send('现在做', 'queue')
  await send('再处理', 'queue', { files })
  const { followUps, messages } = await view()
  assert.equal(followUps.length, 4)
  assert.deepEqual(messages.filter(m => m.role === 'user').map(m => m.text), ['开始'])
  assert.ok((await manage(followUps[1].id, 'cancel')).ok)
  assert.equal((await manage(followUps[1].id, 'cancel')).code, 'unknown-follow-up')
  assert.ok((await manage(followUps[2].id, 'steer')).ok)
  assert.ok((await send('立即引导', 'steer')).ok)
  assert.deepEqual(steers, ['现在做', '立即引导'])
  assert.equal(turns.length, 1)
  assert.equal(turns[0].spec.signal.aborted, false)
  turns[0].finish()
  await until(() => turns.length === 2)
  assert.equal(turns[1].spec.conversation.threadId, threadId)
  turns[0].spec.conversation.onContext({ usedTokens: 999 })
  assert.equal((await view()).contextUsage.usedTokens, null)
  assert.equal(turns[1].spec.codexModel, turns[0].spec.codexModel)
  assert.equal(turns[1].spec.codexReasoningEffort, turns[0].spec.codexReasoningEffort)
  assert.equal(turns[1].spec.access, 'auto')
  assert.doesNotMatch(turns[1].spec.prompt[0].text, /不发送|再处理|备注\.txt/)
  turns[1].finish()
  await until(() => turns.length === 3)
  assert.match(turns[2].spec.prompt[0].text, /备注\.txt/)
  turns[2].finish()
  await until(async () => (await view()).mode === 'continue')
  assert.equal(new Set(turns.map(turn => turn.spec.cwd)).size, 1)
  const history = await view()
  assert.deepEqual(history.followUps, [])
  assert.deepEqual(history.messages.filter(m => m.role === 'user').map(m => m.text),
    ['开始', '现在做', '立即引导', '先检查', '再处理\n附件：备注.txt'])
})

test('停止时取消待发送项，不重新启动任务', async t => {
  const { api, target, turns, send, view } = await fixture(t)
  await send('开始', 'start')
  await until(() => turns.length)
  assert.ok((await send('未发送', 'queue')).ok)
  await api('stop', { key: target.key })
  await until(async () => (await view()).mode === 'continue')
  assert.equal(turns.length, 1)
  assert.deepEqual((await view()).followUps, [])
})

test('app-server 只读取当前线程最近用量，压缩事件去重，turn/steer 带轮次标识', async t => {
  const spawn = cp.spawn
  const script = `
    const send = value => console.log(JSON.stringify(value))
    const notify = (method, params) => send({ method, params: { threadId: 'thread', ...params } })
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line)
      if (id === 1) send({ id, result: {} })
      if (id === 2) send({ id, result: { sandbox: { type: 'workspaceWrite' }, thread: { id: 'thread' },
        approvalPolicy: params.approvalPolicy, approvalsReviewer: params.approvalsReviewer } })
      if (id === 3) {
        send({ id, result: { turn: { id: 'active' } } })
        notify('thread/tokenUsage/updated', { threadId: 'other', tokenUsage: {} })
        notify('thread/tokenUsage/updated', { tokenUsage: { last: { totalTokens: 115000 }, total: { totalTokens: 900000 }, modelContextWindow: 475000 } })
        notify('item/completed', { item: { type: 'contextCompaction', id: 'compact' } })
        notify('thread/compacted', {})
        notify('thread/tokenUsage/updated', { tokenUsage: { last: { totalTokens: 7000 } } })
      }
      if (method === 'turn/steer') {
        if (params.threadId !== 'thread' || params.expectedTurnId !== 'active' || params.input[0].text !== '引导') process.exit(1)
        send({ id, result: { turnId: 'active' } })
        notify('item/completed', { item: { type: 'agentMessage', text: '{}' } })
        notify('turn/completed', { turn: { status: 'completed' } })
      }
    })
  `
  cp.spawn = (bin, args, options) => args[0] === 'app-server' ? spawn(process.execPath, ['-e', script], options) : spawn(bin, args, options)
  syncBuiltinESMExports()
  t.after(() => { cp.spawn = spawn; syncBuiltinESMExports() })
  const events = []
  let steering
  await runInteractive({ cwd: process.cwd(), signal: AbortSignal.timeout(15000), input: 'test', schema: {},
    conversation: {
      onThread: async () => events.push('保存会话'),
      onContext: event => events.push(event),
      setSteer: handler => { if (handler) steering = handler('引导') },
    } }, process.execPath, process.env)
  assert.equal(await steering, true)
  assert.deepEqual(events, ['保存会话', { usedTokens: 115000, maxTokens: 475000 },
    { compacted: true }, { usedTokens: 7000, maxTokens: null }])
})

test('备用 API 识别用量和压缩，未提供窗口时不推测上限', async t => {
  const repo = await makeTempRepo()
  t.after(repo.dispose)
  const events = []
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    usage: { input_tokens: 150, output_tokens: 8 },
    output: [{ type: 'compaction' }, { type: 'message', content: [{ type: 'output_text', text: '{}' }] }],
  }))
  await runApi({ cwd: repo.root, input: 'test', signal: AbortSignal.timeout(10000),
    conversation: { onContext: event => events.push(event) } }, { model: 'stub' })
  assert.deepEqual(events, [{ compacted: true }, { usedTokens: 158, maxTokens: null }])
})

test('对话页同步圆环和队列，Ctrl+Enter 双向覆盖偏好', { skip: process.platform !== 'win32' }, async t => {
  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  t.after(() => browser.close())
  const { url, turns, steers, target, api } = await fixture(t)
  const page = await browser.newPage({ viewport: { width: 1320, height: 920 } })
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/api/git-bugfix/models*', route => route.fulfill({ json: { ok: true, models: [] } }))
  await page.goto(url)
  await page.getByRole('tab', { name: '设置' }).click()
  const toggle = page.getByRole('switch', { name: '显示上下文使用情况' })
  await toggle.click()
  await until(async () => (await api('state')).state.settings.showContextUsage === false)
  await toggle.click()
  await until(async () => (await api('state')).state.settings.showContextUsage === true)
  if (process.env.CHAT_SCREENSHOTS) await toggle.locator('xpath=../..').screenshot({ path: 'build/followup-settings.png' })
  await page.getByRole('tab', { name: /缺陷修复/ }).click()
  await page.locator('[data-bug-key="' + target.key + '"]').getByRole('button', { name: '对话详情', exact: true }).click()
  const field = page.getByLabel('发送给 AI 的消息')
  const submit = async (message, ctrl = false) => {
    await field.fill(message)
    if (ctrl) await field.press('Control+Enter')
    else await page.locator('.chat-send').click()
    await until(async () => (await field.inputValue()) === '')
  }
  await submit('开始')
  await until(() => turns.length)
  const { conversation } = turns[0].spec
  conversation.onContext({ usedTokens: 115000, maxTokens: 475000 })
  await page.locator('.chat-context').hover()
  const tip = page.getByRole('tooltip')
  await tip.getByText('24% 已用（剩余 76%）').waitFor()
  assert.match(await tip.innerText(), /115k.*475k/)
  await submit('检查其他调用位置')
  await page.locator('.chat-queue').getByText('检查其他调用位置').waitFor()
  await page.locator('.chat-context').hover()
  if (process.env.CHAT_SCREENSHOTS) await page.locator('.chat-composer').screenshot({ path: 'build/followup-composer.png' })
  await page.getByRole('button', { name: '删除排队消息' }).click()
  await page.locator('.chat-queue').waitFor({ state: 'hidden' })
  await submit('先检查校验逻辑', true)
  assert.deepEqual(steers, ['先检查校验逻辑'], '预期实时引导，实际启动轮数 ' + turns.length)
  await page.getByRole('button', { name: '返回缺陷列表' }).click()
  await page.getByRole('tab', { name: '设置' }).click()
  await page.locator('.bf-follow-up-mode').getByText('引导').click()
  await until(async () => (await api('state')).state.settings.followUpMode === 'steer')
  await toggle.click()
  await until(async () => (await api('state')).state.settings.showContextUsage === false)
  await page.getByRole('tab', { name: /缺陷修复/ }).click()
  await page.locator('[data-bug-key="' + target.key + '"]').getByRole('button', { name: '对话详情', exact: true }).click()
  await page.locator('.chat-hint').filter({ hasText: /引导/ }).waitFor()
  assert.equal(await page.locator('.chat-context').count(), 0)
  await submit('这条排队', true)
  await page.locator('.chat-queue').getByText('这条排队').waitFor()
  await submit('默认引导')
  assert.deepEqual(steers, ['先检查校验逻辑', '默认引导'])
  assert.deepEqual(errors, [])
})

