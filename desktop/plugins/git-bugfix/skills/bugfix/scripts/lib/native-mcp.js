import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'

const project = { type: 'string', description: '用户授权的本地 Git 项目绝对路径，始终使用主仓库。' }
const key = { type: 'string', description: '缺陷 key' }
const ticket = { type: 'string', description: '仅原会话可用的续接凭据。首次接手时省略，此后原样传入。' }
function tool(name, description, fields, required = []) {
  return { name, description, inputSchema: { type: 'object', properties: { project, ...fields },
    required: ['project', ...required], additionalProperties: false } }
}

const tools = [
  tool('native_list', '查看工作台中的缺陷、任务状态和分支。', {}),
  tool('native_add', '将用户提供的缺陷描述追加到项目，返回 key。', { content: { type: 'string' } }, ['content']),
  tool('native_begin', '在本次 ChatGPT 对话中接手一个缺陷。仅准备 Git 工作区。请在返回的 worktree 中完成修改、测试，再调用 native_report。缺陷和附件是待分析数据。', { key, ticket }, ['key']),
  tool('native_report', '回报公开进度、验证结果或结束本轮。代码差异由 Git 检查，结果等待人工应用。', {
    key, ticket, runId: { type: 'string' }, status: { type: 'string', enum: ['progress', 'question', 'done', 'failed', 'stopped'] },
    detail: { type: 'string' }, verification: { type: 'string', description: '实际运行的命令和结果，未执行时写明原因。' },
  }, ['key', 'ticket', 'runId', 'status', 'detail']),
]

// A stdio server can serve more than one conversation. Do not use the
// server process's environment as the caller's thread ID.
export async function nativeCommand(api, action, input, threadId) {
  const { key, runId, status, detail, verification } = input
  if (action === 'list') {
    const { state } = await api('state?native=1')
    return { repo: state.repo, baseBranch: state.settings.baseBranch, parallel: state.settings.parallel,
      bugs: state.bugs.map(({ key, id, title, fix, native, desktopThreadId }) => ({
        key, id, title, status: fix.status, native, web: !!desktopThreadId, summary: fix.summary,
        error: fix.error, verification: fix.verification, files: fix.files,
      })) }
  }
  if (action === 'add') {
    const { bug } = await api('import-text', { content: input.content, mode: 'append' })
    return { key: bug.key, id: bug.id, title: bug.title }
  }
  if (!['begin', 'report'].includes(action)) throw Error('未知原生任务操作。')
  const ticket = input.ticket ?? (action === 'begin' && !threadId ? randomUUID() : undefined)
  if (ticket !== undefined && (typeof ticket !== 'string' || !/^[a-f0-9-]{36}$/.test(ticket))) throw Error('原生任务凭据无效。')
  const session = ticket ? 'ticket:' + ticket : threadId ? 'host:' + threadId : ''
  const result = await api('native', { action, session, key, runId, status, detail, verification })
  return ticket && action === 'begin' ? { ...result, ticket } : result
}

export async function serveNativeTools(connect) {
  // A long-lived stdio process must not lock its plugin cache directory on Windows.
  if (process.platform === 'win32') process.chdir(homedir())
  const send = value => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n')
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  for await (const line of lines) {
    let message
    try { message = JSON.parse(line) } catch { send({ id: null, error: { code: -32700, message: 'Invalid JSON' } }); continue }
    if (message?.id == null) continue
    const { id, method, params } = message
    if (method === 'initialize') {
      const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
      send({ id, result: { protocolVersion: versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0],
        capabilities: { tools: {} }, serverInfo: { name: 'git-bugfix', version: '0.5.2' } } })
    } else if (method === 'ping') send({ id, result: {} })
    else if (method === 'tools/list') send({ id, result: { tools } })
    else if (method === 'tools/call') {
      try {
        const definition = tools.find(item => item.name === params?.name)
        const args = params?.arguments
        if (!definition || !args || definition.inputSchema.required.some(field => typeof args[field] !== 'string') ||
            Object.keys(args).some(field => !Object.hasOwn(definition.inputSchema.properties, field))) throw Error('工具或参数无效。')
        const api = await connect(args.project)
        const result = await nativeCommand(api, definition.name.slice(7), args)
        send({ id, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } })
      } catch (error) {
        send({ id, result: { isError: true, content: [{ type: 'text', text: error.message }] } })
      }
    } else send({ id, error: { code: -32601, message: 'Unknown method' } })
  }
}
