import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const exec = promisify(execFile)
const here = new URL('./', import.meta.url)
const core = existsSync(new URL('runtime/', here)) ? new URL('runtime/', here)
  : new URL('../desktop/plugins/git-bugfix/', here)
const scripts = new URL('skills/bugfix/scripts/', core)
const cli = fileURLToPath(new URL('bugfix.mjs', scripts))
const { resolveRepo } = await import(new URL('lib/git.js', scripts))
const { sessionFile } = await import(new URL('server.js', scripts))
const { readProjectsRegistry, writeProjectsRegistry } = await import(new URL('lib/concurrency.js', scripts))
const { startLog, workerEnv, report, browserError,logName,resumeLog } = await import(new URL('lib/errors.js', scripts))
const files = new Map([
  ['index.html', [here, 'text/html']],
  ['picker.js', [here, 'text/javascript']],
  ['web.css', [here, 'text/css']],
  ['theme.css', [scripts, 'text/css']],
  ['icon.svg', [new URL('assets/', core), 'image/svg+xml']],
  ...['errors-client.js', 'react.js', 'react-dom.js', 'client.js'].map(name => [name, [scripts, 'text/javascript']]),
])

export async function chooseFolder() {
  if (process.platform !== 'win32') throw Error('请在输入框中粘贴项目的绝对路径。')
  // The command is constant. User-supplied paths never pass through PowerShell.
  const script = [
    "$ErrorActionPreference='Stop'",
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
    'Add-Type -AssemblyName System.Windows.Forms',
    '[System.Windows.Forms.Application]::EnableVisualStyles()',
    '$dialog=New-Object System.Windows.Forms.FolderBrowserDialog',
    '$dialog.Description="选择本地 Git 项目或其中的文件夹"',
    '$dialog.ShowNewFolderButton=$false',
    'if($dialog.ShowDialog() -eq "OK"){[Console]::Write($dialog.SelectedPath)}',
    '$dialog.Dispose()',
  ].join('\n')
  const result = await exec('powershell.exe', ['-NoProfile', '-STA', '-Command', script],
    { windowsHide: true, encoding: 'utf8', timeout: 300000 })
  return result.stdout.trim()
}

export async function projectRoot(value) {
  const folder = String(value ?? '').trim().replace(/^"(.*)"$/, '$1')
  const local = name => process.platform === 'win32' ? /^[a-z]:[\\/]/i.test(name) : path.isAbsolute(name)
  if (!local(folder) || /[\0\r\n]/.test(folder)) throw Error('请填写本机文件夹的完整路径。')
  const dir = await realpath(folder).catch(() => null)
  if (!dir || !local(dir) || !(await stat(dir)).isDirectory()) throw Error('文件夹不存在或无法访问，请检查路径。')
  const repo = await resolveRepo(dir)
  if (!repo) throw Error('所选文件夹不在 Git 仓库中，请选择项目目录或其子文件夹。')
  if (!repo.head) throw Error('这个 Git 仓库尚无提交，请先完成首次提交。')
  return realpath(repo.root)
}

// The local runner already locks one worker per repository. Reuse it even
// when the same project was opened by an earlier version of the workbench.
async function connect(root, globalConfigDir) {
  const { stdout } = await exec(process.execPath, [cli, 'url', root],
    { windowsHide: true, encoding: 'utf8', timeout: 60000, env: { ...workerEnv(), GIT_BUGFIX_GLOBAL_DIR: globalConfigDir } })
  const url = stdout.trim()
  if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{64}\/$/.test(url)) throw Error('项目服务地址无效。')
  const response = await fetch(url + 'project', { redirect: 'error', signal: AbortSignal.timeout(5000) })
  if (!response.ok || path.relative(root, (await response.json()).cwd)) throw Error('无法确认项目目录。')
  return url
}

// Only disclose roots from live local workbench sessions. Never expose
// worker URLs, process IDs or unrelated CLI history to the browser.
function projectId(worker) {
  // Stable only while the same authenticated worker is alive. No path in the URL.
  return createHash('sha256').update(worker).digest('hex').slice(0, 36)
}

async function runningProjects() {
  const directory = path.dirname(sessionFile(''))
  const entries = await readdir(directory).catch(() => [])
  const files = entries.filter(name => /^[a-f0-9]{64}\.json$/.test(name))
  const roots = await Promise.all(files.map(async name => {
    try {
      const file = path.join(directory, name)
      const { url } = JSON.parse(await readFile(file, 'utf8'))
      if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{64}\/$/.test(url)) return
      const res = await fetch(url + 'project', { redirect: 'error', signal: AbortSignal.timeout(1000) })
      if (!res.ok) return
      const { cwd } = await res.json()
      if (typeof cwd === 'string' && path.isAbsolute(cwd) && sessionFile(cwd) === file) return { root: cwd, worker: url }
    } catch { /* A worker may have exited since the listing. */ }
  }))
  return roots.filter(Boolean)
}

