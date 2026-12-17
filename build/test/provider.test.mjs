/**
 * Execution-provider selection (spawn vs Codex), report parsing, and settings.
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import { Fixer, buildFixPrompt, interpretResult } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/fixer.js'
import { normalizeSubagentProvider, RepoStore } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/state.js'
import { makeTempRepo, stubContext } from './helpers.mjs'

test('执行引擎归一化只接受 spawn 与 codex', () => {
  assert.equal(normalizeSubagentProvider('codex'), 'codex')
  assert.equal(normalizeSubagentProvider('spawn'), 'spawn')
  assert.equal(normalizeSubagentProvider(''), 'spawn')
  assert.equal(normalizeSubagentProvider(undefined), 'spawn')
  assert.equal(normalizeSubagentProvider('Codex'), 'spawn')
})

test('外部执行器只能从文本 JSON 报告解析结果', () => {
  const facts = interpretResult({
    stopReason: 'completed',
    output: [{ type: 'text', text: '已完成修复。\n```json\n{"status":"fixed","cause":"空指针","change":"加判空","summary":"修复 NPE","detail":"改了 A.cs","verification":"未验证"}\n```' }],
  })
  assert.equal(facts.status, 'done')
  assert.equal(facts.cause, '空指针')
  assert.equal(facts.verification, '未验证')
})

test('结构化输出优先于文本报告', () => {
  const facts = interpretResult({
    structured: { status: 'failed', summary: '结构化', detail: '结构化详情' },
    output: [{ type: 'text', text: '```json\n{"status":"fixed","summary":"文本","detail":"文本详情"}\n```' }],
  })
  assert.equal(facts.status, 'failed')
  assert.equal(facts.detail, '结构化详情')
})

test('文本里没有可解析报告时判失败', () => {
  const facts = interpretResult({ stopReason: 'completed', output: [{ type: 'text', text: '改完了，但没给报告' }] })
  assert.equal(facts.status, 'failed')
  assert.match(facts.detail, /structured_output/)
})

test('外部执行器的提示词改用 JSON 代码块上报', () => {
  const base = {
    bug: { key: 'bug-1', id: '1', title: '标题', analysis: '', tags: '', note: '', url: '', registeredAt: '', fix: { attachments: [] } },
    record: { root: 'C:\\repo' },
    worktree: 'C:\\repo\\wt',
    branch: 'bugfix/bug-1',
    baseSha: 'a'.repeat(40),
    baseBranch: 'main',
    skill: null,
    verify: false,
  }
  const external = buildFixPrompt({ ...base, useStructuredTool: false })
  assert.match(external, /```json/)
  assert.match(external, /最终回复末尾/)
  const inProcess = buildFixPrompt({ ...base, useStructuredTool: true })
  assert.match(inProcess, /structured_output/)
})

test('设置里可持久化 codex 执行引擎', async () => {
  const repo = await makeTempRepo()
  try {
    const ctx = stubContext()
    const store = new RepoStore({ ctx, logger: ctx.logger })
    const fixer = new Fixer({ ctx, store })
    const request = { sessionId: 's', cwd: repo.root }
    const state = await fixer.updateSettings(request, { subagentProvider: 'codex' })
    assert.equal(state.settings.subagentProvider, 'codex')

    const persisted = JSON.parse(await readFile(path.join(repo.root, '.codex-git-bugfix', 'state.json'), 'utf8'))
    assert.equal(persisted.settings.subagentProvider, 'codex')

    const reloaded = await new RepoStore({ ctx, logger: ctx.logger }).ensure(repo.root)
    assert.equal(reloaded.record.settings.subagentProvider, 'codex')
  } finally {
    await repo.dispose()
  }
})
