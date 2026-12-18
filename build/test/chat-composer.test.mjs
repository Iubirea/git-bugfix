import test from 'node:test'
import assert from 'node:assert/strict'
import cp from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { makeTempRepo, runCommand } from './helpers.mjs'
import { serve } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'
import { runInteractive } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/interactive.js'

function mockCli(t, script) {
  const spawn = cp.spawn
  cp.spawn = (bin, args, opts) => args[0] === 'app-server'
    ? spawn(process.execPath, ['-e', script], opts) : spawn(bin, args, opts)
  syncBuiltinESMExports()
  t.after(() => { cp.spawn = spawn; syncBuiltinESMExports() })
}

test('对话校验附件和模型，补充时应用新权限，拒绝过期审批', async t => {
  mockCli(t, `
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method } = JSON.parse(line)
      if (!id) return
      const result = method === 'model/list' ? { data: [
        { model: 'allowed', isDefault: true, reasoningEfforts: ['low', 'high', 'xhigh'] },
        { model: 'other', reasoningEfforts: ['low', 'medium'], defaultReasoningEffort: 'low' },
        { model: 'legacy' }, { model: 'hidden', hidden: true }] } : {}
      console.log(JSON.stringify({ id, result }))
    })`)
  const repo = await makeTempRepo()
  const turns = []
  const { url } = await serve(repo.root, spec => {
    turns.push(spec)
    const result = spec.conversation.requestApproval('请求执行命令', 'git status').then(allow =>
      ({ structured: { status: 'answered', detail: allow ? '已批准' : '已拒绝' } }))
    return { result, dispose: async () => {} }
  }, { globalConfigDir: path.join(repo.root, '.git', 'test-global') })
  const api = async (route, body) => (await fetch(url + 'api/git-bugfix/' + route,
    body ? { method: 'POST', body: JSON.stringify(body) } : {})).json()
  t.after(async () => {
    for (let i = 0; i < 60; i++) {
      if ((await fetch(url + 'shutdown', { method: 'POST' })).ok) break
      await delay(50)
    }
    await repo.dispose()
  })
  await api('settings', { baseBranch: 'main' })
  const { bug: { key, conversationId } } = await api('import-text', { content: '结算错误' })
  const target = { key, conversationId }
  assert.equal((await api('settings', { chatAccess: 'other' })).code, 'bad-access')
  assert.equal((await api('settings', { chatAccess: 'full' })).state.settings.chatAccess, 'full')
  const changeAccess = access => api('conversation-access', { ...target, access })
  assert.equal((await changeAccess('other')).code, 'bad-access')
  assert.equal((await changeAccess('auto')).state.bugs[0].conversationAccess, 'auto')
  assert.equal((await changeAccess(null)).code, 'bad-access')
  assert.equal((await changeAccess('request')).state.settings.chatAccess, 'full')
  const search = async q => (await api('mentions?' + new URLSearchParams({ ...target, q }))).paths
  assert.deepEqual(await search('本地资料'), [])
  await writeFile(path.join(repo.root, '.gitignore'), '*.ignoreme\n')
  await writeFile(path.join(repo.root, '本地资料.txt'), 'fixture')
  await writeFile(path.join(repo.root, '本地资料.ignoreme'), 'private')
  assert.deepEqual(await search('本地资料'), ['本地资料.txt'])
  assert.deepEqual(await search('.codex-git-bugfix'), [])
  const input = { ...target, mode: 'start', codexModel: 'allowed' }
  const file = { name: '诊断.log', dataBase64: Buffer.from('fixture').toString('base64') }
  const poll = async done => {
    for (let i = 0; i < 200; i++) {
      const data = await api('conversation?' + new URLSearchParams(target))
      if (done(data)) return data
      await delay(50)
    }
    assert.fail('等待对话状态超时')
  }
  assert.equal((await api('message', { ...input, codexModel: 'hidden' })).code, 'invalid-model')
  assert.equal((await api('message', { ...input, access: 'other' })).code, 'bad-access')
  assert.equal((await api('message', { ...input, files: [file, { ...file, name: '../x' }] })).code, 'bad-file')
  for (const value of [null, 1, ['high'], 'high" --bad', 'medium']) {
    assert.equal((await api('message', { ...input, codexReasoningEffort: value })).code, 'invalid-effort')
  }
  assert.equal((await api('settings', { codexModel: 'legacy', codexReasoningEffort: 'high' })).code, 'invalid-effort')
  const save = async patch => (await api('settings', patch)).state.settings.codexReasoningEffort
  assert.equal(await save({ codexReasoningEffort: 'xhigh' }), 'xhigh')
  assert.equal(await save({ codexModel: 'other' }), 'low')
  assert.equal(await save({ codexModel: 'legacy' }), '')
  assert.equal(await save({ codexModel: '', codexReasoningEffort: 'high' }), 'high')
  const sent = await api('message', { ...input, codexReasoningEffort: 'low', files: [file] })
  assert.ok(sent.ok, sent.error)
  const [saved] = sent.state.bugs[0].fix.attachments
  assert.equal(await readFile(path.join(repo.root, saved.path), 'utf8'), 'fixture')
  assert.equal(sent.state.settings.codexModel, '')
  assert.equal(sent.state.settings.codexReasoningEffort, 'high')
  const first = await poll(data => data.approval)
  const snapshot = (await api('state')).state
  assert.deepEqual(snapshot.batch.approvalKeys, [key])
  assert.ok(!JSON.stringify(snapshot).includes(first.approval.id))
  assert.equal(turns[0].codexModel, 'allowed')
  assert.equal(turns[0].codexReasoningEffort, 'low')
  assert.equal(turns[0].access, 'request')
  assert.match(turns[0].prompt[0].text, /诊断\.log/)
  assert.equal((await api('message', { ...input, mode: 'steer', access: 'auto', text: '再检查', codexModel: '' })).ok, true)
  const second = await poll(data => data.approval && data.approval.id !== first.approval.id)
  assert.equal(turns[1].access, 'auto')
  assert.equal(turns[1].codexModel, undefined)
  assert.equal(turns[1].codexReasoningEffort, 'high')
  assert.equal((await api('approval', { ...target, id: first.approval.id, allow: true })).code, 'expired-approval')
  assert.ok((await api('approval', { ...target, id: second.approval.id, allow: false })).ok)
  const result = await poll(data => data.mode === 'continue')
  assert.deepEqual((await api('state')).state.batch.approvalKeys, [])
  assert.equal(result.messages.at(-1).text, '已拒绝')
  assert.ok(!JSON.stringify(result.messages).includes(file.dataBase64))
})

