/**
 * Spreadsheet parsing: the export columns that the folder import relies on.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { mapHeader, readBugList, readWorkbookRows } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/xlsx.js'
import { makeWorkbook } from './helpers.mjs'

/** The defect export header used by the QA export folder. */
const EXPORT_HEADER = ['Bug序号', '所属项目', '测试计划', '缺陷概述', '详细描述', '严重程度', '缺陷状态', '附件数量', '附件清单', '附件目录', '首图预览']

test('检测旧描述与附件列并折叠进详细描述', () => {
  const workbook = makeWorkbook({
    sheetName: '缺陷列表',
    rows: [
      EXPORT_HEADER,
      ['2178', '项目A', '计划A', '问题A', '细节说明', '一般', '打开', '2', 'a.png\nb.zip', 'attachments/Bug_2178_问题A/', ''],
    ],
  })
  const parsed = readBugList(workbook, '缺陷列表.xlsx')
  assert.equal(parsed.sheetName, '缺陷列表')
  assert.equal(parsed.bugs.length, 1)
  const bug = parsed.bugs[0]
  assert.equal(bug.key, 'bug-2178')
  assert.equal(bug.title, '问题A')
  assert.equal(bug.analysis, '细节说明\n附件目录：attachments/Bug_2178_问题A/\n附件清单：a.png、b.zip')
  assert.equal(parsed.attachmentDirs['bug-2178'], 'attachments/Bug_2178_问题A/')
  assert.equal(parsed.attachmentLists['bug-2178'], 'a.png\nb.zip')
  assert.ok(parsed.columns.includes('附件目录'))
})

test('附件列单独存在时也进入详细描述', () => {
  const workbook = makeWorkbook({
    rows: [
      ['Bug序号', '缺陷概述', '附件清单', '附件目录'],
      ['1', '只有附件', '截图.png', 'attachments/Bug_1_只有附件/'],
    ],
  })
  const parsed = readBugList(workbook, '缺陷列表.xlsx')
  assert.equal(parsed.bugs[0].analysis, '附件目录：attachments/Bug_1_只有附件/\n附件清单：截图.png')
})

test('表头精确匹配优先于包含匹配', () => {
  const indexes = mapHeader(['标题', '详细描述', '附件清单', '附件目录'])
  assert.equal(indexes.title, 0)
  assert.equal(indexes.analysis, 1)
  assert.equal(indexes.attachmentList, 2)
  assert.equal(indexes.attachmentDir, 3)
})

test('CSV 也能解析并折叠附件列', () => {
  const csv = Buffer.from('缺陷概述,详细描述,附件清单\n问题B,说明B,图.png\n', 'utf8')
  const parsed = readBugList(csv, 'Bug.csv')
  assert.equal(parsed.bugs.length, 1)
  assert.equal(parsed.bugs[0].title, '问题B')
  assert.equal(parsed.bugs[0].analysis, '说明B\n附件清单：图.png')
})

test('缺少标题列时给出明确错误', () => {
  const workbook = makeWorkbook({ rows: [['Bug序号', '严重程度'], ['1', '一般']] })
  assert.throws(() => readBugList(workbook, '缺陷列表.xlsx'), /没有在表格中找到/)
})

test('工作簿行读取保留稀疏列', () => {
  const workbook = makeWorkbook({ rows: [['A', '', 'C'], ['1', '', '3']] })
  const { rows } = readWorkbookRows(workbook)
  assert.deepEqual(rows[0], ['A', '', 'C'])
  assert.deepEqual(rows[1], ['1', '', '3'])
})
