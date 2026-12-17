/**
 * Pure state helpers: commit templates, ordering, readiness, clamping.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  clampParallel,
  compareDefectOrder,
  effectiveCommitTemplate,
  renderCommitMessage,
  settingsReadiness,
} from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/state.js'

test('提交模板渲染占位符', () => {
  const bug = { key: 'bug-7', id: '7', title: '问题', url: 'http://s/1' }
  const message = renderCommitMessage('fix(bug-{id}): {title}\n\n{link}', bug, '修好了')
  assert.match(message, /^fix\(bug-7\): 问题/)
  assert.match(message, /\n\nhttp:\/\/s\/1/)
})

test('提交模板缺省与长度上限', () => {
  assert.equal(effectiveCommitTemplate({ commitTemplate: '  ' }), 'fix(bug-{id}): {title}')
  assert.equal(effectiveCommitTemplate({ commitTemplate: 'x {id}' }), 'x {id}')
  const long = renderCommitMessage('{title}', { key: 'k', id: '', title: 'x'.repeat(5000), url: '' })
  assert.equal(long.length, 4000)
})

test('summary 缺省回落到标题', () => {
  assert.equal(renderCommitMessage('{summary}', { key: 'bug-1', id: '1', title: '标题', url: '' }, ''), '标题')
})

test('并行数收敛到 1–8', () => {
  assert.equal(clampParallel(0), 1)
  assert.equal(clampParallel(3), 3)
  assert.equal(clampParallel(99), 8)
  assert.equal(clampParallel('abc'), 1)
  assert.equal(clampParallel(undefined), 1)
})

test('设置就绪判定要求基线分支存在', () => {
  assert.deepEqual(settingsReadiness({ baseBranch: 'main' }, ['main', 'dev']), { complete: true, missing: [] })
  assert.deepEqual(settingsReadiness({ baseBranch: 'gone' }, ['main']), { complete: false, missing: ['baseBranch'] })
  assert.deepEqual(settingsReadiness({ baseBranch: '' }, ['main']), { complete: false, missing: ['baseBranch'] })
})

test('缺陷排序按数字序号再按行号', () => {
  const bugs = [
    { key: 'bug-10', id: '10', row: 3 },
    { key: 'bug-2', id: '2', row: 5 },
    { key: 'row-9', id: '', row: 9 },
  ]
  assert.deepEqual(bugs.sort(compareDefectOrder).map(bug => bug.key), ['bug-2', 'bug-10', 'row-9'])
})
