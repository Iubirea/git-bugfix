import { spawn } from 'node:child_process'
import { watch } from 'node:fs'
import { createInterface } from 'node:readline'
import path from 'node:path'
import { open, realpath, stat } from 'node:fs/promises'
import { threadMessages } from './conversation.js'

export const clientLocked = '原会话仍被 Codex 占用，请在客户端释放该会话后重试。'
export const clientBusy = '该会话正在 Codex 客户端中运行，请等待当前轮次完成或在客户端中操作。'
export const clientQueued = '消息已在 Codex 客户端排队，等待开始。若未开始，请在客户端打开该会话。'

export function updateLiveItems(items, method, params) {
  const { item, itemId, delta } = params
  if (method === 'item/agentMessage/delta' && itemId && typeof delta === 'string') {
    items.set(itemId, { type: 'agentMessage', id: itemId, text: (items.get(itemId)?.text || '') + delta })
  } else if ((method === 'item/started' || method === 'item/completed') && item?.id) {
    items.set(item.id, { ...items.get(item.id), ...item })
  }
}

function rpcError(method, params, error) {
  if (method === 'thread/resume' && params.threadId && ['an active writer', 'a live local writer'].some(
    suffix => error.message === 'thread ' + params.threadId + ' already has ' + suffix)) {
    return Error(clientLocked)
  }
  if (method === 'config/batchWrite' && error.data?.config_write_error_code === 'configVersionConflict') {
    return Object.assign(Error('本机配置已变化，请核对最新值后再保存。'), { configConflict: true })
  }
  const code = error.code
  const detail = Number.isInteger(code) ? method + '，错误码 ' + code : method
  const failure = Error('Codex 请求失败（' + detail + '）。请检查 CLI 版本和配置。')
  failure.rpcCode = code
  failure.missingRollout = code === -32600 && error.message === 'no rollout found for thread id ' + params.threadId
  return failure
}

export function checkThread(thread, id, cwd) {
  if (thread?.id !== id || !cwd || !thread.cwd || path.relative(cwd, thread.cwd)) {
    throw Error('Codex 线程与当前缺陷工作区不匹配，请检查原工作区。')
  }
}

export function effectiveSettings(source = {}) {
  const sandbox = source.sandboxPolicy ?? source.sandbox
  const profile = source.permission_profile
  const profileMode = profile?.type === 'disabled' ? 'danger-full-access'
    : profile?.type === 'managed' && profile.file_system?.type === 'restricted'
      ? (profile.file_system.entries?.some(entry => entry.access === 'write') ? 'workspace-write' : 'read-only') : undefined
  const mode = sandbox?.type ?? source.sandbox_mode ?? source.default_permissions ?? profileMode
  const reviewer = source.approvalsReviewer ?? source.approvals_reviewer
  const approval = source.approvalPolicy ?? source.approval_policy
  const access = ['dangerFullAccess', 'danger-full-access', ':danger-full-access'].includes(mode) ? 'full'
    : ['readOnly', 'read-only', ':read-only'].includes(mode) ? 'read'
    : reviewer === 'auto_review' ? 'auto' : mode ? 'request' : undefined
  return Object.fromEntries(Object.entries({
    model: source.model || undefined, effort: source.effort || source.reasoningEffort || source.model_reasoning_effort || undefined,
    serviceTier: 'serviceTier' in source ? source.serviceTier || 'default' : source.service_tier || undefined,
    access, approvalPolicy: typeof approval === 'string' ? approval : undefined, approvalsReviewer: reviewer,
    sandbox: typeof mode === 'string' ? mode : undefined,
  }).filter(([, value]) => value !== undefined))
}

