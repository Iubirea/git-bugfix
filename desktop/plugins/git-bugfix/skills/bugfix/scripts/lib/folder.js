/**
 * Defect export folder support.
 *
 * A defect export (as produced by the QA defect tracker) is a folder:
 *
 * ```text
 * <export>/
 * ├── 缺陷列表.xlsx                     # workbook: 缺陷列表 + 统计汇总 sheets
 * ├── 导出说明.txt                      # optional human-readable summary
 * ├── ~$缺陷列表.xlsx                   # Excel lock file, ignored
 * └── attachments/Bug_<id>_<title>/…    # one folder per defect: png/gif/zip/xlsx/…
 * ```
 *
 * This module only deals with the filesystem side: locate the workbook, find a
 * defect's attachment folder, and copy its files into the plugin's own
 * attachment store. Parsing the workbook itself stays in `lib/xlsx.js`.
 */

import { copyFile, mkdir, readdir, stat } from 'node:fs/promises'
import path from 'node:path'

/** Workbook file names tried first, in order. */
const WORKBOOK_CANDIDATES = ['缺陷列表.xlsx', '缺陷清单.xlsx', '缺陷列表.csv', '缺陷清单.csv']

/** Per-defect attachment caps; a defect sheet rarely needs more than a few. */
export const MAX_ATTACHMENTS_PER_BUG = 12
/** Largest single attachment copied into the plugin store. */
export const MAX_ATTACHMENT_FILE_BYTES = 12 * 1024 * 1024
/** Cumulative attachment bytes copied for one defect. */
export const MAX_ATTACHMENT_BYTES_PER_BUG = 40 * 1024 * 1024
/** Safety valve: stop scanning one defect folder after this many files. */
export const MAX_ATTACHMENT_SCAN_FILES = 500

/** File extensions mapped to the MIME type the attachment route reports. */
const MIME_BY_EXTENSION = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.bmp', 'image/bmp'],
  ['.svg', 'image/svg+xml'],
  ['.pdf', 'application/pdf'],
  ['.zip', 'application/zip'],
  ['.7z', 'application/x-7z-compressed'],
  ['.rar', 'application/vnd.rar'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.xls', 'application/vnd.ms-excel'],
  ['.csv', 'text/csv'],
  ['.doc', 'application/msword'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.log', 'text/plain; charset=utf-8'],
  ['.json', 'application/json'],
  ['.xml', 'application/xml'],
  ['.mp4', 'video/mp4'],
  ['.dwg', 'application/octet-stream'],
])

/**
 * Resolve the MIME type of one attachment from its file name.
 * @param {string} file - file path or name.
 * @returns {string} MIME type, `application/octet-stream` when unknown.
 */
export function mimeForPath(file) {
  return MIME_BY_EXTENSION.get(path.extname(String(file ?? '')).toLowerCase()) ?? 'application/octet-stream'
}

/**
 * Decide whether a MIME type renders as an image thumbnail.
 * @param {string} mime - MIME type.
 * @returns {boolean} true for image types.
 */
export function isImageMime(mime) {
  return typeof mime === 'string' && mime.toLowerCase().startsWith('image/')
}

/**
 * Pick the workbook of an export folder.
 * @param {string} folder - export folder path.
 * @returns {Promise<string>} absolute workbook path.
 */
async function pickWorkbook(folder) {
  let entries
  try {
    entries = await readdir(folder, { withFileTypes: true })
  } catch (error) {
    throw new Error(`无法读取导出文件夹：${error instanceof Error ? error.message : String(error)}`)
  }
  const files = entries.filter(entry => entry.isFile() && !entry.name.startsWith('~$'))
  const byName = new Map(files.map(entry => [entry.name.toLowerCase(), entry.name]))
  for (const candidate of WORKBOOK_CANDIDATES) {
    const actual = byName.get(candidate.toLowerCase())
    if (actual !== undefined) return path.join(folder, actual)
  }
  const spreadsheet = []
  for (const entry of files) {
    if (!/\.(xlsx|csv)$/i.test(entry.name)) continue
    const info = await stat(path.join(folder, entry.name)).catch(() => null)
    spreadsheet.push({ name: entry.name, size: info?.size ?? 0 })
  }
  if (spreadsheet.length === 0) throw new Error('导出文件夹里没有找到缺陷表格（.xlsx / .csv）')
  spreadsheet.sort((left, right) => right.size - left.size || left.name.localeCompare(right.name, 'en'))
  return path.join(folder, spreadsheet[0].name)
}

/**
 * Resolve a user-supplied export path into folder facts.
 * @param {unknown} input - folder path, or a workbook path inside the folder.
 * @param {string} [base] - directory relative paths resolve against.
 * @returns {Promise<{ root: string, workbookPath: string, attachmentsRoot: string }>} folder facts.
 */
export async function resolveExportFolder(input, base) {
  const raw = typeof input === 'string' ? input.trim().replace(/^"(.*)"$/, '$1') : ''
  if (raw === '') throw new Error('请填写缺陷导出文件夹路径')
  const resolved = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(base ?? process.cwd(), raw)
  const info = await stat(resolved).catch(() => null)
  if (info === null) throw new Error(`路径不存在：${resolved}`)
  if (info.isFile()) {
    if (!/\.(xlsx|csv)$/i.test(resolved)) throw new Error('请选择缺陷导出文件夹，或文件夹里的缺陷表格文件')
    const root = path.dirname(resolved)
    return { root, workbookPath: resolved, attachmentsRoot: await attachmentsRootFor(root) }
  }
  if (!info.isDirectory()) throw new Error(`路径不是文件夹：${resolved}`)
  const workbookPath = await pickWorkbook(resolved)
  return { root: resolved, workbookPath, attachmentsRoot: await attachmentsRootFor(resolved) }
}

