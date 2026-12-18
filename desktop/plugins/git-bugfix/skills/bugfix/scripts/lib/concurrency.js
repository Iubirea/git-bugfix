/**
 * Cross-project global settings, project registry, and concurrency slot limiter.
 *
 * Keeps the user's project list and global "并行数" (parallel limit) consistent
 * across all projects—both inside one server process and across separate worker
 * processes (such as the standalone web server).
 */

import { randomUUID } from 'node:crypto'
import { unlinkSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { normalizeEffort } from './reasoning.js'
import { clampParallel, normalizeDiagnoseMode, normalizeSubagentProvider } from './state.js'

const MUTEX_STALE_MS = 5000
const SLOT_POLL_MS = 150
const heldSlots = new Set()

process.on('exit', () => {
  for (const file of heldSlots) {
    try { unlinkSync(file) } catch { /* ignore */ }
  }
  heldSlots.clear()
})

function normalizeKey(root) {
  const resolved = path.resolve(root)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  if (pid === process.pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function delay(ms, signal) {
  if (signal?.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

// Only these fields may cross repository boundaries.
export function repairSettings(source) {
  return {
    autoApply: source.autoApply !== false,
    verify: source.verify === true,
    codexReasoningEffort: normalizeEffort(source.codexReasoningEffort),
    codexModel: typeof source.codexModel === 'string' ? source.codexModel : '',
    diagnoseMode: normalizeDiagnoseMode(source.diagnoseMode),
    commitTemplate: typeof source.commitTemplate === 'string' ? source.commitTemplate : '',
    subagentProvider: normalizeSubagentProvider(source.subagentProvider ?? 'codex'),
  }
}

export async function syncRepairSettings(limiter, seed, patch = {}) {
  const file = path.join(limiter.configDir, 'repair-settings.json')
  async function read() {
    try {
      const data = JSON.parse(await readFile(file, 'utf8'))
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('全局修复设置格式错误')
      return repairSettings(data)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return null
    }
  }
  const editing = Object.keys(patch).length > 0
  if (!editing) {
    const current = await read()
    if (current) return current
  }
  // Re-read under the shared lock so concurrent workers cannot lose edits.
  return limiter.withMutex(async () => {
    const current = await read()
    if (current && !editing) return current
    const next = repairSettings({ ...(current ?? seed), ...patch })
    await atomicWriteJson(file, next)
    return next
  })
}

export async function readGlobalChatAccess(configDir) {
  try {
    const data = JSON.parse(await readFile(path.join(configDir, 'chat-access.json'), 'utf8'))
    return data?.access === 'full' ? 'full' : 'request'
  } catch {
    return 'request'
  }
}

export async function writeGlobalChatAccess(configDir, access) {
  await atomicWriteJson(path.join(configDir, 'chat-access.json'), { access })
}

async function atomicWriteJson(file, data) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const payload = JSON.stringify(data, null, 2) + '\n'
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, payload, { mode: 0o600 })
    await rename(tmp, file)
  } catch {
    await unlink(tmp).catch(() => {})
    await writeFile(file, payload, { mode: 0o600 })
  }
}

/**
 * Read the globally persisted parallel limit, or null when not yet set.
 * @param {string | null | undefined} configDir - global config directory.
 * @returns {Promise<number | null>} clamped limit (1-8) or null.
 */
export async function readGlobalParallel(configDir) {
  if (!configDir) return null
  try {
    const raw = JSON.parse(await readFile(path.join(configDir, 'global-settings.json'), 'utf8'))
    if (raw && raw.parallel !== undefined && Number.isFinite(Number(raw.parallel))) {
      return clampParallel(raw.parallel)
    }
  } catch {
    // Missing or unreadable global settings file.
  }
  return null
}

/**
 * Persist the global parallel limit shared across all projects.
 * @param {string | null | undefined} configDir - global config directory.
 * @param {unknown} value - requested parallel count.
 * @returns {Promise<number>} clamped limit.
 */
export async function writeGlobalParallel(configDir, value) {
  const parallel = clampParallel(value)
  if (!configDir) return parallel
  await atomicWriteJson(path.join(configDir, 'global-settings.json'), { parallel, updatedAt: Date.now() })
  return parallel
}

/**
 * Read the persisted list of project root directories.
 * @param {string | null | undefined} configDir - global config directory.
 * @returns {Promise<string[]>} deduplicated absolute paths.
 */
export async function readProjectsRegistry(configDir) {
  if (!configDir) return []
  try {
    const raw = JSON.parse(await readFile(path.join(configDir, 'projects.json'), 'utf8'))
    const list = Array.isArray(raw?.projects) ? raw.projects : []
    const seen = new Set()
    const result = []
    for (const item of list) {
      if (typeof item !== 'string' || !path.isAbsolute(item)) continue
      const key = normalizeKey(item)
      if (seen.has(key)) continue
      seen.add(key)
      result.push(item)
    }
    return result
  } catch {
    return []
  }
}

/**
 * Persist the list of project root directories.
 * @param {string | null | undefined} configDir - global config directory.
 * @param {string[]} projects - absolute project root paths.
 * @returns {Promise<string[]>} deduplicated paths written.
 */
export async function writeProjectsRegistry(configDir, projects) {
  const seen = new Set()
  const clean = []
  for (const item of projects) {
    if (typeof item !== 'string' || !path.isAbsolute(item)) continue
    const key = normalizeKey(item)
    if (seen.has(key)) continue
    seen.add(key)
    clean.push(item)
  }
  if (!configDir) return clean
  await atomicWriteJson(path.join(configDir, 'projects.json'), { projects: clean, updatedAt: Date.now() })
  return clean
}

/**
 * Cross-process concurrency slot limiter backed by lockfiles in `<configDir>/slots/`.
 */
export class GlobalSlotLimiter {

  /**
   * @param {{ configDir?: string | null, getLimit: () => Promise<number> | number }} options
   */
  constructor({ configDir = null, getLimit }) {
    this.configDir = configDir || null
    this.slotsDir = this.configDir ? path.join(this.configDir, 'slots') : null
    this.getLimit = getLimit
  }

  async withMutex(fn, signal) {
    await mkdir(this.slotsDir, { recursive: true, mode: 0o700 })
    const mutexFile = path.join(this.slotsDir, '.acquire.lock')
    const deadline = Date.now() + 10000
    while (true) {
      if (signal?.aborted) return null
      try {
        await writeFile(mutexFile, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx', mode: 0o600 })
        break
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
        const info = await stat(mutexFile).catch(() => null)
        if (info && Date.now() - info.mtimeMs > MUTEX_STALE_MS) {
          await unlink(mutexFile).catch(() => {})
          continue
        }
        if (Date.now() > deadline) {
          await unlink(mutexFile).catch(() => {})
          continue
        }
        await delay(30, signal)
      }
    }
    try {
      return await fn()
    } finally {
      await unlink(mutexFile).catch(() => {})
    }
  }

  async countLiveSlots() {
    if (!this.slotsDir) return 0
    const entries = await readdir(this.slotsDir).catch(() => [])
    let live = 0
    for (const name of entries) {
      if (!/^slot-\d+-[a-f0-9-]+\.lock$/i.test(name)) continue
      const file = path.join(this.slotsDir, name)
      try {
        const raw = JSON.parse(await readFile(file, 'utf8'))
        if (isPidAlive(Number(raw?.pid))) {
          live += 1
        } else {
          await unlink(file).catch(() => {})
        }
      } catch {
        const info = await stat(file).catch(() => null)
        if (info && Date.now() - info.mtimeMs > 2000) {
          await unlink(file).catch(() => {})
        }
      }
    }
    return live
  }

  async tryAcquire(meta, signal) {
    if (!this.slotsDir) {
      return { file: '', release: async () => {} }
    }
    return this.withMutex(async () => {
      const limit = clampParallel(await this.getLimit())
      const live = await this.countLiveSlots()
      if (live >= limit) return null
      const file = path.join(this.slotsDir, `slot-${process.pid}-${randomUUID()}.lock`)
      await writeFile(file, JSON.stringify({ pid: process.pid, ...meta, at: Date.now() }), { flag: 'wx', mode: 0o600 })
      heldSlots.add(file)
      let released = false
      const release = async () => {
        if (released) return
        released = true
        heldSlots.delete(file)
        await unlink(file).catch(() => {})
      }
      return { file, release }
    }, signal)
  }

  /**
   * Wait until both `canStart()` (in-process) and a cross-process slot are available.
   * @param {object} meta - diagnostic metadata stored in the slot file.
   * @param {AbortSignal} signal - cancellation signal.
   * @param {() => boolean} [canStart] - optional in-process readiness predicate.
   * @returns {Promise<{ file: string, release: () => Promise<void> } | null>} slot or null if aborted.
   */
  async waitAndAcquire(meta, signal, canStart) {
    while (!signal?.aborted) {
      if (!canStart || canStart()) {
        const slot = await this.tryAcquire(meta, signal)
        if (slot !== null) return slot
      }
      await delay(SLOT_POLL_MS, signal)
    }
    return null
  }
}
