import { normalizeEffort } from './reasoning.js'
import { CodexSessionClient, accessPolicies, checkThread, clientBusy, effectiveSettings, turnOptions, updateLiveItems } from './codex-client.js'
import { reportUsage } from './context.js'

// Use the interactive CLI protocol for turns where the composer controls approvals.
// Replies are scoped to a single operation. Never accept session-wide grants.
async function respond({ id, method, params }, ask, send, item) {
  const { command, reason, grantRoot, networkApprovalContext, permissions, cwd } = params ?? {}
  const details = [reason, cwd, command, grantRoot, networkApprovalContext?.host].filter(Boolean)
  if (method === 'item/permissions/requestApproval') {
    const allow = await ask('请求额外权限（仅本轮）', [...details, JSON.stringify(permissions)].join('\n'))
    send({ id, result: { permissions: allow ? permissions : {}, scope: 'turn' } })
  } else if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
    const file = method === 'item/fileChange/requestApproval'
    if (file && item?.type === 'fileChange') {
      for (const change of item.changes ?? []) if (change.path) details.push(change.path)
    }
    const title = file ? '请求修改文件' : '请求执行命令'
    const allow = (file || details.length) && await ask(title, details.join('\n') || 'Codex 未提供文件路径，请核实后再批准。')
    send({ id, result: { decision: allow ? 'accept' : 'decline' } })
  } else {
    send({ id, error: { code: -32601, message: 'Unsupported request' } })
  }
}

export function userInput(text, attachments = []) {
  const blocks = [{ type: 'text', text, text_elements: [] }]
  for (const { path, mime, name } of attachments) {
    if (/^image\/(png|jpeg|gif|webp)$/.test(mime)) blocks.push({ type: 'localImage', path })
    else blocks.push({ type: 'mention', name, path })
  }
  return blocks
}

export async function runInteractive(turn, bin, env) {
  const client = turn.conversation.client
  if (client) return client.withWriter(writer => runTurn(turn, writer))
  const standalone = new CodexSessionClient({ bin, env, cwd: turn.cwd })
  try { return await runTurn(turn, standalone) }
  finally { standalone.close() }
}

