import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { readFile, writeFile, realpath, stat } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeTempRepo } from './helpers.mjs'
import { serve, sessionFile } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'

const plugin = fileURLToPath(new URL('../../desktop/plugins/git-bugfix/', import.meta.url))
async function fixture(t) {
  const repo = await makeTempRepo()
  const root = await realpath(repo.root)
  const options = { globalConfigDir: path.join(root, '.git', 'native-settings') }
  let session
  const start = async () => {
    session = await serve(root, () => assert.fail('独立执行器不应被调用'), options)
    return session.url
  }
  const call = async (action, body) => {
    const res = await fetch(session.url + 'api/git-bugfix/' + action, body && { method: 'POST', body: JSON.stringify(body) })
    const data = await res.json()
    if (!data.ok) throw Error(data.error)
    return data
  }
  const stop = async () => {
    const { state } = await call('state?native=1')
    for (const bug of state.bugs) {
      if (bug.native && bug.fix.status === 'running') {
        await call('native', { action: 'release', key: bug.key, conversationId: bug.conversationId, attempt: bug.fix.attempt })
      }
    }
    assert.equal((await fetch(session.url + 'shutdown', { method: 'POST' })).status, 200)
    for (let i = 0; i < 100 && await stat(sessionFile(root)).catch(() => null); i++) await delay(20)
  }
  const url = await start()
  t.after(async () => { await stop(); await repo.dispose() })
  const add = async content => (await call('import-text', { content, mode: 'append' })).bug
  return { root, url, start, stop, call, add }
}

test('ChatGPT 双会话分别修改、验证、暂停及续接，阻止跨会话和 CLI 接管，手动合入后仅应用新差异', async t => {
  const { root, call, add, start, stop } = await fixture(t)
  await call('settings', { parallel: 2, autoApply: true })
  const a = await add('A')
  const b = await add('B')
  const A = { key: a.key, session: 'host:' + randomUUID() }
  const B = { key: b.key, session: 'host:' + randomUUID() }
  const begin = info => call('native', { ...info, action: 'begin' })
  const report = (info, run, status, verification) => call('native', {
    ...info, action: 'report', runId: run.runId, status, detail: '修复记录 ' + status, verification,
  })
  const first = await begin(A)
  assert.equal((await begin(A)).runId, first.runId)
  await assert.rejects(begin({ ...A, key: b.key }), /独立会话/)
  const second = await begin(B)
  assert.notEqual(first.worktree, second.worktree)
  await assert.rejects(report(B, first, 'done'), /已结束/)
  await assert.rejects(report({ ...A, session: B.session }, first, 'progress'), /绑定/)
  await assert.rejects(report(A, first, 'done'), /没有检测到/)
  await assert.rejects(call('clear', {}), /修复/)
  await assert.rejects(call('stop', A), /ChatGPT/)
  for (const [run, file] of [[first, 'a.txt'], [second, 'b.txt']]) {
    const check = () => spawnSync(process.execPath, ['-e', "process.exit(require('fs').existsSync(process.argv[1])?0:1)", file], { cwd: run.worktree }).status
    assert.equal(check(), 1)
    await writeFile(path.join(run.worktree, file), 'fixed\n')
    assert.equal(check(), 0)
    await assert.rejects(stat(path.join(root, file)), /ENOENT/)
  }
  await assert.rejects(report(A, first, 'done', '测试失败'), /测试失败/)
  await report(A, first, 'progress')
  await report(B, second, 'question')
  const done = await report(A, first, 'done', '测试通过')
  assert.deepEqual(done.files.map(file => file.path), ['a.txt'])
  assert.equal(done.applied, false)
  const { state } = await call('state')
  assert.equal(state.bugs[0].fix.verificationVerdict, 'pass')
  assert.equal(state.bugs[0].native, 'bound')
  assert.equal(state.bugs[0].desktopThreadId, '')
  assert.doesNotMatch(JSON.stringify(state), /nativeOwner|runId|ticket:/)
  for (const action of ['fix', 'retry', 'continue', 'message']) {
    await assert.rejects(call(action, { key: a.key, conversationId: a.conversationId }), /ChatGPT/)
  }
  await stop()
  await start()
  await assert.rejects(begin({ ...A, session: B.session }), /绑定/)
  const resumed = await begin(B)
  assert.equal(resumed.worktree, second.worktree)
  assert.notEqual(resumed.runId, second.runId)
  await assert.rejects(report(B, second, 'done'), /已结束/)
  await report(B, resumed, 'done')
  await call('merge', { key: a.key })
  assert.equal((await readFile(path.join(root, 'a.txt'), 'utf8')).replaceAll('\r\n', '\n'), 'fixed\n')
  await assert.rejects(stat(path.join(root, 'b.txt')), /ENOENT/)
  const follow = await begin(A)
  assert.equal(follow.worktree, first.worktree)
  await writeFile(path.join(follow.worktree, 'a.txt'), 'updated\n')
  await report(A, follow, 'done')
  await call('merge', { key: a.key })
  assert.equal((await readFile(path.join(root, 'a.txt'), 'utf8')).replaceAll('\r\n', '\n'), 'updated\n')
})