test('待用户回复只标记需要审批或补充的缺陷，两个入口都能处理同一对话', { skip: process.platform !== 'win32' }, async t => {
  const { chromium } = await import('playwright-core')
  const repo = await makeTempRepo()
  await mkdir(path.join(repo.root, '结算 模块'))
  await writeFile(path.join(repo.root, '结算 模块', 'cart.js'), 'export const total = 0')
  await runCommand('git', ['add', '结算 模块'], repo.root)
  await runCommand('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@localhost', 'commit', '-m', 'cart'], repo.root)
  let turn = 0
  const { url } = await serve(repo.root, spec => ({
    dispose: async () => {},
    result: (async () => {
      if (spec.outputSchema.properties.brief) return { structured: { brief: '购物车' } }
      if (++turn === 1) {
        const allowed = await spec.conversation.requestApproval('请求执行命令', 'git status')
        return { structured: { status: 'needs_confirmation', detail: allowed ? '空购物车的总价应为多少？' : '未批准' } }
      }
      await writeFile(path.join(spec.cwd, 'cart.js'), 'export const emptyTotal = 0\n')
      return { structured: { status: 'fixed', detail: '已更新空购物车的总价。' } }
    })(),
  }), { globalConfigDir: path.join(repo.root, '.git', 'chat-settings') })
  const post = async (route, body) => (await fetch(url + 'api/git-bugfix/' + route,
    { method: 'POST', body: JSON.stringify(body) })).json()
  let browser
  t.after(async () => {
    await browser?.close()
    await post('stop', {})
    for (let i = 0; i < 60; i++) {
      if ((await fetch(url + 'shutdown', { method: 'POST' })).ok) break
      await delay(50)
    }
    await repo.dispose()
  })
  await post('settings', { baseBranch: 'main', autoApply: false })
  await post('import-text', { content: '订单查询' })
  const { bug } = await post('import-text', { content: '空购物车结算报错' })
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', msg => { if (['warning', 'error'].includes(msg.type())) errors.push(msg.text()) })
  await page.route('**/api/git-bugfix/models', route => route.fulfill({ json: { ok: true, models: [] } }))
  await page.goto(url)
  assert.equal(page.url(), url)
  assert.match(await page.title(), /Git 缺陷修复台/)
  const card = page.locator('[data-bug-key="' + bug.key + '"]')
  const details = card.getByRole('button', { name: '对话详情', exact: true })
  const reply = card.getByRole('button', { name: '待用户回复', exact: true })
  const chat = page.getByRole('region', { name: /对话详情/ })
  const back = chat.getByRole('button', { name: '返回缺陷列表', exact: true })
  const send = async text => {
    await chat.getByLabel('发送给 AI 的消息').fill(text)
    await chat.getByRole('button', { name: '发送', exact: true }).click()
    await chat.locator('.chat-user').filter({ hasText: text }).waitFor()
  }
  await details.click()
  await back.waitFor()
  assert.equal(await page.locator('dialog:modal').count(), 0)
  assert.equal(await card.isVisible(), false)
  assert.equal(await page.locator('.bf-sidebar').isVisible(), false)
  const field = chat.getByLabel('发送给 AI 的消息')
  await field.fill('/')
  assert.equal(await chat.getByRole('option').count(), 4)
  if (process.env.CHAT_SCREENSHOTS) await page.screenshot({ path: 'build/chat-commands.png' })
  await field.press('Enter')
  assert.equal(await field.inputValue(), '/init ')
  await field.fill('/men')
  await field.press('Tab')
  assert.equal(await field.inputValue(), '@')
  await chat.getByRole('option', { name: /结算 模块.*目录/ }).waitFor({ timeout: 5000 })
  if (process.env.CHAT_SCREENSHOTS) await page.screenshot({ path: 'build/chat-mentions.png' })
  await field.press('ArrowDown')
  await field.press('Tab')
  await chat.getByRole('option', { name: /cart.js/ }).waitFor({ timeout: 5000 })
  await field.press('Enter')
  assert.equal(await field.inputValue(), '@"结算 模块/cart.js" ')
  await field.fill('@')
  await chat.getByRole('option', { name: /README.md/ }).click({ timeout: 5000 })
  assert.equal(await field.inputValue(), '@README.md ')
  await field.fill('检查@read')
  await chat.getByRole('option', { name: /README.md/ }).waitFor({ timeout: 5000 })
  await field.press('Enter')
  assert.equal(await field.inputValue(), '检查@README.md ')
  await send('检查@README.md 中的结算错误')
  await back.click()
  await reply.waitFor()
  assert.equal(await page.getByText('待用户回复', { exact: true }).count(), 1)
  await card.locator('.bf-collapse-icon').click()
  await card.locator('.bf-bug-compact-main').getByText('待用户回复').click()
  await chat.getByText('git status', { exact: true }).waitFor()
  assert.equal(await card.getByText('待用户回复').count(), 0)
  await back.click()
  await card.locator('.bf-bug-compact-main').waitFor()
  await reply.click()
  await chat.getByRole('button', { name: '批准', exact: true }).click()
  await back.click()
  await card.locator('.bf-badge--question').waitFor()
  await card.locator('.bf-collapse-icon').click()
  await card.locator('.bf-bug-titleline .bf-badge + button').filter({ hasText: '待用户回复' }).waitFor()
  await details.click()
  await chat.getByText('空购物车的总价应为多少？', { exact: true }).waitFor()
  await send('空购物车总价为零')
  await back.click()
  await card.locator('.bf-badge--done').waitFor()
  assert.equal(await reply.count(), 0)
  assert.deepEqual(errors, [])
})

