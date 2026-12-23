import type { DiffHunkLine } from '../../api/types'

export interface AlignedRow {
  left?: DiffHunkLine | null
  right?: DiffHunkLine | null
}

export function buildAlignedRows(lines: readonly DiffHunkLine[]): AlignedRow[] {
  const rows: AlignedRow[] = []
  let i = 0
  while (i < lines.length) {
    const cur = lines[i]
    if (!cur) break
    if (cur.kind === 'context' || cur.kind === 'gap') {
      rows.push({ left: cur, right: cur })
      i += 1
      continue
    }
    const dels: DiffHunkLine[] = []
    const adds: DiffHunkLine[] = []
    while (i < lines.length && lines[i]?.kind === 'del') {
      dels.push(lines[i]!)
      i += 1
    }
    while (i < lines.length && lines[i]?.kind === 'add') {
      adds.push(lines[i]!)
      i += 1
    }
    const count = Math.max(dels.length, adds.length)
    for (let k = 0; k < count; k += 1) {
      rows.push({ left: dels[k] ?? null, right: adds[k] ?? null })
    }
  }
  return rows
}
