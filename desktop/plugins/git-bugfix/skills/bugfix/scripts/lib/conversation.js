import { createReadStream } from 'node:fs'
import { appendFile, mkdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { resolvePluginPath } from './paths.js'

// Keep prompts and replies out of the frequently polled, size-limited state.json.
// One append queue per defect also preserves order when several CLI events arrive together.
const pending = new Map()

async function logPath(root, conversationId) {
  if (!/^[a-f0-9-]{36}$/.test(conversationId)) throw Error('对话标识无效')
  return resolvePluginPath(root, path.join(root, '.codex-git-bugfix', 'conversations', conversationId + '.jsonl'), 'conversations')
}

export async function hasConversationLog(root, conversationId) {
  const file = await logPath(root, conversationId)
  return stat(file).then(info => info.size > 0, error => {
    if (error.code === 'ENOENT') return false
    throw error
  })
}

function legacyMessages(fix) {
  const messages = (fix.guidance ?? []).map(({ text, at }) => ({ role: 'user', text, at }))
  const report = [fix.summary, fix.cause, fix.change, fix.detail, fix.verification].filter(Boolean).join('\n')
  if (report) messages.push({ role: 'legacy', text: report, detail: fix.detail, at: fix.endedAt })
  return messages
}

// Project only the public conversation. Keep the original log and byte cursor
// intact for resuming a repair, even when a page contains only internal events.
const STEP_KINDS = new Set(['command', 'mcp', 'image', 'change'])

export function displayMessages(messages, options = {}) {
  const { runningIds, append = false } = options
  const hasRunningSet = runningIds instanceof Set
  const visible = []
  const stepById = new Map()
  const settlePending = () => {
    if (hasRunningSet) return
    for (const step of stepById.values()) {
      if (step.status === 'running') step.status = 'completed'
    }
  }
  for (const item of messages) {
    const { role, text, detail, at, meta } = item
    const info = meta && typeof meta === 'object' ? meta : {}
    if (role === 'user' || role === 'error' || role === 'batch') {
      settlePending()
      visible.push({ role: role === 'batch' ? 'user' : role, text })
      continue
    }
    if (role === 'tool') {
      if (!text?.trim()) continue
      const id = typeof info.id === 'string' ? info.id : ''
      const kind = STEP_KINDS.has(info.kind) ? info.kind : 'command'
      const running = hasRunningSet ? (id !== '' && runningIds.has(id)) : id !== ''
      const step = {
        role: 'step',
        id,
        kind,
        text,
        status: running ? 'running' : 'completed',
        ...(typeof at === 'number' ? { at } : {}),
      }
      visible.push(step)
      if (id) stepById.set(id, step)
      continue
    }
    if (role === 'tool-end') {
      const id = typeof info.id === 'string' ? info.id : ''
      const status = info.status === 'failed' ? 'failed' : 'completed'
      const exitCode = typeof info.exitCode === 'number' ? info.exitCode : undefined
      const durationMs = typeof info.durationMs === 'number' && info.durationMs >= 0 ? info.durationMs : undefined
      const existing = id ? stepById.get(id) : undefined
      if (existing) {
        existing.status = status
        if (STEP_KINDS.has(info.kind)) existing.kind = info.kind
        if (exitCode !== undefined) existing.exitCode = exitCode
        const elapsed = durationMs ?? (typeof at === 'number' && typeof existing.at === 'number' ? Math.max(0, at - existing.at) : undefined)
        if (elapsed !== undefined) existing.durationMs = elapsed
      } else if (append && id) {
        visible.push({
          role: 'step-update',
          id,
          ...(STEP_KINDS.has(info.kind) ? { kind: info.kind } : {}),
          status,
          ...(exitCode !== undefined ? { exitCode } : {}),
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(typeof at === 'number' ? { at } : {}),
        })
      }
      continue
    }
    if (role === 'change') {
      const changePath = typeof info.path === 'string' && info.path.trim() ? info.path.trim() : text?.trim()
      if (!changePath) continue
      const changeKind = typeof info.changeKind === 'string' ? info.changeKind : ''
      visible.push({
        role: 'step',
        id: typeof info.id === 'string' ? info.id : '',
        kind: 'change',
        text: changePath,
        ...(changeKind ? { changeKind } : {}),
        status: 'completed',
        ...(typeof at === 'number' ? { at } : {}),
      })
      continue
    }
    if (role !== 'assistant' && role !== 'legacy') continue
    settlePending()
    let body = role === 'legacy' ? detail : text
    if (role === 'assistant' && text.trimStart().startsWith('{')) {
      let report
      try { report = JSON.parse(text) } catch { /* ordinary message */ }
      if (typeof report?.reply === 'string') body = report.reply
      else if (['fixed', 'needs_confirmation', 'failed', 'answered'].includes(report?.status)) body = report.detail
    }
    if (typeof body === 'string' && body.trim()) visible.push({ role: 'assistant', text: body })
  }
  return visible
}

export async function readConversation(root, bug, cursor = '') {
  const id = bug.conversationId
  await pending.get(id)
  const file = await logPath(root, id)
  const size = await stat(file).then(info => info.size, error => {
    if (error.code === 'ENOENT') return 0
    throw error
  })
  const version = id + '-' + size
  if (version === cursor) return { version }
  if (!size) return { version, messages: legacyMessages(bug.fix) }
  // A cursor is valid only for this defect. Never resend long prompts on each tool event.
  const prefix = id + '-'
  const offset = cursor?.startsWith(prefix) ? Number(cursor.slice(prefix.length)) : 0
  const start = Number.isSafeInteger(offset) && offset > 0 && offset < size ? offset : 0
  let data = ''
  for await (const chunk of createReadStream(file, { start, end: size - 1, encoding: 'utf8' })) data += chunk
  const lines = data.split('\n')
  // Read a partially written line again on the next poll.
  const tail = lines.pop()
  const consumed = tail ? start + Buffer.byteLength(data.slice(0, data.lastIndexOf('\n') + 1)) : size
  const messages = []
  for (const line of lines) {
    if (!line) continue
    try {
      const item = JSON.parse(line)
      if (typeof item?.text === 'string') messages.push(item)
    } catch {
      // A truncated last line after a crash must not hide earlier messages.
    }
  }
  return { version: prefix + consumed, messages, append: start > 0 }
}

export function appendMessage(root, bug, role, text, source, meta) {
  const id = bug.conversationId
  const message = { role, text, at: Date.now(), source, ...(meta && typeof meta === 'object' ? { meta } : {}) }
  // Capture the old guidance before continueFix adds the new user message.
  const legacy = legacyMessages(bug.fix)
  const write = (pending.get(id) ?? Promise.resolve()).then(async () => {
    const file = await logPath(root, id)
    await mkdir(path.dirname(file), { recursive: true })
    const line = JSON.stringify(message) + '\n'
    try {
      const first = legacy.map(item => JSON.stringify(item) + '\n').join('')
      await appendFile(file, first + line, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      await appendFile(file, line)
    }
  })
  pending.set(id, write)
  return write.finally(() => {
    if (pending.get(id) === write) pending.delete(id)
  })
}

export async function removeConversation(root, bug) {
  const id = bug.conversationId
  await pending.get(id)
  await rm(await logPath(root, id), { force: true })
}

// Keep recent public context available after restarts and API fallback.
export function recentDialogue(messages) {
  return messages.filter(m => ['user', 'assistant', 'legacy'].includes(m.role))
    .slice(-20).map(m => (m.role === 'user' ? '用户' : 'AI') + '：' + m.text).join('\n').slice(-16000)
}
