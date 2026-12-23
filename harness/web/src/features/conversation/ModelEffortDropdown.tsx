import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  EFFORT_LABELS,
  type ModelCatalogItem,
  type ReasoningEffort,
  SOURCE_BADGES,
  resolveModelReasoning,
} from './modelReasoning'
import { formatTokens } from './contextUsage'

export interface ModelEffortDropdownProps {
  providerId: string
  models: readonly ModelCatalogItem[]
  modelId: string
  effort: ReasoningEffort | ''
  disabled?: boolean
  onRefresh?: () => void
  onChange: (next: { providerId: string; modelId: string; reasoningEffort: ReasoningEffort | '' }) => void
}

export const ModelEffortDropdown: React.FC<ModelEffortDropdownProps> = ({
  providerId,
  models,
  modelId,
  effort,
  disabled = false,
  onRefresh,
  onChange,
}) => {
  const [open, setOpen] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [draftModelId, setDraftModelId] = useState(modelId)
  const [draftEffort, setDraftEffort] = useState<ReasoningEffort | ''>(effort)
  const rootRef = useRef<HTMLDivElement>(null)

  const providerModels = useMemo(
    () => models.filter(item => item.providerId === providerId),
    [models, providerId],
  )
  const filteredModels = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    if (!q) return providerModels
    return providerModels.filter(
      item => item.displayName.toLowerCase().includes(q) || item.id.toLowerCase().includes(q),
    )
  }, [providerModels, keyword])

  useEffect(() => {
    setDraftModelId(modelId)
    setDraftEffort(effort)
  }, [modelId, effort, providerId, open])

  const activeModelId = open ? draftModelId : modelId
  const activeEffort = open ? draftEffort : effort

  const selectedModel =
    providerModels.find(item => item.id === activeModelId) ??
    models.find(item => item.id === activeModelId)
  const resolved = resolveModelReasoning(selectedModel, activeEffort)
  const effortText = resolved.current ? EFFORT_LABELS[resolved.current] : ''

  const commitAndClose = useCallback(
    (override?: { modelId: string; effort: ReasoningEffort | '' }): void => {
      const targetModelId = override?.modelId ?? draftModelId
      const targetModel =
        providerModels.find(item => item.id === targetModelId) ??
        models.find(item => item.id === targetModelId)
      const targetEffort = resolveModelReasoning(targetModel, override?.effort ?? draftEffort).current
      if (targetModel && (targetModel.id !== modelId || targetEffort !== effort || targetModel.providerId !== providerId)) {
        onChange({
          providerId: targetModel.providerId,
          modelId: targetModel.id,
          reasoningEffort: targetEffort,
        })
      }
      setOpen(false)
    },
    [draftEffort, draftModelId, effort, modelId, models, onChange, providerId, providerModels],
  )

  useEffect(() => {
    if (!open) {
      setKeyword('')
      return undefined
    }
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
    if (
      (event.key === 'ArrowDown' || event.key === 'ArrowUp') &&
      filteredModels.length > 0 &&
      (event.target as HTMLElement | null)?.tagName !== 'SELECT'
    ) {
      event.preventDefault()
      const idx = Math.max(0, filteredModels.findIndex(m => m.id === draftModelId))
      const delta = event.key === 'ArrowDown' ? 1 : -1
      const next = filteredModels[(idx + delta + filteredModels.length) % filteredModels.length]
      if (next) {
        const nextReasoning = resolveModelReasoning(next, draftEffort)
        setDraftModelId(next.id)
        setDraftEffort(nextReasoning.current)
      }
    } else if (event.key === 'Enter' && (event.target as HTMLElement | null)?.tagName !== 'BUTTON') {
      event.preventDefault()
      commitAndClose()
    }
  }

  const selectModel = (nextModel: ModelCatalogItem): void => {
    const nextReasoning = resolveModelReasoning(nextModel, resolved.current)
    setDraftModelId(nextModel.id)
    setDraftEffort(nextReasoning.current)
    onChange({
      providerId: nextModel.providerId,
      modelId: nextModel.id,
      reasoningEffort: nextReasoning.current,
    })
  }

  const selectEffort = (nextEffort: ReasoningEffort): void => {
    setDraftEffort(nextEffort)
    commitAndClose({ modelId: draftModelId, effort: nextEffort })
  }

  return (
    <div ref={rootRef} className="composer-model-picker" onBlur={handleBlur} onKeyDown={handleKeyDown}>
      <button
        type="button"
        className="composer-model-trigger"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open && !disabled}
        onClick={() => {
          if (open) {
            commitAndClose()
          } else {
            setDraftModelId(modelId)
            setDraftEffort(effort)
            setOpen(true)
          }
        }}
      >
        <span className="composer-model-name">
          {selectedModel?.displayName ?? (providerModels.length === 0 ? '暂无可用模型' : modelId || '选择模型')}
        </span>
        {effortText && <span className="composer-effort-label">{effortText}</span>}
        <span className="composer-chevron" aria-hidden="true">▾</span>
      </button>

      {open && !disabled && (
        <div className="model-dropdown-panel" role="dialog" aria-label="选择模型与思考强度">
          <div className="model-dropdown-section">
            <div className="model-dropdown-title">选择模型（{providerModels.length}）</div>
            {providerModels.length > 6 && (
              <input
                type="search"
                className="model-dropdown-search"
                placeholder="筛选当前厂商模型…"
                value={keyword}
                onChange={e => setKeyword(e.target.value)}
              />
            )}
            <div className="model-dropdown-list">
              {filteredModels.map(item => {
                const active = item.id === activeModelId && item.providerId === providerId
                return (
                  <button
                    key={`${item.providerId}:${item.id}`}
                    type="button"
                    className={`model-dropdown-option${active ? ' is-selected' : ''}`}
                    aria-pressed={active}
                    onClick={() => selectModel(item)}
                  >
                    <span>
                      <strong>{item.displayName}</strong>
                      <small>
                        {SOURCE_BADGES[item.source]} · 上下文 {formatTokens(item.contextWindow)}
                      </small>
                    </span>
                    {active && <span aria-hidden="true">✓</span>}
                  </button>
                )
              })}
            </div>
          </div>

          {resolved.options.length > 0 && (
            <div className="model-dropdown-section model-dropdown-effort">
              <label className="model-dropdown-title" htmlFor="composer-effort-select">
                思考强度
              </label>
              <select
                id="composer-effort-select"
                className="bf-select model-effort-native-select"
                value={resolved.current}
                disabled={!resolved.adjustable}
                onChange={e => selectEffort(e.target.value as ReasoningEffort)}
              >
                {resolved.options.map(level => (
                  <option key={level} value={level}>
                    {EFFORT_LABELS[level]}
                  </option>
                ))}
              </select>
            </div>
          )}

          {onRefresh && (
            <button type="button" className="model-dropdown-refresh" onClick={onRefresh}>
              刷新模型列表
            </button>
          )}
        </div>
      )}
    </div>
  )
}
