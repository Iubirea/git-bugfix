import React from 'react'
import type { TaskStatus } from '../api/types'

const STATUS_META: Record<TaskStatus, { label: string; tone: 'neutral' | 'running' | 'success' | 'warn' | 'error' }> = {
  idle: { label: '待修复', tone: 'neutral' },
  queued: { label: '排队中', tone: 'running' },
  preparing: { label: '准备工作区', tone: 'running' },
  running: { label: '修复中', tone: 'running' },
  question: { label: '待补充', tone: 'warn' },
  done: { label: '已完成', tone: 'success' },
  applied: { label: '已应用', tone: 'success' },
  merged: { label: '已合并', tone: 'success' },
  resolved: { label: '已解决', tone: 'success' },
  conflict: { label: '应用冲突', tone: 'warn' },
  failed: { label: '失败', tone: 'error' },
  stopped: { label: '已停止', tone: 'neutral' },
  discarded: { label: '已丢弃', tone: 'neutral' },
}

export const StatusBadge: React.FC<{ status: TaskStatus }> = ({ status }) => {
  const meta = STATUS_META[status] ?? STATUS_META.idle
  return (
    <span className="bf-badge" data-tone={meta.tone}>
      {meta.label}
    </span>
  )
}
