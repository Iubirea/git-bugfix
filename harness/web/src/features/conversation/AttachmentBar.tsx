import React from 'react'
import { formatBytes } from './contextUsage'

export interface AttachmentBarProps {
  files: readonly File[]
  disabled?: boolean
  onRemove: (index: number) => void
}

export const AttachmentBar: React.FC<AttachmentBarProps> = ({ files, disabled = false, onRemove }) => {
  if (files.length === 0) return null
  return (
    <div className="chat-files" aria-label="待发送附件">
      {files.map((file, idx) => (
        <span key={`${file.name}-${file.size}-${idx}`} className="chat-file-pill">
          <span aria-hidden="true">{file.type.startsWith('image/') ? '🖼' : '📎'}</span>
          <span>
            {file.name} ({formatBytes(file.size)})
          </span>
          <button
            type="button"
            disabled={disabled}
            aria-label={`移除 ${file.name}`}
            onClick={() => onRemove(idx)}
          >
            ×
          </button>
        </span>
      ))}
    </div>
  )
}
