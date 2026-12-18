import {readdir,readFile,stat,realpath,mkdir,copyFile,writeFile,rm} from 'node:fs/promises'
import {inflateRawSync} from 'node:zlib'
import {homedir} from 'node:os'
import path from 'node:path'

/** Words that identify a bug-fix workflow skill, strongest first. */
const BUGFIX_HINTS = [
  /bugfix/i,
  /bug[-_ ]?fix/i,
  /bug修复/i,
  /缺陷修复/,
  /defect/i,
  /bug/i,
  /修复/,
  /缺陷/,
  /fix/i,
]

/**
 * Parse the YAML frontmatter keys this plugin cares about.
 * @param {string} text - skill file text.
 * @returns {{ name: string, description: string, whenToUse: string, body: string }} parsed fields.
 */
export function parseSkillDocument(text) {
  const normalized = text.replace(/^\uFEFF/, '')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(normalized)
  const fields = { name: '', description: '', whenToUse: '' }
  let body = normalized
  if (match !== null) {
    body = normalized.slice(match[0].length)
    for (const line of match[1].split(/\r?\n/)) {
      const pair = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line)
      if (pair === null) continue
      const key = pair[1]
      let value = pair[2].trim()
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1)
      }
      if (key === 'name') fields.name = value
      else if (key === 'description') fields.description = value
      else if (key === 'whenToUse' || key === 'when_to_use') fields.whenToUse = value
    }
  }
  return { ...fields, body: body.trim() }
}

/**
 * Score how likely a skill is the repository's bug-fix workflow.
 * @param {{ name: string, description: string, whenToUse: string }} skill - skill metadata.
 * @returns {number} score; 0 means no signal.
 */
function bugfixScore(skill) {
  const haystack = `${skill.name}\n${skill.description}\n${skill.whenToUse}`
  let score = 0
  for (let index = 0; index < BUGFIX_HINTS.length; index += 1) {
    if (BUGFIX_HINTS[index].test(haystack)) {
      score += BUGFIX_HINTS.length - index
      break
    }
  }
  if (/workflow/i.test(haystack)) score += 1
  return score
}

// Direct bundles, flat Markdown and the standard Codex .system bundles.
function roots(repo){
  const home=homedir()
  const dirs=[
    ['project-agents',path.join(repo,'.agents','skills')],
    ['project-codex',path.join(repo,'.codex','skills')],
    ['global-agents',path.join(home,'.agents','skills')],
    ['global-codex',path.join(home,'.codex','skills')],
  ]
  if(process.env.CODEX_HOME && path.isAbsolute(process.env.CODEX_HOME)){
    dirs.push(['global-custom',path.join(process.env.CODEX_HOME,'skills')])
  }
  return dirs
}

function inside(root,file){
  const rel=path.relative(root,file)
  return rel!=='' && !path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep)
}

async function allowed(repo,base,file,source) {
  if(!inside(base,file))return false
  const parts=path.relative(base,file).split(path.sep)
  if(parts[0]==='.system' && source.startsWith('global-'))parts.shift()
  if(!((parts.length===1 && /\.md$/i.test(parts[0])) ||
       (parts.length===2 && parts[1]==='SKILL.md')))return false
  // Only user-managed global roots may contain linked bundles outside the repo.
  if(source.startsWith('project-')){
    const realBase=await realpath(base)
    if(!inside(await realpath(repo),realBase)||!inside(realBase,await realpath(file)))return false
  }
  const info=await stat(file)
  return info.isFile() && info.size<=512*1024
}

