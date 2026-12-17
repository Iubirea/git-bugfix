import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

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
  const { cwd, signal, conversation, access, onMessage, codexModel, input, schema } = turn
  const full = access === 'full'
  const options = {
    cwd, model: codexModel || undefined, approvalPolicy: full ? 'never' : 'on-request',
    approvalsReviewer: access === 'auto' ? 'auto_review' : 'user',
    sandbox: full ? 'danger-full-access' : 'workspace-write',
    config: { 'sandbox_workspace_write.network_access': false },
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
  try {
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'git_bugfix', version: '0.4.4' } } })
    for await (const line of lines) {
      signal.throwIfAborted()
      const event = JSON.parse(line)
      const { id, method, params, result } = event
      if (method && id != null) {
        if (!threadId || params?.threadId !== threadId) {
          send({ id, error: { code: -32600, message: 'Unknown thread' } })
        } else {
          void respond(event, conversation.requestApproval, send).catch(stop)
        }
        continue
      }
      if (event.error) throw Error('Codex 未接受当前模型、权限或会话参数，请检查 CLI 版本和配置。')
      if (id === 1) {
        send({ method: 'initialized' })
        const resume = conversation.threadId
        send({ id: 2, method: resume ? 'thread/resume' : 'thread/start',
          params: resume ? { ...options, threadId: resume, excludeTurns: true } : options })
      } else if (id === 2) {
        if (result.sandbox?.type !== (full ? 'dangerFullAccess' : 'workspaceWrite') ||
            (!full && result.sandbox.networkAccess) || result.approvalPolicy !== options.approvalPolicy ||
            result.approvalsReviewer !== options.approvalsReviewer) {
          throw Error('本机 Codex 未应用所选访问权限，已取消本轮。请检查 CLI 版本和沙箱配置。')
        }
        threadId = result.thread.id
        await conversation.onThread(threadId)
        signal.throwIfAborted()
        onMessage?.('prompt', input)
        turn.sent = true
        turn.started = true
        send({ id: 3, method: 'turn/start', params: {
          threadId, model: options.model, input: [{ type: 'text', text: input, text_elements: [] }], outputSchema: schema,
        } })
      } else if (id === 3) {
        clearTimeout(timeout)
      } else if (threadId && params?.threadId === threadId) {
        const item = params.item
        if (method === 'item/started') {
          if (item.type === 'commandExecution') onMessage?.('tool', item.command, item.id)
          if (item.type === 'mcpToolCall') onMessage?.('tool', item.server + '.' + item.tool, item.id)
        } else if (method === 'item/completed') {
          if (item.type === 'commandExecution' || item.type === 'mcpToolCall') onMessage?.('tool-end', '', item.id)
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
    child.stdin.end()
    stop()
    child.stdout.destroy()
  }
}