async function runTurn(turn, client) {
  const { cwd, signal, conversation, access, onMessage, codexModel, input, disabledSkillPaths } = turn
  const effort = normalizeEffort(turn.codexReasoningEffort)
  const policy = accessPolicies[access]
  const config = {}
  if (effort) config.model_reasoning_effort = effort
  if (policy?.sandbox === 'workspace-write') config['sandbox_workspace_write.network_access'] = false
  if (conversation.manageSkills || disabledSkillPaths?.length) config['skills.config'] = (disabledSkillPaths ?? []).map(path => ({ path, enabled: false }))
  const options = {
    cwd, model: codexModel || undefined, ...policy, config,
    ...(turn.serviceTier && { serviceTier: turn.serviceTier === 'default' ? null : turn.serviceTier }),
    ...(conversation.instructions && { developerInstructions: conversation.instructions }),
  }
  const resumeId = conversation.threadId
  let result
  if (resumeId) {
    if (conversation.client) {
      const { thread, facts } = await conversation.client.assertIdle(resumeId, cwd)
      const saved = { ...facts.settings, ...effectiveSettings(thread), ...client.settings.get(resumeId) }
      options.model ??= saved.model
      if (!effort && !codexModel && saved.effort) config.model_reasoning_effort = normalizeEffort(saved.effort) || undefined
      if (!turn.serviceTier && saved.serviceTier) options.serviceTier = saved.serviceTier === 'default' ? null : saved.serviceTier
    }
    signal.throwIfAborted()
    result = await client.request('thread/resume', { ...options, threadId: resumeId, excludeTurns: true })
  } else {
    signal.throwIfAborted()
    result = await client.request('thread/start', { ...options, ephemeral: false })
  }
  const threadId = result?.thread?.id
  if (!threadId || (resumeId && threadId !== resumeId)) throw Error('Codex 未确认原会话，已停止发送。')
  if (conversation.client) checkThread(result.thread, threadId, cwd)
  if (result.thread.status?.type === 'active' || client.listeners.has(threadId)) throw Error(clientBusy)
  const sandboxType = { read: 'readOnly', request: 'workspaceWrite', auto: 'workspaceWrite', full: 'dangerFullAccess' }
  if (policy && (result.sandbox?.type !== sandboxType[access] ||
      (access !== 'full' && result.sandbox?.networkAccess) ||
      result.approvalPolicy !== policy.approvalPolicy || result.approvalsReviewer !== policy.approvalsReviewer)) {
    throw Error('本机 Codex 未应用所选访问权限，已取消本轮。请检查 CLI 版本和沙箱配置。')
  }
  client.settings.set(threadId, effectiveSettings(result))
  await conversation.onThread(threadId)
  signal.throwIfAborted()
  let answer = '', turnId, interruptTimer, interrupting = false
  const compactions = new Set()
  let legacyCompaction = false
  let resolve, reject
  const done = new Promise((ok, fail) => { resolve = ok; reject = fail })
  // Notifications can be delivered in the same stdout chunk as turn/start.
  done.catch(() => {})
  const items = new Map()
  const listener = {
    items, reject, get turnId() { return turnId },
    matches: params => !turnId || !(params?.turnId || params?.turn?.id) || (params.turnId || params.turn.id) === turnId,
    approve: (event, send) => respond(event, conversation.requestApproval ?? (() => false), send, items.get(event.params.itemId)),
    notify,
  }
  function interrupt() {
    if (!turnId || interrupting) return
    interrupting = true
    interruptTimer = setTimeout(() => reject(Error('未收到停止确认，请在 Codex 中检查当前轮次。')), 10000)
    void client.request('turn/interrupt', { threadId, turnId }, 8000).catch(reject)
  }
  function started(id) {
    if (!id || turnId) return
    turnId = id
    conversation.onTurn?.(id)
    if (signal.aborted) return interrupt()
    conversation.setSteer?.(async (text, attachments) => {
      signal.throwIfAborted()
      try {
        const reply = await client.request('turn/steer', {
          threadId, expectedTurnId: turnId, input: userInput(text, attachments),
        }, 5000)
        if (reply.turnId !== turnId) throw Error('Codex 未确认引导，请查看最新对话。')
        return true
      } catch (error) {
        if (error.rpcCode === -32601) return false
        throw error
      }
    })
  }
  function notify(method, params) {
    const item = params.item
    if (method === 'turn/started') started(params.turn?.id)
    updateLiveItems(items, method, params)
    if (method === 'turn/diff/updated') conversation.onDiff?.()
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
          const changeKind = String(change?.kind?.type || change?.kind || 'update')
          const changePath = String(change?.path || '')
          if (changePath) onMessage?.('change', changeKind + ' ' + changePath, item.id, { kind: 'change', changeKind, path: changePath })
        }
      }
      if (item.type === 'agentMessage') {
        answer = item.text
        onMessage?.('assistant', answer)
      }
    } else if (method === 'turn/completed') {
      if (params.turn.status === 'completed') resolve()
      else reject(Error(params.turn.status === 'interrupted' ? '本轮已停止。' : 'Codex 未完成本轮，请检查模型、网络和访问权限。'))
    }
  }
  client.listeners.set(threadId, listener)
  signal.addEventListener('abort', interrupt, { once: true })
  try {
    if (!resumeId && conversation.title) {
      await client.request('thread/name/set', { threadId, name: conversation.title }, 5000).catch(() => {})
    }
    signal.throwIfAborted()
    onMessage?.('prompt', input)
    turn.sent = turn.started = true
    const response = await client.request('turn/start', {
      threadId, ...turnOptions({ ...turn, codexReasoningEffort: effort }),
      clientUserMessageId: conversation.requestId,
      input: userInput(input, conversation.attachments),
    })
    started(response.turn?.id)
    await done
    signal.throwIfAborted()
    if (conversation.client) return { text: answer, turnId }
    try { return JSON.parse(answer) } catch { return { text: answer, turnId } }
  } finally {
    signal.removeEventListener('abort', interrupt)
    clearTimeout(interruptTimer)
    conversation.setSteer?.(undefined)
    client.listeners.delete(threadId)
    if (conversation.client && client.child) void client.request('thread/unsubscribe', { threadId }).catch(() => {})
  }
}