async function readBody(req, limit) {
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > limit) throw Error('请求内容过大，单次导入请勿超过 32 MiB。')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export async function startWeb({ port = 17861, pick = chooseFolder, open = connect, globalConfigDir = process.env.GIT_BUGFIX_GLOBAL_DIR || path.join(homedir(), '.git-bugfix-desktop') } = {}) {
  const projects = new Map()
  let picking = false
  let origin
  const norm = root => (process.platform === 'win32' ? path.resolve(root).toLowerCase() : path.resolve(root))
  async function allProjectEntries() {
    const running = (await runningProjects()).map(item => item.root)
    const saved = await readProjectsRegistry(globalConfigDir)
    const seen = new Set()
    const merged = []
    for (const item of [...saved, ...running]) {
      const key = norm(item)
      if (seen.has(key)) continue
      seen.add(key)
      const exists = Boolean((await stat(item).catch(() => null))?.isDirectory())
      merged.push({ id: item, cwd: item, name: path.basename(item) || item, exists })
    }
    return merged
  }
  async function rememberProject(root) {
    const saved = await readProjectsRegistry(globalConfigDir)
    const key = norm(root)
    if (!saved.some(item => norm(item) === key)) {
      await writeProjectsRegistry(globalConfigDir, [...saved, root])
    }
  }
  async function handle(req, res) {
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(data))
    }
    const fail = (status, error) => send(status, { ok: false, error })
    const post = req.method === 'POST'
    if (req.headers.host !== origin.slice(7) || (req.headers.origin && req.headers.origin !== origin) ||
        (post && req.headers.origin !== origin) || !/^\/(?!\/)/.test(req.url)) return fail(403, '仅允许本机网页访问。')
    if (!post && req.method !== 'GET') return fail(405, '请求方式无效。')
    const url = new URL(req.url, origin)
    if (url.origin !== origin) return fail(403, '请求地址无效。')
    if (post && url.pathname === '/resume-log') {
      const name = (await readBody(req, 64)).toString('utf8')
      return send(200, {ok:resumeLog(name)})
    }
    if (url.pathname === '/health' && !post) return send(200, { app: 'git-bugfix-web' })
    if (url.pathname === '/projects' && !post) {
      const entries = await allProjectEntries()
      return send(200, { roots: entries.filter(item => item.exists).map(item => item.cwd), projects: entries })
    }
    if (url.pathname === '/projects/remove' && post) {
      try {
        const body = JSON.parse((await readBody(req, 32768)).toString('utf8') || '{}')
        const target = typeof body?.cwd === 'string' ? body.cwd : (typeof body?.id === 'string' ? body.id : '')
        const key = norm(target)
        const saved = await readProjectsRegistry(globalConfigDir)
        await writeProjectsRegistry(globalConfigDir, saved.filter(item => norm(item) !== key))
        const entries = await allProjectEntries()
        return send(200, { ok: true, roots: entries.filter(item => item.exists).map(item => item.cwd), projects: entries })
      } catch (err) {
        report('web', err)
        return fail(400, err?.message || '无法移除项目。')
      }
    }
    if (url.pathname === '/stop-web' && post) {
      res.setHeader('Connection', 'close')
      send(200, { ok: true })
      server.close()
      return
    }
    if (url.pathname === '/browse' && post) {
      if (picking) return fail(409, '请先完成已打开的文件夹选择。')
      picking = true
      try { return send(200, { folder: await pick() }) }
      catch (err) { report('picker', err); return fail(400, '无法打开系统选择框，请粘贴文件夹路径。') }
      finally { picking = false }
    }
    if (url.pathname === '/open' && post) {
      try {
        const root = await projectRoot((await readBody(req, 32768)).toString('utf8'))
        const worker = await open(root, globalConfigDir)
        const id = projectId(worker)
        projects.set(id, { root, worker })
        await rememberProject(root)
        return send(200, { cwd: root, href: '/p/' + id + '/' })
      } catch (err) {
        report('web', err)
        return fail(400, err.stderr?.trim() || (err.code === 'ENOENT' ? '未找到 Git，请先安装 Git。' : err.message))
      }
    }
    // Every tab has a dedicated project URL. Never route a request using a
    // client-provided cwd or the most recently selected project in another tab.
    const match = /^\/p\/([a-f0-9-]{36})\/(.*)$/.exec(url.pathname)
    if (match && !projects.has(match[1]) && !post) {
      const live = (await runningProjects()).find(item => projectId(item.worker) === match[1])
      if (live) projects.set(match[1], live)
    }
    const project = match && projects.get(match[1])
    if (match && !project) {
      if (!post && !match[2]) { res.writeHead(302, { Location: '/' }); return res.end() }
      return fail(404, '项目会话已过期，请重新选择项目。')
    }
    const file = (match ? match[2] : url.pathname.slice(1)) || 'index.html'
    if (post && file === 'client-error') {
      try { browserError((await readBody(req, 32768)).toString('utf8')); return send(200, {ok:true}) }
      catch { return fail(400, '日志格式无效。') }
    }
    if (!post && files.has(file)) {
      const [base, type] = files.get(file)
      const content = await readFile(new URL(file, base))
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' })
      return res.end(content)
    }
    if (!project && file === 'project' && !post) return send(200, { cwd: '' })
    if (!project || !(file === 'project' && !post || file === 'layout' && post ||
      /^api\/git-bugfix\/[a-z-]+(?:\/[a-z-]+)*$/.test(file))) return fail(404, '接口不存在。')
    let body
    try { if (post) body = await readBody(req, 32 * 1024 * 1024) }
    catch (err) { return fail(413, err.message) }
    try {
      const response = await fetch(project.worker + file + url.search, { method: req.method, body, redirect: 'error' })
      const content = Buffer.from(await response.arrayBuffer())
      for (const key of ['content-type', 'content-disposition']) {
        if (response.headers.has(key)) res.setHeader(key, response.headers.get(key))
      }
      res.writeHead(response.status)
      res.end(content)
    } catch (err) {
      report('proxy', err)
      if (file === 'project') return send(200, { cwd: '' })
      return fail(503, '项目服务已停止，请在左上角重新选择项目。')
    }
  }
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'")
    handle(req, res).catch(err => {
      report('gateway', err)
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve))
  origin = 'http://127.0.0.1:' + server.address().port
  return { server, origin }
}

export { startLog, workerEnv, report, logName }
