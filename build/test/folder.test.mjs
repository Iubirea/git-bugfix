/**
 * Folder import: workbook plus the per-defect `attachments/Bug_<id>_…` tree.
 */

import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import { Fixer, FixerError } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/fixer.js'
import { findBugAttachmentDir, mimeForPath, resolveExportFolder } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/folder.js'
import { RepoStore } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/state.js'
import { makeTempDir, makeTempRepo, makeWorkbook, stubContext, writeFakePng } from './helpers.mjs'

/**
 * Build one defect export folder on disk.
 * @param {object} options - fixture facts.
 * @param {string} options.root - folder to create.
 * @param {string} options.bugId - defect id used in the sheet and folder name.
 * @param {string} options.title - defect title.
 * @returns {Promise<string>} the export folder path.
 */
async function makeExportFolder({ root, bugId, title }) {
  const workbook = makeWorkbook({
    sheetName: '缺陷列表',
    rows: [
      ['Bug序号', '缺陷概述', '详细描述', '附件清单', '附件目录'],
      [bugId, title, '复现步骤：见附件', '截图.png\n工程.zip', `attachments/Bug_${bugId}_${title}/`],
    ],
  })
  const { mkdir, writeFile } = await import('node:fs/promises')
  await mkdir(root, { recursive: true })
  await writeFile(path.join(root, '缺陷列表.xlsx'), workbook)
  await writeFile(path.join(root, '导出说明.txt'), '项目：测试项目\n导出缺陷数：1\n', 'utf8')
  return root
}

/**
 * Create a store and fixer bound to one throwaway repository.
 * @param {string} repoRoot - repository root.
 * @returns {{ store: object, fixer: object }} collaborators.
 */
function makeCollaborators(repoRoot) {
  const ctx = stubContext()
  const store = new RepoStore({ ctx, logger: ctx.logger })
  const fixer = new Fixer({ ctx, store })
  return { store, fixer, repoRoot }
}

