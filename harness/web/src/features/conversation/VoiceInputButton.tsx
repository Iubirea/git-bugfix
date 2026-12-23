import React from 'react'

export interface VoiceInputButtonProps {
  listening: boolean
  transcribing: boolean
  disabled?: boolean
  onToggle: () => void
}

export const VoiceInputButton: React.FC<VoiceInputButtonProps> = ({
  listening,
  transcribing,
  disabled = false,
  onToggle,
}) => (
  <button
    type="button"
    className={`composer-mic-btn${listening ? ' is-listening' : ''}${transcribing ? ' is-transcribing' : ''}`}
    disabled={disabled || transcribing}
    aria-pressed={listening}
    aria-label={listening ? '停止语音录入' : '语音录入'}
    title={transcribing ? '正在转写语音…' : listening ? '点击停止语音录入' : '语音录入（不自动发送）'}
    onClick={onToggle}
  >
    <svg
      className="composer-mic-icon"
      width="18"
      height="18"
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
    >
      <rect
        x="7.25"
        y="2.75"
        width="5.5"
        height="8.5"
        rx="2.75"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M4.75 9.75a5.25 5.25 0 0 0 10.5 0"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <path
        d="M10 15v2.25"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  </button>
)
