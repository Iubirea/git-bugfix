import {report} from './lib/errors.js'
/**
 * git-bugfix — Host half.
 *
 * Registers the authenticated `/api/git-bugfix/*` routes on the Web connection and
 * owns the per-repository defect-fix state. The browser half registers the
 * 「bug修改」 conversation view and the right-sidebar file comparison tab.
 *
 * Git remains local-only: fixes run in dedicated local worktrees on local
 * `bugfix/*` branches, and applying a fix to the user's branch is a local
 * cherry-pick. No route touches a remote.
 */

import { Fixer, FixerError } from './lib/fixer.js'
import { nativeTask } from './lib/native.js'
import { RepoStore } from './lib/state.js'
import { listCodexModels } from './codex.js'

/** The Host services this plugin requires; the browser surface provides them. */
export const inject = ['connection']

/** Largest request body the import route accepts, in bytes. */
const MAX_IMPORT_BYTES = 32 * 1024 * 1024

/**
 * Wrap one value as a JSON response.
 * @param {unknown} value - JSON-safe payload.
 * @param {number} [status] - HTTP status.
 * @returns {Response} the response.
 */
function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

/**
 * Host plugin entry: construct the store and fixer, then register the routes.
 * @param {object} ctx - Host Cordis context.
 */
export function apply(ctx) {
  const store = new RepoStore({ ctx, logger: ctx.logger })
  const fixer = new Fixer({ ctx, store, loadModels })
  ctx.fixer = fixer

  /**
   * Register one bounded JSON route.
   * @param {string} path - exact route path.
   * @param {'GET' | 'POST'} method - HTTP method.
   * @param {'json' | 'bytes' | 'none'} bodyMode - request body handling.
   * @param {(context: { request: Request, params: URLSearchParams, body: any, bytes: Buffer | undefined, facts: { sessionId: string, cwd: string } }) => Promise<object>} handler - route body.
   */
  const route = (path, method, bodyMode, handler) => {
    ctx.effect(() => ctx.connection.fetch.register({
      path,
      methods: [method],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          const url = new URL(request.url)
          const params = url.searchParams
          let body = null
          let bytes
          if (method !== 'GET') {
            const buffer = Buffer.from(await request.arrayBuffer())
            if (buffer.length > MAX_IMPORT_BYTES) {
              return jsonResponse({ ok: false, code: 'body-too-large', error: '请求内容过大' }, 413)
            }
            if (bodyMode === 'json') {
              const text = buffer.toString('utf8').trim()
              if (text === '') {
                body = {}
              } else {
                try {
                  body = JSON.parse(text)
                } catch {
                  throw new FixerError('invalid-json', '请求体不是有效的 JSON')
                }
              }
            } else if (bodyMode === 'bytes') {
              bytes = buffer
            }
          }
          const facts = typeof ctx.factsFor === 'function' ? ctx.factsFor(request) : ctx.facts
          const value = await handler({ request, params, body, bytes, facts })
          return jsonResponse(value)
        } catch (error) {
          report('api',error)
          if (error instanceof FixerError) {
            return jsonResponse({ ok: false, code: error.code, error: error.message }, 400)
          }
          ctx.logger?.warn?.(`[git-bugfix] 请求失败：${String(error)}`)
          return jsonResponse({
            ok: false,
            code: 'internal',
            error: error instanceof Error ? error.message : String(error),
          }, 500)
        }
      },
    }), `git-bugfix: route ${path}`)
  }

  route('/api/git-bugfix/state', 'GET', 'none', async ({ facts, params }) => ({ ok: true, state: await fixer.getState(facts, { native: params.get('native') === '1' }) }))
  route('/api/git-bugfix/native', 'POST', 'json', async ({ facts, body }) =>
    nativeTask(fixer, facts, body ?? {}))

  // Settings and the conversation composer share a single authoritative catalog.
  const catalogs = new Map()
  function loadModels(cwd, refresh = false) {
    const cached = catalogs.get(cwd)
    if (cached && (cached.loading || !refresh && Date.now() - cached.time < 15000)) return cached.result
    const entry = { loading: true, time: Date.now() }
    entry.result = listCodexModels(cwd, ctx.codexClient?.()).then(result => {
      entry.loading = false
      if (result.error) catalogs.delete(cwd)
      return result
    })
    catalogs.set(cwd, entry)
    return entry.result
  }
  route('/api/git-bugfix/models', 'GET', 'none', async ({ facts }) => {
    const result = await loadModels(facts.cwd, true)
    return { ok: !result.error, ...result }
  })

  route('/api/git-bugfix/codex-defaults', 'POST', 'json', async ({ facts, body }) => {
    const client = ctx.codexClient?.()
    const { version, model, effort } = body ?? {}
    if (!client || client.socket || !version || Object.keys(body).some(key => !['version', 'model', 'effort'].includes(key))) {
      throw new FixerError('invalid-defaults', '只能调整本机 Codex 用户配置中的模型和思考强度。')
    }
    const catalog = await loadModels(facts.cwd, true)
    if (!catalog.userDefaults) throw new FixerError('config-unavailable', '无法核对本机用户配置，已取消写入。')
    const conflict = () => new FixerError('config-conflict', '本机配置已变化，请核对最新值后再保存。')
    if (catalog.userDefaults.version !== version) throw conflict()
    if (!catalog.models.find(item => item.id === model)?.supportedReasoningEfforts?.includes(effort)) {
      throw new FixerError('invalid-defaults', '请选择本机支持的模型和思考强度。')
    }
    let written
    try {
      written = await client.request('config/batchWrite', {
        expectedVersion: version, edits: [
          { keyPath: 'model', value: model, mergeStrategy: 'replace' },
          { keyPath: 'model_reasoning_effort', value: effort, mergeStrategy: 'replace' },
        ],
      })
    } catch (error) {
      if (error.configConflict) throw conflict()
      throw new FixerError('config-unconfirmed', '未确认写入结果，请刷新并核对本机值。')
    } finally { catalogs.clear() }
    const after = await loadModels(facts.cwd, true)
    const user = after.userDefaults
    if (!user || user.version !== written?.version || user.model !== model || user.effort !== effort) {
      throw new FixerError('config-unconfirmed', '写入后未能核对本机值，请刷新配置。')
    }
    return { ok: true, catalog: after, effective: written.status === 'ok' &&
      after.defaults?.model === model && after.defaults?.effort === effort }
  })

  route('/api/git-bugfix/mentions', 'GET', 'none', async ({ facts, params }) =>
    fixer.mentions(facts, params.get('key'), params.get('conversationId'), params.get('q') || ''))

  route('/api/git-bugfix/conversation', 'GET', 'none', async ({ facts, params }) =>
    fixer.conversation(facts, params.get('key'), params.get('conversationId'), params.get('cursor'), params.get('wait') === '1'))

  route('/api/git-bugfix/message', 'POST', 'json', async ({ facts, body }) => {
    return { ok: true, state: await fixer.sendMessage(facts, body ?? {}) }
  })

  route('/api/git-bugfix/follow-up', 'POST', 'json', async ({ facts, body }) =>
    ({ ok: true, state: await fixer.manageFollowUp(facts, body ?? {}) }))

  route('/api/git-bugfix/thread-settings', 'POST', 'json', async ({ facts, body }) =>
    fixer.updateThreadSettings(facts, body ?? {}))

  route('/api/git-bugfix/interrupt', 'POST', 'json', async ({ facts, body }) =>
    fixer.interrupt(facts, body ?? {}))

  route('/api/git-bugfix/approval', 'POST', 'json', async ({ facts, body }) =>
    fixer.decideApproval(facts, body ?? {}))

  route('/api/git-bugfix/import', 'POST', 'bytes', async ({ facts, params, bytes }) => {
    if (bytes === undefined || bytes.length === 0) throw new FixerError('empty-body', '没有收到表格文件内容')
    const mode = params.get('mode') === 'append' ? 'append' : 'replace'
    const filename = params.get('name') ?? ''
    const result = await fixer.importExcel(facts, bytes, mode, filename)
    return { ok: true, state: result.state, counts: result.counts }
  })

  route('/api/git-bugfix/import-folder', 'POST', 'json', async ({ facts, body }) => {
    const folderPath = typeof body?.folderPath === 'string' ? body.folderPath.trim() : ''
    if (folderPath === '') throw new FixerError('missing-folder', '请填写缺陷导出文件夹路径')
    const result = await fixer.importFolder(facts, { folderPath, mode: body?.mode })
    return { ok: true, state: result.state, counts: result.counts, folder: result.folder }
  })

  route('/api/git-bugfix/append-description', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    const text = typeof body?.text === 'string' ? body.text : ''
    return { ok: true, state: await fixer.appendDescription(facts, key, text) }
  })

  route('/api/git-bugfix/import-text', 'POST', 'json', async ({ facts, body }) => {
    const result = await fixer.importText(facts, {
      title: body?.title,
      content: body?.content,
      mode: body?.mode,
      images: body?.images,
    })
    return { ok: true, state: result.state, bug: result.bug }
  })

  route('/api/git-bugfix/edit', 'POST', 'json', async ({ facts, body }) => ({
    ok: true,
    state: await fixer.editDefect(facts, {
      key: body?.key,
      title: body?.title,
      analysis: body?.analysis,
      addImages: body?.addImages,
      removeImages: body?.removeImages,
    }),
  }))

  route('/api/git-bugfix/fix', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    const state = await fixer.startSingle(facts, key, { verify: body?.verify, retry: body?.retry })
    return { ok: true, state }
  })

  route('/api/git-bugfix/continue', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    const guidance = typeof body?.guidance === 'string' ? body.guidance : ''
    return { ok: true, state: await fixer.continueFix(facts, key, guidance, body?.images, body?.conversationId) }
  })

  route('/api/git-bugfix/batch', 'POST', 'json', async ({ facts, body }) => {
    const state = await fixer.startBatch(facts, {
      keys: body?.keys,
      parallel: body?.parallel,
      verify: body?.verify,
    })
    return { ok: true, state }
  })

  route('/api/git-bugfix/stop', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key.trim() : ''
    return { ok: true, state: await fixer.stop(facts, key) }
  })

  route('/api/git-bugfix/merge', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    const result = await fixer.merge(facts, key)
    return { ok: true, state: result.state, merge: result.merge }
  })

  route('/api/git-bugfix/apply-all', 'POST', 'json', async ({ facts }) => {
    const result = await fixer.applyPending(facts)
    return { ok: true, state: result.state, merge: result.merge }
  })

  route('/api/git-bugfix/integrate', 'POST', 'json', async ({ facts }) => {
    const result = await fixer.integrate(facts)
    return { ok: true, state: result.state, merge: result.merge }
  })

  route('/api/git-bugfix/integration/reset', 'POST', 'json', async ({ facts }) => ({
    ok: true,
    state: await fixer.resetIntegration(facts),
  }))

  route('/api/git-bugfix/merge/continue', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.continueMerge(facts) }))

  route('/api/git-bugfix/merge/abort', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.abortMerge(facts) }))

  route('/api/git-bugfix/merge/ai-resolve', 'POST', 'json', async ({ facts, body }) => {
    const guidance = typeof body?.guidance === 'string' ? body.guidance.trim() : ''
    const result = await fixer.resolveMergeWithAi(facts, guidance)
    return { ok: true, state: result.state, resolved: result.resolved, message: result.message }
  })

  route('/api/git-bugfix/conflict-file', 'GET', 'none', async ({ facts, params }) => {
    const file = params.get('file') ?? ''
    if (file === '') throw new FixerError('missing-argument', '缺少文件路径')
    return fixer.conflictFile(facts, file)
  })

  route('/api/git-bugfix/discard', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    return { ok: true, state: await fixer.discard(facts, key, body?.conversationId) }
  })

  route('/api/git-bugfix/mark-fixed', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    return { ok: true, state: await fixer.markFixed(facts, key) }
  })

  route('/api/git-bugfix/delete', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    return { ok: true, state: await fixer.deleteDefect(facts, key) }
  })

  route('/api/git-bugfix/withdraw', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    return { ok: true, state: await fixer.withdraw(facts, key, body?.conversationId) }
  })

  route('/api/git-bugfix/retry', 'POST', 'json', async ({ facts, body }) => {
    const key = typeof body?.key === 'string' ? body.key : ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    return { ok: true, state: await fixer.retry(facts, key, body?.conversationId) }
  })

  route('/api/git-bugfix/settings', 'POST', 'json', async ({ facts, body }) => {
    const codexModel = body?.codexModel
    const state = await fixer.updateSettings(facts, {
      codexModel,
      codexReasoningEffort: body?.codexReasoningEffort,
      manageSkills: body?.manageSkills,
      showContextUsage: body?.showContextUsage,
      followUpMode: body?.followUpMode,
      parallel: body?.parallel,
      verify: body?.verify,
      skillPaths: body?.skillPaths, useAllSkills: body?.useAllSkills,
      baseBranch: body?.baseBranch,
      commitTemplate: body?.commitTemplate,
      autoApply: body?.autoApply,
      diagnoseMode: body?.diagnoseMode,
      subagentProvider: body?.showContextUsage === undefined && body?.followUpMode === undefined ? 'codex' : undefined,
    })
    return { ok: true, state }
  })

  route('/api/git-bugfix/rescan', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.rescan(facts) }))

  route('/api/git-bugfix/skills/import-folder', 'POST', 'json', async ({ facts, body }) => {
    const folderPath = typeof body?.folderPath === 'string' ? body.folderPath.trim() : ''
    if (folderPath === '') throw new FixerError('missing-folder', '请选择技能文件夹路径')
    const result = await fixer.importSkillFolder(facts, { scope: body?.scope, folderPath })
    return { ok: true, ...result }
  })

  route('/api/git-bugfix/skills/import-file', 'POST', 'bytes', async ({ facts, params, bytes }) => {
    if (bytes === undefined || bytes.length === 0) throw new FixerError('empty-body', '没有收到技能文件内容')
    const scope = params.get('scope') === 'project' ? 'project' : 'global'
    const filename = params.get('name') ?? ''
    const result = await fixer.importSkillBytes(facts, { scope, filename, bytes })
    return { ok: true, ...result }
  })

  route('/api/git-bugfix/brief/refresh', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.rebuildBrief(facts) }))

  route('/api/git-bugfix/clear', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.clear(facts) }))

  route('/api/git-bugfix/cleanup/retry', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.retryCleanup(facts) }))

  route('/api/git-bugfix/cleanup/open', 'POST', 'json', async ({ facts, body }) => {
    const targetPath = typeof body?.path === 'string' ? body.path : ''
    return fixer.openCleanupPath(facts, targetPath)
  })

  route('/api/git-bugfix/cleanup/dismiss', 'POST', 'json', async ({ facts }) => ({ ok: true, state: await fixer.dismissCleanup(facts) }))

  route('/api/git-bugfix/diff', 'GET', 'none', async ({ facts, params }) => {
    const key = params.get('key') ?? ''
    const file = params.get('file') ?? ''
    if (key === '' || file === '') throw new FixerError('missing-argument', '缺少缺陷标识或文件路径')
    return fixer.diff(facts, key, file)
  })

  route('/api/git-bugfix/activity', 'GET', 'none', async ({ facts, params }) => {
    const key = params.get('key') ?? ''
    if (key === '') throw new FixerError('missing-key', '缺少缺陷标识')
    return fixer.activity(facts, key)
  })

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/git-bugfix/attachment',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const url = new URL(request.url)
        const facts = typeof ctx.factsFor === 'function' ? ctx.factsFor(request) : ctx.facts
        const file = url.searchParams.get('path') ?? ''
        if (file === '') return jsonResponse({ ok: false, code: 'missing-argument', error: '缺少附件路径' }, 400)
        const { bytes, mime } = await fixer.readAttachment(facts, file)
        return new Response(bytes, {
          status: 200,
          headers: { 'content-type': mime, 'cache-control': 'no-store' },
        })
      } catch (error) {
        report('attachment',error)
        if (error instanceof FixerError) {
          return jsonResponse({ ok: false, code: error.code, error: error.message }, 400)
        }
        return jsonResponse({ ok: false, code: 'internal', error: error instanceof Error ? error.message : String(error) }, 500)
      }
    },
  }), 'git-bugfix: route /api/git-bugfix/attachment')
}
