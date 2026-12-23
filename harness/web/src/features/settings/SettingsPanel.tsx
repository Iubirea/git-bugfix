import React, { useState } from 'react'
import { api } from '../../api/client'
import type { CatalogResponse, ProjectView } from '../../api/types'
import { SOURCE_BADGES } from '../conversation/modelReasoning'

export interface SettingsPanelProps {
  project: ProjectView
  catalog: CatalogResponse
  onProjectUpdated: () => void
  onModelsRefreshed: () => void
  onNotify: (msg: string) => void
}

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  project,
  catalog,
  onProjectUpdated,
  onModelsRefreshed,
  onNotify,
}) => {
  const [defaultBranch, setDefaultBranch] = useState(project.defaultBranch)
  const [commitTemplate, setCommitTemplate] = useState(
    String(project.settings.commitTemplate ?? 'fix({id}): {title}'),
  )
  const [showContextUsage, setShowContextUsage] = useState(project.settings.showContextUsage !== false)
  const [apiKeyDrafts, setApiKeyDrafts] = useState<Record<string, string>>({})

  const handleSaveProject = async (): Promise<void> => {
    await api.updateProjectSettings(project.id, {
      defaultBranch,
      commitTemplate,
      showContextUsage,
    })
    onProjectUpdated()
    onNotify('项目设置已保存')
  }

  const handleSaveKeys = async (): Promise<void> => {
    const nonEmpty: Record<string, string> = {}
    for (const [k, v] of Object.entries(apiKeyDrafts)) {
      if (v.trim()) nonEmpty[k] = v.trim()
    }
    if (Object.keys(nonEmpty).length === 0) return
    await api.updateModelKeys(nonEmpty)
    setApiKeyDrafts({})
    onModelsRefreshed()
    onNotify('厂商 API Key 已更新（只写不读）')
  }

  return (
    <>
      <div className="bf-head">
        <strong>工作台设置</strong>
        <button type="button" className="bf-btn bf-btn-primary" onClick={() => void handleSaveProject()}>
          保存设置
        </button>
      </div>

      <div className="bf-scroll">
        <div className="bf-setting-section">
          <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>项目与编辑器</h3>
          <div className="bf-setting-row">
            <div>
              <b>基线分支</b>
              <div style={{ fontSize: 12, color: '#657791' }}>创建修复 worktree 与应用补丁的目标分支</div>
            </div>
            <select
              className="bf-select"
              value={defaultBranch}
              onChange={e => setDefaultBranch(e.target.value)}
            >
              {project.branches.map(b => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>

          <div className="bf-setting-row">
            <div>
              <b>提交信息模板</b>
              <div style={{ fontSize: 12, color: '#657791' }}>支持 {'{id}'}、{'{title}'}、{'{summary}'}</div>
            </div>
            <input
              className="bf-input"
              style={{ width: 280 }}
              value={commitTemplate}
              onChange={e => setCommitTemplate(e.target.value)}
            />
          </div>

          <div className="bf-setting-row">
            <div>
              <b>显示上下文使用情况</b>
              <div style={{ fontSize: 12, color: '#657791' }}>在会话详情页底部展示单轮上下文窗口环形进度</div>
            </div>
            <input
              type="checkbox"
              checked={showContextUsage}
              onChange={e => setShowContextUsage(e.target.checked)}
            />
          </div>
        </div>

        <div className="bf-setting-section">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>多源动态模型厂商与密钥</h3>
            <button type="button" className="bf-btn" onClick={onModelsRefreshed}>
              ↻ 重新扫描 .codex / .gemini / Ollama
            </button>
          </div>

          {catalog.providers.map(p => (
            <div key={p.id} className="bf-setting-row">
              <div>
                <strong>{p.displayName}</strong>{' '}
                <span className="bf-badge">{p.modelCount} 模型</span>{' '}
                <span className="bf-badge">
                  {p.sources.map(s => SOURCE_BADGES[s]).join(' / ')}
                </span>
                <div style={{ fontSize: 12, color: '#657791', marginTop: 3 }}>
                  状态：
                  {p.authStatus === 'ready'
                    ? `已就绪${p.accountInfo ? `（${p.accountInfo}）` : ''}`
                    : p.authStatus === 'local_free'
                      ? `本地免密${p.accountInfo ? `（${p.accountInfo}）` : ''}`
                      : '待配置 API Key'}
                </div>
              </div>
              {p.authStatus !== 'local_free' && (
                <input
                  type="password"
                  className="bf-input"
                  style={{ width: 240 }}
                  placeholder={`输入 ${p.displayName} API Key…`}
                  value={apiKeyDrafts[p.id] ?? ''}
                  onChange={e => setApiKeyDrafts(prev => ({ ...prev, [p.id]: e.target.value }))}
                />
              )}
            </div>
          ))}

          <div style={{ marginTop: 12, textAlign: 'right' }}>
            <button type="button" className="bf-btn bf-btn-primary" onClick={() => void handleSaveKeys()}>
              保存厂商密钥
            </button>
          </div>
        </div>
      </div>
    </>
  )
}
