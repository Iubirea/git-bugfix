import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import cp from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { makeTempRepo } from './helpers.mjs'
import { apiConfig } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/lib/openai.js'
import { startActivation } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/codex.js'
import { serve } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'
import { setTimeout as delay } from 'node:timers/promises'

async function fixture(t) {
  const repo = await makeTempRepo()
  const home = await makeTempRepo()
  const oldEnv = process.env
  const login = cp.execFileSync
  const savedFetch = globalThis.fetch
  process.env = { ...oldEnv, CODEX_HOME: home.root, OPENAI_API_KEY: '' }
  cp.execFileSync = () => { throw Error('no CLI') }
  syncBuiltinESMExports()
  t.after(async () => {
    process.env = oldEnv
    globalThis.fetch = savedFetch
    cp.execFileSync = login
    syncBuiltinESMExports()
    await home.dispose()
    await repo.dispose()
  })
  return { cwd: repo.root, home: home.root }
}

test('自动读取用户配置，不把 ChatGPT 登录令牌当 API Key，不读取仓库里的配置', async t => {
  const { home, cwd } = await fixture(t)
  await writeFile(path.join(home, 'auth.json'), JSON.stringify({ tokens: { access_token: 'private' } }))
  await writeFile(path.join(cwd, 'config.toml'), 'api_key="project"')
  await assert.rejects(apiConfig(), /未找到 API Key/)
  await writeFile(path.join(home, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'direct' }))
  assert.equal((await apiConfig()).key, 'direct')
  const config = path.join(home, 'config.toml')
  await writeFile(config, 'model_provider="demo"\n[model_providers.demo]\nbase_url="https://example.invalid/v1/"\nenv_key="DEMO_TOKEN"')
  process.env.DEMO_TOKEN = 'env'
  assert.equal((await apiConfig()).key, 'env')
  await writeFile(config, 'model_provider="demo"\n[model_providers.demo]\nbase_url="http://unsafe.example"')
  await assert.rejects(apiConfig(), /HTTPS/)
})

test('CLI 不可用后通过 Responses API 检索、只读问答和精确修改，密钥不写入消息', async t => {
  const { home, cwd } = await fixture(t)
  await writeFile(path.join(home, 'config.toml'), [
    'model_provider="demo"', 'model="fixture"', '[model_providers.demo]', 'wire_api="responses"',
    'base_url="https://example.invalid/v1"', 'experimental_bearer_token="secret-fixture"',
  ].join('\n'))
  const file = path.join(cwd, 'README.md')
  for (const chat of [true, false]) {
    const events = []
    let index = 0
    const call = (name, args) => ({ type: 'function_call', name, arguments: JSON.stringify(args), call_id: String(index) })
    globalThis.fetch = async (url, options) => {
      assert.equal(url.href, 'https://example.invalid/v1/responses')
      assert.equal(options.headers.Authorization, 'Bearer secret-fixture')
      const body = JSON.parse(options.body)
      assert.equal(body.store, false)
      assert.equal(body.model, 'fixture')
      assert.equal(body.tools.some(tool => tool.name === 'replace_text'), !chat)
      assert.ok(!options.body.includes('secret-fixture'))
      const previous = body.input.at(-1).output
      let output
      switch (++index) {
        case 1:
          output = [call('search_files', { keyword: 'fixture' })]
          break
        case 2:
          assert.match(previous, /README.md/)
          output = [call('read_file', { path: '../auth.json', offset: 0 })]
          break
        case 3:
          assert.match(previous, /清单/)
          output = [call('read_file', { path: 'README.md', offset: 0 })]
          break
        case 4:
          assert.match(previous, /# fixture/)
          output = [call('replace_text', { path: 'README.md', before: 'fixture', after: 'fixed' })]
          break
        default:
          assert.match(previous, chat ? /不允许/ : /已替换/)
          output = [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(chat ? { reply: '只读' } : { status: 'fixed' }) }] }]
      }
      const progress = { id: 'p' + index, type: 'message', phase: 'commentary',
        content: [{ type: 'output_text', text: '公开进度 ' + index }] }
      output.unshift(progress)
      if (index === 1) return Response.json({ output })
      const stream = index === 2 ? [{ type: 'response.output_item.done', item: progress }] : []
      stream.push({ type: 'response.completed', response: { output } })
      const data = stream.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('')
      // The provider can split an event across chunks and keep the socket open.
      return new Response(new ReadableStream({
        start(controller) {
          const bytes = new TextEncoder().encode(data)
          controller.enqueue(bytes.slice(0, 30))
          controller.enqueue(bytes.slice(30))
        },
      }))
    }
    const task = startActivation({ cwd, prompt: [{ text: 'hello' }], onMessage: (...row) => events.push(row),
      outputSchema: { properties: chat ? { reply: {} } : { status: {} } } })
    const result = await task.result
    assert.equal(result.stopReason, 'completed', result.diagnostic)
    assert.equal((await readFile(file, 'utf8')).trim(), chat ? '# fixture' : '# fixed')
    assert.match(events[0][1], /备用 API/)
    assert.deepEqual(events.filter(([role]) => role === 'assistant').map(([, text]) => text),
      [1, 2, 3, 4, 5].map(step => '公开进度 ' + step))
    assert.ok(!JSON.stringify(events).includes('secret-fixture'))
    await task.dispose()
  }
})

test('CLI 和 API 都失败时，弹窗接口只记录一次可操作的错误，不回传密钥或 HTTP 原文', async t => {
  const { home, cwd } = await fixture(t)
  const { url } = await serve(cwd, undefined, { globalConfigDir: path.join(cwd, '.git', 'api-settings') })
  const request = globalThis.fetch
  t.after(async () => { await request(url + 'shutdown', { method: 'POST' }); await delay(100) })
  const api = async (route, payload) => (await request(url + 'api/git-bugfix/' + route,
    payload ? { method: 'POST', body: JSON.stringify(payload) } : {})).json()
  const { bug: { key, conversationId } } = await api('import-text', { content: '示例' })
  await api('settings', { baseBranch: 'main' })
  globalThis.fetch = async () => new Response('secret-key', { status: 401 })
  for (const n of [1, 2]) {
    if (n === 2) await writeFile(path.join(home, 'auth.json'), '{"OPENAI_API_KEY":"secret-key"}')
    assert.ok((await api('message', { key, conversationId, text: '问题', mode: n === 1 ? 'start' : 'continue' })).ok)
    let data
    for (let i = 0; i < 100; i++) {
      data = await api('conversation?' + new URLSearchParams({ key, conversationId }))
      if (data.mode === 'continue' && data.status === 'failed') break
      await delay(30)
    }
    const errors = data.messages.filter(m => m.role === 'error')
    assert.equal(errors.length, n)
    assert.match(errors.at(-1).text, /Codex CLI.*备用 API 不可用/)
    assert.match(errors.at(-1).text, n === 1 ? /未找到 API Key/ : /401/)
    assert.ok(!JSON.stringify(data).includes('secret-key'))
  }
})
