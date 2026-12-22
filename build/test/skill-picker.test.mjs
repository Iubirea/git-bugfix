import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { makeTempRepo } from './helpers.mjs'
import { serve } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'
import { importSkillFromBytes, importSkillFromFolder } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/skills.js'

test('左侧栏伸缩、三页签切换、技能开关与设置即时保存', { skip: process.platform !== 'win32' }, async () => {
  const { chromium } = await import('playwright-core')
  const repo = await makeTempRepo()
  let session, browser
  try {
    const skillDir = path.join(repo.root, '.agents', 'skills')
    await mkdir(path.join(skillDir, 'alpha-fix'), { recursive: true })
    await mkdir(path.join(skillDir, 'beta-check'), { recursive: true })
    await writeFile(path.join(skillDir, 'alpha-fix', 'SKILL.md'), '---\nname: Alpha 修复技能\ndescription: 用于测试自动修复流程\n---\n内容 A\n')
    await writeFile(path.join(skillDir, 'beta-check', 'SKILL.md'), '---\nname: Beta 校验技能\ndescription: 用于测试校验逻辑\n---\n内容 B\n')

    session = await serve(repo.root, () => assert.fail('不应启动修复'), {
      globalConfigDir: path.join(repo.root, '.git', 'test-settings'),
    })
    browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage({ viewport: { width: 1544, height: 820 } })
    await page.route('**/api/git-bugfix/models', route => route.fulfill({ json: { ok: true, models: [{ id: 'gpt-5', name: 'GPT-5' }] } }))
    await page.goto(session.url)

    // 1. 默认进入“缺陷修复”页签，左侧栏展开且无“保存设置”或旧内嵌设置区
    const sidebar = page.locator('.bf-sidebar')
    await sidebar.waitFor()
    const bugfixTab = sidebar.getByRole('tab', { name: /缺陷修复/ })
    const skillsTab = sidebar.getByRole('tab', { name: /技能/ })
    const settingsTab = sidebar.getByRole('tab', { name: /设置/ })
    assert.equal(await bugfixTab.getAttribute('aria-selected'), 'true')
    assert.equal(await page.locator('.bf-settings-panel').count(), 0)
    assert.equal(await page.getByRole('button', { name: '保存设置' }).count(), 0)

    // 2. 侧边栏支持伸缩与展开
    await sidebar.getByRole('button', { name: '收起侧边栏' }).click()
    const expandBtn = sidebar.getByRole('button', { name: '展开侧边栏' })
    await expandBtn.waitFor()
    assert.ok((await sidebar.boundingBox()).width <= 64)
    assert.equal(await sidebar.locator('.bf-nav-label, .bf-nav-count, .bf-project-name').count(), 0)
    for (const tab of [skillsTab, settingsTab, bugfixTab]) {
      assert.ok(await tab.locator('.bf-nav-icon svg').isVisible())
      await tab.click()
      assert.equal(await tab.getAttribute('aria-selected'), 'true')
    }
    await expandBtn.click()
    await sidebar.locator('.bf-projects-title').waitFor()
    assert.equal(await sidebar.locator('.bf-nav-label').count(), 3)

    // 3. 切换到“技能”页签：搜索栏左侧有一键勾选/取消勾选按钮，支持单项开关和一键全选/取消全选
    await skillsTab.click()
    await page.locator('.bf-skills-page').waitFor()
    const toggleAllBtn = page.locator('.bf-skills-toggle-all')
    const searchBox = page.locator('.bf-skill-search input[type="search"]')
    const toggleAllBox = await toggleAllBtn.boundingBox()
    const searchBoxRect = await searchBox.boundingBox()
    assert.ok(toggleAllBox.x + toggleAllBox.width <= searchBoxRect.x + 2, '一键勾选按钮应在搜索技能栏左侧')

    await searchBox.fill('Beta 校验技能')
    assert.equal(await page.locator('.bf-skill-item').count(), 1)
    const betaSwitch = page.getByRole('switch', { name: '启用技能 Beta 校验技能' })
    assert.equal(await betaSwitch.getAttribute('aria-checked'), 'false')
    await betaSwitch.click()
    await page.waitForFunction(() => document.querySelector('[aria-label="启用技能 Beta 校验技能"]')?.getAttribute('aria-checked') === 'true')

    // 清空搜索后测试一键勾选全部和一键取消勾选全部
    await searchBox.fill('')
    await toggleAllBtn.click()
    await page.waitForFunction(() => document.querySelector('.bf-skills-toggle-all')?.getAttribute('aria-pressed') === 'true')
    assert.equal(await page.getByRole('switch', { name: '启用技能 Alpha 修复技能' }).getAttribute('aria-checked'), 'true')

    await toggleAllBtn.click()
    await page.waitForFunction(() => document.querySelector('.bf-skills-toggle-all')?.getAttribute('aria-pressed') === 'false')
    assert.equal(await betaSwitch.getAttribute('aria-checked'), 'false')

    const manage = page.getByRole('switch', { name: '工作台管控技能' })
    assert.equal(await manage.getAttribute('aria-checked'), 'true')
    await manage.click()
    await page.getByText('当前遵循 Codex 的技能配置。', { exact: false }).waitFor()
    // 4. 切换到“设置”页签：纵向两列排列，复选框改为开关，修改即时保存且无“保存设置”按钮
    await settingsTab.click()
    await page.getByText('Codex 客户端默认设置').waitFor()
    assert.equal(await page.getByRole('button', { name: '保存设置' }).count(), 0)

    const rows = page.locator('.bf-setting-row')
    assert.ok(await rows.count() >= 8)
    const firstRowBoxes = await rows.first().evaluate(row => {
      const info = row.querySelector('.bf-setting-info').getBoundingClientRect()
      const ctrl = row.querySelector('.bf-setting-control').getBoundingClientRect()
      return { infoRight: info.right, ctrlLeft: ctrl.left }
    })
    assert.ok(firstRowBoxes.infoRight <= firstRowBoxes.ctrlLeft + 2, '设置项应严格左文字右控件')

    const verifySwitch = page.getByRole('switch', { name: '修复后编译验证' })
    assert.equal(await verifySwitch.getAttribute('aria-checked'), 'false')
    await verifySwitch.click()
    await page.waitForFunction(() => document.querySelector('[aria-label="修复后编译验证"]')?.getAttribute('aria-checked') === 'true')

    await page.locator('#bf-diagnose-mode').selectOption('thorough')
    await page.waitForFunction(() => document.querySelector('#bf-diagnose-mode')?.value === 'thorough')

    await page.locator('#bf-parallel').fill('3')
    await page.locator('#bf-parallel').blur()
    await page.waitForFunction(() => document.querySelector('#bf-parallel')?.value === '3')

    // 刷新页面验证设置已持久化保存
    await page.reload()
    await page.locator('.bf-sidebar').getByRole('tab', { name: /设置/ }).click()
    await page.getByText('Codex 客户端默认设置').waitFor()
    assert.equal(await page.getByRole('switch', { name: '修复后编译验证' }).getAttribute('aria-checked'), 'true')
    assert.equal(await page.locator('#bf-diagnose-mode').inputValue(), 'thorough')
    assert.equal(await page.locator('#bf-parallel').inputValue(), '3')
  } finally {
    await browser?.close()
    if (session) await fetch(session.url + 'shutdown', { method: 'POST' })
    await repo.dispose()
  }
})