export async function scanRepoSkills(repo){
  const skills=[]
  const seen=new Set()
  for(const [source,base] of roots(repo)){
    const folders=[base]
    if(source.startsWith('global-'))folders.push(path.join(base,'.system'))
    for(const folder of folders){
      let entries
      try { entries=await readdir(folder,{withFileTypes:true}) }catch{continue}
      for(const entry of entries){
        if(entry.name.startsWith('.'))continue
        const dir=path.join(folder,entry.name)
        try {
          const bundle=entry.isDirectory()||entry.isSymbolicLink()&&(await stat(dir)).isDirectory()
          const file=bundle?path.join(dir,'SKILL.md'):dir
          if(seen.has(file)||!await allowed(repo,base,file,source))continue
          const parsed=parseSkillDocument(await readFile(file,'utf8'))
          const item={name:parsed.name||(bundle?entry.name:path.basename(file,path.extname(file))),
            description:parsed.description.slice(0,1600),whenToUse:parsed.whenToUse,path:file,source}
          item.score=bugfixScore(item)
          skills.push(item)
          seen.add(file)
        }catch{/* Skip removed or inaccessible skills. */}
      }
    }
  }
  return skills.sort((a,b)=>Number(a.source.startsWith('global'))-Number(b.source.startsWith('global')) ||
    b.score-a.score || a.name.localeCompare(b.name,'zh-CN'))
}

export async function readSkillBody(repo,file,maxBytes=48*1024){
  if(!file||!path.isAbsolute(file))return null
  for(const [source,base] of roots(repo)){
    try{
      if(!await allowed(repo,base,file,source))continue
      const doc=parseSkillDocument(await readFile(file,'utf8'))
      const bytes=Buffer.from(doc.body)
      const truncated=bytes.length>maxBytes
      const body=truncated?new TextDecoder().decode(bytes.subarray(0,maxBytes),{stream:true})+'\n（skill 内容过长，已截断）':doc.body
      return {name:doc.name||path.basename(path.dirname(file)),description:doc.description,path:file,body,truncated}
    }catch{continue}
  }
  return null
}

const MAX_SKILL_MD_BYTES = 512 * 1024
const MAX_SKILL_IMPORT_FILES = 500
const MAX_SKILL_IMPORT_FILE_BYTES = 10 * 1024 * 1024
const MAX_SKILL_IMPORT_TOTAL_BYTES = 50 * 1024 * 1024
const SKIP_DIR_NAMES = new Set(['.git', 'node_modules', '__MACOSX'])

/**
 * Resolve the global Codex skills directory (`~/.codex/skills`, or `$CODEX_HOME/skills`).
 * @returns {string} absolute directory path.
 */
export function globalCodexSkillsDir() {
  const codexHome = process.env.CODEX_HOME && path.isAbsolute(process.env.CODEX_HOME)
    ? process.env.CODEX_HOME
    : path.join(homedir(), '.codex')
  return path.join(codexHome, 'skills')
}

/**
 * Resolve the project Codex skills directory (`<repo>/.codex/skills`).
 * @param {string} repo - repository root path.
 * @returns {string} absolute directory path.
 */
export function projectCodexSkillsDir(repo) {
  return path.join(repo, '.codex', 'skills')
}

/**
 * Resolve the target directory for skill import according to the active scope.
 * @param {string} repo - repository root path.
 * @param {string} scope - `'project'` imports to the project `.codex/skills`; anything else imports to global `.codex/skills`.
 * @returns {string} absolute target directory path.
 */
export function resolveSkillImportRoot(repo, scope) {
  return scope === 'project' ? projectCodexSkillsDir(repo) : globalCodexSkillsDir()
}

function sanitizeSkillEntryName(name, fallback = 'imported-skill') {
  const cleaned = String(name ?? '')
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .slice(0, 80)
  return cleaned || fallback
}

