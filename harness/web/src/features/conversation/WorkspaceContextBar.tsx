import React from 'react'

export interface WorkspaceContextBarProps {
  hostLabel?: string
  projectName: string
  branchName: string
  onSelectProject?: () => void
  onSelectBranch?: () => void
}

export const WorkspaceContextBar: React.FC<WorkspaceContextBarProps> = ({
  hostLabel = '此计算机',
  projectName,
  branchName,
  onSelectProject,
  onSelectBranch,
}) => (
  <div className="workspace-context-bar" aria-label="工作区上下文">
    <button type="button" className="workspace-ctx-btn" title="运行环境">
      <span aria-hidden="true">🖥</span>
      <span>{hostLabel}</span>
      <span className="composer-chevron" aria-hidden="true">▾</span>
    </button>

    <button
      type="button"
      className="workspace-ctx-btn"
      title={`当前项目：${projectName}`}
      onClick={onSelectProject}
    >
      <span aria-hidden="true">📁</span>
      <span>{projectName}</span>
      <span className="composer-chevron" aria-hidden="true">▾</span>
    </button>

    <button
      type="button"
      className="workspace-ctx-btn"
      title={`当前分支：${branchName}`}
      onClick={onSelectBranch}
    >
      <span aria-hidden="true">⑂</span>
      <span>{branchName || 'main'}</span>
      <span className="composer-chevron" aria-hidden="true">▾</span>
    </button>
  </div>
)