export const accessPolicies = {
  read: { sandbox: 'read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user' },
  request: { sandbox: 'workspace-write', approvalPolicy: 'on-request', approvalsReviewer: 'user' },
  auto: { sandbox: 'workspace-write', approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' },
  full: { sandbox: 'danger-full-access', approvalPolicy: 'never', approvalsReviewer: 'user' },
}

export function turnOptions({ codexModel, codexReasoningEffort, serviceTier, access }) {
  const policy = accessPolicies[access]
  const sandboxPolicy = access === 'full' ? { type: 'dangerFullAccess' }
    : access === 'read' ? { type: 'readOnly', networkAccess: false }
    : { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false }
  return {
    ...(codexModel && { model: codexModel }),
    ...(codexReasoningEffort && { effort: codexReasoningEffort }),
    ...(serviceTier && { serviceTier: serviceTier === 'default' ? null : serviceTier }),
    ...(policy && { approvalPolicy: policy.approvalPolicy, approvalsReviewer: policy.approvalsReviewer, sandboxPolicy }),
  }
}

// A Windows writer locks the first byte even though the lock file is empty.
// Only probe for contention. Never acquire, remove or change another writer's lock.
async function windowsWriter(home, id) {
  if (process.platform !== 'win32' || !home || !/^[a-f0-9-]{36}$/i.test(id)) return
  let file
  try {
    file = await open(path.join(home, 'thread-writer-locks', id + '.lock'), 'r')
    await file.read(Buffer.alloc(1), 0, 1, 0)
    return false
  } catch (error) {
    if (error.code === 'EBUSY') return true
    // Unsupported lock layout or inaccessible file. Rely on the turn events.
  } finally { await file?.close() }
}

// An independent desktop does not publish its approval RPC. An outstanding
// patch is a hint only. Project names and counts, never code or patch content.
function patchFiles(call) {
  if (typeof call.input !== 'string' || !call.input.includes('*** Begin Patch')) return
  if (call.name !== 'apply_patch' && !(call.name === 'exec' && /\btools\.apply_patch\s*\(/.test(call.input))) return
  const files = []
  let file
  for (const line of call.input.split(/\r?\n/)) {
    if (line.startsWith('*** End Patch')) break
    const header = /^\*\*\* (?:(?:Update|Add|Delete) File|Move to): (.{1,512})$/.exec(line)
    if (header) {
      if (files.length === 8) break
      file = { path: header[1], added: 0, removed: 0 }
      files.push(file)
    } else if (file && line.startsWith('+')) file.added++
    else if (file && line.startsWith('-')) file.removed++
  }
  if (files.length) return files.map(({ path, added, removed }) =>
    added || removed ? path + '  +' + added + ' −' + removed : path)
}

// Unloaded threads in 0.166 omit service tier, sandbox and usage from
// thread/read. Only inspect the tail of Codex's own rollout for these facts.
// Never accept a file path from the browser or use rollout text as history.
async function rolloutFacts(file, home, id) {
  if (!file || !home || !path.basename(file).endsWith(id + '.jsonl')) return {}
  const root = await realpath(path.join(home, 'sessions'))
  const actual = await realpath(file)
  const relative = path.relative(root, actual)
  if (relative.startsWith('..') || path.isAbsolute(relative)) return {}
  const handle = await open(actual, 'r')
  try {
    const { size } = await handle.stat()
    const buffer = Buffer.alloc(Math.min(size, 1024 * 1024))
    await handle.read(buffer, 0, buffer.length, size - buffer.length)
    const settings = {}
    let tokenUsage, active, patch
    for (const line of buffer.toString('utf8').split('\n')) {
      if (!line.includes('turn_context') && !line.includes('event_msg') && !line.includes('tool_call') && !line.includes('function_call')) continue
      let event
      try { event = JSON.parse(line) } catch { continue }
      const data = event?.payload
      if (event.type === 'turn_context') {
        Object.assign(settings, effectiveSettings({ ...data, sandbox: data.sandbox_policy }))
      } else if (event.type === 'response_item') {
        if (data.type === 'custom_tool_call' || data.type === 'function_call') {
          const files = patchFiles(data)
          if (files && data.call_id) patch = { id: data.call_id, files }
        } else if (patch && data.call_id === patch.id && data.type?.endsWith('_output')) patch = undefined
      } else if (event.type === 'event_msg') {
        if (data.type === 'thread_settings_applied' && data.thread_id === id) {
          const info = data.thread_settings
          Object.assign(settings, effectiveSettings({ ...info, serviceTier: info.service_tier, effort: info.reasoning_effort }))
        }
        if (data.type === 'token_count' && data.info) tokenUsage = data.info
        if (data.type === 'task_started') { active = data.turn_id; patch = undefined }
        if (data.type === 'task_complete' || data.type === 'turn_aborted') { active = null; patch = undefined }
      }
    }
    return { settings, tokenUsage, active, patch, file: actual }
  } finally { await handle.close() }
}

// A broken pipe invalidates in-flight requests. Only a new request reconnects.
export class CodexSessionClient {
  constructor({ bin, env, cwd, socket = env?.GIT_BUGFIX_CODEX_SOCKET }) {
    Object.assign(this, { bin, env, cwd, socket })
    this.nextId = 0
    this.pending = new Map()
    this.listeners = new Map()
    this.settings = new Map()
    this.history = new Map()
    this.waiters = new Map()
  }

  // In stdio mode even an unsubscribed idle thread retains a writer
  // lease in Codex 0.166. Keep the reader alive and drain the shared writer
  // after a burst of turns. A daemon owns its leases independently.
  async withWriter(run) {
    if (this.disposed) throw Error('工作台已关闭。')
    if (this.socket) return run(this)
    clearTimeout(this.idle)
    if (!this.writer) {
      this.writer = new CodexSessionClient(this)
      this.writer.onChange = id => this.waiters.get(id)?.()
    }
    this.users = (this.users ?? 0) + 1
    try { return await run(this.writer) }
    finally {
      if (!--this.users) this.idle = setTimeout(() => {
        this.writer?.close()
        this.writer = undefined
      }, 3000).unref()
    }
  }

  async request(method, params = {}, timeout = 30000) {
    if (this.disposed) throw Error('工作台已关闭。')
    this.ready ??= this.connect()
    let child
    try { child = await this.ready }
    catch (error) {
      if (!this.child) this.ready = undefined
      throw error
    }
    if (child !== this.child) throw Error('Codex 连接已断开。')
    return this.call(method, params, timeout)
  }

  async connect() {
    const args = this.socket ? ['app-server', 'proxy', '--sock', this.socket] : ['app-server', '--listen', 'stdio://']
    const child = this.child = spawn(this.bin, args, {
      cwd: this.cwd, env: this.env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    })
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    const disconnect = () => { if (this.child === child) this.close() }
    child.once('error', disconnect)
    child.once('exit', disconnect)
    child.stdin.on('error', disconnect)
    child.stdout.on('error', disconnect)
    lines.once('close', disconnect)
    lines.on('line', line => {
      if (this.child !== child) return
      try { this.receive(JSON.parse(line), child) } catch { disconnect() }
    })
    try {
      await this.call('initialize', { clientInfo: { name: 'git_bugfix', version: '0.4.4' },
        capabilities: { experimentalApi: true } }, 15000)
      this.write({ method: 'initialized' })
      return child
    } catch (error) {
      disconnect()
      throw error
    }
  }

  // A pending long poll wakes during shutdown. It must not spawn a fresh
  // CLI and keep the old project service and its working directory alive.
  dispose() {
    this.disposed = true
    this.close()
  }

  close() {
    clearTimeout(this.idle)
    this.writer?.dispose()
    this.writer = undefined
    const child = this.child
    this.child = this.ready = undefined
    const error = Error('Codex 会话连接中断，请刷新后查看最新进度。')
    for (const request of this.pending.values()) request.reject(error)
    this.pending.clear()
    for (const listener of this.listeners.values()) listener.reject(error)
    this.listeners.clear()
    for (const notify of this.waiters.values()) notify()
    this.history.clear()
    this.settings.clear()
    child?.stdin.end()
    if (child?.exitCode === null && !child.killed) child.kill()
  }

  write(message) {
    if (!this.child?.stdin.writable) throw Error('Codex 连接已断开。')
    this.child.stdin.write(JSON.stringify(message) + '\n')
  }

  call(method, params, timeout) {
    const id = ++this.nextId
    let timer
    return new Promise((resolve, reject) => {
      this.pending.set(id, { method, params, resolve, reject })
      timer = setTimeout(() => reject(Error('Codex 请求超时（' + method + '），请查看最新对话。')), timeout)
      this.write({ id, method, params })
    }).finally(() => {
      clearTimeout(timer)
      this.pending.delete(id)
    })
  }

  receive(event, child) {
    const { id, method, params, error, result } = event
    if (!method) {
      const request = this.pending.get(id)
      if (request) {
        if (error) request.reject(rpcError(request.method, request.params, error))
        else request.resolve(result)
      }
      return
    }
    const threadId = params?.threadId
    const listener = this.listeners.get(threadId)
    if (id != null) {
      const send = message => { if (this.child === child) this.write(message) }
      if (!listener?.approve || !listener.matches(params)) {
        send({ id, error: { code: -32600, message: 'Unknown turn' } })
      } else {
        void listener.approve(event, send).catch(listener.reject)
      }
      return
    }
    if (method === 'thread/settings/updated' && params.threadSettings) {
      this.settings.set(threadId, effectiveSettings(params.threadSettings))
    }
    if (listener?.matches(params)) listener.notify(method, params)
    // Shared app-servers can notify us of turns started by another client.
    // Keep deltas only for a validated, cached thread and its current turn.
    const page = this.socket && !listener && this.history.get(threadId)
    if (page) {
      if (method === 'turn/started' && params.turn?.id) {
        page.live = { turnId: params.turn.id, items: new Map() }
      } else if (method === 'turn/completed' && page.live?.turnId === params.turn?.id) {
        page.live = undefined
        page.revision = undefined
      } else if (params.turnId && page.live?.turnId === params.turnId) {
        updateLiveItems(page.live.items, method, params)
      }
    }
    this.onChange?.(threadId)
    this.waiters.get(threadId)?.()
  }

  // Keep one watcher per visible thread, even with several browser tabs.
  // A short timeout covers queue changes, missed events and unsupported filesystems.
  async waitForChange(id, cursor, active) {
    const page = this.history.get(id)
    if (!cursor || page?.version !== cursor) return
    const pending = this.waiters.get(id)
    if (pending) return pending.promise
    let resolve, watcher
    const promise = new Promise(done => { resolve = done })
    const notify = () => {
      if (this.waiters.get(id) !== notify) return
      this.waiters.delete(id)
      watcher?.close()
      clearTimeout(timer)
      resolve()
    }
    notify.promise = promise
    this.waiters.set(id, notify)
    const timer = setTimeout(notify, active || page.busy ? 250 : 1200)
    const file = page.facts.file
    if (file) {
      try {
        watcher = watch(file, { persistent: false }, notify)
        watcher.on('error', notify)
        const stamp = await stat(file)
        if (stamp.size !== page.size || stamp.mtimeMs !== page.mtimeMs) notify()
      } catch { /* fall back to the bounded wait */ }
    }
    return promise
  }

  async pages(method, params) {
    const items = []
    const seen = new Set()
    let cursor
    do {
      const page = await this.request(method, { ...params, cursor })
      if (!Array.isArray(page?.data) || seen.has(cursor)) throw Error('Codex 分页响应无效。')
      seen.add(cursor)
      items.push(...page.data)
      cursor = page.nextCursor
    } while (cursor)
    return items
  }

  async inspect(id, cwd) {
    const { thread } = await this.request('thread/read', { threadId: id, includeTurns: false })
    checkThread(thread, id, cwd)
    const [latest, queue] = await Promise.all([
      this.request('thread/turns/list', { threadId: id, sortDirection: 'desc', limit: 1, itemsView: 'summary' }),
      this.request('thread/queue/list', { threadId: id, limit: 1 }).catch(error => {
        if (error.rpcCode !== -32601) throw error
      }),
    ])
    const last = latest.data[0]
    const stamp = thread.path && await stat(thread.path).catch(() => null)
    const revision = [thread.updatedAt, last?.id, last?.status, last?.items?.length, stamp?.mtimeMs, stamp?.size].join('-')
    const cached = this.history.get(id)
    const facts = cached?.revision === revision ? cached.facts : await rolloutFacts(thread.path, this.env.CODEX_HOME, id).catch(() => ({}))
    const queued = queue?.data?.[0]
    const writer = !this.socket && !this.writer?.listeners.has(id) && !this.listeners.has(id)
      ? await windowsWriter(this.env.CODEX_HOME, id) : undefined
    // Unloaded history synthesizes "interrupted" with no completion time.
    // Approvals may wait indefinitely without any further writes to the rollout.
    const provisional = last?.status === 'interrupted' && last.completedAt == null && facts.active !== null &&
      (facts.active ? facts.active === last.id : writer === true)
    const running = thread.status?.type === 'active' || last?.status === 'inProgress' ||
      (provisional && writer !== false)
    const waiting = thread.status?.activeFlags?.includes('waitingOnApproval')
    const patch = running && (!facts.active || facts.active === last?.id) ? facts.patch : undefined
    const approval = running && (waiting || patch) ? {
      external: true, inferred: !waiting, title: waiting ? '客户端正在等待审批' : '客户端正在请求修改文件',
      details: patch?.files.join('\n') || '请在 Codex 客户端查看审批详情。',
    } : undefined
    return { thread, last, busy: running || !!queued, queued, running, facts, revision, stamp, writer, approval }
  }

  async assertIdle(id, cwd) {
    const head = await this.inspect(id, cwd)
    if (head.queued && !head.running) throw Error(clientQueued)
    if (head.busy || this.listeners.has(id) || this.writer?.listeners.has(id)) throw Error(clientBusy)
    if (head.writer && !this.writer?.settings.has(id)) throw Error(clientLocked)
    return head
  }

  async read(id, cwd) {
    const { thread, last, busy, facts, revision, queued, running, stamp, writer, approval } = await this.inspect(id, cwd)
    let page = this.history.get(id)
    if (!page || page.revision !== revision || (busy && !approval)) {
      // During a long turn only rehydrate the changing tail.
      let turns
      if (last && page?.turns.at(-1)?.id === last.id && page.turns.length > 1 && busy) {
        const tail = await this.request('thread/turns/list', { threadId: id, sortDirection: 'desc', itemsView: 'full', limit: 1 })
        if (tail.data[0]?.id === last.id) turns = [...page.turns.slice(0, -1), tail.data[0]]
      }
      turns ??= await this.pages('thread/turns/list', { threadId: id, sortDirection: 'asc', itemsView: 'full', limit: 50 })
      for (const turn of turns) {
        if (turn.itemsView && turn.itemsView !== 'full' || !turn.items) {
          const entries = await this.pages('thread/items/list', { threadId: id, turnId: turn.id, sortDirection: 'asc' })
          turn.items = entries.map(entry => entry.item)
        }
      }
      page = { revision, turns, facts, size: stamp?.size, mtimeMs: stamp?.mtimeMs, live: this.history.get(id)?.live }
      if (!this.history.has(id) && this.history.size >= 8) this.history.delete(this.history.keys().next().value)
      this.history.set(id, page)
    }
    const live = this.writer?.listeners.get(id) ?? this.listeners.get(id) ?? page.live
    const settings = { ...facts.settings, ...effectiveSettings(thread), ...this.settings.get(id), ...this.writer?.settings.get(id) }
    const tail = page.turns.at(-1)
    // Unloaded CLI history reports an unfinished external turn as interrupted.
    // Only suppress that provisional marker for the matching live turn.
    const history = threadMessages(id, page.turns, live, running ? last?.id : undefined)
    const sandboxFailure = tail?.items.find(item => item.type === 'commandExecution' && item.status === 'failed' &&
      /CreateProcessWithLogonW failed: (?:1920|3)\b/.test(item.aggregatedOutput))
    page.busy = busy
    page.version = history.version
    const text = queued?.input?.find(block => block.type === 'text')?.text
    const pending = queued && !running ? (typeof text === 'string' && text || '待发送的附件') : undefined
    return { ...history, last: tail ?? last, busy: busy || !!live || tail?.id !== last?.id || tail?.status !== last?.status,
      pending, settings, approval, sandboxFailure: !!sandboxFailure,
      desktopLocked: !!writer && !this.writer?.settings.has(id), tokenUsage: thread.tokenUsage ?? facts.tokenUsage }
  }
}