function pathKey(target) {
  const resolved = path.resolve(target)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function samePath(left, right) {
  return pathKey(left) === pathKey(right)
}

/**
 * Collect absolute skill file paths that must be disabled in Codex CLI for a run.
 * Unselected skills are disabled for both the repository root and the task worktree
 * so Codex does not auto-load skills that were not enabled in settings.
 * @param {object} options - run skill policy.
 * @param {Array<{ path: string, source?: string }>} [options.skills] - known skills.
 * @param {string} [options.repoRoot] - main repository root.
 * @param {string} [options.worktree] - active task worktree path.
 * @param {boolean} [options.useAllSkills] - whether all discovered skills are enabled.
 * @param {string[]} [options.selectedPaths] - explicitly enabled skill paths.
 * @returns {Promise<string[]>} deduplicated absolute skill paths to disable.
 */
export async function collectDisabledSkillPaths({ skills = [], repoRoot = '', worktree = '', useAllSkills = false, selectedPaths = [] } = {}) {
  if (useAllSkills === true) return []
  const selectedKeys = new Set()
  const selectedRelKeys = new Set()
  for (const item of Array.isArray(selectedPaths) ? selectedPaths : []) {
    if (typeof item !== 'string' || !item) continue
    selectedKeys.add(pathKey(item))
    if (repoRoot && inside(repoRoot, item)) {
      const rel = path.relative(repoRoot, item)
      selectedRelKeys.add(process.platform === 'win32' ? rel.toLowerCase() : rel)
    }
  }

  const allSkills = [...(Array.isArray(skills) ? skills : [])]
  const scannedRoots = [repoRoot, worktree].filter(Boolean)
  const seenRoots = new Set()
  for (const rootDir of scannedRoots) {
    const key = pathKey(rootDir)
    if (seenRoots.has(key)) continue
    seenRoots.add(key)
    const discovered = await scanRepoSkills(rootDir).catch(() => [])
    allSkills.push(...discovered)
  }

  const disabled = []
  const seen = new Set()
  const addDisabled = async filePath => {
    if (typeof filePath !== 'string' || !filePath) return
    const resolved = path.resolve(filePath)
    const key = pathKey(resolved)
    if (!seen.has(key)) {
      seen.add(key)
      disabled.push(resolved)
    }
    const real = await realpath(resolved).catch(() => null)
    if (real) {
      const realKey = pathKey(real)
      if (!seen.has(realKey)) {
        seen.add(realKey)
        disabled.push(real)
      }
    }
  }

  const hasDistinctWorktree = Boolean(repoRoot && worktree && !samePath(repoRoot, worktree))
  for (const skill of allSkills) {
    const skillPath = skill?.path
    if (typeof skillPath !== 'string' || !skillPath) continue
    if (selectedKeys.has(pathKey(skillPath))) continue
    if (hasDistinctWorktree && inside(worktree, skillPath)) {
      const rel = path.relative(worktree, skillPath)
      const relKey = process.platform === 'win32' ? rel.toLowerCase() : rel
      if (selectedRelKeys.has(relKey)) continue
    }
    await addDisabled(skillPath)
    if (hasDistinctWorktree && String(skill.source ?? '').startsWith('project-') && inside(repoRoot, skillPath)) {
      const rel = path.relative(repoRoot, skillPath)
      await addDisabled(path.join(worktree, rel))
    }
  }

  return disabled
}

function isSameOrInside(parent, child) {
  return samePath(parent, child) || inside(parent, child)
}

async function isFileWithSize(filePath, maxBytes) {
  const info = await stat(filePath).catch(() => null)
  return Boolean(info?.isFile() && info.size <= maxBytes)
}

async function copySkillDirectory(sourceDir, targetDir, budget) {
  await mkdir(targetDir, { recursive: true })
  const entries = await readdir(sourceDir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    if (entry.name === '.DS_Store') continue
    if (entry.isDirectory() && SKIP_DIR_NAMES.has(entry.name)) continue
    const from = path.join(sourceDir, entry.name)
    const to = path.join(targetDir, entry.name)
    if (entry.isDirectory()) {
      await copySkillDirectory(from, to, budget)
      continue
    }
    if (!entry.isFile()) continue
    const info = await stat(from)
    budget.files += 1
    if (budget.files > MAX_SKILL_IMPORT_FILES) {
      throw new Error(`技能文件数量超过上限（最多 ${MAX_SKILL_IMPORT_FILES} 个文件）。`)
    }
    if (info.size > MAX_SKILL_IMPORT_FILE_BYTES) {
      throw new Error(`技能中的文件「${entry.name}」超过 ${Math.round(MAX_SKILL_IMPORT_FILE_BYTES / 1024 / 1024)} MiB 上限。`)
    }
    budget.bytes += info.size
    if (budget.bytes > MAX_SKILL_IMPORT_TOTAL_BYTES) {
      throw new Error(`技能总大小超过 ${Math.round(MAX_SKILL_IMPORT_TOTAL_BYTES / 1024 / 1024)} MiB 上限。`)
    }
    await copyFile(from, to)
  }
}

/**
 * Import one or more skills from a local folder or `.md` file into the target `.codex/skills` directory.
 * @param {object} options - import options.
 * @param {string} options.repo - repository root path.
 * @param {string} options.scope - `'project'` or `'global'`.
 * @param {string} options.sourcePath - local folder or `.md` file path.
 * @returns {Promise<{ targetDir: string, scope: 'project' | 'global', imported: Array<{ name: string, path: string }>, count: number }>}
 */
export async function importSkillFromFolder({ repo, scope, sourcePath }) {
  const normalizedScope = scope === 'project' ? 'project' : 'global'
  const raw = typeof sourcePath === 'string' ? sourcePath.trim().replace(/^"(.*)"$/, '$1') : ''
  if (!raw || /[\0\r\n]/.test(raw)) throw new Error('请选择有效的技能文件夹或 Markdown 文件。')
  const resolvedSource = await realpath(raw).catch(() => null)
  if (!resolvedSource) throw new Error(`所选路径不存在或无法访问：${raw}`)
  const info = await stat(resolvedSource)
  const targetRoot = resolveSkillImportRoot(repo, normalizedScope)
  await mkdir(targetRoot, { recursive: true })
  const realTargetRoot = await realpath(targetRoot)

  if (info.isFile()) {
    if (!/\.md$/i.test(resolvedSource)) throw new Error('仅支持导入技能文件夹或 .md 技能文件。')
    if (info.size > MAX_SKILL_MD_BYTES) throw new Error('单个技能 .md 文件不能超过 512 KiB。')
    const baseName = sanitizeSkillEntryName(path.basename(resolvedSource, path.extname(resolvedSource))) + '.md'
    const dest = path.join(realTargetRoot, baseName)
    if (samePath(resolvedSource, dest)) throw new Error('该技能已在目标目录中，无需重复导入。')
    await copyFile(resolvedSource, dest)
    const parsed = parseSkillDocument(await readFile(dest, 'utf8'))
    return {
      targetDir: realTargetRoot,
      scope: normalizedScope,
      imported: [{ name: parsed.name || path.basename(dest, '.md'), path: dest }],
      count: 1,
    }
  }

  if (!info.isDirectory()) throw new Error('所选路径不是有效的文件夹。')

  const candidates = []
  const directSkillFile = path.join(resolvedSource, 'SKILL.md')
  if (await isFileWithSize(directSkillFile, MAX_SKILL_MD_BYTES)) {
    candidates.push({ dir: resolvedSource, folderName: sanitizeSkillEntryName(path.basename(resolvedSource)) })
  } else {
    const entries = await readdir(resolvedSource, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name.startsWith('.') || !entry.isDirectory()) continue
      const subDir = path.join(resolvedSource, entry.name)
      const subSkillFile = path.join(subDir, 'SKILL.md')
      if (await isFileWithSize(subSkillFile, MAX_SKILL_MD_BYTES)) {
        candidates.push({ dir: subDir, folderName: sanitizeSkillEntryName(entry.name) })
      }
    }
  }

  if (candidates.length === 0) {
    throw new Error('所选文件夹中未找到 SKILL.md，请选择单个技能目录或包含技能子目录的文件夹。')
  }

  const budget = { files: 0, bytes: 0 }
  const imported = []
  for (const candidate of candidates) {
    const destDir = path.join(realTargetRoot, candidate.folderName)
    if (isSameOrInside(candidate.dir, destDir) || samePath(candidate.dir, destDir)) {
      throw new Error(`技能「${candidate.folderName}」已在目标目录中，无需重复导入。`)
    }
    await rm(destDir, { recursive: true, force: true })
    await copySkillDirectory(candidate.dir, destDir, budget)
    const skillMd = path.join(destDir, 'SKILL.md')
    const parsed = parseSkillDocument(await readFile(skillMd, 'utf8'))
    imported.push({ name: parsed.name || candidate.folderName, path: skillMd })
  }

  return { targetDir: realTargetRoot, scope: normalizedScope, imported, count: imported.length }
}

