import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { makeTempRepo, runCommand } from './helpers.mjs'
import { replyItem, until } from './interop-helpers.mjs'
import { serve } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'
import { codexBin, cliEnv } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/codex.js'
import { CodexSessionClient } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/codex-client.js'

// Run the desktop package binary as a second stdio server, never as the GUI.
// No credentials, desktop profile, production provider or shared socket.
const skip = !process.env.BUGFIX_TEST_CODEX
async function fixture(t, respond) {
  const repo = await makeTempRepo()
  const home = path.join(repo.root, '.git', 'isolated home')
  await mkdir(home)
  const http = createServer((req, res) => {
    req.resume()
    if (!respond || req.method !== 'POST' || req.url !== '/v1/responses') return res.writeHead(404).end()
    replyItem(res, respond())
  })
  const clients = []
  t.after(async () => {
    for (const client of clients) client.dispose()
    http.closeAllConnections()
    http.close()
    await repo.dispose()
  })
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve))
  const config = path.join(home, 'config.toml')
  await writeFile(config, [
    'model="gpt-5.4"', 'model_reasoning_effort="low"', 'model_provider="fixture"',
    // Only fixed local commands from the loopback responder run in this test repo.
    'sandbox_mode="danger-full-access"', 'approval_policy="never"',
    '[model_providers.fixture]', 'name="fixture"', 'wire_api="responses"',
    'base_url="http://127.0.0.1:' + http.address().port + '/v1"',
  ].join('\n'))
  const bin = codexBin()
  const peerBin = process.env.CODEX_APP_RUNTIME_CLI_PATH || bin
  function connect(exe = bin) {
    const env = { ...cliEnv(exe), CODEX_HOME: home, GIT_ALLOW_PROTOCOL: 'file' }
    delete env.OPENAI_API_KEY
    delete env.CODEX_API_KEY
    const client = new CodexSessionClient({ bin: exe, env, cwd: repo.root, socket: '' })
    clients.push(client)
    return client
  }
  const version = exe => execFileSync(exe, ['--version'], { encoding: 'utf8', windowsHide: true }).trim()
  t.diagnostic('stdio · ' + version(bin) + ' → ' + version(peerBin))
  return { root: repo.root, home, config, connect, peer: () => connect(peerBin) }
}

test('S2/S3 隔离配置写入、独立进程新建空会话与过期版本拒绝', { skip }, async t => {
  const { root, config, connect, peer } = await fixture(t)
  const platform = connect()
  const snapshot = () => platform.request('config/read', { cwd: root, includeLayers: true })
  const user = result => result.layers.find(layer => layer.name.type === 'user' && !layer.name.profile)
  const original = await readFile(config, 'utf8')
  const first = user(await snapshot())
  assert.equal(path.relative(config, first.name.file), '')
  assert.ok(first.version)
  assert.equal(await readFile(config, 'utf8'), original)
  async function defaults(model, effort) {
    const client = peer()
    const result = await client.request('thread/start', { cwd: root, ephemeral: true })
    assert.deepEqual([result.model, result.reasoningEffort], [model, effort])
    t.diagnostic('独立空会话 · ' + result.model + ' / ' + result.reasoningEffort)
    client.dispose()
  }
  await defaults('gpt-5.4', 'low')
  // Opening a project can add a trust entry. Read the version after that change.
  const { url } = await serve(root, undefined, { globalConfigDir: path.dirname(config), codexClient: platform })
  const get = async route => (await fetch(url + 'api/git-bugfix/' + route)).json()
  const save = async body => (await fetch(url + 'api/git-bugfix/codex-defaults', {
    method: 'POST', body: JSON.stringify(body),
  })).json()
  let browser
  try {
    const catalog = await get('models')
    assert.ok(catalog.userDefaults, catalog.error)
    const model = catalog.models.find(item => item.id !== 'gpt-5.4' &&
      ['low', 'medium', 'high'].every(effort => item.supportedReasoningEfforts?.includes(effort))).id
    const { version } = catalog.userDefaults
    const change = { version, model, effort: 'high' }
    assert.equal((await save({ ...change, filePath: config })).code, 'invalid-defaults')
    assert.equal((await save({ ...change, effort: 'unknown' })).code, 'invalid-defaults')
    if (process.platform === 'win32') {
      const { chromium } = await import('playwright-core')
      browser = await chromium.launch({ channel: 'msedge', headless: true })
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
      page.setDefaultTimeout(12000)
      await page.goto(url)
      await page.getByRole('tab', { name: '设置' }).click()
      await page.locator('#bf-default-model').selectOption(model)
      await page.locator('#bf-default-effort').selectOption('high')
      assert.equal(user(await snapshot()).version, version)
      await page.getByRole('button', { name: '保存到本机 Codex' }).click()
      await page.getByText('已写入并核对本项目配置，桌面新会话待验证。').waitFor()
      assert.equal(await page.locator('#bf-default-model').inputValue(), model)
      assert.equal(await page.locator('#bf-default-effort').inputValue(), 'high')
      if (process.env.BUGFIX_DEFAULTS_SCREENSHOT) await page.screenshot({ path: process.env.BUGFIX_DEFAULTS_SCREENSHOT })
      // A second editor has an unsaved draft when a local process updates the file.
      await page.locator('#bf-default-effort').selectOption('low')
      await platform.request('config/batchWrite', {
        expectedVersion: user(await snapshot()).version,
        edits: [{ keyPath: 'model_reasoning_effort', value: 'medium', mergeStrategy: 'replace' }],
      })
      await page.getByRole('button', { name: '刷新配置' }).click()
      await page.getByRole('button', { name: '采用本机值' }).waitFor()
      assert.equal(await page.locator('#bf-default-effort').inputValue(), 'low')
      await page.getByRole('button', { name: '保留我的修改' }).click()
      assert.equal(user(await snapshot()).config.model_reasoning_effort, 'medium')
      await page.locator('#bf-default-effort').selectOption('high')
      await page.getByRole('button', { name: '保存到本机 Codex' }).click()
      await page.getByText('已写入并核对本项目配置，桌面新会话待验证。').waitFor()
    } else {
      assert.equal((await save(change)).effective, true)
    }
    const next = await snapshot()
    assert.notEqual(user(next).version, version)
    for (const values of [user(next).config, next.config]) {
      assert.deepEqual([values.model, values.model_reasoning_effort], [model, 'high'])
    }
    await defaults(model, 'high')
    assert.equal((await save({ ...change, effort: 'low' })).code, 'config-conflict')
    await assert.rejects(platform.request('config/batchWrite', {
      expectedVersion: version, edits: [{ keyPath: 'model', value: 'gpt-5.4', mergeStrategy: 'replace' }],
    }), { configConflict: true })
    await defaults(model, 'high')
  } finally {
    await browser?.close()
    await until(async () => (await fetch(url + 'shutdown', { method: 'POST' })).ok)
    await until(() => platform.disposed)
  }
})

