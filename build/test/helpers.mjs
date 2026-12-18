/**
 * Shared test fixtures: a minimal ZIP writer, a minimal xlsx workbook builder,
 * a throwaway Git repository, and a stub Cordis context.
 *
 * The plugin ships no test suite in the npm package, so these fixtures keep the
 * checks dependency-free and runnable with plain `node --test`.
 */

import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** ZIP local file header signature. */
const SIG_LOCAL = 0x04034b50
/** ZIP central directory header signature. */
const SIG_CENTRAL = 0x02014b50
/** ZIP end-of-central-directory signature. */
const SIG_EOCD = 0x06054b50

/**
 * Build a ZIP archive with stored (uncompressed) entries.
 * @param {Array<{ name: string, data: string | Buffer }>} entries - entries to store.
 * @returns {Buffer} the archive bytes.
 */
export function makeZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8')
    const local = Buffer.alloc(30 + name.length)
    local.writeUInt32LE(SIG_LOCAL, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(0, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    name.copy(local, 30)
    locals.push(local, data)
    const central = Buffer.alloc(46 + name.length)
    central.writeUInt32LE(SIG_CENTRAL, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(0, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    name.copy(central, 46)
    centrals.push(central)
    offset += local.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(SIG_EOCD, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, directory, end])
}

/**
 * Escape text for inline worksheet XML.
 * @param {string} value - raw text.
 * @returns {string} escaped text.
 */
function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Convert a zero-based column index into an A1 column name.
 * @param {number} index - zero-based column.
 * @returns {string} column letters.
 */
function columnName(index) {
  let name = ''
  let value = index + 1
  while (value > 0) {
    const remainder = (value - 1) % 26
    name = String.fromCharCode(65 + remainder) + name
    value = Math.floor((value - 1) / 26)
  }
  return name
}

/**
 * Build a minimal `.xlsx` workbook holding one sheet of inline strings.
 * @param {object} options - workbook facts.
 * @param {string} [options.sheetName] - worksheet name.
 * @param {string[][]} options.rows - dense row matrix.
 * @returns {Buffer} the workbook bytes.
 */
export function makeWorkbook({ sheetName = '缺陷列表', rows }) {
  const sheetRows = rows.map((row, rowIndex) => {
    const cells = row.map((value, columnIndex) => {
      if (value === '' || value === undefined || value === null) return ''
      const reference = `${columnName(columnIndex)}${rowIndex + 1}`
      return `<c r="${reference}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`
    })
    return `<row r="${rowIndex + 1}">${cells.join('')}</row>`
  })
  return makeZip([
    {
      name: 'xl/workbook.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: '<?xml version="1.0" encoding="UTF-8"?><Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData>${sheetRows.join('')}</sheetData></worksheet>`,
    },
  ])
}

/**
 * Create a throwaway directory under the OS temp area.
 * @param {string} [prefix] - directory name prefix.
 * @returns {Promise<string>} absolute directory path.
 */
export async function makeTempDir(prefix = 'git-bugfix-') {
  return mkdtemp(path.join(tmpdir(), prefix))
}

/**
 * Run one command without a shell.
 * @param {string} file - executable.
 * @param {string[]} args - arguments.
 * @param {string} cwd - working directory.
 * @returns {Promise<{ stdout: string, stderr: string }>} command output.
 */
export async function runCommand(file, args, cwd) {
  return run(file, args, { cwd, windowsHide: true })
}

/**
 * Create a throwaway Git repository with one commit.
 * @returns {Promise<{ root: string, dispose: () => Promise<void> }>} repository facts.
 */
export async function makeTempRepo() {
  const root = await makeTempDir('git-bugfix-repo-')
  await runCommand('git', ['init', '--quiet', '-b', 'main'], root)
  await writeFile(path.join(root, 'README.md'), '# fixture\n', 'utf8')
  await runCommand('git', ['add', '-A'], root)
  await runCommand('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '--quiet', '-m', 'init'], root)
  return {
    root,
    dispose: async () => { await rm(root, { recursive: true, force: true, maxRetries: 5 }) },
  }
}

/**
 * Build a stub Host Cordis context for orchestration-free tests.
 * @returns {object} the stub context.
 */
export function stubContext() {
  return {
    logger: { warn: () => {}, info: () => {}, error: () => {} },
    get: () => undefined,
    effect: fn => fn(),
  }
}

/**
 * Write one fake PNG file.
 * @param {string} file - destination path.
 * @param {number} [size] - payload size in bytes.
 * @returns {Promise<void>} after writing.
 */
export async function writeFakePng(file, size = 2048) {
  await mkdir(path.dirname(file), { recursive: true })
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  await writeFile(file, Buffer.concat([header, Buffer.alloc(Math.max(0, size - header.length), 7)]))
}
