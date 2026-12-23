import React from 'react'
import { formatTokens, usagePercent, usageTone } from './contextUsage'

export interface ContextUsage {
  usedTokens: number
  maxTokens: number
  compactions: number
  cachedTokens?: number
}

export interface ContextUsageIndicatorProps {
  usage: ContextUsage
  modelLabel?: string
}

export const ContextUsageIndicator: React.FC<ContextUsageIndicatorProps> = ({ usage, modelLabel }) => {
  const pct = usagePercent(usage.usedTokens, usage.maxTokens)
  const tone = usageTone(pct)
  const radius = 6
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference * (1 - pct / 100)

  return (
    <div
      className={`chat-context-indicator${tone === 'warn' ? ' is-warn' : tone === 'danger' ? ' is-danger' : ''}`}
      tabIndex={0}
      aria-label={`上下文长度 ${formatTokens(usage.usedTokens)} / ${formatTokens(usage.maxTokens)}`}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <circle
          cx="8"
          cy="8"
          r={radius}
          fill="none"
          stroke="#d1d5db"
          strokeWidth="2"
          strokeDasharray={usage.usedTokens === 0 ? '2 2' : undefined}
        />
        {usage.usedTokens > 0 && (
          <circle
            cx="8"
            cy="8"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            transform="rotate(-90 8 8)"
          />
        )}
      </svg>
      <span>
        {formatTokens(usage.usedTokens)}/{formatTokens(usage.maxTokens)}
      </span>

      <div className="chat-context-tip" role="tooltip">
        {modelLabel && <div>模型：{modelLabel}</div>}
        <div>
          本轮窗口：{usage.usedTokens.toLocaleString()} / {usage.maxTokens.toLocaleString()} ({pct.toFixed(1)}%)
        </div>
        {usage.compactions > 0 && <div>已自动压缩 {usage.compactions} 次</div>}
      </div>
    </div>
  )
}