test('A1/A2/A3/E1 两个 Bug 跨运行时反序续聊、重启与真实命令退出码', { skip, timeout: 120000 }, async t => {
  let seq = 0, label, commands = []
  const { root, home, connect, peer } = await fixture(t, () => {
    const id = String(++seq)
    if (commands.length) return {
      type: 'function_call', name: 'exec_command', id: 'fn' + id, call_id: 'call' + id,
      arguments: JSON.stringify({ cmd: commands.shift(), yield_time_ms: 10000 }), status: 'completed',
    }
    return { type: 'message', id: 'msg' + id, role: 'assistant', content: [{ type: 'output_text', text: 'OK ' + label }] }
  })
  await writeFile(path.join(root, 'check.cjs'), [
    "const fs = require('node:fs')",
    "const marker = fs.readFileSync('marker.txt', 'utf8')",
    "if (marker !== process.argv[2]) process.exit(2)",
    "if (process.argv[3] === 'fix') fs.writeFileSync('result.txt', marker)",
    "if (fs.readFileSync('result.txt', 'utf8') !== marker) process.exit(1)",
  ].join('\n'))
  await writeFile(path.join(root, 'result.txt'), 'broken')
  await runCommand('git', ['add', 'check.cjs', 'result.txt'], root)
  await runCommand('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-qm', 'fixture'], root)
  let url, worker
  const start = async () => {
    worker = connect()
    url = (await serve(root, undefined, { globalConfigDir: home, codexClient: worker })).url
  }
  const api = async (route, body) => {
    const res = await fetch(url + 'api/git-bugfix/' + route, body && { method: 'POST', body: JSON.stringify(body) })
    const data = await res.json()
    assert.ok(data.ok, route + ' ' + data.error)
    return data
  }
  const shutdown = async () => {
    if (!url) return
    await api('stop', {})
    await until(async () => (await fetch(url + 'shutdown', { method: 'POST' })).ok)
    await until(() => worker.disposed)
    url = undefined
  }
  await start()
  const bindings = {}
  const read = id => api('conversation?' + new URLSearchParams(bindings[id].target))
  const state = async id => (await api('state')).state.bugs.find(bug => bug.key === bindings[id].target.key)
  async function web(id, n) {
    label = id + n
    const { target } = bindings[id]
    const body = { ...target, requestId: crypto.randomUUID(), mode: n === 1 ? 'start' : 'continue', text: label }
    bindings[id].lastRequest = body
    if (id === 'A' && n === 1) {
      // Lose the HTTP receipt. The only evidence available to the caller is the thread.
      const response = await fetch(url + 'api/git-bugfix/message', { method: 'POST', body: JSON.stringify(body) })
      await response.body.cancel()
    } else await api('message', body)
    const bug = await until(async () => {
      const bug = await state(id)
      assert.notEqual(bug.fix.status, 'failed', bug.fix.error)
      return ['done', 'question'].includes(bug.fix.status) && bug
    })
    assert.equal(bug.fix.worktree, bug.threadCwd)
    if (n === 1) {
      assert.equal(bug.fix.status, 'question')
      Object.assign(bindings[id], { threadId: bug.desktopThreadId, cwd: bug.threadCwd })
      await writeFile(path.join(bug.threadCwd, 'marker.txt'), id)
    } else {
      assert.equal(bug.desktopThreadId, bindings[id].threadId)
      assert.equal(bug.threadCwd, bindings[id].cwd)
      assert.equal(bug.fix.verificationVerdict, 'none')
    }
  }
  try {
    await api('settings', { baseBranch: 'main', autoApply: false })
    for (const id of ['A', 'B']) {
      const { bug: { key, conversationId } } = await api('import-text', { content: 'phase-one-' + id })
      bindings[id] = { target: { key, conversationId } }
      await web(id, 1)
    }
    const { A, B } = bindings
    assert.notEqual(A.threadId, B.threadId)
    assert.notEqual(A.cwd, B.cwd)
    await until(() => !worker.writer)
    const other = peer()
    const visible = await other.pages('thread/list', {})
    const count = visible.filter(item => [A.threadId, B.threadId].includes(item.id)).length
    t.diagnostic('默认 thread/list 可见 ' + count + '/2')
    assert.equal(count, 2)
    await assert.rejects(other.read(A.threadId, B.cwd), /不匹配/)
    for (const id of ['B', 'A']) {
      const { threadId, cwd } = bindings[id]
      assert.deepEqual((await other.read(threadId, cwd)).messages.map(m => m.text), [id + '1', 'OK ' + id + '1'])
      const resumed = await other.request('thread/resume', { threadId, cwd, excludeTurns: true })
      assert.equal(resumed.thread.id, threadId)
      label = id + '2'
      await other.request('turn/start', { threadId, input: [{ type: 'text', text: label, text_elements: [] }] })
      await until(async () => {
        const page = await read(id)
        return !page.external && page.messages?.at(-1)?.text === 'OK ' + label
      })
    }
    other.dispose()
    await shutdown()
    await start()
    const reader = peer()
    const before = seq
    await assert.rejects(api('message', A.lastRequest), /未重复发送/)
    assert.equal(seq, before)
    assert.equal((await state('A')).desktopThreadId, A.threadId)
    for (const id of ['A', 'B']) {
      const { threadId, cwd } = bindings[id]
      if (id === 'B' && process.platform === 'win32') {
        await until(() => !worker.writer)
        await reader.request('thread/resume', { threadId: A.threadId, cwd: A.cwd, excludeTurns: true })
        await until(async () => (await read('A')).desktopLocked)
        await assert.rejects(api('message', { ...A.target, text: 'blocked', mode: 'continue' }), /原会话仍被/)
      }
      commands = ['node check.cjs ' + id, 'node check.cjs ' + id + ' fix', 'node check.cjs ' + id]
      await web(id, 3)
      const history = await reader.read(threadId, cwd)
      const message = history.last.items.find(item => item.type === 'userMessage')
      assert.equal(message.clientId, bindings[id].lastRequest.requestId)
      await assert.rejects(api('message', bindings[id].lastRequest), /未重复发送/)
      const steps = history.last.items.filter(item => item.type === 'commandExecution')
      assert.deepEqual(steps.map(item => item.exitCode), [1, 0, 0])
      assert.ok(steps.every(item => path.relative(cwd, item.cwd) === ''))
      assert.deepEqual(history.messages.filter(m => m.role === 'user').map(m => m.text), [id + '1', id + '2', id + '3'])
      assert.equal(history.messages.at(-1).text, 'OK ' + id + '3')
      assert.equal(await readFile(path.join(cwd, 'result.txt'), 'utf8'), id)
      t.diagnostic(id + ' · ' + threadId + ' · ' + path.basename(cwd) + ' · CLI PID ' + worker.writer?.child?.pid + ' · 1 → 0 → 0')
    }
    assert.equal((await state('A')).desktopThreadId, A.threadId)
    assert.equal((await state('B')).desktopThreadId, B.threadId)
    const all = await reader.pages('thread/list', { sourceKinds: ['appServer', 'cli', 'vscode', 'exec', 'unknown'] })
    assert.deepEqual(all.map(thread => thread.id).sort(), [A.threadId, B.threadId].sort())
    assert.equal(await readFile(path.join(A.cwd, 'result.txt'), 'utf8'), 'A')
    assert.equal(await readFile(path.join(root, 'result.txt'), 'utf8'), 'broken')
    assert.equal((await runCommand('git', ['status', '--porcelain'], root)).stdout, '')
  } finally { await shutdown() }
})