const ZIP_SIG_LOCAL = 0x04034b50
const ZIP_SIG_CENTRAL = 0x02014b50
const ZIP_SIG_EOCD = 0x06054b50

function readZipEntries(buffer) {
  const minOffset = Math.max(0, buffer.length - 65557)
  let eocd = -1
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_SIG_EOCD) {
      eocd = offset
      break
    }
  }
  if (eocd < 0) throw new Error('不是有效的 ZIP 压缩包（未找到目录结尾）。')
  const count = buffer.readUInt16LE(eocd + 10)
  const centralSize = buffer.readUInt32LE(eocd + 12)
  const centralOffset = buffer.readUInt32LE(eocd + 16)
  if (count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw new Error('暂不支持 ZIP64 格式的技能压缩包。')
  }
  const entries = []
  let cursor = centralOffset
  for (let i = 0; i < count; i += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== ZIP_SIG_CENTRAL) {
      throw new Error('技能压缩包目录已损坏。')
    }
    const method = buffer.readUInt16LE(cursor + 10)
    const compressedSize = buffer.readUInt32LE(cursor + 20)
    const uncompressedSize = buffer.readUInt32LE(cursor + 24)
    const nameLen = buffer.readUInt16LE(cursor + 28)
    const extraLen = buffer.readUInt16LE(cursor + 30)
    const commentLen = buffer.readUInt16LE(cursor + 32)
    const localOffset = buffer.readUInt32LE(cursor + 42)
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8')
    entries.push({ name, method, compressedSize, uncompressedSize, localOffset })
    cursor += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

