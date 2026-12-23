import React, { useState } from 'react'
import { api } from '../../api/client'
import type { ProjectView } from '../../api/types'

export interface HomePageProps {
  projects: readonly ProjectView[]
  onSelectProject: (project: ProjectView) => void
  onError: (message: string) => void
}

export const HomePage: React.FC<HomePageProps> = ({ projects, onSelectProject, onError }) => {
  const [repoPath, setRepoPath] = useState('')
  const [loading, setLoading] = useState(false)

  const handleOpen = async (path: string): Promise<void> => {
    const trimmed = path.trim()
    if (!trimmed) return
    setLoading(true)
    try {
      const proj = await api.registerProject(trimmed)
      onSelectProject(proj)
    } catch (err) {
      onError(err instanceof Error ? err.message : '打开项目失败')
    } finally {
      setLoading(false)
    }
  }

  const handleBrowse = async (): Promise<void> => {
    try {
      const res = await api.browseProjectFolder()
      if (res.path) {
        setRepoPath(res.path)
        await handleOpen(res.path)
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : '无法打开文件夹选择框')
    }
  }

  return (
    <div className="web-home">
      <div className="project-form">
        <h2 style={{ margin: '0 0 8px' }}>Git Bugfix · 缺陷修复台</h2>
        <p style={{ margin: '0 0 16px', color: '#526680', fontSize: 13 }}>
          打开一个已包含至少一次提交的本地 Git 仓库，即可导入缺陷并启动自动化修复。
        </p>

        <form
          onSubmit={e => {
            e.preventDefault()
            void handleOpen(repoPath)
          }}
        >
          <input
            type="text"
            placeholder="粘贴本地 Git 仓库路径，例如 E:\Develop\my-repo"
            value={repoPath}
            disabled={loading}
            onChange={e => setRepoPath(e.target.value)}
          />
          <button type="submit" className="bf-btn bf-btn-primary" disabled={loading || !repoPath.trim()}>
            {loading ? '打开中…' : '打开项目'}
          </button>
        </form>

        <button type="button" className="browse-project" onClick={() => void handleBrowse()}>
          📁 从系统文件夹选择…
        </button>

        {projects.length > 0 && (
          <div className="recent-projects">
            <div style={{ fontSize: 12, color: '#50627c', marginBottom: 8 }}>最近打开的项目（{projects.length}）</div>
            {projects.slice(0, 12).map(proj => (
              <button
                key={proj.id}
                type="button"
                className="recent-item"
                onClick={() => onSelectProject(proj)}
              >
                <span>
                  <b style={{ display: 'block' }}>{proj.name}</b>
                  <small style={{ color: '#62758f' }}>{proj.repoRoot}</small>
                </span>
                <span className="bf-badge">{proj.currentBranch}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
