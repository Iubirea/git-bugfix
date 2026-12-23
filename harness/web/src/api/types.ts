import type { ModelCatalogItem, ProviderCatalogItem, ReasoningEffort, DiscoverySource } from '../features/conversation/modelReasoning'

export type TaskStatus =
  | 'idle'
  | 'queued'
  | 'preparing'
  | 'running'
  | 'question'
  | 'done'
  | 'applied'
  | 'merged'
  | 'resolved'
  | 'conflict'
  | 'failed'
  | 'stopped'
  | 'discarded'

export interface ContextUsage {
  usedTokens: number
  maxTokens: number
  compactions: number
  cachedTokens?: number
}

export interface AttachmentView {
  id: string
  defectId: string
  taskId?: string | null
  scope: 'defect' | 'conversation'
  filename: string
  mimeType: string
  sizeBytes: number
}

export interface DefectView {
  id: string
  projectId: string
  externalId: string
  title: string
  analysis: string
  tags: string
  note: string
  url: string
  orderNo: number
  attachments: AttachmentView[]
  latestTaskId?: string | null
  latestStatus: TaskStatus
}

export interface FixResult {
  status: 'fixed' | 'needs_confirmation' | 'answered' | 'failed'
  cause: string
  change: string
  summary: string
  detail: string
  verification: string
  verificationVerdict: 'passed' | 'failed' | 'skipped' | 'partial'
  files: string[]
}

export interface ChatMessageView {
  id: string
  role: 'user' | 'assistant' | 'system' | 'step'
  text: string
  mentionedFiles: string[]
  attachments: AttachmentView[]
  meta: Record<string, unknown>
  createdAt: string
}

export interface FollowUpMessage {
  id: string
  taskId: string
  text: string
  mentionedFiles: string[]
  mode: 'queue' | 'steer'
  status: 'queued' | 'consumed' | 'cancelled'
}

export interface TaskView {
  id: string
  defectId: string
  projectId: string
  status: TaskStatus
  branch: string
  worktree: string
  baseBranch: string
  baseSha: string
  commitSha: string
  appliedCommitSha: string
  diagnoseMode: 'auto' | 'diagnose_first'
  selectedProvider: string
  selectedModel: string
  reasoningEffort: ReasoningEffort | ''
  contextUsage: ContextUsage
  pendingQuestion?: string | null
  result?: FixResult | null
  messages: ChatMessageView[]
  followUps: FollowUpMessage[]
  error?: string | null
  createdAt: string
  updatedAt: string
}

export interface ProjectView {
  id: string
  name: string
  repoRoot: string
  defaultBranch: string
  currentBranch: string
  branches: string[]
  settings: Record<string, unknown>
  activeTaskCount: number
  defectCount: number
  indexStatus: string
}

export interface DiscoverySourceStatus {
  source: DiscoverySource
  healthy: boolean
  stale: boolean
  modelCount: number
  error?: string | null
}

export interface CatalogResponse {
  catalogVersion: string
  defaultProviderId: string
  defaultModelId: string
  providers: ProviderCatalogItem[]
  models: ModelCatalogItem[]
  discoverySources: DiscoverySourceStatus[]
}

export interface FileMentionItem {
  path: string
  kind: 'file' | 'dir'
}

export interface DiffHunkLine {
  kind: 'context' | 'add' | 'del' | 'gap'
  oldLine?: number | null
  newLine?: number | null
  text: string
}

export interface FileDiffEntry {
  path: string
  status: string
  additions: number
  deletions: number
  binary: boolean
  isConflict: boolean
  oldContent?: string | null
  newContent?: string | null
  unifiedDiff: string
  lines: DiffHunkLine[]
}

export interface SkillItemView {
  name: string
  description: string
  whenToUse: string
  source: string
  path: string
  status: string
  error?: string | null
  shadowedBy?: string | null
}

export interface SkillsResponse {
  settings: {
    mode: 'off' | 'selected' | 'all'
    enabled: string[]
    pinnedWorkflow?: string | null
    excluded: string[]
  }
  skills: SkillItemView[]
}

export type HarnessSseEvent =
  | { type: 'models.catalog.updated'; catalogVersion: string; providersCount: number; modelsCount: number }
  | { type: 'task.context.updated'; taskId: string; contextUsage: ContextUsage }
  | { type: 'task.node.started'; taskId: string; node: string }
  | { type: 'task.node.finished'; taskId: string; node: string }
  | { type: 'task.question'; taskId: string; question: string }
  | { type: 'task.done'; taskId: string; result?: FixResult | null }
  | { type: 'task.failed'; taskId: string; error?: string }
  | { type: 'task.stopped'; taskId: string }
  | { type: string; taskId?: string; [key: string]: unknown }