test('交互式 CLI 按轮切换沙箱和审批人，续聊时传递模型并只展示公开回复', async t => {
  mockCli(t, `
    let thread, model, effort
    const emit = value => console.log(JSON.stringify(value))
    const threadId = 'thread'
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params, result } = JSON.parse(line)
      if (method === 'initialize') emit({id, result:{}})
      if (method === 'thread/start' || method === 'thread/resume') {
        thread = { ...params, method }
        emit({ id, result: { ...thread, thread: { id: threadId }, sandbox: {
          type: params.sandbox === 'workspace-write' ? 'workspaceWrite' : 'dangerFullAccess', networkAccess: false,
        } } })
      }
      if (method === 'turn/start') {
        model = params.model
        effort = params.effort
        emit({id, result:{}})
        emit({method:'item/completed', params:{threadId,item:{type:'reasoning',text:'private'}}})
        emit({id:7,method:'item/commandExecution/requestApproval',params:{threadId,command:'git status'}})
      }
      if (id === 7) {
        const text = JSON.stringify({ ...thread, model, effort, decision:result.decision })
        emit({method:'item/completed',params:{threadId,item:{type:'agentMessage',text}}})
        emit({method:'turn/completed',params:{threadId,turn:{status:'completed'}}})
      }
    })`)
  for (const access of ['request', 'auto', 'full']) {
    const messages = []
    const codexReasoningEffort = { request: 'high', auto: 'xhigh', full: 'bad value' }[access]
    const result = await runInteractive({
      codexReasoningEffort,
      cwd: process.cwd(), signal: AbortSignal.timeout(5000), access, codexModel: 'test-model', input: 'hi', schema: {},
      onMessage: (role, text) => messages.push([role, text]),
      conversation: { threadId: access === 'request' ? '' : 'thread', onThread() {}, requestApproval: () => false },
    }, 'codex', process.env)
    assert.equal(result.method, access === 'request' ? 'thread/start' : 'thread/resume')
    assert.equal(result.sandbox, access === 'full' ? 'danger-full-access' : 'workspace-write')
    assert.equal(result.approvalPolicy, access === 'full' ? 'never' : 'on-request')
    assert.equal(result.approvalsReviewer, access === 'auto' ? 'auto_review' : 'user')
    assert.equal(result.model, 'test-model')
    assert.equal(result.effort, access === 'full' ? undefined : codexReasoningEffort)
    assert.equal(result.config.model_reasoning_effort, result.effort)
    assert.equal(result.decision, 'decline')
    assert.deepEqual(messages.map(([role]) => role), ['prompt', 'assistant'])
  }
})