test('插件清单中的 MCP 服务支持握手、工具调用、凭据隔离及解除绑定', async t => {
  const { root, call } = await fixture(t)
  const config = JSON.parse(await readFile(path.join(plugin, 'mcp.json'))).mcpServers['git-bugfix']
  const child = spawn(config.command, config.args, { cwd: path.join(plugin, config.cwd), windowsHide: true })
  t.after(() => child.kill())
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let seq = 0
  async function rpc(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }) + '\n')
    const reply = JSON.parse((await lines.next()).value)
    assert.equal(reply.id, seq)
    return reply.result
  }
  const tool = async (name, args) => {
    const result = await rpc('tools/call', { name: 'native_' + name, arguments: { project: root, ...args } })
    if (result.isError) throw Error(result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  assert.equal((await rpc('initialize', { protocolVersion: '2025-06-18' })).protocolVersion, '2025-06-18')
  assert.equal((await rpc('tools/list')).tools.length, 4)
  const { key } = await tool('add', { content: '检查 MCP' })
  assert.equal((await tool('list')).bugs[0].key, key)
  const { ticket, runId, worktree } = await tool('begin', { key })
  assert.ok(ticket && runId && worktree)
  await assert.rejects(tool('begin', { key }), /绑定/)
  const data = { key, ticket, runId, detail: '继续处理', status: 'progress' }
  await tool('report', data)
  const { state } = await call('state')
  const { conversationId, fix } = state.bugs[0]
  await call('native', { action: 'release', key, conversationId, attempt: fix.attempt })
  const next = await tool('begin', { key })
  assert.equal(next.worktree, worktree)
  assert.notEqual(next.ticket, ticket)
  await assert.rejects(tool('report', data), /绑定/)
  await tool('report', { ...data, ticket: next.ticket, runId: next.runId, status: 'stopped' })
})

test('插件管理页只展示原生操作和实际差异，普通页面仍提供网页修复', { skip: process.platform !== 'win32' }, async t => {
  const { chromium } = await import('playwright-core')
  const { url, add, call } = await fixture(t)
  const { key } = await add('检查原生入口')
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', req => { if (/git-bugfix\/(models|message|fix|batch|continue|retry)\b/.test(req.url())) errors.push('启动了 CLI 入口') })
  await page.goto(url + '?native=1')
  await page.getByText('复制修复请求', { exact: true }).waitFor()
  assert.equal(await page.getByText('对话详情', { exact: true }).count(), 0)
  const session = 'host:' + randomUUID()
  const run = await call('native', { action: 'begin', session, key })
  await writeFile(path.join(run.worktree, 'check.txt'), 'fixed\n')
  await call('native', { action: 'report', session, key, runId: run.runId, status: 'done', detail: '已修正', verification: '测试通过' })
  await page.getByText('修复记录', { exact: true }).waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(), /Codex CLI|API Key/)
  await page.getByRole('tab', { name: '设置' }).click()
  await page.locator('.bf-settings-page').waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(), /Codex CLI|API Key|Codex 客户端默认设置/)
  await page.getByRole('tab', { name: '缺陷修复', exact: false }).first().click()
  await page.getByText('修复记录', { exact: true }).click()
  await page.getByText('Review', { exact: true }).click()
  await page.locator('#chat-review').getByText('fixed', { exact: false }).first().waitFor()
  assert.equal(await page.locator('.chat-send').count(), 0)
  assert.deepEqual(errors, [])
  await add('网页缺陷')
  await page.goto(url)
  await page.getByText('对话详情', { exact: true }).waitFor()
  assert.equal(await page.getByText('复制修复请求', { exact: true }).count(), 0)
})
