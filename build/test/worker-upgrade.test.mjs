import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdir, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { makeTempRepo, stubContext } from './helpers.mjs'
import { startWeb } from '../../web/server.mjs'
import { RepoStore, snapshot } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/state.js'
import { appendMessage } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/conversation.js'
import { sessionFile } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'

test('旧网页在任务运行时拦截丢弃，空闲后升级同一项目并允许清理旧版残留', { skip: process.platform !== 'win32' }, async t => {
  const { chromium } = await import('playwright-core')
  const repo = await makeTempRepo()
  const cwd = await realpath(repo.root)
  const file = sessionFile(cwd)
  const globalConfigDir = path.join(cwd, '.git', 'web-settings')
  const store = new RepoStore(stubContext())
  const { record } = await store.ensure(cwd)
  record.settings.baseBranch = 'main'
  const bug = store.appendTextDefect(record, { title: '旧版丢弃的任务' })
  await appendMessage(cwd, bug, 'error', '修复已被停止')
  bug.fix.discardedAt = Date.now()
  await store.save(record)
  let busy = true
  let discards = 0
  const old = createServer(async (req, res) => {
    if (req.url.endsWith('/project')) return res.end(JSON.stringify({ cwd, apiVersion: 10 }))
    if (req.url.endsWith('/shutdown') && req.method === 'POST') {
      if (busy) return res.writeHead(409).end()
      await rm(file)
      return res.end()
    }
    if (req.url.endsWith('/discard')) discards++
    if (req.url.includes('/state')) {
      const state = snapshot(record)
      state.bugs = [{ ...bug, fix: { ...bug.fix, status: 'stopped' } }]
      return res.end(JSON.stringify({ ok: true, state }))
    }
    res.writeHead(404).end()
  })
  await new Promise(resolve => old.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + old.address().port + '/' + randomBytes(32).toString('hex') + '/'
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify({ pid: process.pid, url }), { flag: 'wx' })
  const { server, origin } = await startWeb({ port: 0, globalConfigDir })
  let browser
  t.after(async () => {
    await browser?.close()
    server.close()
    old.close()
    const worker = await readFile(file, 'utf8').then(JSON.parse, () => null)
    if (worker?.url === url) await rm(file)
    else if (worker) {
      await fetch(worker.url + 'shutdown', { method: 'POST' })
      await delay(500)
    }
    await repo.dispose()
  })
  const opened = await fetch(origin + '/open', { method: 'POST', headers: { origin }, body: cwd })
  assert.equal(opened.status, 200)
  const { href } = await opened.json()
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage()
  page.setDefaultTimeout(15000)
  await page.route('**/api/git-bugfix/models', route => route.fulfill({ json: { ok: true, models: [] } }))
  await page.goto(origin + href)
  const click = label => page.locator('.bf-bug-actions').getByText(label, { exact: true }).click()
  await click('丢弃修复')
  await click('确认丢弃')
  await page.getByText(/项目服务版本过旧/).first().waitFor()
  assert.equal(discards, 0)
  assert.equal(page.url(), origin + href)
  busy = false
  await page.reload()
  await page.waitForURL(current => current.pathname !== href)
  const project = await (await fetch(page.url() + 'project')).json()
  assert.equal(project.cwd, cwd)
  assert.ok(project.apiVersion >= 11)
  await click('丢弃修复')
  await click('取消')
  await click('对话详情')
  await page.getByRole('log').getByText('修复已被停止').waitFor()
  await page.getByText('返回缺陷列表').click()
  await click('丢弃修复')
  await click('确认丢弃')
  await page.getByText(/已丢弃缺陷.*并清空对话详情/).first().waitFor()
  await click('对话详情')
  await page.getByRole('log').getByText(/告诉 AI 要修改什么/).waitFor()
  assert.equal(discards, 0)
})
