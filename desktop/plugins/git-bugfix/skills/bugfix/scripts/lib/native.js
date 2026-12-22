import { createHash, randomUUID } from 'node:crypto'
import { checkTaskWorktree, FixerError, isDefectActive, verificationVerdict } from './fixer.js'
import { checkoutBaseline, isExcludedBuildFile, repairFiles } from './git.js'
import { resolvePluginPath } from './paths.js'
import { appendMessage } from './conversation.js'

// Only the host edits files and runs tests. The project worker owns the Git
// checkout, the parallel slot and the public report, never the model turn.
function reject(message) {
  throw new FixerError('native-task', message)
}

function ownerOf(session) {
  if (typeof session !== 'string' || !/^(host|ticket):[a-zA-Z0-9_-]{16,128}$/.test(session)) reject('缺少原生会话凭据。')
  return createHash('sha256').update(session).digest('hex')
}

async function taskInfo(record, bug, entry) {
  const { key, id, title, analysis, note, url, fix } = bug
  const attachments = await Promise.all(fix.attachments.map(async item => ({
    name: item.name, mime: item.mime, path: await resolvePluginPath(record.root, item.path, 'attachments'),
  })))
  const { manageSkills, skillPaths, useAllSkills, verify } = record.settings
  const skills = manageSkills ? record.skills.filter(item => useAllSkills || skillPaths.includes(item.path)).map(item => item.path) : []
  return { ok: true, key, runId: entry.runId, project: record.root, worktree: fix.worktree,
    branch: fix.branch, baseBranch: fix.baseBranch, baseSha: fix.baseSha, verify, skills,
    defect: { id, title, analysis, note, url, attachments }, previous: fix.detail }
}

async function begin(fixer, record, bug, owner) {
  const { key, fix } = bug
  const active = record.runtime.active.get(key)
  if (active?.native && bug.nativeOwner === owner) {
    await checkTaskWorktree(record, bug)
    return taskInfo(record, bug, active)
  }
  if (isDefectActive(record, key) || record.merge || !['idle', 'question', 'done', 'failed', 'stopped', 'merged', 'pending'].includes(fix.status)) {
    reject('缺陷正在处理或当前状态不支持接手，请先核对工作台。')
  }
  if (bug.desktopThreadId || (!bug.nativeOwner && (fix.worktree || fix.status !== 'idle'))) reject('已有网页端任务，请在网页端继续。')
  if (record.bugs.some(other => other !== bug && other.nativeOwner === owner)) reject('此会话已绑定另一个缺陷，请为每个缺陷使用独立会话。')
  const target = await fixer.requireReady(record, record.settings.baseBranch || record.branch)
  if (fix.worktree) await checkTaskWorktree(record, bug, undefined, target.branch)
  if (fix.worktree && fix.checkoutBaseline == null && !fix.files.length) fix.checkoutBaseline = await checkoutBaseline(fix.worktree)
  if (fixer.totalActiveCount() >= await fixer.resolveGlobalParallel(record)) reject('已达并行上限，请等待其他任务完成。')
  const slot = await fixer.slotLimiter.tryAcquire({ root: record.root, key })
  if (!slot) reject('已达并行上限，请等待其他任务完成。')
  const entry = { native: true, runId: randomUUID(), slot, key, startedAt: Date.now() }
  record.runtime.active.set(key, entry)
  try {
    if (!fix.worktree) {
      await fixer.createTaskWorktree(record, bug, target)
      fix.checkoutBaseline = await checkoutBaseline(fix.worktree)
    }
    const info = await taskInfo(record, bug, entry)
    if (!record.settings.baseBranch) record.settings.baseBranch = target.branch
    bug.nativeOwner = owner
    Object.assign(fix, { status: 'running', attempt: fix.attempt + 1, startedAt: entry.startedAt,
      endedAt: 0, error: '', childName: 'ChatGPT', summary: '', verification: '', verificationVerdict: 'none' })
    await fixer.store.save(record)
    return info
  } catch (error) {
    record.runtime.active.delete(key)
    await slot.release()
    if (fix.worktree) {
      bug.nativeOwner = owner
      Object.assign(fix, { status: 'failed', endedAt: Date.now(), error: '准备原生任务失败，已保留工作区。' })
      await fixer.store.save(record)
    }
    throw error
  }
}