/**
 * Locate the `attachments/` tree of an export folder, falling back to the folder itself.
 * @param {string} root - export folder.
 * @returns {Promise<string>} attachments directory to scan.
 */
async function attachmentsRootFor(root) {
  const candidate = path.join(root, 'attachments')
  const info = await stat(candidate).catch(() => null)
  if (info !== null && info.isDirectory()) return candidate
  return root
}

/**
 * Find the attachment folder that belongs to one defect.
 *
 * The workbook's `附件目录` column is preferred; when it is missing or stale the
 * function falls back to the `Bug_<id>_…` folder naming convention.
 * @param {string} attachmentsRoot - attachments directory.
 * @param {{ key: string, id: string }} bug - the defect.
 * @param {string} [hint] - the workbook's `附件目录` value.
 * @returns {Promise<string | null>} absolute attachment folder, or null.
 */
export async function findBugAttachmentDir(attachmentsRoot, bug, hint = '') {
  const hintText = typeof hint === 'string' ? hint.trim() : ''
  if (hintText !== '') {
    const candidate = path.isAbsolute(hintText)
      ? hintText
      : path.resolve(attachmentsRoot, hintText.replace(/^attachments[\\/]/i, ''))
    const info = await stat(candidate).catch(() => null)
    if (info !== null && info.isDirectory()) return candidate
  }
  const id = String(bug.id ?? '').trim()
  const keySuffix = String(bug.key ?? '').replace(/^bug-/, '')
  const wanted = id !== '' ? id : keySuffix
  if (wanted === '') return null
  let entries
  try {
    entries = await readdir(attachmentsRoot, { withFileTypes: true })
  } catch {
    return null
  }
  const pattern = new RegExp(`^bug[_-]${wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([_-]|$)`, 'i')
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (pattern.test(entry.name)) return path.join(attachmentsRoot, entry.name)
  }
  return null
}

/**
 * List the files of one attachment folder, bounded by the scan cap.
 * @param {string} directory - attachment folder.
 * @param {string} [prefix] - relative prefix used for nested files.
 * @returns {Promise<Array<{ absolutePath: string, name: string }>>} files with display names.
 */
async function listFiles(directory, prefix = '') {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return []
  }
  const files = []
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name, 'en'))) {
    if (files.length >= MAX_ATTACHMENT_SCAN_FILES) break
    const absolutePath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      const nested = await listFiles(absolutePath, `${prefix}${entry.name}-`)
      files.push(...nested)
      continue
    }
    if (!entry.isFile()) continue
    files.push({ absolutePath, name: `${prefix}${entry.name}` })
  }
  return files
}

/**
 * Turn one file name into a safe, bounded name for the plugin store.
 * @param {string} name - candidate file name.
 * @returns {string} sanitized file name.
 */
function safeFileName(name) {
  const cleaned = String(name)
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/, '')
    .slice(-120)
  return cleaned === '' ? 'attachment' : cleaned
}

/**
 * Copy one defect's attachment folder into the plugin attachment store.
 *
 * Files keep their original names (sanitized, de-duplicated) so the defect
 * description that mentions them still matches. Oversized files and files past
 * the per-defect cap are reported as skipped instead of failing the import.
 * @param {object} options - copy facts.
 * @param {string} options.sourceDir - attachment folder from the export.
 * @param {string} options.targetDir - destination directory inside the repository.
 * @returns {Promise<{ files: Array<{ name: string, path: string, mime: string, size: number }>, skipped: Array<{ name: string, reason: string }> }>}
 *   copied and skipped files.
 */
export async function copyBugAttachments({ sourceDir, targetDir }) {
  const candidates = await listFiles(sourceDir)
  await mkdir(targetDir, { recursive: true })
  const files = []
  const skipped = []
  const usedNames = new Set()
  let totalBytes = 0
  for (const candidate of candidates) {
    if (files.length >= MAX_ATTACHMENTS_PER_BUG) {
      skipped.push({ name: candidate.name, reason: `超过每条缺陷 ${MAX_ATTACHMENTS_PER_BUG} 个附件的上限` })
      continue
    }
    const info = await stat(candidate.absolutePath).catch(() => null)
    if (info === null || !info.isFile()) continue
    if (info.size > MAX_ATTACHMENT_FILE_BYTES) {
      skipped.push({ name: candidate.name, reason: `单个附件超过 ${Math.round(MAX_ATTACHMENT_FILE_BYTES / 1024 / 1024)}MB` })
      continue
    }
    if (totalBytes + info.size > MAX_ATTACHMENT_BYTES_PER_BUG) {
      skipped.push({ name: candidate.name, reason: `附件总量超过 ${Math.round(MAX_ATTACHMENT_BYTES_PER_BUG / 1024 / 1024)}MB` })
      continue
    }
    let name = safeFileName(candidate.name)
    let seq = 2
    while (usedNames.has(name.toLowerCase())) {
      const extension = path.extname(name)
      name = `${path.basename(name, extension)}-${seq}${extension}`
      seq += 1
    }
    usedNames.add(name.toLowerCase())
    const destination = path.join(targetDir, name)
    try {
      await copyFile(candidate.absolutePath, destination)
    } catch (error) {
      skipped.push({ name: candidate.name, reason: `复制失败：${error instanceof Error ? error.message : String(error)}` })
      continue
    }
    totalBytes += info.size
    files.push({ name, path: destination, mime: mimeForPath(name), size: info.size })
  }
  return { files, skipped }
}
