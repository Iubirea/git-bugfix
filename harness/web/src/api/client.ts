import type {
  CatalogResponse,
  DefectView,
  FileDiffEntry,
  FileMentionItem,
  ProjectView,
  SkillsResponse,
  TaskView,
} from './types'

const BASE = '/api/v1'

function authHeaders(): HeadersInit {
  const token = new URLSearchParams(window.location.search).get('token')
  return token ? { Authorization: `Bearer ${token}` } : {}
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  let resp: Response
  try {
    resp = await fetch(`${BASE}${path}`, {
      ...init,
      headers: {
        ...authHeaders(),
        ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
        ...(init?.headers ?? {}),
      },
    })
  } catch (err) {
    if (err instanceof TypeError) {
      throw new Error('无法连接到本地 Harness 后端服务，请确认服务仍在运行（可重新执行 start-harness.bat）')
    }
    throw err
  }
  if (!resp.ok) {
    let msg = `HTTP ${resp.status}`
    try {
      const err = (await resp.json()) as { detail?: { message?: string } | string }
      if (typeof err.detail === 'string') msg = err.detail
      else if (err.detail?.message) msg = err.detail.message
    } catch {
      // ignore non-json error body
    }
    throw new Error(msg)
  }
  return (await resp.json()) as T
}

export const api = {
  listProjects: (): Promise<ProjectView[]> => requestJson('/projects'),

  registerProject: (repoPath: string, name?: string): Promise<ProjectView> =>
    requestJson('/projects', { method: 'POST', body: JSON.stringify({ repoPath, name }) }),

  browseProjectFolder: (): Promise<{ path: string | null }> =>
    requestJson('/projects:browse', { method: 'POST' }),

  updateProjectSettings: (projectId: string, patch: Record<string, unknown>): Promise<ProjectView> =>
    requestJson(`/projects/${projectId}/settings`, { method: 'PATCH', body: JSON.stringify(patch) }),

  triggerIndex: (projectId: string): Promise<{ indexed: number; skipped: number; removed: number }> =>
    requestJson(`/projects/${projectId}/index`, { method: 'POST' }),

  listFileMentions: (
    projectId: string,
    q: string,
    taskId?: string,
    signal?: AbortSignal,
  ): Promise<{ items: FileMentionItem[] }> => {
    const params = new URLSearchParams({ q })
    if (taskId) params.set('taskId', taskId)
    return requestJson(`/projects/${projectId}/files/mentions?${params.toString()}`, { signal })
  },

  listDefects: (projectId: string): Promise<DefectView[]> => requestJson(`/projects/${projectId}/defects`),

  createDefect: (
    projectId: string,
    payload: { title: string; analysis?: string; tags?: string; externalId?: string },
  ): Promise<DefectView> =>
    requestJson(`/projects/${projectId}/defects`, { method: 'POST', body: JSON.stringify(payload) }),

  importDefects: (projectId: string, file: File): Promise<{ added: number; updated: number; removed: number }> => {
    const fd = new FormData()
    fd.append('file', file)
    return requestJson(`/projects/${projectId}/defects/import`, { method: 'POST', body: fd })
  },

  createTask: (
    defectId: string,
    payload: {
      diagnoseMode?: 'auto' | 'diagnose_first'
      providerId?: string
      modelId?: string
      reasoningEffort?: string
      autoRun?: boolean
    } = {},
  ): Promise<TaskView> =>
    requestJson(`/defects/${defectId}/tasks`, { method: 'POST', body: JSON.stringify(payload) }),

  getTask: (taskId: string): Promise<TaskView> => requestJson(`/tasks/${taskId}`),

  patchTaskSettings: (
    taskId: string,
    payload: {
      providerId?: string
      modelId?: string
      reasoningEffort?: string
      diagnoseMode?: 'auto' | 'diagnose_first'
    },
  ): Promise<TaskView> =>
    requestJson(`/tasks/${taskId}/settings`, { method: 'PATCH', body: JSON.stringify(payload) }),

  postTaskMessage: (
    taskId: string,
    payload: {
      text: string
      mentionedFiles: string[]
      files: readonly File[]
      mode?: string
      providerId?: string
      modelId?: string
      reasoningEffort?: string
    },
  ): Promise<TaskView> => {
    const fd = new FormData()
    fd.append('text', payload.text)
    fd.append('mentionedFiles', JSON.stringify(payload.mentionedFiles))
    fd.append('mode', payload.mode ?? 'continue')
    if (payload.providerId) fd.append('providerId', payload.providerId)
    if (payload.modelId) fd.append('modelId', payload.modelId)
    if (payload.reasoningEffort !== undefined) fd.append('reasoningEffort', payload.reasoningEffort)
    for (const f of payload.files) {
      fd.append('files', f, f.name)
    }
    return requestJson(`/tasks/${taskId}/messages`, { method: 'POST', body: fd })
  },

  stopTask: (taskId: string): Promise<TaskView> => requestJson(`/tasks/${taskId}/stop`, { method: 'POST' }),
  retryTask: (taskId: string): Promise<TaskView> => requestJson(`/tasks/${taskId}/retry`, { method: 'POST' }),
  applyTask: (taskId: string): Promise<TaskView> => requestJson(`/tasks/${taskId}/apply`, { method: 'POST' }),
  revertTask: (taskId: string): Promise<TaskView> => requestJson(`/tasks/${taskId}/revert`, { method: 'POST' }),
  discardTask: (taskId: string): Promise<TaskView> => requestJson(`/tasks/${taskId}/discard`, { method: 'POST' }),
  getTaskDiff: (taskId: string): Promise<FileDiffEntry[]> => requestJson(`/tasks/${taskId}/diff`),

  getModels: (): Promise<CatalogResponse> => requestJson('/models'),
  refreshModels: (): Promise<CatalogResponse> => requestJson('/models:refresh', { method: 'POST' }),
  updateModelKeys: (apiKeys: Record<string, string>): Promise<CatalogResponse> =>
    requestJson('/settings/models', { method: 'PUT', body: JSON.stringify({ apiKeys }) }),

  transcribeAudio: (blob: Blob, language = 'zh'): Promise<{ text: string }> => {
    const fd = new FormData()
    fd.append('file', blob, 'recording.webm')
    fd.append('language', language)
    return requestJson('/audio/transcriptions', { method: 'POST', body: fd })
  },

  listSkills: (projectId: string): Promise<SkillsResponse> => requestJson(`/projects/${projectId}/skills`),
  rescanSkills: (projectId: string): Promise<SkillsResponse> =>
    requestJson(`/projects/${projectId}/skills:rescan`, { method: 'POST' }),
  updateSkillSettings: (projectId: string, settings: SkillsResponse['settings']): Promise<ProjectView> =>
    requestJson(`/projects/${projectId}/skills/settings`, { method: 'PUT', body: JSON.stringify(settings) }),
  importSkill: (projectId: string, file: File, scope: 'project' | 'user' = 'project'): Promise<{ importedPath: string }> => {
    const fd = new FormData()
    fd.append('file', file)
    fd.append('scope', scope)
    return requestJson(`/projects/${projectId}/skills:import`, { method: 'POST', body: fd })
  },
}
