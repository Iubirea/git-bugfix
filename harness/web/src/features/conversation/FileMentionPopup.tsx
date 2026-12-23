import React from 'react'
import type { FileMentionItem } from '../../api/types'
import type { MentionPopupState } from './useFileMentions'

export interface FileMentionPopupProps {
  state: MentionPopupState
  onChoose: (item: FileMentionItem, expandDir?: boolean) => void
}

export const FileMentionPopup: React.FC<FileMentionPopupProps> = ({ state, onChoose }) => {
  if (!state.open) return null
  return (
    <div className="chat-suggestions" onMouseDown={e => e.preventDefault()}>
      <small>{state.mode === 'slash' ? '快捷操作' : '引用项目文件（↑↓ 选择，Enter 插入，Tab 展开目录）'}</small>
      <div role="listbox" aria-label="文件引用建议">
        {state.items.length === 0 ? (
          <div style={{ padding: '6px 10px', fontSize: 12, color: '#6b7280' }}>
            {state.loading ? '正在检索项目文件…' : '无匹配文件'}
          </div>
        ) : (
          state.items.map((item, idx) => (
            <button
              key={`${item.kind}:${item.path}`}
              type="button"
              role="option"
              aria-selected={idx === state.selectedIndex}
              onClick={() => onChoose(item, false)}
            >
              <span>{item.path}</span>
              <small>{state.mode === 'slash' ? '操作' : item.kind === 'dir' ? '目录' : '文件'}</small>
            </button>
          ))
        )}
      </div>
    </div>
  )
}
