import { appendFileSync, closeSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

let file
let initialized = false

export function timestamp(date = new Date()) {
  return [date.getFullYear(), date.getMonth()+1, date.getDate(), date.getHours(),
    date.getMinutes(), date.getSeconds()].map(v => String(v).padStart(2, '0')).join('')
}

export function createLog(directory, date = new Date()) {
  const folder = join(directory, 'log')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  if (!lstatSync(folder).isDirectory()) throw Error('日志目录无效')
  const stamp = timestamp(date)
  for (let i = 0; ; i++) {
    const name = join(folder, stamp + (i ? '-' + i : '') + '.log')
    try {
      closeSync(openSync(name, 'wx', 0o600))
      return name
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
}

export function logName() { return file ? basename(file) : '' }

// A second launcher can reuse an existing gateway. Only accept a newly
// allocated log in this very same directory, never a caller-supplied path.
export function resumeLog(name) {
  if (!file || !/^\d{14}(-\d+)?\.log$/.test(name)) return false
  const target = join(dirname(file), name)
  try {
    const stat = lstatSync(target)
    if (!stat.isFile() || stat.size || stat.nlink !== 1) return false
    file = target
    return true
  } catch { return false }
}

// Only pass the current file to our own workers, never to Git or Codex.
export function workerEnv() {
  return file ? { ...process.env, GIT_BUGFIX_PARENT_LOG: file } : { ...process.env }
}

export function startLog(entry) {
  if (initialized) return
  initialized = true
  const parent = process.env.GIT_BUGFIX_PARENT_LOG
  delete process.env.GIT_BUGFIX_PARENT_LOG
  try {
    if (parent && isAbsolute(parent) && basename(dirname(parent)) === 'log' &&
        /^\d{14}(-\d+)?\.log$/.test(basename(parent)) && lstatSync(parent).isFile()) {
      file = parent
    } else {
      file = createLog(dirname(entry.startsWith('file:') ? fileURLToPath(entry) : entry))
    }
    process.on('uncaughtExceptionMonitor', (error, origin) => report(origin, error))
  } catch (error) {
    console.warn('无法创建错误日志，请检查启动目录权限。', error.code)
  }
}

function clean(value) {
  return String(value).slice(0, 16384)
    .replace(/(?:https?:\/\/)[^\s)]+?\/(?=\S)/gi, '')
    .replace(/\b[a-f0-9]{64}\b|\bsk-[\w-]+|\bgithub_pat_[\w-]+|\bgh[pousr]_[\w-]+/gi, '[redacted]')
    .replace(/(bearer\s+|(?:authorization|cookie|password|secret|token|api[_-]?key)["']?\s*[:=]\s*)[^\r\n]*/gi, '$1[redacted]')
    .replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ')
}

export function report(source, error) {
  if (!file) return
  try {
    const err = error instanceof Error ? error : new Error(String(error))
    const message = String(err.message).split(/[\r\n]/)[0].slice(0, 1024)
    const frames = String(err.stack || '').split('\n')
      .filter(s => /^\s+at |^[^\s]*@(?:https?|file):/.test(s)).slice(0, 24)
    const detail = clean([err.name + ': ' + message, ...frames].join('\n'))
    appendFileSync(file, '[' + new Date().toISOString() + '] [' + source + '] ' + detail + '\n\n')
  } catch (failure) {
    console.warn('无法写入错误日志。', failure.code)
  }
}

export function browserError(body) {
  const {message, stack} = JSON.parse(body)
  if (typeof message !== 'string' || typeof stack !== 'string') throw Error('invalid report')
  const err = new Error(message)
  if (stack) err.stack = stack
  report('browser', err)
}
