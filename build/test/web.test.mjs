import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { makeTempRepo } from './helpers.mjs'
import { startWeb, projectRoot } from '../../web/server.mjs'
import { sessionFile } from '../../desktop/plugins/git-bugfix/skills/bugfix/scripts/server.js'

test('网页版只接受本机同源操作，取消选择不创建仓库，拒绝无提交目录', async t => {
  const globalDir = await mkdtemp(path.join(os.tmpdir(), 'git-bugfix-web-global-'))
  const { server, origin } = await startWeb({ port: 0, pick: async () => '', globalConfigDir: globalDir })
  t.after(async () => {
    server.close()
    await rm(globalDir, { recursive: true, force: true })
  })
  const post = (endpoint, from) => fetch(origin + endpoint, { method: 'POST', headers: { origin: from } })
  assert.equal((await post('/browse', 'https://other.test')).status, 403)
  assert.equal((await fetch(origin + '/open', { method: 'POST' })).status, 403)
  assert.deepEqual(await (await post('/browse', origin)).json(), { folder: '' })
  assert.deepEqual(await (await fetch(origin + '/project')).json(), { cwd: '' })
  assert.match(await (await fetch(origin + '/picker.js')).text(), /Git版本需不低于2\.31\.0/)
  assert.equal((await fetch(origin + '/api/git-bugfix/state')).status, 404)
  assert.equal((await fetch(origin + '/server.mjs')).status, 404)
  await assert.rejects(projectRoot('relative'), /完整路径/)
  const repo = await makeTempRepo()
  t.after(repo.dispose)
  const empty = path.join(repo.root, '未提交')
  await mkdir(empty)
  execFileSync('git', ['init', '-q'], { cwd: empty })
  await assert.rejects(projectRoot(empty), /尚无提交/)
  await assert.rejects(projectRoot(path.join(empty, '不存在')), /不存在/)
})

test('从子文件夹启动独立网页，切换与重新选择项目，两个标签页读写隔离', async t => {
  const first = await makeTempRepo()
  const second = await makeTempRepo()
  const child = path.join(first.root, '项目 目录（测试）')
  await mkdir(child)
  const globalDir = await mkdtemp(path.join(os.tmpdir(), 'git-bugfix-web-global-'))
  const { server, origin } = await startWeb({ port: 0, pick: async () => child, globalConfigDir: globalDir })
  t.after(async () => {
    server.close()
    await Promise.all([first, second].map(async repo => {
      const file = sessionFile(await realpath(repo.root))
      const s = await readFile(file, 'utf8').catch(() => '')
      if (s) await fetch(JSON.parse(s).url + 'shutdown', { method: 'POST' })
      // Windows keeps the worker's current directory locked until process exit.
      await delay(500)
      await repo.dispose()
    }))
    await rm(globalDir, { recursive: true, force: true })
  })
  const post = async (endpoint, body) => {
    const response = await fetch(origin + endpoint, { method: 'POST', headers: { origin }, body })
    const data = await response.json()
    assert.equal(response.status, 200, data.error)
    return data
  }
  const a = await post('/open', (await post('/browse')).folder)
  assert.equal(a.cwd, await realpath(first.root))
  const b = await post('/open', '"' + second.root + '"')
  assert.notEqual(a.href, b.href)
  assert.equal((await fetch(origin + a.href + 'errors-client.js')).status, 200)
  assert.equal((await post(a.href + 'client-error', JSON.stringify({message:'probe',stack:'    at probe'}))).ok, true)
  const { roots } = await (await fetch(origin + '/projects')).json()
  assert.ok(roots.includes(a.cwd) && roots.includes(b.cwd))
  assert.ok(roots.every(root => path.isAbsolute(root)))
  assert.equal((await post('/open', first.root)).href, a.href)
  await post(a.href + 'api/git-bugfix/import-text', JSON.stringify({ content: '仅在项目一', cwd: b.cwd }))
  const state = async href => (await (await fetch(origin + href + 'api/git-bugfix/state')).json()).state
  const project = await (await fetch(origin + a.href + 'project')).json()
  assert.ok(project.apiVersion >= 5, '会话权限需要升级旧版项目服务')
  const settings = a.href + 'api/git-bugfix/settings'
  assert.equal((await state(a.href)).settings.chatAccess, 'request')
  await post(settings, JSON.stringify({ chatAccess: 'full' }))
  assert.equal((await state(a.href)).settings.chatAccess, 'full')
  assert.equal((await state(b.href)).settings.chatAccess, 'full')
  const { key, conversationId, conversationAccess } = (await state(a.href)).bugs[0]
  assert.equal(conversationAccess, null)
  const openDetails = () => post(a.href + 'api/git-bugfix/conversation-access', JSON.stringify({ key, conversationId }))
  assert.equal((await openDetails()).state.bugs[0].conversationAccess, 'full')
  await post(b.href + 'api/git-bugfix/settings', JSON.stringify({ chatAccess: 'request' }))
  assert.equal((await openDetails()).state.bugs[0].conversationAccess, 'full')
  assert.equal((await state(a.href)).settings.chatAccess, 'request')
  assert.equal((await state(a.href)).bugs.length, 1)
  assert.equal((await state(b.href)).bugs.length, 0)
  const restarted = await startWeb({ port: 0, globalConfigDir: globalDir })
  t.after(() => restarted.server.close())
  const recovered = await fetch(restarted.origin + a.href + 'api/git-bugfix/state')
  assert.equal((await recovered.json()).state.bugs[0].title, '仅在项目一')
  assert.equal((await fetch(origin + a.href + 'shutdown', { method: 'POST', headers: { origin } })).status, 404)
})
