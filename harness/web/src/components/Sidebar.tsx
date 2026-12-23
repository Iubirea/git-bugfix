import React from 'react'
import type { ProjectView } from '../api/types'
import { type ActiveTab, useUiStore } from '../stores/uiStore'

export interface SidebarProps {
  projects: readonly ProjectView[]
  activeProject: ProjectView
  defectCount: number
  skillCount: number
  onAddProject: () => void
}

export const Sidebar: React.FC<SidebarProps> = ({
  projects,
  activeProject,
  defectCount,
  skillCount,
  onAddProject,
}) => {
  const { sidebarCollapsed, toggleSidebar, activeTab, setActiveTab, setActiveProjectId } = useUiStore()

  const navItems: { id: ActiveTab; label: string; icon: string; count?: number }[] = [
    { id: 'defects', label: '缺陷修复', icon: '🛠', count: defectCount },
    { id: 'skills', label: '技能', icon: '🧩', count: skillCount },
    { id: 'settings', label: '设置', icon: '⚙' },
  ]

  return (
    <aside className={`bf-sidebar${sidebarCollapsed ? ' is-collapsed' : ''}`}>
      <div className="bf-sidebar-brand">
        {!sidebarCollapsed && <span>Git Bugfix</span>}
        <button
          type="button"
          className="bf-btn"
          style={{ height: 26, padding: '0 7px' }}
          title={sidebarCollapsed ? '展开侧栏' : '折叠侧栏'}
          onClick={toggleSidebar}
        >
          {sidebarCollapsed ? '»' : '«'}
        </button>
      </div>

      <nav className="bf-nav" aria-label="主导航">
        {navItems.map(item => (
          <button
            key={item.id}
            type="button"
            className={`bf-nav-btn${activeTab === item.id ? ' is-active' : ''}`}
            onClick={() => setActiveTab(item.id)}
          >
            <span>
              {item.icon} {!sidebarCollapsed && item.label}
            </span>
            {!sidebarCollapsed && item.count !== undefined && (
              <span className="bf-nav-count">{item.count}</span>
            )}
          </button>
        ))}
      </nav>

      {!sidebarCollapsed && (
        <div className="bf-sidebar-projects">
          <div className="bf-sidebar-section-title">
            <span>本地项目</span>
            <button type="button" className="bf-btn" style={{ height: 22, padding: '0 6px', fontSize: 12 }} onClick={onAddProject}>
              + 添加
            </button>
          </div>
          {projects.map(proj => (
            <button
              key={proj.id}
              type="button"
              className={`bf-nav-btn${proj.id === activeProject.id ? ' is-active' : ''}`}
              title={proj.repoRoot}
              onClick={() => setActiveProjectId(proj.id)}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                📁 {proj.name}
              </span>
              {proj.activeTaskCount > 0 && <span className="bf-nav-count">{proj.activeTaskCount}</span>}
            </button>
          ))}
        </div>
      )}
    </aside>
  )
}
