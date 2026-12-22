import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { makeTempRepo } from './helpers.mjs'
import { startWeb } from '../../web/server.mjs'
import { serve } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'

test('网页版收到旧状态后自动跟进单条和批量修复，列表操作无需重新加载页面', { skip: process.platform !== 'win32' }, async () => {
  const { chromium } = await import('playwright-core')
  const repo = await makeTempRepo()
  const globalConfigDir = path.join(repo.root, '.git', 'web-ui-settings')
  let session, server, browser
  try {
    session = await serve(repo.root, spec => {
      if (spec.outputSchema.properties.brief) {
        return { result: Promise.resolve({ structured: { brief: '测试项目' } }), dispose: async () => {} }
      }
      let finish
      const result = new Promise(resolve => { finish = resolve })
      return { result, dispose: async () => finish({ stopReason: 'aborted' }) }
    }, { globalConfigDir })
    const gateway = await startWeb({ port: 0, open: async () => session.url, globalConfigDir })
    server = gateway.server
    const opened = await fetch(gateway.origin + '/open', { method: 'POST', headers: { origin: gateway.origin }, body: repo.root })
    assert.equal(opened.status, 200)
    const url = gateway.origin + (await opened.json()).href
    const api = async (name, body) => {
      const response = await fetch(url + 'api/git-bugfix/' + name, body ? {
        method: 'POST', headers: { origin: gateway.origin }, body: JSON.stringify(body),
      } : {})
      const data = await response.json()
      assert.equal(response.status, 200, data.error)
      return data
    }
    await api('settings', { baseBranch: 'main', autoApply: false })
    await api('import-text', { title: '修复状态回归' })
    browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(15000)
    const errors = []
    let navigations = 0
    page.on('pageerror', error => errors.push(error.message))
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++ })
    await page.route('**/api/git-bugfix/models', route => route.fulfill({ json: { ok: true, models: [] } }))

    let staleRead
    await page.route(/\/api\/git-bugfix\/state\?/, route => {
      if (!staleRead) return route.continue()
      const json = staleRead
      staleRead = undefined
      return route.fulfill({ json })
    })
    await page.route(/\/api\/git-bugfix\/(fix|batch)$/, async route => {
      const before = await api('state')
      const response = await route.fetch()
      assert.equal(response.status(), 200)
      staleRead = before
      await route.fulfill({ json: before })
    })

    await page.goto(url)
    assert.match(await page.title(), /Git 缺陷修复台/)
    assert.equal(page.url(), url)
    const card = page.locator('.bf-bug')
    const click = (item, label) => item.locator('.bf-bug-actions').getByText(label, { exact: true }).click()
    const status = (item, label) => item.locator('.bf-badge').getByText(label, { exact: true }).waitFor()
    const toolbarStop = page.getByRole('button', { name: '停止修复', exact: true })
    await click(card, '修复')
    await page.getByText('已开始修复', { exact: true }).waitFor()
    await page.getByText('进行中 1', { exact: true }).waitFor()
    await status(card, '修复中')
    await card.getByText('实时进度', { exact: true }).waitFor()
    await toolbarStop.waitFor()
    await click(card, '停止修复')
    await status(card, '已停止')
    await toolbarStop.waitFor({ state: 'hidden' })

    await click(card, '编辑描述')
    await card.getByRole('textbox', { name: '问题概述 *', exact: true }).fill('已更新缺陷描述')
    await card.getByRole('button', { name: '保存修改' }).click()
    await card.getByRole('heading', { name: '已更新缺陷描述' }).waitFor()

    await page.getByRole('button', { name: '文字导入', exact: true }).click()
    const textImport = page.getByRole('region', { name: '文字导入' })
    await textImport.getByPlaceholder('粘贴报错日志、问题现象、排查或修改要求…').fill('批量修复测试')
    await textImport.getByRole('button', { name: '添加到列表' }).click()
    const batchCard = card.filter({ hasText: '批量修复测试' })
    await status(batchCard, '待修复')
    await page.getByRole('button', { name: '自动修复（全部待修复 1）', exact: true }).click()
    await status(batchCard, '修复中')
    await toolbarStop.click()
    await status(batchCard, '已停止')
    await toolbarStop.waitFor({ state: 'hidden' })
    await click(batchCard, '删除')
    await click(batchCard, '确认删除')
    await batchCard.waitFor({ state: 'detached' })
    await page.getByRole('button', { name: '清空列表', exact: true }).click()
    await page.getByRole('button', { name: '确认清空', exact: true }).click()
    await page.getByText('还没有缺陷', { exact: true }).waitFor()

    await page.route('**/api/git-bugfix/models', route => route.fulfill({
      json: { ok: true, models: [], defaultModel: 'not-in-catalog', desktop: { showContextUsage: true } },
    }))
    await api('import-text', { title: '网页对话控件回归' })
    await click(card, '对话详情')
    const chat = page.getByRole('region', { name: /对话详情/ })
    await chat.getByRole('button', { name: '添加文件', exact: true }).waitFor()
    assert.equal(await chat.locator('.chat-access, .chat-context, .chat-model, .chat-mic').count(), 0)
    await chat.getByRole('button', { name: '语音输入', exact: true }).waitFor()
    await chat.getByLabel('发送给 AI 的消息').fill('请检查附件')
    await chat.locator('input[type=file]').setInputFiles({
      name: 'repro.txt', mimeType: 'text/plain', buffer: Buffer.from('fixture'),
    })
    const message = page.waitForRequest('**/api/git-bugfix/message')
    await chat.getByRole('button', { name: '发送', exact: true }).click()
    const body = (await message).postDataJSON()
    assert.equal(body.text, '请检查附件')
    assert.equal(body.files[0].name, 'repro.txt')
    for (const field of ['access', 'codexModel', 'codexReasoningEffort', 'serviceTier']) {
      assert.equal(Object.hasOwn(body, field), false)
    }
    await chat.locator('.chat-user').filter({ hasText: '请检查附件' }).waitFor()
    assert.equal(navigations, 1)
    assert.deepEqual(errors, [])
  } finally {
    await browser?.close()
    server?.close()
    if (session) {
      const response = await fetch(session.url + 'shutdown', { method: 'POST' })
      if (response.status === 409) {
        await fetch(session.url + 'api/git-bugfix/stop', { method: 'POST', body: '{}' })
        for (let attempt = 0; attempt < 30; attempt++) {
          await delay(100)
          if ((await fetch(session.url + 'shutdown', { method: 'POST' })).ok) break
        }
      }
    }
    await repo.dispose()
  }
})
