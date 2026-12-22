import assert from 'node:assert/strict'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { makeTempRepo } from './helpers.mjs'
import { serve } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'
import { compatibleEffort, modelReasoning, normalizeEffort } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/reasoning.js'

test('空档位、旧目录和单档不覆盖 CLI，换模型优先默认档，其次就近吸附', () => {
  for (const value of [null, '', [], 'HIGH', 'high\n', 'high" -c model="bad', {}]) {
    assert.equal(normalizeEffort(value), '')
  }
  for (const reasoningEfforts of [undefined, [], [null, 'bad'], 'high']) {
    assert.deepEqual(modelReasoning({ reasoningEfforts }), {})
  }
  assert.equal(compatibleEffort(undefined, 'high'), '')
  assert.equal(compatibleEffort(modelReasoning({ reasoningEfforts: ['low'] }), 'high'), '')
  const model = modelReasoning({ reasoningEfforts: ['medium', 'low'] })
  assert.equal(compatibleEffort(model, ''), '')
  assert.equal(compatibleEffort(model, 'xhigh'), 'medium')
  model.defaultReasoningEffort = 'low'
  assert.equal(compatibleEffort(model, 'xhigh'), 'low')
  assert.equal(compatibleEffort(model, 'medium'), 'medium')
})

test('思考强度滑块支持键盘、鼠标、触控和模型切换，发送仅覆盖本次对话', { skip: process.platform !== 'win32' }, async t => {
  const { chromium } = await import('playwright-core')
  const repo = await makeTempRepo()
  const { url } = await serve(repo.root, () => assert.fail('不应调用真实模型'), {
    globalConfigDir: path.join(repo.root, '.git', 'preferences'),
  })
  let browser
  t.after(async () => {
    await browser?.close()
    for (let i = 0; i < 80; i++) {
      if ((await fetch(url + 'shutdown', { method: 'POST' })).ok) break
      await delay(50)
    }
    await repo.dispose()
  })
  const post = async (route, body) => (await fetch(url + 'api/git-bugfix/' + route,
    { method: 'POST', body: JSON.stringify(body) })).json()
  await post('settings', { baseBranch: 'main', autoApply: false })
  const { bug } = await post('import-text', { content: '订单金额计算异常' })
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ viewport: { width: 1360, height: 850 }, hasTouch: true })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', msg => { if (['warning', 'error'].includes(msg.type())) errors.push(msg.text()) })
  const catalog = { ok: true, defaultModel: 'sol', defaultReasoningEffort: 'high', models: [
    { id: 'sol', name: 'GPT-6.2 Sol', supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultReasoningEffort: 'low' },
    { id: 'astra', name: 'GPT-6.3-Astra', serviceTiers: [{ id: 'priority', name: 'Fast' }], supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'ultra', 'persistent'], defaultReasoningEffort: 'medium' },
    { id: 'lite', name: 'Lite', supportedReasoningEfforts: ['low', 'medium'], defaultReasoningEffort: 'low' },
    { id: 'fixed', name: 'Fixed', supportedReasoningEfforts: ['medium'] },
  ] }
  await page.route('**/api/git-bugfix/models*', route => route.fulfill({ json: catalog }))
  await page.goto(url)
  assert.equal(page.url(), url)
  assert.match(await page.title(), /Git 缺陷修复台/)
  await page.locator('[data-bug-key="' + bug.key + '"]').getByRole('button', { name: '对话详情', exact: true }).click()
  const trigger = page.locator('.chat-model>button')
  const card = page.locator('.chat-effort')
  const slider = page.getByRole('slider', { name: '思考强度' })
  const label = trigger.locator('strong')
  const capture = async name => {
    if (!process.env.EFFORT_SCREENSHOTS) return
    const box = await page.locator('.chat-composer').boundingBox()
    const right = box.x + box.width
    await page.screenshot({ path: path.join(process.env.EFFORT_SCREENSHOTS, name + '.png'),
      clip: { x: Math.max(0, right - 390), y: box.y - 95, width: Math.min(404, right + 14), height: 207 } })
  }
  assert.equal(await label.innerText(), '高')
  await trigger.click()
  const models = card.getByTitle('选择修复模型')
  await models.click()
  await page.getByRole('button', { name: 'GPT-6.3-Astra' }).click()
  await trigger.click()
  assert.equal(await models.innerText(), 'GPT-6.3 Astra')
  assert.equal(await card.locator('.effort-ticks i').count(), 5)
  assert.equal(await card.locator('[data-filled=true]').count(), 2)
  await capture('effort-high')
  const speed = card.locator('.effort-speed')
  await speed.click()
  assert.equal(await speed.getAttribute('aria-pressed'), 'true')
  assert.equal(await trigger.locator('.speed-badge').count(), 1)
  await speed.click()
  assert.equal(await trigger.locator('.speed-badge').count(), 0)
  const infinity = card.getByRole('button', { name: '持续思考' })
  await infinity.click()
  assert.equal(await label.innerText(), '持续')
  await infinity.click()
  assert.equal(await label.innerText(), '高')
  const astra = await slider.boundingBox()
  await page.mouse.click(astra.x + astra.width - 5, astra.y + 14)
  assert.equal(await label.innerText(), '极致')
  assert.equal(await infinity.isVisible(), true)
  assert.equal(await card.locator('.effort-ticks').count(), 1)
  await capture('effort-astra-ultra')
  await slider.press('ArrowLeft')
  await slider.press('ArrowLeft')
  await models.click()
  await page.getByRole('button', { name: 'GPT-6.2 Sol', exact: true }).click()
  await trigger.click()
  assert.equal(await infinity.count(), 0)
  await slider.press('ArrowRight')
  assert.equal(await label.innerText(), '超高')
  assert.equal(await card.locator('strong').innerText(), '超高')
  await slider.press('ArrowLeft')
  const { x, y, width } = await slider.boundingBox()
  await page.mouse.click(x + 3, y + 14)
  assert.equal(await label.innerText(), '低')
  await page.mouse.move(x + 14, y + 14)
  await page.mouse.down()
  await page.mouse.move(x + width - 8, y + 14, { steps: 12 })
  assert.equal(await label.innerText(), '极致')
  await page.mouse.up()
  assert.equal(await card.locator('.effort-ticks').count(), 1)
  await capture('effort-light')
  await page.keyboard.press('Escape')
  assert.equal(await card.count(), 0)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await trigger.tap()
  await slider.tap({ position: { x: 140, y: 14 } })
  assert.equal(await label.innerText(), '超高')
  await capture('effort-dark')
  await page.locator('.chat-log').click({ position: { x: 30, y: 50 } })
  assert.equal(await card.count(), 0)
  await trigger.click()
  await card.getByRole('button').click()
  await page.getByRole('button', { name: 'Lite' }).click()
  assert.equal(await label.innerText(), '低')
  await trigger.click()
  await card.getByRole('button').click()
  await page.getByRole('button', { name: 'Fixed' }).click()
  await trigger.click()
  assert.equal(await slider.count(), 0)
  await page.getByRole('button', { name: '刷新模型' }).click()
  assert.equal(await page.getByRole('button', { name: /跟随 Codex 默认/ }).count(), 0)
  await page.getByRole('button', { name: 'GPT-6.2 Sol', exact: true }).click()
  await trigger.click()
  await slider.press('End')
  await slider.press('Escape')
  let release
  const waiting = new Promise(resolve => { release = resolve })
  await page.route('**/api/git-bugfix/message*', async route => {
    await waiting
    await route.fulfill({ json: { ok: true } })
  })
  await page.getByLabel('发送给 AI 的消息').fill('检查订单金额')
  const pending = page.waitForRequest(/\/api\/git-bugfix\/message\b/)
  await page.locator('.chat-send').click()
  const request = (await pending).postDataJSON()
  assert.equal(request.codexReasoningEffort, 'ultra')
  assert.equal(await trigger.isDisabled(), true)
  release()
  await page.locator('.chat-model>button:enabled').waitFor()
  assert.deepEqual(errors, [])
})