function extractZipEntry(buffer, entry) {
  const offset = entry.localOffset
  if (offset + 30 > buffer.length || buffer.readUInt32LE(offset) !== ZIP_SIG_LOCAL) {
    throw new Error(`压缩包条目损坏：${entry.name}`)
  }
  const nameLen = buffer.readUInt16LE(offset + 26)
  const extraLen = buffer.readUInt16LE(offset + 28)
  const dataStart = offset + 30 + nameLen + extraLen
  const data = buffer.subarray(dataStart, dataStart + entry.compressedSize)
  if (entry.method === 0) return data
  if (entry.method === 8) return inflateRawSync(data, { maxOutputLength: MAX_SKILL_IMPORT_FILE_BYTES + 1 })
  throw new Error(`压缩包使用了不支持的压缩方式（${entry.method}）。`)
}

function normalizeZipSegments(rawName) {
  const normalized = String(rawName ?? '').replace(/\\/g, '/')
  if (!normalized || normalized.endsWith('/') || normalized.includes('\0') || normalized.startsWith('/') || /^[a-z]:/i.test(normalized)) {
    return null
  }
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length === 0 || parts.some(seg => seg === '.' || seg === '..')) return null
  if (parts[0] === '__MACOSX' || parts[parts.length - 1] === '.DS_Store' || parts.includes('.git') || parts.includes('node_modules')) {
    return null
  }
  return parts
}

/**
 * Import one or more skills from an uploaded `.md` or `.zip` file buffer.
 * @param {object} options - import options.
 * @param {string} options.repo - repository root path.
 * @param {string} options.scope - `'project'` or `'global'`.
 * @param {string} options.filename - original file name.
 * @param {Buffer} options.bytes - file contents.
 * @returns {Promise<{ targetDir: string, scope: 'project' | 'global', imported: Array<{ name: string, path: string }>, count: number }>}
 */
