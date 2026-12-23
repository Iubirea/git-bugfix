import React, { useRef, useState } from 'react'
import { api } from '../../api/client'
import type { ProjectView, SkillsResponse } from '../../api/types'

export interface SkillsPanelProps {
  project: ProjectView
  data: SkillsResponse | undefined
  onRefresh: () => void
  onNotify: (msg: string) => void
}

export const SkillsPanel: React.FC<SkillsPanelProps> = ({ project, data, onRefresh, onNotify }) => {
  const [sourceFilter, setSourceFilter] = useState<'all' | 'project' | 'user'>('all')
  const [keyword, setKeyword] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const settings = data?.settings ?? { mode: 'selected', enabled: [], excluded: [] }
  const skills = (data?.skills ?? []).filter(s => {
    if (sourceFilter === 'project' && !s.source.startsWith('project-')) return false
    if (sourceFilter === 'user' && s.source.startsWith('project-')) return false
    const q = keyword.trim().toLowerCase()
    if (!q) return true
    return s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q)
  })

  const toggleSkill = async (name: string, checked: boolean): Promise<void> => {
    const nextEnabled = checked
      ? Array.from(new Set([...settings.enabled, name]))
      : settings.enabled.filter(item => item !== name)
    await api.updateSkillSettings(project.id, { ...settings, mode: 'selected', enabled: nextEnabled })
    onRefresh()
  }

  return (
    <>
      <div className="bf-head">
        <strong>技能管理</strong>
        <button type="button" className="bf-btn" onClick={() => void api.rescanSkills(project.id).then(onRefresh)}>
          刷新技能
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".md,.zip"
          hidden
          onChange={async e => {
            const f = e.target.files?.[0]
            if (f) {
              try {
                await api.importSkill(project.id, f, 'project')
                onNotify(`已导入技能：${f.name}`)
                onRefresh()
              } catch (err) {
                onNotify(err instanceof Error ? err.message : '导入技能失败')
              }
            }
            e.target.value = ''
          }}
        />
        <button type="button" className="bf-btn bf-btn-dark" onClick={() => fileRef.current?.click()}>
          导入技能 (.md / .zip)
        </button>

        <input
          type="search"
          className="bf-input"
          style={{ marginLeft: 'auto' }}
          placeholder="搜索技能…"
          value={keyword}
          onChange={e => setKeyword(e.target.value)}
        />
      </div>

      <div className="bf-scroll">
        <div className="bf-pills" style={{ marginBottom: 14 }}>
          {([['all', '全部'], ['project', '项目技能'], ['user', '个人/全局技能']] as const).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              className={`bf-pill${sourceFilter === k ? ' is-active' : ''}`}
              onClick={() => setSourceFilter(k)}
            >
              {lbl}
            </button>
          ))}
        </div>

        <div className="bf-setting-section">
          {skills.length === 0 ? (
            <div style={{ color: '#657791', padding: 20 }}>未发现匹配的技能文件（SKILL.md）。</div>
          ) : (
            skills.map(s => {
              const checked = settings.mode === 'all' || settings.enabled.includes(s.name)
              return (
                <div key={`${s.source}:${s.name}:${s.path}`} className="bf-setting-row">
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer', flex: 1 }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={s.status === 'invalid' || s.status === 'shadowed'}
                      onChange={e => void toggleSkill(s.name, e.target.checked)}
                    />
                    <div>
                      <strong>{s.name}</strong>{' '}
                      <span className="bf-badge">{s.source}</span>{' '}
                      {s.status !== 'available' && <span className="bf-badge" data-tone="warn">{s.status}</span>}
                      <div style={{ fontSize: 12.5, color: '#50627c', marginTop: 3 }}>
                        {s.error ? `校验错误：${s.error}` : s.description || s.whenToUse}
                      </div>
                    </div>
                  </label>
                </div>
              )
            })
          )}
        </div>
      </div>
    </>
  )
}
