import React, { useCallback, useEffect, useRef, useState } from 'react'

export type ExecutionMode = 'auto' | 'diagnose_first'

const MODE_ORDER: readonly ExecutionMode[] = ['auto', 'diagnose_first']

const MODE_LABELS: Record<ExecutionMode, string> = {
  auto: '自动执行',
  diagnose_first: '先诊断确认',
}

export interface ExecutionModeDropdownProps {
  mode: ExecutionMode
  locked?: boolean
  disabled?: boolean
  onChange: (mode: ExecutionMode) => void
}

export const ExecutionModeDropdown: React.FC<ExecutionModeDropdownProps> = ({
  mode,
  locked = false,
  disabled = false,
  onChange,
}) => {
  const [open, setOpen] = useState(false)
  const [pendingMode, setPendingMode] = useState<ExecutionMode>(mode)
  const rootRef = useRef<HTMLDivElement>(null)
  const isDisabled = locked || disabled

  useEffect(() => {
    setPendingMode(mode)
  }, [mode, open])

  const commitAndClose = useCallback(
    (nextMode?: ExecutionMode): void => {
      const target = nextMode ?? pendingMode
      if (target !== mode) {
        onChange(target)
      }
      setOpen(false)
    },
    [mode, onChange, pendingMode],
  )

  useEffect(() => {
    if (!open) return undefined
    const handlePointerDown = (event: PointerEvent): void => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        commitAndClose()
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [open, commitAndClose])

  const handleBlur = (event: React.FocusEvent<HTMLDivElement>): void => {
    if (!open) return
    const nextTarget = event.relatedTarget as Node | null
    if (!nextTarget || !rootRef.current?.contains(nextTarget)) {
      commitAndClose()
    }
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (!open) return
    if (event.key === 'Escape') {
      event.preventDefault()
      commitAndClose()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const idx = Math.max(0, MODE_ORDER.indexOf(pendingMode))
      const delta = event.key === 'ArrowDown' ? 1 : -1
      const next = MODE_ORDER[(idx + delta + MODE_ORDER.length) % MODE_ORDER.length]
      if (next) setPendingMode(next)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      commitAndClose()
    }
  }

  return (
    <div ref={rootRef} className="composer-mode-picker" onBlur={handleBlur} onKeyDown={handleKeyDown}>
      <button
        type="button"
        className={`composer-mode-trigger${locked ? ' is-locked' : ''}`}
        disabled={isDisabled}
        aria-haspopup="listbox"
        aria-expanded={open && !isDisabled}
        onClick={() => {
          if (isDisabled) return
          if (open) {
            commitAndClose()
          } else {
            setPendingMode(mode)
            setOpen(true)
          }
        }}
      >
        <span aria-hidden="true">🛡</span>
        <span>{MODE_LABELS[mode]}</span>
        {!locked && <span className="composer-chevron" aria-hidden="true">▾</span>}
      </button>

      {open && !isDisabled && (
        <div className="provider-dropdown-panel" role="listbox" aria-label="选择执行模式" style={{ right: 0, left: 'auto', width: 210 }}>
          <div className="model-dropdown-title">执行模式</div>
          {MODE_ORDER.map(item => {
            const active = pendingMode === item
            return (
              <button
                key={item}
                type="button"
                role="option"
                aria-selected={active}
                className={`model-dropdown-option${active ? ' is-selected' : ''}`}
                onClick={() => commitAndClose(item)}
              >
                <span>
                  <strong>{MODE_LABELS[item]}</strong>
                  <small>{item === 'auto' ? '自动定位、修改与验证' : '输出修复计划后等待人工确认'}</small>
                </span>
                {active && <span aria-hidden="true">✓</span>}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
