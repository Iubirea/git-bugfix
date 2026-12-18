import test from 'node:test'
import path from 'node:path'
import assert from 'node:assert/strict'
import cp from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { makeTempRepo } from './helpers.mjs'
import { serve } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'
import { startActivation } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/codex.js'
import { runInteractive } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/interactive.js'

test('codex.js 与 interactive.js 透传脱敏后的步骤元数据，不泄露私有输出', async t => {
  const origSpawn = cp.spawn
  t.after(() => { cp.spawn = origSpawn; syncBuiltinESMExports() })

  // 1. codex exec --json
  const cliEvents = []
  cp.spawn = (bin, args, opts) => origSpawn(process.execPath, ['-e', [
    'const send = obj => process.stdout.write(JSON.stringify(obj) + "\\n")',
    'send({ type: "item.started", item: { id: "c1", type: "command_execution", command: "git status", aggregated_output: "secret-out" } })',
    'send({ type: "item.completed", item: { id: "c1", type: "command_execution", exit_code: 0, duration_ms: 4200, aggregated_output: "secret-out" } })',
    'send({ type: "item.started", item: { id: "m1", type: "mcp_tool_call", server: "docs", tool: "search" } })',
    'send({ type: "item.completed", item: { id: "m1", type: "mcp_tool_call", status: "failed", duration_ms: 1500, error: "secret-err" } })',
    'send({ type: "item.completed", item: { id: "f1", type: "file_change", changes: [{ kind: "update", path: "src/app.js", diff: "secret-diff" }] } })',
    'send({ type: "item.completed", item: { id: "r1", type: "reasoning", text: "secret-thought" } })',
    'send({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify({ reply: "完成" }) } })',
    'process.stdin.resume()',
  ].join('\n')], opts)
  syncBuiltinESMExports()
  const task = startActivation({
    cwd: process.cwd(),
    prompt: [{ text: '检查' }],
    outputSchema: { properties: { reply: {} } },
    onMessage: (role, text, id, meta) => cliEvents.push({ role, text, id, meta }),
  })
  const cliRes = await task.result
  await task.dispose()
  assert.equal(cliRes.stopReason, 'completed', cliRes.diagnostic)
  const cliJson = JSON.stringify(cliEvents)
  assert.ok(!cliJson.includes('secret-'))
  assert.deepEqual(cliEvents.find(e => e.role === 'tool' && e.id === 'c1')?.meta, { kind: 'command' })
  assert.deepEqual(cliEvents.find(e => e.role === 'tool-end' && e.id === 'c1')?.meta, { kind: 'command', status: 'completed', exitCode: 0, durationMs: 4200 })
  assert.deepEqual(cliEvents.find(e => e.role === 'tool-end' && e.id === 'm1')?.meta, { kind: 'mcp', status: 'failed', durationMs: 1500 })
  assert.deepEqual(cliEvents.find(e => e.role === 'change' && e.id === 'f1')?.meta, { kind: 'change', changeKind: 'update', path: 'src/app.js' })

  // 2. interactive app-server
  const interactiveEvents = []
  cp.spawn = (bin, args, opts) => origSpawn(process.execPath, ['-e', `
    const rl = require('node:readline').createInterface({ input: process.stdin })
    const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n')
    const threadId = '11111111-1111-4111-8111-111111111111'
    rl.on('line', line => {
      const msg = JSON.parse(line)
      if (msg.id === 1) send({ id: 1, result: {} })
      else if (msg.id === 2) send({ id: 2, result: {
        thread: { id: threadId },
        sandbox: { type: 'workspaceWrite', networkAccess: false },
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
      } })
      else if (msg.id === 3) {
        send({ id: 3, result: {} })
        send({ method: 'item/started', params: { threadId, item: { id: 'cmd1', type: 'commandExecution', command: 'npm test' } } })
        send({ method: 'item/completed', params: { threadId, item: { id: 'cmd1', type: 'commandExecution', exitCode: 0, durationMs: 63000, aggregatedOutput: 'secret-interactive' } } })
        send({ method: 'item/started', params: { threadId, item: { id: 'img1', type: 'imageView', path: 'preview.png' } } })
        send({ method: 'item/completed', params: { threadId, item: { id: 'img1', type: 'imageView', status: 'completed' } } })
        send({ method: 'item/completed', params: { threadId, item: { id: 'fc1', type: 'fileChange', changes: [{ kind: 'add', path: 'src/new.js' }] } } })
        send({ method: 'item/completed', params: { threadId, item: { type: 'agentMessage', text: JSON.stringify({ status: 'answered', detail: '已检查' }) } } })
        send({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } })
      }
    })
  `], opts)
  syncBuiltinESMExports()
  const ctl = new AbortController()
  const res = await runInteractive({
    cwd: process.cwd(),
    signal: ctl.signal,
    access: 'request',
    input: '测试',
    schema: { type: 'object', properties: { status: { type: 'string' }, detail: { type: 'string' } } },
    conversation: { onThread: async () => {}, requestApproval: async () => true },
    onMessage: (role, text, id, meta) => interactiveEvents.push({ role, text, id, meta }),
  }, 'codex', process.env)
  assert.equal(res.status, 'answered')
  assert.ok(!JSON.stringify(interactiveEvents).includes('secret-'))
  assert.deepEqual(interactiveEvents.find(e => e.role === 'tool-end' && e.id === 'cmd1')?.meta, { kind: 'command', status: 'completed', exitCode: 0, durationMs: 63000 })
  assert.deepEqual(interactiveEvents.find(e => e.role === 'tool' && e.id === 'img1')?.meta, { kind: 'image' })
  assert.deepEqual(interactiveEvents.find(e => e.role === 'change' && e.id === 'fc1')?.meta, { kind: 'change', changeKind: 'add', path: 'src/new.js' })
})

