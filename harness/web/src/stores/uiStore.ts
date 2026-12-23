import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type ActiveTab = 'defects' | 'skills' | 'settings'
export type DiffLayout = 'side' | 'stack'

interface UiState {
  sidebarCollapsed: boolean
  activeTab: ActiveTab
  activeProjectId: string | null
  activeTaskId: string | null
  diffLayout: DiffLayout
  syncScroll: boolean
  rememberedModelByProvider: Record<string, string>
  toggleSidebar: () => void
  setActiveTab: (tab: ActiveTab) => void
  setActiveProjectId: (projectId: string | null) => void
  setActiveTaskId: (taskId: string | null) => void
  setDiffLayout: (layout: DiffLayout) => void
  setSyncScroll: (enabled: boolean) => void
  rememberProviderModel: (providerId: string, modelId: string) => void
}

export const useUiStore = create<UiState>()(
  persist(
    set => ({
      sidebarCollapsed: false,
      activeTab: 'defects',
      activeProjectId: null,
      activeTaskId: null,
      diffLayout: 'side',
      syncScroll: true,
      rememberedModelByProvider: {},
      toggleSidebar: () => set(s => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      setActiveTab: activeTab => set({ activeTab, activeTaskId: null }),
      setActiveProjectId: activeProjectId => set({ activeProjectId, activeTaskId: null }),
      setActiveTaskId: activeTaskId => set({ activeTaskId }),
      setDiffLayout: diffLayout => set({ diffLayout }),
      setSyncScroll: syncScroll => set({ syncScroll }),
      rememberProviderModel: (providerId, modelId) =>
        set(s => ({
          rememberedModelByProvider: { ...s.rememberedModelByProvider, [providerId]: modelId },
        })),
    }),
    {
      name: 'bugfix-harness-ui-v1',
    },
  ),
)