export async function importSkillFromBytes({ repo, scope, filename, bytes }) {
  const normalizedScope = scope === 'project' ? 'project' : 'global'
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    throw new Error('没有收到技能文件内容。')
  }
  const targetRoot = resolveSkillImportRoot(repo, normalizedScope)
  await mkdir(targetRoot, { recursive: true })
  const realTargetRoot = await realpath(targetRoot)
  const lower = String(filename ?? '').toLowerCase()

  if (lower.endsWith('.md')) {
    if (bytes.length > MAX_SKILL_MD_BYTES) throw new Error('单个技能 .md 文件不能超过 512 KiB。')
    const baseName = sanitizeSkillEntryName(path.basename(filename, path.extname(filename))) + '.md'
    const dest = path.join(realTargetRoot, baseName)
    await writeFile(dest, bytes)
    const parsed = parseSkillDocument(bytes.toString('utf8'))
    return {
      targetDir: realTargetRoot,
      scope: normalizedScope,
      imported: [{ name: parsed.name || path.basename(dest, '.md'), path: dest }],
      count: 1,
    }
  }

  if (!lower.endsWith('.zip') && !lower.endsWith('.skill')) {
    throw new Error('仅支持导入技能文件夹、.zip 压缩包或 .md 技能文件。')
  }

  const rawEntries = readZipEntries(bytes)
  const files = []
  for (const entry of rawEntries) {
    const segments = normalizeZipSegments(entry.name)
    if (!segments) continue
    files.push({ entry, segments })
  }

  const hasRootSkill = files.some(item => item.segments.length === 1 && item.segments[0] === 'SKILL.md')
  const skillGroups = new Map()
  if (hasRootSkill) {
    const folderName = sanitizeSkillEntryName(path.basename(filename, path.extname(filename)))
    skillGroups.set(folderName, files.map(item => ({ entry: item.entry, rel: item.segments })))
  } else {
    const topDirsWithSkill = new Set(
      files.filter(item => item.segments.length === 2 && item.segments[1] === 'SKILL.md').map(item => item.segments[0]),
    )
    for (const topDir of topDirsWithSkill) {
      const folderName = sanitizeSkillEntryName(topDir)
      skillGroups.set(
        folderName,
        files
          .filter(item => item.segments[0] === topDir && item.segments.length >= 2)
          .map(item => ({ entry: item.entry, rel: item.segments.slice(1) })),
      )
    }
  }

  if (skillGroups.size === 0) {
    throw new Error('压缩包中未找到 SKILL.md，请确认压缩包包含有效技能。')
  }

  let totalFiles = 0
  let totalBytes = 0
  const extracted = []
  for (const [folderName, groupFiles] of skillGroups.entries()) {
    const items = []
    for (const item of groupFiles) {
      totalFiles += 1
      if (totalFiles > MAX_SKILL_IMPORT_FILES) {
        throw new Error(`技能压缩包文件数量超过上限（最多 ${MAX_SKILL_IMPORT_FILES} 个文件）。`)
      }
      if (item.entry.uncompressedSize > MAX_SKILL_IMPORT_FILE_BYTES) {
        throw new Error(`压缩包中的文件「${item.entry.name}」超过 ${Math.round(MAX_SKILL_IMPORT_FILE_BYTES / 1024 / 1024)} MiB 上限。`)
      }
      const data = extractZipEntry(bytes, item.entry)
      if (data.length > MAX_SKILL_IMPORT_FILE_BYTES) {
        throw new Error(`压缩包中的文件「${item.entry.name}」超过 ${Math.round(MAX_SKILL_IMPORT_FILE_BYTES / 1024 / 1024)} MiB 上限。`)
      }
      if (item.rel.length === 1 && item.rel[0] === 'SKILL.md' && data.length > MAX_SKILL_MD_BYTES) {
        throw new Error('SKILL.md 文件不能超过 512 KiB。')
      }
      totalBytes += data.length
      if (totalBytes > MAX_SKILL_IMPORT_TOTAL_BYTES) {
        throw new Error(`压缩包解压后总大小超过 ${Math.round(MAX_SKILL_IMPORT_TOTAL_BYTES / 1024 / 1024)} MiB 上限。`)
      }
      items.push({ rel: item.rel, data })
    }
    extracted.push({ folderName, items })
  }

  const imported = []
  for (const group of extracted) {
    const destDir = path.join(realTargetRoot, group.folderName)
    await rm(destDir, { recursive: true, force: true })
    await mkdir(destDir, { recursive: true })
    for (const item of group.items) {
      const destFile = path.join(destDir, ...item.rel)
      if (!inside(destDir, destFile)) throw new Error('技能压缩包包含非法路径。')
      await mkdir(path.dirname(destFile), { recursive: true })
      await writeFile(destFile, item.data)
    }
    const skillMd = path.join(destDir, 'SKILL.md')
    const parsed = parseSkillDocument(await readFile(skillMd, 'utf8'))
    imported.push({ name: parsed.name || group.folderName, path: skillMd })
  }

  return { targetDir: realTargetRoot, scope: normalizedScope, imported, count: imported.length }
}
