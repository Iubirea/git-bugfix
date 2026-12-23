import React, { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../api/client'
import type { CatalogResponse, ProjectView } from '../../api/types'
import { StatusBadge } from '../../components/StatusBadge'
import { useUiStore } from '../../stores/uiStore'
import { ReviewPanel } from '../review/ReviewPanel'
import { ChatComposer } from './ChatComposer'
import type { ExecutionMode } from './ExecutionModeDropdown'
import {
  type ReasoningEffort,
  filterAvailableCatalog,
  resolveModelReasoning,
  resolveProviderDefaultModel,
} from './modelReasoning'
import { extractMentionedFiles } from './useFileMentions'

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024
const MAX_ATTACHMENTS = 12

export interface ConversationPageProps {
  project: ProjectView
  taskId: string
  catalog: CatalogResponse
  refreshingModels: boolean
  onRefreshModels: () => void
  onBack: () => void
  onNotify: (msg: string) => void
}

export const ConversationPage: React.FC<ConversationPageProps> = ({
  project,
  taskId,
  catalog,
  refreshingModels,
  onRefreshModels,
  onBack,
  onNotify,
}) => {
  const qc = useQueryClient()
  const { rememberedModelByProvider, rememberProviderModel } = useUiStore()
  const [draft, setDraft] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [sending, setSending] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)

  const taskQuery = useQuery({
    queryKey: ['task', taskId],
    queryFn: () => api.getTask(taskId),
    refetchInterval: query => {
      const st = query.state.data?.status
      return st && ['queued', 'preparing', 'running'].includes(st) ? 2500 : false
    },
  })

  const diffQuery = useQuery({
    queryKey: ['task-diff', taskId],
    queryFn: () => api.getTaskDiff(taskId),
    enabled: reviewOpen,
  })

  const task = taskQuery.data
  const availableCatalog = useMemo(
    () => filterAvailableCatalog(catalog.providers, catalog.models),
    [catalog.providers, catalog.models],
  )
  const fallbackProvider =
    availableCatalog.providers.find(p => p.id === catalog.defaultProviderId) ?? availableCatalog.providers[0]
  const fallbackModel = resolveProviderDefaultModel(
    fallbackProvider,
    availableCatalog.models,
    rememberedModelByProvider,
  )

  const [providerId, setProviderId] = useState(fallbackProvider?.id ?? '')
  const [modelId, setModelId] = useState(fallbackModel?.id ?? '')
  const [effort, setEffort] = useState<ReasoningEffort | ''>('')
  const [mode, setMode] = useState<ExecutionMode>('auto')

  useEffect(() => {
    if (!task) return
    const taskProvAvailable = availableCatalog.providers.some(p => p.id === task.selectedProvider)
    const taskModelAvailable = availableCatalog.models.some(
      m => m.providerId === task.selectedProvider && m.id === task.selectedModel,
    )
    if (taskProvAvailable && taskModelAvailable) {
      setProviderId(task.selectedProvider)
      setModelId(task.selectedModel)
      setEffort(task.reasoningEffort)
    } else if (fallbackProvider && fallbackModel) {
      const nextEffort = resolveModelReasoning(fallbackModel, task.reasoningEffort).current
      setProviderId(fallbackProvider.id)
      setModelId(fallbackModel.id)
      setEffort(nextEffort)
      if (!['queued', 'preparing', 'running'].includes(task.status)) {
        void api
          .patchTaskSettings(taskId, {
            providerId: fallbackProvider.id,
            modelId: fallbackModel.id,
            reasoningEffort: nextEffort,
          })
          .then(() => void qc.invalidateQueries({ queryKey: ['task', taskId] }))
          .catch(() => undefined)
      }
    } else {
      setProviderId('')
      setModelId('')
      setEffort('')
    }
    setMode(task.diagnoseMode)
  }, [
    task?.id,
    task?.selectedProvider,
    task?.selectedModel,
    task?.reasoningEffort,
    task?.diagnoseMode,
    task?.status,
    availableCatalog.providers,
    availableCatalog.models,
    fallbackProvider?.id,
    fallbackModel?.id,
    taskId,
    qc,
  ])

  const running = Boolean(task && ['queued', 'preparing', 'running'].includes(task.status))

  const handleAddFiles = (incoming: FileList | File[]): void => {
    const list = Array.from(incoming)
    const next = [...files]
    for (const f of list) {
      if (f.size === 0) {
        onNotify(`文件 ${f.name} 为空，已忽略`)
        continue
      }
      if (next.length >= MAX_ATTACHMENTS) {
        onNotify(`最多添加 ${MAX_ATTACHMENTS} 个附件`)
        break
      }
      next.push(f)
    }
    const totalBytes = next.reduce((acc, item) => acc + item.size, 0)
    if (totalBytes > MAX_UPLOAD_BYTES) {
      onNotify('单次上传附件合计大小不能超过 20 MiB')
      return
    }
    setFiles(next)
  }

  const handleModelEffortChange = async (next: {
    providerId: string
    modelId: string
    reasoningEffort: ReasoningEffort | ''
  }): Promise<void> => {
    setProviderId(next.providerId)
    setModelId(next.modelId)
    setEffort(next.reasoningEffort)
    if (next.providerId && next.modelId) {
      rememberProviderModel(next.providerId, next.modelId)
    }
    try {
      await api.patchTaskSettings(taskId, {
        providerId: next.providerId,
        modelId: next.modelId,
        reasoningEffort: next.reasoningEffort,
      })
      void qc.invalidateQueries({ queryKey: ['task', taskId] })
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存会话模型失败')
    }
  }

  const handleSend = async (overrideFollowUpMode = false): Promise<void> => {
    if (!draft.trim() && files.length === 0) return
    setSending(true)
    try {
      const mentionedFiles = extractMentionedFiles(draft)
      const sendMode = running ? (overrideFollowUpMode ? 'steer' : 'queue') : 'continue'
      await api.postTaskMessage(taskId, {
        text: draft,
        mentionedFiles,
        files,
        mode: sendMode,
        providerId,
        modelId,
        reasoningEffort: effort,
      })
      setDraft('')
      setFiles([])
      await qc.invalidateQueries({ queryKey: ['task', taskId] })
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '发送消息失败')
    } finally {
      setSending(false)
    }
  }

  return (
    <section className={`bf-chat${reviewOpen ? ' reviewing' : ''}`}>
      <header>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button type="button" className="chat-back" onClick={onBack}>
            ← 返回缺陷列表
          </button>
          <strong>会话 {taskId.slice(0, 8)}</strong>
          {task && <StatusBadge status={task.status} />}
          {task?.branch && <span className="bf-badge">⑂ {task.branch}</span>}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {task?.status === 'done' && (
            <button
              type="button"
              className="bf-btn bf-btn-primary"
              onClick={async () => {
                try {
                  await api.applyTask(taskId)
                  onNotify('已成功应用到本地分支')
                  void qc.invalidateQueries({ queryKey: ['task', taskId] })
                } catch (err) {
                  onNotify(err instanceof Error ? err.message : '应用失败')
                }
              }}
            >
              应用补丁
            </button>
          )}
          <button
            type="button"
            className="bf-btn"
            aria-expanded={reviewOpen}
            onClick={() => setReviewOpen(v => !v)}
          >
            {reviewOpen ? '收起代码复核' : '展开代码复核'}
          </button>
        </div>
      </header>

      <div className="chat-log">
        {task?.pendingQuestion && (
          <div className="bf-setting-section" style={{ borderColor: '#f59e0b', background: '#fffbeb' }}>
            <strong>待补充确认：</strong>
            <div style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>{task.pendingQuestion}</div>
          </div>
        )}

        {task?.messages.length === 0 && !task.result && (
          <div style={{ textAlign: 'center', padding: 48, color: '#657791' }}>
            在下方输入补充说明、使用 <code>@</code> 引用项目文件、或选择模型厂商后开始对话修复。
          </div>
        )}

        {task?.messages.map(m => (
          <div key={m.id} className={`chat-message ${m.role === 'user' ? 'chat-user' : ''}`}>
            <div>{m.text}</div>
            {m.mentionedFiles.length > 0 && (
              <div style={{ marginTop: 6 }}>
                {m.mentionedFiles.map(fp => (
                  <span key={fp} className="bf-file-chip" onClick={() => setReviewOpen(true)}>
                    @{fp}
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}

        {task?.result && (
          <div className="bf-setting-section">
            <strong>修复结论：{task.result.summary}</strong>
            {task.result.cause && <p><b>根因：</b>{task.result.cause}</p>}
            {task.result.change && <p><b>修改：</b>{task.result.change}</p>}
            {task.result.verification && <p><b>验证：</b>{task.result.verification}</p>}
            {task.result.files.length > 0 && (
              <div>
                <b>修改文件：</b>
                {task.result.files.map(f => (
                  <span key={f} className="bf-file-chip" onClick={() => setReviewOpen(true)}>
                    {f}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {task?.error && (
          <div className="bf-setting-section" style={{ borderColor: '#be3149', color: '#be3149' }}>
            错误：{task.error}
          </div>
        )}
      </div>

      <div className="chat-composer-wrap">
        <ChatComposer
          projectId={project.id}
          projectName={project.name}
          branchName={task?.branch || project.currentBranch}
          taskId={taskId}
          running={running}
          draft={draft}
          files={files}
          providers={availableCatalog.providers}
          models={availableCatalog.models}
          providerId={providerId}
          modelId={modelId}
          reasoningEffort={effort}
          rememberedModelByProvider={rememberedModelByProvider}
          refreshingModels={refreshingModels}
          executionMode={mode}
          contextUsage={task?.contextUsage ?? { usedTokens: 0, maxTokens: 200000, compactions: 0 }}
          showContextUsage={project.settings.showContextUsage !== false}
          sending={sending}
          onDraftChange={setDraft}
          onAddFiles={handleAddFiles}
          onRemoveFile={idx => setFiles(prev => prev.filter((_, i) => i !== idx))}
          onModelEffortChange={next => void handleModelEffortChange(next)}
          onExecutionModeChange={async nextMode => {
            setMode(nextMode)
            try {
              await api.patchTaskSettings(taskId, { diagnoseMode: nextMode })
              void qc.invalidateQueries({ queryKey: ['task', taskId] })
            } catch (err) {
              onNotify(err instanceof Error ? err.message : '保存执行模式失败')
            }
          }}
          onRefreshModels={onRefreshModels}
          onError={onNotify}
          onSend={override => void handleSend(override)}
          onStop={async () => {
            await api.stopTask(taskId)
            void qc.invalidateQueries({ queryKey: ['task', taskId] })
          }}
        />
      </div>

      {reviewOpen && (
        <ReviewPanel
          diffs={diffQuery.data ?? []}
          loading={diffQuery.isLoading}
          canApply={task?.status === 'done'}
          onApply={async () => {
            await api.applyTask(taskId)
            onNotify('补丁已应用')
            void qc.invalidateQueries({ queryKey: ['task', taskId] })
          }}
        />
      )}
    </section>
  )
}
