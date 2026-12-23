import React, { useCallback, useEffect, useRef, useState } from 'react'
import { type ProviderCatalogItem, SOURCE_BADGES } from './modelReasoning'

export interface ProviderDropdownProps {
  providers: readonly ProviderCatalogItem[]
  providerId: string
  disabled?: boolean
  refreshing?: boolean
  onRefresh?: () => void
  onChange: (nextProviderId: string) => void
}

export const ProviderDropdown: React.FC<ProviderDropdownProps> = ({
  providers,
  providerId,
  disabled = false,
  refreshing = false,
  onRefresh,
  onChange,
}) => {
  const [open, setOpen] = useState(false)
  const [pendingId, setPendingId] = useState(providerId)
  const rootRef = useRef<HTMLDivElement>(null)
  const current = providers.find(item => item.id === providerId) ?? providers[0]

  useEffect(() => {
    setPendingId(providerId)
  }, [providerId, open])

  const commitAndClose = useCallback(
    (nextId?: string): void => {
      const targetId = nextId ?? pendingId
      if (targetId && targetId !== providerId && providers.some(p => p.id === targetId)) {
        onChange(targetId)
      }
      setOpen(false)
    },
    [onChange, pendingId, providerId, providers],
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
    if (!open || providers.length === 0) return
    if (event.key === 'Escape') {
      event.preventDefault()
      commitAndClose()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const idx = Math.max(0, providers.findIndex(p => p.id === pendingId))
      const delta = event.key === 'ArrowDown' ? 1 : -1
      const next = providers[(idx + delta + providers.length) % providers.length]
      if (next) setPendingId(next.id)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      commitAndClose()
    }
  }

  return (
    <div ref={rootRef} className="composer-provider-picker" onBlur={handleBlur} onKeyDown={handleKeyDown}>
      <button
        type="button"
        className="composer-provider-trigger"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open && !disabled}
        title={current ? `当前模型厂商：${current.displayName}` : '选择模型厂商'}
        onClick={() => {
          if (open) {
            commitAndClose()
          } else {
            setPendingId(providerId)
            setOpen(true)
          }
        }}
      >
        <span className="composer-provider-name">
          {current?.displayName ?? (providers.length === 0 ? '暂无可用厂商' : providerId || '选择厂商')}
        </span>
        {current?.authStatus === 'missing_key' && (
          <span className="provider-status-dot is-warn" title="待配置该厂商 API Key" aria-label="待配置密钥" />
        )}
        <span className="composer-chevron" aria-hidden="true">▾</span>
      </button>

      {open && !disabled && (
        <div className="provider-dropdown-panel" role="listbox" aria-label="选择模型厂商">
          <div className="model-dropdown-title">模型厂商</div>
          {providers.length === 0 && (
            <div style={{ padding: '8px 10px', fontSize: 12, color: '#657791' }}>
              未检测到已登录的 CLI 账户或 API Key，请在设置中配置或登录本机 CLI 后刷新。
            </div>
          )}
          {providers.map(item => {
            const active = item.id === (open ? pendingId : current?.id)
            const sourceText = item.accountInfo || item.sources.map(src => SOURCE_BADGES[src]).join(' / ')
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={active}
                className={`model-dropdown-option${active ? ' is-selected' : ''}`}
                onClick={() => commitAndClose(item.id)}
              >
                <span>
                  <strong>
                    {item.displayName}
                    <span
                      className={`provider-status-dot ${item.authStatus === 'missing_key' ? 'is-warn' : 'is-ready'}`}
                      aria-hidden="true"
                    />
                  </strong>
                  <small>
                    {sourceText} · {item.modelCount} 个模型
                  </small>
                </span>
                {active && <span aria-hidden="true">✓</span>}
              </button>
            )
          })}

          {onRefresh && (
            <button
              type="button"
              className="model-dropdown-refresh"
              disabled={refreshing}
              onClick={onRefresh}
            >
              {refreshing ? '正在扫描 .codex / .gemini…' : '↻ 重新扫描本机 AI 模型目录'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