test('仅在恢复记录不存在时新建 Codex 会话，同一条消息只提交一次', async t => {
  mockCli(t, `
    const methods = []
    const failure = process.env.BUGFIX_TEST_RPC_FAILURE
    const emit = value => console.log(JSON.stringify(value))
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line)
      methods.push(method)
      if (method === 'initialize') emit({ id, result: {} })
      if (method === 'thread/resume' && failure !== 'turn') {
        const message = failure === 'missing' ? 'no rollout found for thread id ' + params.threadId : 'private config value'
        return emit({ id, error: { code: -32600, message } })
      }
      if (method === 'thread/start' || method === 'thread/resume') {
        emit({ id, result: { ...params, thread: { id: 'new-thread' }, sandbox: { type: 'dangerFullAccess' } } })
      }
      if (method === 'turn/start') {
        if (failure === 'turn') return emit({ id, error: { code: -32602, message: 'private input' } })
        emit({ id, result: {} })
        const { threadId, input } = params
        const text = JSON.stringify({ methods, threadId, input })
        emit({ method: 'item/completed', params: { threadId, item: { type: 'agentMessage', text } } })
        emit({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } })
      }
    })`)

  for (const failure of ['missing', 'resume', 'turn']) {
    const saved = []
    const roles = []
    const turn = {
      cwd: process.cwd(), signal: AbortSignal.timeout(5000), access: 'full', input: '继续分析', schema: {},
      onMessage: role => roles.push(role),
      conversation: { threadId: 'old-thread', onThread: id => saved.push(id) },
    }
    const result = runInteractive(turn, 'codex', { ...process.env, BUGFIX_TEST_RPC_FAILURE: failure })
    if (failure === 'missing') {
      assert.deepEqual(await result, {
        methods: ['initialize', 'initialized', 'thread/resume', 'thread/start', 'turn/start'],
        threadId: 'new-thread', input: [{ type: 'text', text: '继续分析', text_elements: [] }],
      })
      assert.deepEqual(saved, ['new-thread'])
      assert.deepEqual(roles, ['system', 'prompt', 'assistant'])
    } else if (failure === 'resume') {
      await assert.rejects(result, { message: 'Codex 请求失败（thread/resume，错误码 -32600）。请检查 CLI 版本和配置。' })
      assert.deepEqual(saved, [])
      assert.deepEqual(roles, [])
    } else {
      await assert.rejects(result, { message: 'Codex 请求失败（turn/start，错误码 -32602）。请检查 CLI 版本和配置。' })
      assert.deepEqual(roles, ['prompt'])
    }
  }
})

