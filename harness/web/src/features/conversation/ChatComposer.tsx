import React, { useMemo, useRef } from 'react'
import { AttachmentBar } from './AttachmentBar'
import { ContextUsageIndicator, type ContextUsage } from './ContextUsageIndicator'
import { ExecutionModeDropdown, type ExecutionMode } from './ExecutionModeDropdown'
import { FileMentionPopup } from './FileMentionPopup'
import { ModelEffortDropdown } from './ModelEffortDropdown'
import { ProviderDropdown } from './ProviderDropdown'
import { VoiceInputButton } from './VoiceInputButton'
import { WorkspaceContextBar } from './WorkspaceContextBar'
import {
  type ModelCatalogItem,
  type ProviderCatalogItem,
  type ReasoningEffort,
  filterAvailableCatalog,
  resolveModelReasoning,
  resolveProviderDefaultModel,
} from './modelReasoning'
import { useFileMentions } from './useFileMentions'
import { useVoiceInput } from './useVoiceInput'

export interface ChatComposerProps {
  projectId: string
  projectName: string
  branchName: string
  taskId: string
  running: boolean
  draft: string
  files: readonly File[]
  providers: readonly ProviderCatalogItem[]
  models: readonly ModelCatalogItem[]
  providerId: string
  modelId: string
  reasoningEffort: ReasoningEffort | ''
  rememberedModelByProvider?: Readonly<Record<string, string>>
  refreshingModels?: boolean
  executionMode: ExecutionMode
  contextUsage: ContextUsage
  showContextUsage: boolean
  sending: boolean
  onDraftChange: (value: string) => void
  onAddFiles: (incoming: FileList | File[]) => void
  onRemoveFile: (index: number) => void
  onModelEffortChange: (next: {
    providerId: string
    modelId: string
    reasoningEffort: ReasoningEffort | ''
  }) => void
  onExecutionModeChange: (mode: ExecutionMode) => void
  onSwitchProject?: () => void
  onSwitchBranch?: () => void
  onRefreshModels?: () => void
  onError: (message: string) => void
  onSend: (overrideFollowUpMode?: boolean) => void
  onStop: () => void
}

