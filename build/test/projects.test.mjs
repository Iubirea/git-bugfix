import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { makeTempRepo } from './helpers.mjs'
import { serve } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'
import { Fixer } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/fixer.js'
import { RepoStore } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/state.js'

function fakeContext(activate, globalConfigDir) {
  return {
    globalConfigDir,
    logger: { info() {}, warn() {}, error() {} },
    get(name) {
      if (name === 'agents') return { get: () => ({}) }
      if (name === 'subagents') return { startActivation: activate }
      return undefined
    },
  }
}

async function waitFor(fn, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return
    await delay(50)
  }
  throw new Error('等待超时')
}

test('跨项目并发修复严格受全局「并行数」约束（同进程与跨进程）', async t => {
  const repoA = await makeTempRepo()
  const repoB = await makeTempRepo()
  const globalDir = await mkdtemp(path.join(os.tmpdir(), 'git-bugfix-global-'))
  // startSingle returns before the final store save and slot release.
  const tasks = []
  class TrackedFixer extends Fixer {
    runSingle(...args) {
      const task = super.runSingle(...args)
      tasks.push(task)
      return task
    }
  }
  let draining = false
  async function finishTasks() {
    draining = true
    for (const release of releaseQueue.splice(0)) release()
    const results = await Promise.allSettled(tasks)
    for (const result of results) if (result.status === 'rejected') throw result.reason
  }
  t.after(async () => {
    try {
      await finishTasks()
    } finally {
      await Promise.all([repoA.dispose(), repoB.dispose(), rm(globalDir, { recursive: true, force: true })])
    }
  })

  // 1) 同进程两项目，并行数 = 1
  let started = 0
  let active = 0
  let maxActive = 0
  const releaseQueue = []
  const activate = spec => {
    started += 1
    active += 1
    if (active > maxActive) maxActive = active
    const gate = draining ? Promise.resolve() : new Promise(resolve => releaseQueue.push(resolve))
    return {
      result: (async () => {
        await gate
        active -= 1
        return {
          structured: { status: 'answered', summary: '已处理', detail: '完成' },
          outputText: JSON.stringify({ status: 'answered', summary: '已处理', detail: '完成' }),
        }
      })(),
      async dispose() {},
    }
  }

  const ctx = fakeContext(activate, globalDir)
  const store = new RepoStore({ ctx, logger: ctx.logger })
  const fixer = new TrackedFixer({ ctx, store, autoBrief: false, globalConfigDir: globalDir })

  const reqA = { sessionId: 's1', cwd: repoA.root }
  const reqB = { sessionId: 's1', cwd: repoB.root }

  await fixer.updateSettings(reqB, { baseBranch: 'main' })
  await fixer.updateSettings(reqA, { baseBranch: 'main', parallel: 1, subagentProvider: 'codex' })
  const stateB = await fixer.getState(reqB)
  assert.equal(stateB.settings.parallel, 1, '项目 B 应同步读取全局并行数')

  const impA = await fixer.importText(reqA, { title: '项目A缺陷1', content: '描述A1', mode: 'append' })
  const impB = await fixer.importText(reqB, { title: '项目B缺陷1', content: '描述B1', mode: 'append' })

  await fixer.startSingle(reqA, impA.bug.key)
  await fixer.startSingle(reqB, impB.bug.key)

  await waitFor(() => releaseQueue.length === 1)
  await delay(250)
  assert.equal(active, 1, '并行数为 1 时两个项目合计只能运行 1 个任务')
  assert.equal(maxActive, 1)

  releaseQueue.shift()()
  await waitFor(() => releaseQueue.length === 1)
  assert.equal(active, 1)
  assert.equal(maxActive, 1)

  releaseQueue.shift()()
  await Promise.all(tasks)
  assert.equal(started, 2)

  // 2) 跨进程（两个独立 Fixer 共享 globalDir），并行数 = 2，启动 4 个任务
  active = 0
  maxActive = 0
  const ctx2 = fakeContext(activate, globalDir)
  const store2 = new RepoStore({ ctx: ctx2, logger: ctx2.logger })
  const fixer2 = new TrackedFixer({ ctx: ctx2, store: store2, autoBrief: false, globalConfigDir: globalDir })

  await fixer.updateSettings(reqA, { parallel: 2 })
  assert.equal((await fixer2.getState(reqB)).settings.parallel, 2, '跨进程项目 B 应同步全局并行数为 2')

  const a2 = await fixer.importText(reqA, { title: '项目A缺陷2', content: '描述A2', mode: 'append' })
  const a3 = await fixer.importText(reqA, { title: '项目A缺陷3', content: '描述A3', mode: 'append' })
  const b2 = await fixer2.importText(reqB, { title: '项目B缺陷2', content: '描述B2', mode: 'append' })
  const b3 = await fixer2.importText(reqB, { title: '项目B缺陷3', content: '描述B3', mode: 'append' })

  await fixer.startSingle(reqA, a2.bug.key)
  await fixer.startSingle(reqA, a3.bug.key)
  await fixer2.startSingle(reqB, b2.bug.key)
  await fixer2.startSingle(reqB, b3.bug.key)

  await waitFor(() => releaseQueue.length === 2)
  await delay(300)
  assert.equal(active, 2, '并行数为 2 时跨进程所有项目合计最多 2 个同时运行')
  assert.equal(maxActive, 2)

  // Queued jobs may not have reached activate yet when the first pair finishes.
  await finishTasks()
  assert.equal(started, 6)
  assert.equal(active, 0)
  assert.equal(maxActive, 2)
})

