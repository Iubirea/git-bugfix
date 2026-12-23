import React, { useMemo, useRef, useState } from 'react'
import { api } from '../../api/client'
import type { DefectView, ProjectView } from '../../api/types'
import { StatusBadge } from '../../components/StatusBadge'

export interface DefectListViewProps {
  project: ProjectView
  defects: readonly DefectView[]
  onRefresh: () => void
  onOpenTask: (taskId: string) => void
  onNotify: (msg: string) => void
}

export const DefectListView: React.FC<DefectListViewProps> = ({
  project,
  defects,
  onRefresh,
  onOpenTask,
  onNotify,
}) => {
  const [filter, setFilter] = useState<string>('all')
  const [keyword, setKeyword] = useState('')
  const [showNew, setShowNew] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [newAnalysis, setNewAnalysis] = useState('')
  const [newTags, setNewTags] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase()
    return defects.filter(d => {
      if (filter !== 'all' && d.latestStatus !== filter) return false
      if (!q) return true
      return (
        d.title.toLowerCase().includes(q) ||
        d.externalId.toLowerCase().includes(q) ||
        d.analysis.toLowerCase().includes(q) ||
        d.tags.toLowerCase().includes(q)
      )
    })
  }, [defects, filter, keyword])

  const handleImport = async (file: File): Promise<void> => {
    try {
      const res = await api.importDefects(project.id, file)
      onNotify(`导入完成：新增 ${res.added} 条，更新 ${res.updated} 条`)
      onRefresh()
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '导入失败')
    }
  }

  const handleCreate = async (): Promise<void> => {
    if (!newTitle.trim()) return
    try {
      await api.createDefect(project.id, { title: newTitle, analysis: newAnalysis, tags: newTags })
      setNewTitle('')
      setNewAnalysis('')
      setNewTags('')
      setShowNew(false)
      onRefresh()
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '新增缺陷失败')
    }
  }

  const handleStartOrOpen = async (defect: DefectView, autoRun: boolean): Promise<void> => {
    if (defect.latestTaskId && !autoRun) {
      onOpenTask(defect.latestTaskId)
      return
    }
    try {
      const task = await api.createTask(defect.id, { autoRun })
      onRefresh()
      onOpenTask(task.id)
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '创建修复任务失败')
    }
  }

  return (
    <>
      <div className="bf-head">
        <strong style={{ fontSize: 16 }}>{project.name}</strong>
        <span className="bf-badge">⑂ {project.currentBranch}</span>

        <input
          ref={fileRef}
          type="file"
          accept=".csv,.xlsx,.xlsm"
          hidden
          onChange={e => {
            const f = e.target.files?.[0]
            if (f) void handleImport(f)
            e.target.value = ''
          }}
        />
        <button type="button" className="bf-btn" onClick={() => fileRef.current?.click()}>
          导入 CSV/XLSX
        </button>
        <button type="button" className="bf-btn bf-btn-primary" onClick={() => setShowNew(v => !v)}>
          + 新增缺陷
        </button>
        <button
          type="button"
          className="bf-btn"
          onClick={async () => {
            const res = await api.triggerIndex(project.id)
            onNotify(`代码索引完成：新增/更新 ${res.indexed} 个文件，跳过 ${res.skipped} 个`)
          }}
        >
          重建代码索引
        </button>

        <input
          type="search"
          className="bf-input"
          style={{ marginLeft: 'auto', minWidth: 200 }}
          placeholder="搜索缺陷编号、标题或标签…"
          value={keyword}
          onChange={e => setKeyword(e.target.value)}
        />
      </div>

      <div className="bf-scroll">
        <div className="bf-pills" style={{ marginBottom: 14 }}>
          {[
            ['all', '全部'],
            ['idle', '待修复'],
            ['running', '修复中'],
            ['question', '待补充'],
            ['done', '已完成'],
            ['applied', '已应用'],
            ['failed', '失败'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`bf-pill${filter === key ? ' is-active' : ''}`}
              onClick={() => setFilter(key!)}
            >
              {label}
            </button>
          ))}
        </div>

        {showNew && (
          <div className="bf-setting-section" style={{ marginBottom: 16 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <input
                className="bf-input"
                placeholder="缺陷标题（必填）"
                value={newTitle}
                onChange={e => setNewTitle(e.target.value)}
              />
              <textarea
                className="bf-input"
                style={{ height: 80, padding: 10 }}
                placeholder="缺陷分析与复现步骤…"
                value={newAnalysis}
                onChange={e => setNewAnalysis(e.target.value)}
              />
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="bf-input"
                  style={{ flex: 1 }}
                  placeholder="标签（逗号分隔，例如 计价,报表）"
                  value={newTags}
                  onChange={e => setNewTags(e.target.value)}
                />
                <button type="button" className="bf-btn bf-btn-primary" onClick={() => void handleCreate()}>
                  保存缺陷
                </button>
                <button type="button" className="bf-btn" onClick={() => setShowNew(false)}>
                  取消
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="bf-bug-list">
          {filtered.length === 0 ? (
            <div style={{ padding: 36, textAlign: 'center', color: '#657791' }}>
              暂无缺陷记录，请点击「导入 CSV/XLSX」或「+ 新增缺陷」。
            </div>
          ) : (
            filtered.map(d => (
              <article key={d.id} className="bf-bug" data-status={d.latestStatus}>
                <div className="bf-bug-header">
                  <div>
                    <h3 className="bf-bug-title">
                      <span style={{ color: '#657791', marginRight: 8 }}>{d.externalId}</span>
                      {d.title}
                    </h3>
                    <div className="bf-bug-meta">
                      <StatusBadge status={d.latestStatus} />
                      {d.tags && <span>标签：{d.tags}</span>}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="bf-btn"
                      onClick={() => void handleStartOrOpen(d, false)}
                    >
                      会话详情
                    </button>
                    <button
                      type="button"
                      className="bf-btn bf-btn-primary"
                      onClick={() => void handleStartOrOpen(d, true)}
                    >
                      开始修复
                    </button>
                  </div>
                </div>
                {d.analysis && (
                  <p style={{ margin: '8px 0 0', color: '#50627c', fontSize: 13, whiteSpace: 'pre-wrap' }}>
                    {d.analysis.slice(0, 240)}
                  </p>
                )}
              </article>
            ))
          )}
        </div>
      </div>
    </>
  )
}