test('技能导入：全部/个人导入到全局 .codex/skills，项目页签下拉切换并导入到选中项目 .codex/skills', { skip: process.platform !== 'win32' }, async () => {
  const { chromium } = await import('playwright-core')
  const repoA = await makeTempRepo()
  const repoB = await makeTempRepo()
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'bf-skill-import-'))
  const fakeCodexHome = path.join(tempRoot, 'codex-home')
  const globalConfigDir = path.join(tempRoot, 'global-cfg')
  const sourceGlobalSkill = path.join(tempRoot, 'src-global-skill')
  const sourceProjectSkill = path.join(tempRoot, 'src-project-skill')
  const oldCodexHome = process.env.CODEX_HOME
  let session, browser

  try {
    process.env.CODEX_HOME = fakeCodexHome
    await mkdir(fakeCodexHome, { recursive: true })
    await mkdir(globalConfigDir, { recursive: true })

    // 分别在 repoA 和 repoB 放一个独有的项目技能，用于验证下拉切换项目后加载对应项目技能
    await mkdir(path.join(repoA.root, '.codex', 'skills', 'only-a'), { recursive: true })
    await writeFile(path.join(repoA.root, '.codex', 'skills', 'only-a', 'SKILL.md'), '---\nname: 项目A专属技能\ndescription: 仅项目A存在\n---\nA\n')
    await mkdir(path.join(repoB.root, '.codex', 'skills', 'only-b'), { recursive: true })
    await writeFile(path.join(repoB.root, '.codex', 'skills', 'only-b', 'SKILL.md'), '---\nname: 项目B专属技能\ndescription: 仅项目B存在\n---\nB\n')

    // 准备两个待导入的技能目录
    await mkdir(sourceGlobalSkill, { recursive: true })
    await writeFile(path.join(sourceGlobalSkill, 'SKILL.md'), '---\nname: 导入的全局技能\ndescription: 应落盘到全局 .codex/skills\n---\nGlobal\n')
    await mkdir(sourceProjectSkill, { recursive: true })
    await writeFile(path.join(sourceProjectSkill, 'SKILL.md'), '---\nname: 导入的项目B技能\ndescription: 应落盘到项目B .codex/skills\n---\nProjectB\n')

    const pickQueue = [sourceGlobalSkill, sourceProjectSkill]
    session = await serve(repoA.root, () => assert.fail('不应启动修复'), {
      globalConfigDir,
      pickSkill: async () => pickQueue.shift() || '',
    })

    // 注册第二个项目 repoB
    const addRes = await fetch(session.url + 'projects/add', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ folderPath: repoB.root }),
    })
    assert.equal(addRes.status, 200)

    browser = await chromium.launch({ channel: 'msedge', headless: true })
    const page = await browser.newPage({ viewport: { width: 1544, height: 820 } })
    await page.route('**/api/git-bugfix/models', route => route.fulfill({ json: { ok: true, models: [{ id: 'gpt-5', name: 'GPT-5' }] } }))
    await page.goto(session.url)

    // 切换到技能页签
    await page.locator('.bf-sidebar').getByRole('tab', { name: /技能/ }).click()
    await page.locator('.bf-skills-page').waitFor()

    // 1. 顶部右侧有“导入技能”按钮，且默认在“全部技能”下无项目下拉框
    const importBtn = page.locator('.bf-skill-import-btn')
    await importBtn.waitFor()
    assert.equal(await page.locator('.bf-skills-project-select').count(), 0)

    // 在“全部技能”下导入技能文件夹 -> 落盘到全局 .codex/skills
    await importBtn.click()
    assert.match(await page.locator('.bf-skill-import-target').textContent(), /全局 \.codex\/skills/)
    await page.getByRole('menuitem', { name: '导入技能文件夹' }).click()
    await page.locator('.bf-skill-name', { hasText: '导入的全局技能' }).waitFor()
    const globalImportedText = await readFile(path.join(fakeCodexHome, 'skills', 'src-global-skill', 'SKILL.md'), 'utf8')
    assert.match(globalImportedText, /导入的全局技能/)

    // 切到“个人”页签时，目标仍为全局 .codex/skills，且无项目下拉框
    await page.locator('.bf-skills-tabs').getByRole('tab', { name: /^个人/ }).click()
    assert.equal(await page.locator('.bf-skills-project-select').count(), 0)
    await importBtn.click()
    assert.match(await page.locator('.bf-skill-import-target').textContent(), /全局 \.codex\/skills/)
    await page.keyboard.press('Escape')

    // 2. 切到“项目”页签：一键勾选按钮左侧出现项目下拉框
    await page.locator('.bf-skills-tabs').getByRole('tab', { name: /^项目/ }).click()
    const projectSelect = page.locator('.bf-skills-project-select')
    await projectSelect.waitFor()
    const selectRect = await projectSelect.boundingBox()
    const toggleAllRect = await page.locator('.bf-skills-toggle-all').boundingBox()
    assert.ok(selectRect.x + selectRect.width <= toggleAllRect.x + 2, '项目下拉框应位于一键勾选skill按钮左侧')

    // 当前项目是 repoA，应看到项目A专属技能
    await page.locator('.bf-skill-name', { hasText: '项目A专属技能' }).waitFor()
    assert.equal(await page.locator('.bf-skill-name', { hasText: '项目B专属技能' }).count(), 0)

    // 通过下拉框切换到 repoB，应自动加载 repoB 的技能
    await projectSelect.selectOption(repoB.root)
    await page.locator('.bf-skill-name', { hasText: '项目B专属技能' }).waitFor()
    assert.equal(await page.locator('.bf-skill-name', { hasText: '项目A专属技能' }).count(), 0)

    // 在“项目”页签下导入技能文件夹 -> 落盘到选中项目 repoB 的 .codex/skills
    await importBtn.click()
    assert.match(await page.locator('.bf-skill-import-target').textContent(), /\.codex\/skills/)
    assert.doesNotMatch(await page.locator('.bf-skill-import-target').textContent(), /全局/)
    await page.getByRole('menuitem', { name: '导入技能文件夹' }).click()
    await page.locator('.bf-skill-name', { hasText: '导入的项目B技能' }).waitFor()
    const projectImportedText = await readFile(path.join(repoB.root, '.codex', 'skills', 'src-project-skill', 'SKILL.md'), 'utf8')
    assert.match(projectImportedText, /导入的项目B技能/)

    // 验证单文件 .md 导入也按 scope 正确落盘
    const mdResult = await importSkillFromBytes({
      repo: repoB.root,
      scope: 'project',
      filename: 'quick-tip.md',
      bytes: Buffer.from('---\nname: 快速提示\ndescription: 单文件技能\n---\nBody\n', 'utf8'),
    })
    assert.equal(mdResult.count, 1)
    assert.equal(mdResult.scope, 'project')
    assert.match(await readFile(path.join(repoB.root, '.codex', 'skills', 'quick-tip.md'), 'utf8'), /快速提示/)

    // 验证无效目录给出明确提示
    const emptyDir = path.join(tempRoot, 'empty-dir')
    await mkdir(emptyDir, { recursive: true })
    await assert.rejects(() => importSkillFromFolder({ repo: repoA.root, scope: 'global', sourcePath: emptyDir }), /未找到 SKILL\.md/)
  } finally {
    if (oldCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = oldCodexHome
    await browser?.close()
    if (session) await fetch(session.url + 'shutdown', { method: 'POST' })
    await repoA.dispose()
    await repoB.dispose()
    await rm(tempRoot, { recursive: true, force: true })
  }
})