async function finish(fixer, record, bug, entry, body) {
  const { status, detail, verification = '' } = body
  const { fix } = bug
  if (!['progress', 'done', 'question', 'failed', 'stopped'].includes(status) ||
      typeof detail !== 'string' || !detail.trim() || detail.length > 16000 ||
      typeof verification !== 'string' || verification.length > 4000) reject('请提供有效的任务状态、进度说明和测试记录。')
  await checkTaskWorktree(record, bug)
  const baseSha = fix.mergedAt ? fix.commitSha : fix.baseSha
  const files = await repairFiles({ ...fix, baseSha })
  const changed = files.some(file => !file.preExisting && !isExcludedBuildFile(file.path, { untracked: file.untracked }))
  const verdict = verificationVerdict(verification)
  if (status === 'done' && !changed) reject('没有检测到有效代码差异，请检查工作区或回报待补充。')
  if (status === 'done' && record.settings.verify && !verification.trim()) reject('项目已开启验证，请回报测试结果或说明未执行的原因。')
  if (status === 'done' && verdict === 'fail') reject('测试失败，请继续修复或回报失败。')
  await appendMessage(record.root, bug, 'assistant', [detail, verification].filter(Boolean).join('\n'), 'chatgpt')
  if (fix.mergedAt && changed) {
    Object.assign(fix, { baseSha, commitSha: fix.commitSha === baseSha ? '' : fix.commitSha,
      mergedAt: 0, appliedAt: 0, appliedCommitSha: '', appliedBy: '' })
  }
  Object.assign(fix, { files, detail, summary: detail.slice(0, 180), error: status === 'failed' ? detail : '',
    verification, verificationVerdict: ['pass', 'fail'].includes(verdict) ? verdict : 'none',
    status: status === 'progress' ? 'running' : status, endedAt: status === 'progress' ? 0 : Date.now() })
  await fixer.store.save(record)
  if (status !== 'progress') {
    record.runtime.active.delete(bug.key)
    await entry.slot.release()
  }
  return { ok: true, key: bug.key, status: fix.status, files, verification, applied: false }
}

export async function nativeTask(fixer, facts, body) {
  const record = await fixer.recordFor(facts)
  const bug = record.bugs.find(item => item.key === body.key)
  if (!bug) reject('缺陷不存在，请刷新列表。')
  const entry = record.runtime.active.get(bug.key)
  // Manual recovery after a lost chat. This cannot stop the host itself.
  if (body.action === 'release') {
    if (!bug.nativeOwner || body.conversationId !== bug.conversationId || body.attempt !== bug.fix.attempt ||
        (isDefectActive(record, bug.key) && !entry?.native)) reject('任务已变化，请刷新后重试。')
    bug.nativeOwner = 'released'
    if (entry?.native) {
      Object.assign(bug.fix, { status: 'stopped', endedAt: Date.now(), error: '已解除原会话绑定，工作区已保留。' })
    }
    await fixer.store.save(record)
    if (entry?.native) {
      record.runtime.active.delete(bug.key)
      await entry.slot.release()
    }
    return { ok: true }
  }
  const owner = ownerOf(body.session)
  if (bug.nativeOwner && bug.nativeOwner !== 'released' && bug.nativeOwner !== owner) reject('请回到绑定的 ChatGPT 会话。')
  if (body.action === 'begin') return begin(fixer, record, bug, owner)
  if (body.action !== 'report' || !entry?.native || entry.runId !== body.runId || bug.nativeOwner !== owner) {
    reject('原生任务已结束或已换轮，请在原会话重新获取任务。')
  }
  return finish(fixer, record, bug, entry, body)
}
