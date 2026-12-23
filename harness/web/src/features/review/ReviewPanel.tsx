import React, { useState } from 'react'
import type { FileDiffEntry } from '../../api/types'
import { useUiStore } from '../../stores/uiStore'
import { Comparison } from './Comparison'

export interface ReviewPanelProps {
  diffs: readonly FileDiffEntry[]
  loading?: boolean
  onApply?: () => void
  canApply?: boolean
}

export const ReviewPanel: React.FC<ReviewPanelProps> = ({ diffs, loading = false, onApply, canApply = false }) => {
  const { diffLayout, setDiffLayout, syncScroll, setSyncScroll } = useUiStore()
  const [selectedPath, setSelectedPath] = useState<string>('')
  const active = diffs.find(d => d.path === selectedPath) ?? diffs[0]

  return (
    <aside id="chat-review" aria-label="代码差异复核">
      <div className="review-tools">
        <div className="switcher" role="group" aria-label="比对布局">
          <button
            type="button"
            aria-pressed={diffLayout === 'side'}
            onClick={() => setDiffLayout('side')}
          >
            左右比对
          </button>
          <button
            type="button"
            aria-pressed={diffLayout === 'stack'}
            onClick={() => setDiffLayout('stack')}
          >
            上下比对
          </button>
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12.5 }}>
          <input
            type="checkbox"
            checked={syncScroll}
            onChange={e => setSyncScroll(e.target.checked)}
          />
          同步滚动
        </label>

        {canApply && onApply && (
          <button type="button" className="bf-btn bf-btn-primary" onClick={onApply}>
            应用到分支
          </button>
        )}
      </div>

      {loading ? (
        <div style={{ padding: 20, color: '#657791' }}>正在加载代码差异…</div>
      ) : diffs.length === 0 ? (
        <div style={{ padding: 20, color: '#657791' }}>暂无代码改动。</div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 6, padding: '8px 12px', borderBottom: '1px solid #e5e9f0', overflowX: 'auto' }}>
            {diffs.map(d => (
              <button
                key={d.path}
                type="button"
                className={`bf-pill${active?.path === d.path ? ' is-active' : ''}`}
                onClick={() => setSelectedPath(d.path)}
              >
                {d.path} (+{d.additions}/-{d.deletions})
              </button>
            ))}
          </div>
          {active && <Comparison entry={active} layout={diffLayout} syncScroll={syncScroll} />}
        </>
      )}
    </aside>
  )
}
