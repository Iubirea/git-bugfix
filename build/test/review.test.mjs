import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { makeTempRepo, runCommand, stubContext } from './helpers.mjs'
import { serve } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'
import { RepoStore } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/state.js'

test('对话完成后可复核多个文件，切换布局或双击定位时保留对话草稿', { skip: process.platform !== 'win32' }, async () => {
  const { chromium } = await import('playwright-core')
  const repo = await makeTempRepo()
  let finishRepair
  const repairReady = new Promise(resolve => { finishRepair = resolve })
  let session, browser
  try {
    await mkdir(path.join(repo.root, 'src'))
    await writeFile(path.join(repo.root, 'src/cart.js'), 'export function total(items) {\n  return items[0].price\n}\n')
    await runCommand('git', ['add', 'src/cart.js'], repo.root)
    await runCommand('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@localhost', 'commit', '-qm', 'cart'], repo.root)
    const store = new RepoStore(stubContext())
    const { record } = await store.ensure(repo.root)
    record.settings.baseBranch = 'main'
    store.appendTextDefect(record, { title: '空购物车结算报错' })
    await store.save(record)
    session = await serve(repo.root, spec => ({
      dispose: async () => {},
      result: (async () => {
        if (spec.outputSchema.properties.brief) return { structured: { brief: '购物车' } }
        await repairReady
        await writeFile(path.join(spec.cwd, 'src/cart.js'), 'export function total(items) {\n  return items.reduce((sum, item) => {\n    return sum + item.price\n  }, 0)\n}\n')
        await mkdir(path.join(spec.cwd, 'test'))
        await writeFile(path.join(spec.cwd, 'test/cart.test.js'), "import { total } from '../src/cart.js'\nimport assert from 'node:assert/strict'\n\nassert.equal(total([]), 0)\n")
        await writeFile(path.join(spec.cwd, 'test/示例.bin'), Buffer.from([0, 10, 1]))
        return { structured: { status: 'fixed', summary: '修复空购物车结算', detail: '已修复结算报错。空购物车的总价为 0，并补充了回归测试。' } }
      })(),
    }))
    browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const errors = []
    const diffs = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', msg => { if (['warning', 'error'].includes(msg.type())) errors.push(msg.text()) })
    page.on('request', request => {
      if (request.url().includes('/api/git-bugfix/diff?')) diffs.push(new URL(request.url()).searchParams.get('file'))
    })
    await page.route('**/api/git-bugfix/models', route => route.fulfill({ json: { ok: true, models: [] } }))
    await page.route('**/layout', route => route.fulfill({ status: 200 }))
    await page.goto(session.url)
    assert.equal(page.url(), session.url)
    assert.match(await page.title(), /Git 缺陷修复台/)
    const button = name => page.getByRole('button', { name, exact: true })
    const detail = page.locator('.bf-bug [id$="-detail"]')
    await button('展开详情').click()
    assert.equal(await detail.textContent(), '待处理')
    await button('对话详情').click()
    const panel = page.locator('#chat-review')
    const summary = page.locator('.change-summary')
    const draft = page.getByLabel('发送给 AI 的消息')
    await button('展开复核面板').click()
    await panel.getByText('暂无可复核的文件改动。').waitFor()
    await button('收起复核面板').click()
    await draft.fill('修复空购物车的结算错误，并补充测试。')
    await button('发送').click()
    await page.locator('.bf-chat .bf-badge--running').waitFor()
    // The list and the open conversation refresh on separate polling cycles.
    await detail.filter({ hasText: '处理中' }).waitFor({ state: 'attached' })
    assert.equal(await detail.textContent(), '处理中')
    finishRepair()
    await summary.waitFor({ timeout: 30000 })
    await page.getByRole('log', { name: '会话记录' }).getByText('已修复结算报错。空购物车的总价为 0，并补充了回归测试。', { exact: false }).waitFor()
    assert.equal(await summary.locator('.review-file').count(), 3)
    assert.equal(await summary.locator('.change-heading .review-stats').textContent(), '+7−1')
    assert.deepEqual(diffs, [])
    await draft.fill('再检查一下商品数量。')
    await button('Review').click()
    await button('左右比对').click()
    const first = panel.locator('section').first()
    const before = first.getByRole('region', { name: '修改前', exact: true })
    const after = first.getByRole('region', { name: '修改后', exact: true })
    await before.getByText('return items[0].price', { exact: true }).waitFor()
    await after.getByText('return sum + item.price', { exact: true }).waitFor()
    assert.ok((await before.boundingBox()).x < (await after.boundingBox()).x)
    assert.equal(await before.locator('.gap').count(), 2)
    await panel.getByText('二进制文件，无法显示文本对比。').waitFor()
    await panel.getByText('assert.equal(total([]), 0)', { exact: true }).waitFor()
    await button('上下比对').click()
    const inline = first.locator('.stack .changed')
    assert.equal(await inline.count(), 4)
    assert.match(await inline.first().innerText(), /items\[0\]/)
    assert.match(await inline.nth(1).innerText(), /items.reduce/)
    assert.equal(diffs.length, 3)
    await button('收起复核面板').click()
    assert.equal(await panel.isVisible(), false)
    await summary.getByText('cart.test.js', { exact: true }).dblclick()
    await panel.getByText('assert.equal(total([]), 0)', { exact: true }).waitFor()
    assert.equal(await first.locator('button').getAttribute('aria-expanded'), 'false')
    await first.locator('button').click()
    await inline.first().waitFor()
    await page.setViewportSize({ width: 390, height: 844 })
    assert.ok(await panel.isVisible())
    assert.equal(await draft.isVisible(), false)
    await button('收起复核面板').click()
    assert.equal(await draft.inputValue(), '再检查一下商品数量。')
    await page.setViewportSize({ width: 1440, height: 900 })
    await button('返回缺陷列表').click()
    const file = page.locator('.bf-file').filter({ hasText: 'src/cart.js' })
    if (!await file.isVisible()) await page.locator('.bf-bug-compact-main').click()
    assert.equal(await detail.textContent(), '修复空购物车结算')
    assert.equal(await detail.locator('*').count(), 0)
    await file.click()
    const diff = page.getByRole('dialog', { name: '代码差异' })
    await diff.locator('.compare.stack .pane-1 .changed').first().waitFor()
    await diff.getByRole('button', { name: '左右比对' }).click()
    assert.equal(await diff.locator('.compare.side .pane-0 .gap').count(), 2)
    assert.deepEqual(errors, [])
  } finally {
    finishRepair()
    await browser?.close()
    if (session) await fetch(session.url + 'shutdown', { method: 'POST' })
    await repo.dispose()
  }
})
