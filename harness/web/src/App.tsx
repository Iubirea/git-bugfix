import React, { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from './api/client'
import { subscribeHarnessEvents } from './api/sse'
import { Sidebar } from './components/Sidebar'
import { ConversationPage } from './features/conversation/ConversationPage'
import { DefectListView } from './features/defects/DefectListView'
import { HomePage } from './features/projects/HomePage'
import { SettingsPanel } from './features/settings/SettingsPanel'
import { SkillsPanel } from './features/skills/SkillsPanel'
import { useUiStore } from './stores/uiStore'

export const App: React.FC = () => {
  const qc = useQueryClient()
  const { activeTab, activeProjectId, activeTaskId, setActiveProjectId, setActiveTaskId } = useUiStore()
  const [toast, setToast] = useState<string | null>(null)
  const [refreshingModels, setRefreshingModels] = useState(false)

  const notify = (msg: string): void => {
    setToast(msg)
    window.setTimeout(() => setToast(prev => (prev === msg ? null : prev)), 3500)
  }

  const projectsQuery = useQuery({
    queryKey: ['projects'],
    queryFn: api.listProjects,
  })

  const modelsQuery = useQuery({
    queryKey: ['models'],
    queryFn: api.getModels,
  })

  const projects = projectsQuery.data ?? []
  const activeProject = projects.find(p => p.id === activeProjectId) ?? null

  const defectsQuery = useQuery({
    queryKey: ['defects', activeProject?.id],
    queryFn: () => api.listDefects(activeProject!.id),
    enabled: Boolean(activeProject),
  })

  const skillsQuery = useQuery({
    queryKey: ['skills', activeProject?.id],
    queryFn: () => api.listSkills(activeProject!.id),
    enabled: Boolean(activeProject),
  })

  useEffect(() => {
    const unsubscribe = subscribeHarnessEvents(activeProject?.id ?? null, ev => {
      if (ev.type === 'models.catalog.updated') {
        void qc.invalidateQueries({ queryKey: ['models'] })
      } else if ('taskId' in ev && typeof ev.taskId === 'string' && ev.taskId) {
        void qc.invalidateQueries({ queryKey: ['task', ev.taskId] })
        if (activeProject) {
          void qc.invalidateQueries({ queryKey: ['defects', activeProject.id] })
        }
      }
    })
    return unsubscribe
  }, [activeProject?.id, qc])

  const handleRefreshModels = async (): Promise<void> => {
    setRefreshingModels(true)
    try {
      const updated = await api.refreshModels()
      qc.setQueryData(['models'], updated)
      notify(`模型目录已刷新：${updated.providers.length} 个厂商，${updated.models.length} 个模型`)
    } catch (err) {
      notify(err instanceof Error ? err.message : '刷新模型列表失败')
    } finally {
      setRefreshingModels(false)
    }
  }

  if (!activeProject) {
    return (
      <>
        <HomePage
          projects={projects}
          onSelectProject={proj => {
            void qc.invalidateQueries({ queryKey: ['projects'] })
            setActiveProjectId(proj.id)
          }}
          onError={notify}
        />
        {toast && <div className="bf-toast">{toast}</div>}
      </>
    )
  }

  const catalog = modelsQuery.data ?? {
    catalogVersion: 'init',
    defaultProviderId: 'openai',
    defaultModelId: 'gpt-5.4',
    providers: [],
    models: [],
    discoverySources: [],
  }

  return (
    <div className="bf-shell">
      {activeTaskId ? (
        <ConversationPage
          project={activeProject}
          taskId={activeTaskId}
          catalog={catalog}
          refreshingModels={refreshingModels}
          onRefreshModels={() => void handleRefreshModels()}
          onBack={() => setActiveTaskId(null)}
          onNotify={notify}
        />
      ) : (
        <>
          <Sidebar
            projects={projects}
            activeProject={activeProject}
            defectCount={defectsQuery.data?.length ?? activeProject.defectCount}
            skillCount={skillsQuery.data?.skills.length ?? 0}
            onAddProject={() => setActiveProjectId(null)}
          />

          <main className="bf-main">
            {activeTab === 'defects' && (
              <DefectListView
                project={activeProject}
                defects={defectsQuery.data ?? []}
                onRefresh={() => void qc.invalidateQueries({ queryKey: ['defects', activeProject.id] })}
                onOpenTask={setActiveTaskId}
                onNotify={notify}
              />
            )}

            {activeTab === 'skills' && (
              <SkillsPanel
                project={activeProject}
                data={skillsQuery.data}
                onRefresh={() => void qc.invalidateQueries({ queryKey: ['skills', activeProject.id] })}
                onNotify={notify}
              />
            )}

            {activeTab === 'settings' && (
              <SettingsPanel
                project={activeProject}
                catalog={catalog}
                onProjectUpdated={() => void qc.invalidateQueries({ queryKey: ['projects'] })}
                onModelsRefreshed={() => void handleRefreshModels()}
                onNotify={notify}
              />
            )}
          </main>
        </>
      )}

      {toast && <div className="bf-toast">{toast}</div>}
    </div>
  )
}