test('语音输入在完成录制后填充到会话栏，不自动发送', { skip: process.platform !== 'win32' }, async t => {
  const { chromium } = await import('playwright-core')
  const repo = await makeTempRepo()
  let sentCount = 0
  const { url } = await serve(repo.root, () => {
    sentCount++
    return { dispose: async () => {}, result: Promise.resolve({ structured: { status: 'answered', detail: 'ok' } }) }
  }, { globalConfigDir: path.join(repo.root, '.git', 'voice-settings') })
  const post = async (route, body) => (await fetch(url + 'api/git-bugfix/' + route,
    { method: 'POST', body: JSON.stringify(body) })).json()
  let browser
  t.after(async () => {
    await browser?.close()
    await post('stop', {})
    for (let i = 0; i < 60; i++) {
      if ((await fetch(url + 'shutdown', { method: 'POST' })).ok) break
      await delay(50)
    }
    await repo.dispose()
  })
  await post('settings', { baseBranch: 'main', autoApply: false })
  const { bug } = await post('import-text', { content: '语音输入测试' })
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/api/git-bugfix/models', route => route.fulfill({ json: { ok: true, models: [] } }))
  await page.addInitScript(() => {
    window.__mockRecognitions = []
    window.SpeechRecognition = class MockSpeechRecognition {
      constructor() {
        window.__mockRecognitions.push(this)
      }
      start() {
        this.started = true
      }
      stop() {
        this.stopped = true
        this.onend?.()
      }
      abort() {
        this.aborted = true
        this.onend?.()
      }
    }
  })
  await page.goto(url)
  const card = page.locator('[data-bug-key="' + bug.key + '"]')
  await card.getByRole('button', { name: '对话详情', exact: true }).click()
  const chat = page.getByRole('region', { name: /对话详情/ })
  const field = chat.getByLabel('发送给 AI 的消息')
  const mic = chat.locator('.chat-mic')
  const sendBtn = chat.locator('.chat-send')
  await field.waitFor()
  await field.fill('请排查 ')
  await mic.click()
  await page.evaluate(() => {
    const rec = window.__mockRecognitions.at(-1)
    rec.onresult?.({
      results: [
        Object.assign([{ transcript: '结算接口' }], { isFinal: true }),
        Object.assign([{ transcript: '超时问题' }], { isFinal: false }),
      ],
    })
  })
  assert.equal(await field.inputValue(), '请排查 ')
  assert.match(await chat.locator('.chat-hint').textContent(), /正在聆听… 结算接口超时问题/)
  assert.equal(await sendBtn.isDisabled(), true)
  await mic.click()
  assert.equal(await field.inputValue(), '请排查 结算接口超时问题')
  assert.equal(await sendBtn.isDisabled(), false)
  assert.equal(await chat.locator('.chat-user').count(), 0)
  assert.equal(sentCount, 0)
  assert.deepEqual(errors, [])
})
