import { normalizeEffort } from './reasoning.js'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { reportUsage } from './context.js'

// Use the interactive CLI protocol for turns where the composer controls approvals.
// Replies are scoped to a single operation. Never accept session-wide grants.
async function respond({ id, method, params }, ask, send) {
  const { command, reason, grantRoot, networkApprovalContext, permissions, cwd } = params ?? {}
  const details = [reason, cwd, command, grantRoot, networkApprovalContext?.host].filter(Boolean)
  if (method === 'item/permissions/requestApproval') {
    const allow = await ask('请求额外权限（仅本轮）', [...details, JSON.stringify(permissions)].join('\n'))
    send({ id, result: { permissions: allow ? permissions : {}, scope: 'turn' } })
  } else if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
    const title = method.includes('fileChange') ? '请求修改文件' : '请求执行命令'
    const allow = details.length && await ask(title, details.join('\n'))
    send({ id, result: { decision: allow ? 'accept' : 'decline' } })
  } else {
    send({ id, error: { code: -32601, message: 'Unsupported request' } })
  }
}

export async function runInteractive(turn, bin, env) {
  const { cwd, signal, conversation, access, onMessage, codexModel, input, schema, disabledSkillPaths } = turn
  const effort = normalizeEffort(turn.codexReasoningEffort)
  const full = access === 'full'
  const unattended = !access
  const disabledSkills = Array.isArray(disabledSkillPaths)
    ? disabledSkillPaths.filter(item => typeof item === 'string' && item).map(item => ({ path: item, enabled: false }))
    : []
  const options = {
    cwd, model: codexModel || undefined, approvalPolicy: full || unattended ? 'never' : 'on-request',
    approvalsReviewer: access === 'auto' ? 'auto_review' : 'user',
    sandbox: full ? 'danger-full-access' : 'workspace-write',
    config: {
      'sandbox_workspace_write.network_access': false,
      ...(effort ? { model_reasoning_effort: effort } : {}),
      ...(disabledSkills.length ? { 'skills.config': disabledSkills } : {}),
    },
  }
  const child = spawn(bin, ['app-server', '--listen', 'stdio://'], {
    cwd, env, windowsHide: true, signal, stdio: ['pipe', 'pipe', 'ignore'],
  })
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const stop = () => {
    lines.close()
    if (child.exitCode === null && !child.killed) child.kill()
  }
  child.once('error', stop)
  child.stdin.on('error', stop)
  const send = message => {
    if (child.stdin.writable && !signal.aborted) child.stdin.write(JSON.stringify(message) + '\n')
  }
  const timeout = setTimeout(stop, 120000)
  let threadId, answer
  const resumeId = conversation.threadId
  let threadMethod = resumeId ? 'thread/resume' : 'thread/start'
  let steerId = 4
  let pendingSteer
  const compactions = new Set()
  let legacyCompaction = false
  function enableSteering(turnId) {
    if (!turnId) return
    conversation.setSteer?.(text => new Promise((resolve, reject) => {
      if (pendingSteer || !child.stdin.writable || signal.aborted) return reject(Error('当前无法引导，请查看最新对话。'))
      const id = ++steerId
      const timer = setTimeout(() => {
        pendingSteer = null
        reject(Error('未收到引导确认，请查看最新对话。'))
      }, 5000)
      pendingSteer = { id, finish(response) {
        clearTimeout(timer)
        pendingSteer = null
        // Only an explicit method-not-found is safe to retry as a continuation.
        if (response?.error?.code === -32601) resolve(false)
        else if (response?.result?.turnId === turnId) resolve(true)
        else reject(Error('Codex 未确认引导，请查看最新对话。'))
      } }
      send({ id, method: 'turn/steer', params: {
        threadId, expectedTurnId: turnId, input: [{ type: 'text', text, text_elements: [] }],
      } })
    }))
  }
  try {
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'git_bugfix', version: '0.4.4' } } })
    for await (const line of lines) {
      signal.throwIfAborted()
      const event = JSON.parse(line)
      const { id, method, params, result } = event
      if (method && id != null) {
        if (unattended || !threadId || params?.threadId !== threadId) {
          send({ id, error: { code: -32600, message: 'Unknown thread' } })
        } else {
          void respond(event, conversation.requestApproval, send).catch(stop)
        }
        continue
      }
      if (typeof id === 'number' && id > 4) {
        if (pendingSteer?.id === id) pendingSteer.finish(event)
        continue
      }
      if (id === 4) continue // Naming is optional and must never interrupt a repair.
      if (event.error) {
        const { code, message } = event.error
        // A stopped first turn can leave a saved ID before Codex writes its rollout.
        if (id === 2 && threadMethod === 'thread/resume' && code === -32600 &&
            message === `no rollout found for thread id ${resumeId}`) {
          threadMethod = 'thread/start'
          send({ id: 2, method: threadMethod, params: { ...options, ephemeral: false } })
          continue
        }
        const request = { 1: 'initialize', 2: threadMethod, 3: 'turn/start' }[id] ?? 'app-server'
        const diagnostic = Number.isInteger(code) ? `${request}，错误码 ${code}` : request
        throw Error(`Codex 请求失败（${diagnostic}）。请检查 CLI 版本和配置。`)
      }
      if (id === 1) {
        send({ method: 'initialized' })
        send({ id: 2, method: threadMethod,
          params: resumeId ? { ...options, threadId: resumeId, excludeTurns: true } : { ...options, ephemeral: false } })
      } else if (id === 2) {
        if (result.sandbox?.type !== (full ? 'dangerFullAccess' : 'workspaceWrite') ||
            (!full && result.sandbox.networkAccess) || result.approvalPolicy !== options.approvalPolicy ||
            result.approvalsReviewer !== options.approvalsReviewer) {
          throw Error('本机 Codex 未应用所选访问权限，已取消本轮。请检查 CLI 版本和沙箱配置。')
        }
        threadId = result.thread.id
        await conversation.onThread(threadId)
        signal.throwIfAborted()
        if (resumeId && threadMethod === 'thread/start') {
          onMessage?.('system', '原 Codex 会话记录不可用，已在原工作区新建会话。')
        }
        onMessage?.('prompt', input)
        turn.sent = true
        turn.started = true
        send({ id: 3, method: 'turn/start', params: {
          threadId, model: options.model, effort: effort || undefined,
          input: [{ type: 'text', text: input, text_elements: [] }], outputSchema: schema,
        } })
      } else if (id === 3) {
        clearTimeout(timeout)
        enableSteering(result?.turn?.id)
        if (threadMethod === 'thread/start' && conversation.title) {
          send({ id: 4, method: 'thread/name/set', params: { threadId, name: conversation.title } })
        }
      } else if (threadId && params?.threadId === threadId) {
        const item = params.item
        if (method === 'turn/started') enableSteering(params.turn?.id)
        if (method === 'thread/tokenUsage/updated') {
          reportUsage(conversation, params.tokenUsage)
          legacyCompaction = false
        }
        // Older servers also emit thread/compacted for the same item.
        if (method === 'thread/compacted' && !compactions.size && !legacyCompaction) {
          legacyCompaction = true
          conversation.onContext?.({ compacted: true })
        }
        if (method === 'item/completed' && item?.type === 'contextCompaction' && !compactions.has(item.id)) {
          compactions.add(item.id)
          if (!legacyCompaction) conversation.onContext?.({ compacted: true })
          legacyCompaction = false
        }
        if (method === 'item/started') {
          if (item.type === 'commandExecution' && item.command) onMessage?.('tool', String(item.command), item.id, { kind: 'command' })
          if (item.type === 'mcpToolCall') onMessage?.('tool', item.server + '.' + item.tool, item.id, { kind: 'mcp' })
          if (item.type === 'imageView') onMessage?.('tool', String(item.path || '图像'), item.id, { kind: 'image' })
        } else if (method === 'item/completed') {
          if (item.type === 'commandExecution' || item.type === 'mcpToolCall' || item.type === 'imageView') {
            const kind = item.type === 'commandExecution' ? 'command' : item.type === 'mcpToolCall' ? 'mcp' : 'image'
            const exitCode = typeof item.exitCode === 'number' ? item.exitCode : (typeof item.exit_code === 'number' ? item.exit_code : undefined)
            const durationMs = typeof item.durationMs === 'number' && item.durationMs >= 0
              ? item.durationMs
              : (typeof item.duration_ms === 'number' && item.duration_ms >= 0 ? item.duration_ms : undefined)
            const failed = item.status === 'failed' || (exitCode !== undefined && exitCode !== 0) || Boolean(item.error)
            onMessage?.('tool-end', '', item.id, {
              kind,
              status: failed ? 'failed' : 'completed',
              ...(exitCode !== undefined ? { exitCode } : {}),
              ...(durationMs !== undefined ? { durationMs } : {}),
            })
          }
          if (item.type === 'fileChange') {
            for (const change of item.changes ?? []) {
              const changeKind = String(change?.kind || 'update')
              const changePath = String(change?.path || '')
              if (changePath) onMessage?.('change', changeKind + ' ' + changePath, item.id, { kind: 'change', changeKind, path: changePath })
            }
          }
          if (item.type === 'agentMessage') {
            answer = item.text
            onMessage?.('assistant', answer)
          }
        } else if (method === 'turn/completed') {
          if (params.turn.status !== 'completed') throw Error('Codex 未完成本轮，请检查模型、网络和访问权限。')
          try { return JSON.parse(answer) } catch { throw Error('Codex 未返回有效的修复报告。') }
        }
      }
    }
    throw Error('Codex 审批服务连接中断或启动超时。')
  } finally {
    clearTimeout(timeout)
    conversation.setSteer?.(undefined)
    pendingSteer?.finish()
    child.stdin.end()
    stop()
    child.stdout.destroy()
  }
}
