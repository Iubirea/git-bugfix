export const REASONING_ORDER = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
] as const

export type ReasoningEffort = (typeof REASONING_ORDER)[number]

export const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  none: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最高',
  ultra: '极致',
  persistent: '持久',
}

export type DiscoverySource =
  | 'codex-local'
  | 'gemini-local'
  | 'claude-local'
  | 'continue-local'
  | 'opencode-local'
  | 'local-runtime'
  | 'platform-config'

export const SOURCE_BADGES: Record<DiscoverySource, string> = {
  'codex-local': '.codex',
  'gemini-local': '.gemini',
  'claude-local': '.claude',
  'continue-local': '.continue',
  'opencode-local': 'opencode',
  'local-runtime': '本地推理',
  'platform-config': '平台配置',
}

export interface ProviderCatalogItem {
  id: string
  displayName: string
  protocol: 'openai_chat' | 'openai_responses' | 'gemini' | 'anthropic'
  sources: readonly DiscoverySource[]
  authStatus: 'ready' | 'missing_key' | 'local_free'
  available?: boolean
  accountInfo?: string | null
  defaultModelId?: string | null
  modelCount: number
}

export interface ModelCatalogItem {
  id: string
  providerId: string
  providerName: string
  displayName: string
  source: DiscoverySource
  description?: string
  contextWindow: number
  available?: boolean
  supportedReasoningEfforts: readonly ReasoningEffort[]
  defaultReasoningEffort?: ReasoningEffort | null
}

/**
 * 判断厂商在当前环境是否已具备可用凭据/本地服务且存在可用模型。
 */
export function isProviderAvailable(provider: ProviderCatalogItem): boolean {
  if (typeof provider.available === 'boolean') return provider.available
  return (
    provider.modelCount > 0 &&
    (provider.authStatus === 'ready' ||
      (provider.authStatus === 'local_free' && provider.sources.includes('local-runtime')))
  )
}

/**
 * 过滤出会话窗口可展示的已支持厂商与模型（不支持或未认证的厂商/模型不展示）。
 */
export function filterAvailableCatalog(
  providers: readonly ProviderCatalogItem[],
  models: readonly ModelCatalogItem[],
): {
  providers: ProviderCatalogItem[]
  models: ModelCatalogItem[]
} {
  const availableProviders = providers.filter(isProviderAvailable)
  const providerIds = new Set(availableProviders.map(p => p.id))
  const availableModels = models.filter(
    m => (m.available !== false) && providerIds.has(m.providerId),
  )
  const providersWithModels = availableProviders.filter(p =>
    availableModels.some(m => m.providerId === p.id),
  )
  return {
    providers: providersWithModels,
    models: availableModels,
  }
}

/**
 * 切换模型厂商时，按「历史记忆 -> 厂商默认模型（如 .codex/.gemini 配置）-> 首个可用模型」选出目标模型。
 */
export function resolveProviderDefaultModel(
  provider: ProviderCatalogItem | undefined,
  models: readonly ModelCatalogItem[],
  rememberedModelByProvider?: Readonly<Record<string, string>>,
): ModelCatalogItem | undefined {
  if (!provider) return models[0]
  const scoped = models.filter(item => item.providerId === provider.id)
  if (scoped.length === 0) return undefined
  const rememberedId = rememberedModelByProvider?.[provider.id]
  if (rememberedId) {
    const remembered = scoped.find(item => item.id === rememberedId)
    if (remembered) return remembered
  }
  if (provider.defaultModelId) {
    const preferred = scoped.find(item => item.id === provider.defaultModelId)
    if (preferred) return preferred
  }
  return scoped[0]
}

/**
 * 根据所选模型解析当前有效的思考强度选项与兼容选中值（完全替代原 lib/reasoning.js 与滑块逻辑）。
 */
export function resolveModelReasoning(
  model: ModelCatalogItem | undefined,
  requested?: ReasoningEffort | '' | null,
): {
  options: readonly ReasoningEffort[]
  adjustable: boolean
  current: ReasoningEffort | ''
} {
  const options = model?.supportedReasoningEfforts ?? []
  if (options.length === 0) {
    return { options, adjustable: false, current: '' }
  }
  if (options.length === 1) {
    return { options, adjustable: false, current: options[0] ?? '' }
  }
  if (requested && options.includes(requested)) {
    return { options, adjustable: true, current: requested }
  }
  if (model?.defaultReasoningEffort && options.includes(model.defaultReasoningEffort)) {
    return { options, adjustable: true, current: model.defaultReasoningEffort }
  }
  if (requested) {
    const targetIdx = REASONING_ORDER.indexOf(requested)
    const nearest = options.reduce((prev, curr) =>
      Math.abs(REASONING_ORDER.indexOf(curr) - targetIdx) <
      Math.abs(REASONING_ORDER.indexOf(prev) - targetIdx)
        ? curr
        : prev,
    )
    return { options, adjustable: true, current: nearest }
  }
  return { options, adjustable: true, current: options[0] ?? '' }
}