test('对话详情按时间线分组展示执行步骤，支持收缩展开且轮询不重置折叠状态', { skip: process.platform !== 'win32' }, async t => {
  const { chromium } = await import('playwright-core')
  const repo = await makeTempRepo()
  let emit
  let finishTurn
  const turnPromise = new Promise(resolve => { finishTurn = resolve })
  const { url } = await serve(repo.root, spec => {
    if (spec.outputSchema?.properties?.brief) {
      return { dispose: async () => {}, result: Promise.resolve({ structured: { brief: '执行步骤验证' } }) }
    }
    emit = spec.onMessage
    emit('tool', '"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command git status --short', 's1', { kind: 'command' })
    emit('tool-end', '', 's1', { kind: 'command', status: 'completed', exitCode: 0, durationMs: 4200 })
    emit('tool', 'node --test build/test', 's2', { kind: 'command' })
    emit('tool-end', '', 's2', { kind: 'command', status: 'completed', exitCode: 0, durationMs: 63000 })
    emit('tool', 'git log -1', 's3', { kind: 'command' })
    emit('tool-end', '', 's3', { kind: 'command', status: 'completed', exitCode: 0, durationMs: 250 })
    emit('change', 'update src/cart.js', 'c1', { kind: 'change', changeKind: 'update', path: 'src/cart.js' })
    emit('assistant', '已完成初步检查，正在执行最后一项验证。')
    emit('tool', 'npm run verify', 's4', { kind: 'command' })
    return { dispose: async () => {}, result: turnPromise }
  }, { globalConfigDir: path.join(repo.root, '.git', 'step-settings') })
  const post = async (route, body) => (await fetch(url + 'api/git-bugfix/' + route,
    { method: 'POST', body: JSON.stringify(body) })).json()
  let browser
  t.after(async () => {
    finishTurn?.({ structured: { status: 'answered', detail: '验证完成。' } })
    await browser?.close()
    await post('stop', {})
    for (let i = 0; i < 60; i++) {
      if ((await fetch(url + 'shutdown', { method: 'POST' })).ok) break
      await delay(50)
    }
    await repo.dispose()
  })
  await post('settings', { baseBranch: 'main', autoApply: false })
  const { bug } = await post('import-text', { content: '步骤展示测试' })
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/api/git-bugfix/models', route => route.fulfill({ json: { ok: true, models: [] } }))
  await page.goto(url)
  const card = page.locator('[data-bug-key="' + bug.key + '"]')
  await card.getByRole('button', { name: '对话详情', exact: true }).click()
  const chat = page.getByRole('region', { name: /对话详情/ })
  await chat.getByLabel('发送给 AI 的消息').fill('开始检查')
  await chat.getByRole('button', { name: '发送', exact: true }).click()

  // Wait for grouped steps, assistant message, and live running step
  const groupToggle = chat.locator('.chat-steps-toggle').first()
  await groupToggle.waitFor({ timeout: 5000 })
  assert.match(await groupToggle.textContent(), /运行了命令/)
  assert.equal(await groupToggle.getAttribute('aria-expanded'), 'true')

  // Verify cleaned command text and formatted durations
  await chat.locator('.chat-step-row').filter({ hasText: '已在 4s 内运行 git status --short' }).waitFor()
  await chat.locator('.chat-step-row').filter({ hasText: '已在 1m 3s 内运行 node --test build/test' }).waitFor()
  await chat.locator('.chat-step-row').filter({ hasText: '已运行 git log -1' }).waitFor()
  await chat.locator('.chat-steps-toggle').filter({ hasText: '已修改 1 个文件' }).waitFor()
  await chat.locator('.chat-step-row').filter({ hasText: '正在运行 npm run verify' }).waitFor()

  // Expand single step to inspect full raw command and metadata
  const firstStepBtn = chat.locator('.chat-step-row').filter({ hasText: '已在 4s 内运行 git status --short' })
  await firstStepBtn.click()
  assert.equal(await firstStepBtn.getAttribute('aria-expanded'), 'true')
  const detail = chat.locator('.chat-step-detail')
  await detail.waitFor()
  assert.match(await detail.textContent(), /耗时 4s/)
  assert.match(await detail.textContent(), /退出码 0/)
  assert.match(await detail.textContent(), /powershell\.exe/)

  // Collapse the command group and verify label updates and children hide
  await groupToggle.click()
  assert.equal(await groupToggle.getAttribute('aria-expanded'), 'false')
  assert.match(await groupToggle.textContent(), /运行了 3 条命令/)
  assert.equal(await firstStepBtn.count(), 0)

  // Complete the live running step across a poll and finish the turn
  emit('tool-end', '', 's4', { kind: 'command', status: 'completed', exitCode: 0, durationMs: 29000 })
  await chat.locator('.chat-step-row').filter({ hasText: '已在 29s 内运行 npm run verify' }).waitFor({ timeout: 5000 })
  finishTurn({ structured: { status: 'answered', detail: '验证完成。' } })
  await chat.locator('.chat-assistant').filter({ hasText: '验证完成。' }).waitFor({ timeout: 5000 })

  // User's manual collapse state MUST remain preserved across polls!
  assert.equal(await groupToggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await firstStepBtn.count(), 0)

  // Re-expanding restores the group and previously expanded single step
  await groupToggle.click()
  assert.equal(await groupToggle.getAttribute('aria-expanded'), 'true')
  assert.equal(await firstStepBtn.getAttribute('aria-expanded'), 'true')
  assert.deepEqual(errors, [])
})