test('左侧「项目」板块位于设置下方，支持点击右侧图标添加文件夹并切换展示对应缺陷', { skip: process.platform !== 'win32' }, async () => {
  const { chromium } = await import('playwright-core')
  const repoA = await makeTempRepo()
  const repoB = await makeTempRepo()
  const globalDir = await mkdtemp(path.join(os.tmpdir(), 'git-bugfix-ui-'))
  let session, browser
  try {
    session = await serve(repoA.root, () => assert.fail('不应启动修复'), {
      globalConfigDir: globalDir,
      pick: async () => repoB.root,
    })
    browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage({ viewport: { width: 1544, height: 820 } })
    await page.route('**/api/git-bugfix/models', route => route.fulfill({ json: { ok: true, models: [{ id: 'gpt-5', name: 'GPT-5' }] } }))
    await page.goto(session.url)

    const sidebar = page.locator('.bf-sidebar')
    await sidebar.waitFor()

    // 1. 顶部红框内的项目选择器和分支标识已去除
    assert.equal(await page.locator('.bf-head .project').count(), 0)
    assert.equal(await page.locator('.bf-head .project-switch').count(), 0)
    assert.equal(await page.locator('.bf-head .bf-code').count(), 0)

    // 2. 「项目」板块位于「设置」页签下方，且右侧有添加项目图标按钮
    const settingsBox = await sidebar.getByRole('tab', { name: /设置/ }).boundingBox()
    const projectsSection = sidebar.locator('.bf-sidebar-projects')
    await projectsSection.waitFor()
    const projectsBox = await projectsSection.boundingBox()
    assert.ok(projectsBox.y >= settingsBox.y + settingsBox.height - 2, '项目板块应在设置页签下方')

    const titleBox = await projectsSection.locator('.bf-projects-title').boundingBox()
    const addBtn = projectsSection.getByRole('button', { name: '添加项目' })
    const addBox = await addBtn.boundingBox()
    assert.ok(addBox.x > titleBox.x + titleBox.width, '添加项目图标应在「项目」文字右侧')

    // 3. 先在项目 A 中导入一条缺陷
    await page.getByRole('button', { name: '文字导入' }).click()
    await page.getByPlaceholder('粘贴报错日志、问题现象、排查或修改要求…').fill('仅属于项目A的缺陷')
    await page.getByRole('button', { name: '添加到列表' }).click()
    await page.locator('.bf-bug', { hasText: '仅属于项目A的缺陷' }).waitFor()

    // 4. 点击「项目」右侧图标添加项目 B，自动切换到项目 B 并展示空缺陷列表
    await addBtn.click()
    const repoBName = path.basename(repoB.root)
    const repoAName = path.basename(repoA.root)
    const projBBtn = projectsSection.getByRole('button', { name: repoBName, exact: true })
    await projBBtn.waitFor()
    assert.equal(await projBBtn.getAttribute('aria-current'), 'true')
    await page.getByText('还没有缺陷').waitFor()
    assert.equal(await page.getByText('仅属于项目A的缺陷').count(), 0)

    // 5. 在项目 B 中导入一条属于项目 B 的缺陷
    await page.getByRole('button', { name: '文字导入' }).click()
    await page.getByPlaceholder('粘贴报错日志、问题现象、排查或修改要求…').fill('仅属于项目B的缺陷')
    await page.getByRole('button', { name: '添加到列表' }).click()
    await page.locator('.bf-bug', { hasText: '仅属于项目B的缺陷' }).waitFor()

    // 6. 切到设置页修改并行数为 4，再切回项目 A，验证右侧切回缺陷列表展示项目 A 缺陷且并行数同步为 4
    await sidebar.getByRole('tab', { name: /设置/ }).click()
    await page.locator('#bf-parallel').waitFor()
    const savePromise = page.waitForResponse(res => res.url().includes('/api/git-bugfix/settings'))
    await page.locator('#bf-parallel').fill('4')
    await page.locator('#bf-parallel').blur()
    const saveRes = await savePromise
    assert.equal(saveRes.status(), 200, await saveRes.text())

    await sidebar.getByRole('button', { name: '收起侧边栏' }).click()
    const projABtn = projectsSection.getByRole('button', { name: repoAName, exact: true })
    await projABtn.locator('.bf-project-icon').hover()
    assert.equal(await projABtn.getAttribute('title'), repoAName)
    assert.equal(await projBBtn.getAttribute('title'), repoBName)
    assert.equal(await projectsSection.locator('.bf-project-name, .bf-project-remove').count(), 0)
    await projABtn.click()
    await sidebar.getByRole('button', { name: '展开侧边栏' }).click()
    await page.locator('.bf-bug', { hasText: '仅属于项目A的缺陷' }).waitFor()
    assert.equal(await page.getByText('仅属于项目B的缺陷').count(), 0)

    await sidebar.getByRole('tab', { name: /设置/ }).click()
    await page.locator('#bf-parallel').waitFor()
    assert.equal(await page.locator('#bf-parallel').inputValue(), '4')

    // 6.5 在设置页内直接切换不同项目（保持留在设置页）
    const settingProjectSelect = page.locator('#bf-setting-project')
    await settingProjectSelect.waitFor()
    assert.equal(await settingProjectSelect.inputValue(), repoA.root)
    await settingProjectSelect.selectOption(repoB.root)
    await page.waitForFunction(expected => document.querySelector('#bf-setting-project')?.value === expected, repoB.root)
    assert.equal(await sidebar.getByRole('tab', { name: /设置/ }).getAttribute('aria-selected'), 'true')
    await settingProjectSelect.selectOption(repoA.root)
    await page.waitForFunction(expected => document.querySelector('#bf-setting-project')?.value === expected, repoA.root)
    await page.locator('.bf-loading-overlay').waitFor({ state: 'detached' })

    // 7. 删除项目 B 文件夹后刷新页面：项目 B 灰化不可选择，无错误提示，但可移除
    await delay(150)
    await repoB.dispose()
    await page.reload()
    await projectsSection.waitFor()
    const missingBtn = projectsSection.getByRole('button', { name: repoBName, exact: true })
    await missingBtn.waitFor()
    assert.equal(await missingBtn.isDisabled(), true, '不存在的文件夹应灰化禁用不可选择')
    assert.equal(await page.locator('.bf-banner--error').count(), 0, '不存在的文件夹不应弹出错误提示')
    const removeMissingBtn = projectsSection.getByRole('button', { name: `移除项目 ${repoBName}` })
    await removeMissingBtn.click()
    await missingBtn.waitFor({ state: 'detached' })
  } finally {
    await browser?.close()
    if (session) await fetch(session.url + 'shutdown', { method: 'POST' })
    await repoA.dispose()
    await repoB.dispose().catch(() => {})
    await rm(globalDir, { recursive: true, force: true })
  }
})
