import React, { useMemo, useRef } from 'react'
import type { FileDiffEntry } from '../../api/types'
import { buildAlignedRows } from './alignedRows'

export interface ComparisonProps {
  entry: FileDiffEntry
  layout: 'side' | 'stack'
  syncScroll: boolean
}

export const Comparison: React.FC<ComparisonProps> = ({ entry, layout, syncScroll }) => {
  const rows = useMemo(() => buildAlignedRows(entry.lines), [entry.lines])
  const leftRef = useRef<HTMLDivElement>(null)
  const rightRef = useRef<HTMLDivElement>(null)
  const syncingRef = useRef(false)

  const handleSync = (source: HTMLDivElement | null, target: HTMLDivElement | null): void => {
    if (!syncScroll || syncingRef.current || !source || !target) return
    syncingRef.current = true
    target.scrollTop = source.scrollTop
    target.scrollLeft = source.scrollLeft
    requestAnimationFrame(() => {
      syncingRef.current = false
    })
  }

  return (
    <div className={`compare ${layout}`}>
      <div className="pane">
        <div
          ref={leftRef}
          className="code-scroll"
          onScroll={() => handleSync(leftRef.current, rightRef.current)}
        >
          {rows.map((r, idx) => (
            <div key={`l-${idx}`} className={`cr ${r.left?.kind ?? ''}`}>
              <span className="gutter">{r.left?.oldLine ?? ''}</span>
              <span className="sign">{r.left?.kind === 'del' ? '-' : ''}</span>
              <span>{r.left?.text ?? ''}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="pane">
        <div
          ref={rightRef}
          className="code-scroll"
          onScroll={() => handleSync(rightRef.current, leftRef.current)}
        >
          {rows.map((r, idx) => (
            <div key={`r-${idx}`} className={`cr ${r.right?.kind ?? ''}`}>
              <span className="gutter">{r.right?.newLine ?? ''}</span>
              <span className="sign">{r.right?.kind === 'add' ? '+' : ''}</span>
              <span>{r.right?.text ?? ''}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