test('从导出文件夹导入缺陷并复制附件', async () => {
  const repo = await makeTempRepo()
  const exportRoot = await makeTempDir('git-bugfix-export-')
  try {
    await makeExportFolder({ root: exportRoot, bugId: '2178', title: '问题A' })
    const attachmentDir = path.join(exportRoot, 'attachments', 'Bug_2178_问题A')
    await writeFakePng(path.join(attachmentDir, '截图.png'), 4096)
    const { writeFile, mkdir } = await import('node:fs/promises')
    await writeFile(path.join(attachmentDir, '工程.zip'), Buffer.from('PK\u0003\u0004zip', 'utf8'))
    await mkdir(path.join(attachmentDir, '原始附件'), { recursive: true })
    await writeFile(path.join(attachmentDir, '原始附件', '说明.txt'), '附件说明', 'utf8')

    const { fixer } = makeCollaborators(repo.root)
    const result = await fixer.importFolder({ sessionId: 'session-1', cwd: repo.root }, { folderPath: exportRoot })

    assert.equal(result.counts.added, 1)
    assert.equal(result.counts.attachments, 3)
    assert.equal(result.folder.workbook, '缺陷列表.xlsx')
    const bug = result.state.bugs[0]
    assert.equal(bug.key, 'bug-2178')
    assert.match(bug.analysis, /附件目录：attachments\/Bug_2178_问题A\//)
    assert.equal(bug.fix.attachments.length, 3)

    const kinds = bug.fix.attachments.map(item => item.mime).sort()
    assert.deepEqual(kinds, ['application/zip', 'image/png', 'text/plain; charset=utf-8'])
    for (const item of bug.fix.attachments) {
      assert.match(item.path, /^\.codex-git-bugfix\/attachments\/bug-2178\//)
      const info = await stat(path.join(repo.root, item.path))
      assert.ok(info.isFile())
    }

    const persisted = JSON.parse(await readFile(path.join(repo.root, '.codex-git-bugfix', 'state.json'), 'utf8'))
    assert.equal(persisted.bugs[0].fix.attachments.length, 3)

    const zipAttachment = bug.fix.attachments.find(item => item.mime === 'application/zip')
    const served = await fixer.readAttachment({ sessionId: 'session-1', cwd: repo.root }, zipAttachment.path)
    assert.equal(served.mime, 'application/zip')
    assert.ok(served.bytes.length > 0)
  } finally {
    await repo.dispose()
  }
})

test('重复导入覆盖时会替换旧附件而不是累加', async () => {
  const repo = await makeTempRepo()
  const exportRoot = await makeTempDir('git-bugfix-export-')
  try {
    await makeExportFolder({ root: exportRoot, bugId: '1', title: '重复' })
    const dir = path.join(exportRoot, 'attachments', 'Bug_1_重复')
    await writeFakePng(path.join(dir, 'a.png'))
    const { fixer } = makeCollaborators(repo.root)
    const first = await fixer.importFolder({ sessionId: 's', cwd: repo.root }, { folderPath: exportRoot })
    assert.equal(first.state.bugs[0].fix.attachments.length, 1)

    const second = await fixer.importFolder({ sessionId: 's', cwd: repo.root }, { folderPath: exportRoot })
    assert.equal(second.counts.updated, 1)
    assert.equal(second.state.bugs[0].fix.attachments.length, 1)
  } finally {
    await repo.dispose()
  }
})

test('可以直接传工作簿文件路径，也可用追加模式', async () => {
  const repo = await makeTempRepo()
  const exportRoot = await makeTempDir('git-bugfix-export-')
  try {
    await makeExportFolder({ root: exportRoot, bugId: '10', title: '甲' })
    await writeFakePng(path.join(exportRoot, 'attachments', 'Bug_10_甲', 'a.png'))
    const { fixer } = makeCollaborators(repo.root)
    const first = await fixer.importFolder(
      { sessionId: 's', cwd: repo.root },
      { folderPath: path.join(exportRoot, '缺陷列表.xlsx') },
    )
    assert.equal(first.counts.added, 1)

    const otherRoot = await makeTempDir('git-bugfix-export2-')
    await makeExportFolder({ root: otherRoot, bugId: '11', title: '乙' })
    const second = await fixer.importFolder({ sessionId: 's', cwd: repo.root }, { folderPath: otherRoot, mode: 'append' })
    assert.equal(second.counts.added, 1)
    assert.equal(second.state.bugs.length, 2)
  } finally {
    await repo.dispose()
  }
})

test('无效路径给出可读错误', async () => {
  const repo = await makeTempRepo()
  try {
    const { fixer } = makeCollaborators(repo.root)
    await assert.rejects(
      () => fixer.importFolder({ sessionId: 's', cwd: repo.root }, { folderPath: path.join(repo.root, '不存在的目录') }),
      error => error instanceof FixerError && error.code === 'invalid-folder',
    )
    await assert.rejects(
      () => fixer.importFolder({ sessionId: 's', cwd: repo.root }, { folderPath: '' }),
      error => error instanceof FixerError && error.code === 'invalid-folder',
    )
  } finally {
    await repo.dispose()
  }
})

test('文件夹里没有表格时明确报错', async () => {
  const empty = await makeTempDir('git-bugfix-empty-')
  const repo = await makeTempRepo()
  try {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(path.join(empty, '导出说明.txt'), '没有表格', 'utf8')
    const { fixer } = makeCollaborators(repo.root)
    await assert.rejects(
      () => fixer.importFolder({ sessionId: 's', cwd: repo.root }, { folderPath: empty }),
      error => error instanceof FixerError && error.code === 'invalid-folder' && /没有找到缺陷表格/.test(error.message),
    )
  } finally {
    await repo.dispose()
  }
})

test('附件目录缺失时按 Bug_<id>_ 命中', async () => {
  const folder = await makeTempDir('git-bugfix-scan-')
  await writeFakePng(path.join(folder, 'Bug_42_标题', 'a.png'))
  const found = await findBugAttachmentDir(folder, { key: 'bug-42', id: '42' }, '')
  assert.equal(found, path.join(folder, 'Bug_42_标题'))
  assert.equal(await findBugAttachmentDir(folder, { key: 'bug-99', id: '99' }, ''), null)
})

test('resolveExportFolder 解析相对路径与目录', async () => {
  const repo = await makeTempRepo()
  const exportRoot = await makeTempDir('git-bugfix-export-')
  try {
    await makeExportFolder({ root: exportRoot, bugId: '7', title: '相对' })
    await writeFakePng(path.join(exportRoot, 'attachments', 'Bug_7_相对', 'a.png'))
    const { writeFile } = await import('node:fs/promises')
    await writeFile(path.join(repo.root, '说明.txt'), 'x', 'utf8')
    const facts = await resolveExportFolder(exportRoot, repo.root)
    assert.equal(facts.root, exportRoot)
    assert.equal(path.basename(facts.workbookPath), '缺陷列表.xlsx')
    assert.equal(facts.attachmentsRoot, path.join(exportRoot, 'attachments'))
  } finally {
    await repo.dispose()
  }
})

test('常见扩展名的 MIME 解析', () => {
  assert.equal(mimeForPath('a.PNG'), 'image/png')
  assert.equal(mimeForPath('a.zip'), 'application/zip')
  assert.equal(mimeForPath('a.docx'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  assert.equal(mimeForPath('a.unknown'), 'application/octet-stream')
})
