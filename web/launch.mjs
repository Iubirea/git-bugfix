import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startWeb, startLog, workerEnv, report, logName } from './server.mjs'

if (!process.argv.includes('--stop')) startLog(import.meta.url)
const port = Number(process.env.BUGFIX_WEB_PORT || 17861)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('端口号无效')
const origin = 'http://127.0.0.1:' + port
if (process.argv.includes('--stop')) {
  const health = await fetch(origin + '/health', { redirect: 'error', signal: AbortSignal.timeout(2000) })
    .then(res => res.json()).catch(() => null)
  if (health?.app === 'git-bugfix-web') {
    const res = await fetch(origin + '/stop-web', { method: 'POST', headers: { origin }, redirect: 'error' })
    if (!res.ok) throw Error('无法停止网页服务。')
    console.log('已停止网页服务。')
  } else console.log('网页服务未运行。')
  process.exit(0)
}
// Keep the gateway alive when the .cmd launcher exits, just like the project worker.
if (process.argv.includes('--open') || process.argv.includes('--background')) {
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--serve'], {
      env: workerEnv(), detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    child.once('error', reject)
    child.once('exit', () => reject(Error('无法启动网页版，请检查端口 ' + port + ' 是否被占用。')))
    child.once('message', () => {
      child.disconnect()
      child.unref()
      resolve()
    })
  })
  console.log('网页版已在后台运行  ' + origin + '/')
} else try {
  await startWeb({ port })
  console.log('Git 缺陷修复台  ' + origin + '/')
  console.log('关闭此窗口或按 Ctrl+C 可停止网页服务。正在执行的修复会在后台继续。')
} catch (error) {
  if (error.code !== 'EADDRINUSE') throw error
  const running = await fetch(origin + '/health', { redirect: 'error', signal: AbortSignal.timeout(1500) })
    .then(res => res.json()).catch(() => null)
  if (running?.app !== 'git-bugfix-web') throw Error('端口已占用，请设置 BUGFIX_WEB_PORT 后重试。')
  if (logName()) await fetch(origin + '/resume-log', {
    method: 'POST', headers: { origin }, body: logName(), redirect: 'error', signal: AbortSignal.timeout(1500),
  }).catch(err => report('resume-log', err))
  console.log('工作台已启动  ' + origin + '/')
}
if (process.send) process.send('ready')
if (process.argv.includes('--open')) {
  const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', origin + '/'],
    { windowsHide: true, detached: true, stdio: 'ignore' })
  child.on('error', err => { report('browser-launch', err); console.log('请使用浏览器打开上方网址。') })
  child.unref()
}