export const ChatComposer: React.FC<ChatComposerProps> = props => {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const filePickerRef = useRef<HTMLInputElement>(null)

  const voice = useVoiceInput({
    inputRef: textareaRef,
    onInsert: props.onDraftChange,
    onError: props.onError,
  })

  const mentions = useFileMentions({
    projectId: props.projectId,
    taskId: props.taskId,
    inputRef: textareaRef,
    draft: props.draft,
    disabled: props.sending || voice.listening,
    onDraftChange: props.onDraftChange,
  })

  const visibleCatalog = useMemo(
    () => filterAvailableCatalog(props.providers, props.models),
    [props.providers, props.models],
  )

  const selectedModel =
    visibleCatalog.models.find(m => m.providerId === props.providerId && m.id === props.modelId) ??
    visibleCatalog.models.find(m => m.id === props.modelId)
  const effectiveUsage: ContextUsage = {
    ...props.contextUsage,
    maxTokens: selectedModel?.contextWindow ?? props.contextUsage.maxTokens,
  }
  const hasPayload = props.draft.trim().length > 0 || props.files.length > 0

  const handleProviderChange = (nextProviderId: string): void => {
    const nextProvider = visibleCatalog.providers.find(p => p.id === nextProviderId)
    const nextModel = resolveProviderDefaultModel(
      nextProvider,
      visibleCatalog.models,
      props.rememberedModelByProvider,
    )
    const nextReasoning = resolveModelReasoning(nextModel, props.reasoningEffort)
    props.onModelEffortChange({
      providerId: nextProviderId,
      modelId: nextModel?.id ?? '',
      reasoningEffort: nextReasoning.current,
    })
  }

  return (
    <div className={`chat-composer-tray${props.running ? ' chat-composer-tray--compact' : ''}`}>
      {!props.running && (
        <WorkspaceContextBar
          hostLabel="此计算机"
          projectName={props.projectName}
          branchName={props.branchName}
          onSelectProject={props.onSwitchProject}
          onSelectBranch={props.onSwitchBranch}
        />
      )}

      <div
        className="chat-composer-card"
        onDragOver={e => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault()
        }}
        onDrop={e => {
          if (e.dataTransfer.files.length > 0) {
            e.preventDefault()
            props.onAddFiles(e.dataTransfer.files)
          }
        }}
        onPaste={e => {
          if (e.clipboardData.files.length > 0) {
            e.preventDefault()
            props.onAddFiles(e.clipboardData.files)
          }
        }}
      >
        <AttachmentBar files={props.files} disabled={props.sending} onRemove={props.onRemoveFile} />
        <textarea
          ref={textareaRef}
          className="composer-textarea"
          rows={2}
          maxLength={4000}
          readOnly={props.sending || voice.listening}
          placeholder="随心输入，@ 引用文件，/ 选择操作"
          value={props.draft}
          {...mentions.ariaProps}
          onSelect={mentions.trackCaret}
          onClick={mentions.trackCaret}
          onBlur={mentions.close}
          onChange={e => {
            props.onDraftChange(e.target.value)
            mentions.trackCaret(e)
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            mentions.onKeyDown(e)
            if (!e.defaultPrevented && e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              if (hasPayload) props.onSend(e.ctrlKey || e.metaKey)
            }
          }}
        />
        <FileMentionPopup state={mentions.popupState} onChoose={mentions.choose} />

        {voice.listening && (
          <div className="voice-status-bar">正在聆听… {voice.interimText}</div>
        )}

        <div className="chat-controls">
          <input
            ref={filePickerRef}
            type="file"
            multiple
            hidden
            disabled={props.sending}
            onChange={e => {
              if (e.target.files) props.onAddFiles(e.target.files)
              e.target.value = ''
            }}
          />
          <button
            type="button"
            className="composer-plus-btn"
            aria-label="选择文件"
            title="选择本地文件（支持拖拽与粘贴，单次最多 20 MiB）"
            disabled={props.sending}
            onClick={() => filePickerRef.current?.click()}
          >
            +
          </button>

          <ProviderDropdown
            providers={visibleCatalog.providers}
            providerId={props.providerId}
            disabled={props.sending}
            refreshing={props.refreshingModels ?? false}
            onRefresh={props.onRefreshModels}
            onChange={handleProviderChange}
          />

          <ModelEffortDropdown
            providerId={props.providerId}
            models={visibleCatalog.models}
            modelId={props.modelId}
            effort={props.reasoningEffort}
            disabled={props.sending}
            onRefresh={props.onRefreshModels}
            onChange={props.onModelEffortChange}
          />

          <span className="chat-spacer" />

          {props.showContextUsage && (
            <ContextUsageIndicator
              usage={effectiveUsage}
              modelLabel={selectedModel ? `${selectedModel.providerName} · ${selectedModel.displayName}` : undefined}
            />
          )}

          <ExecutionModeDropdown
            mode={props.executionMode}
            locked={props.running}
            disabled={props.sending}
            onChange={props.onExecutionModeChange}
          />

          <VoiceInputButton
            listening={voice.listening}
            transcribing={voice.transcribing}
            disabled={props.sending}
            onToggle={voice.toggle}
          />

          {props.running && !hasPayload ? (
            <button
              type="button"
              className="composer-stop-circle"
              disabled={props.sending}
              aria-label="停止当前运行"
              title="暂停 / 停止当前运行"
              onClick={props.onStop}
            >
              <span className="composer-stop-square" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              className={`composer-primary-circle${hasPayload ? ' is-ready' : ''}`}
              disabled={props.sending || !hasPayload}
              aria-label="发送"
              title={hasPayload ? '发送 (Enter)' : '输入内容后发送'}
              onClick={() => {
                if (hasPayload) props.onSend(false)
              }}
            >
              <svg
                className="composer-send-icon"
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M8 12.5V3.5M8 3.5L4 7.5M8 3.5L12 7.5"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
