export function formatTokens(count: number): string {
  const n = Math.max(0, Math.round(count))
  if (n < 1000) return String(n)
  if (n < 1_000_000) {
    const k = n / 1000
    return k >= 100 ? `${Math.round(k)}k` : `${k.toFixed(1).replace(/\.0$/, '')}k`
  }
  return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

export function usagePercent(usedTokens: number, maxTokens: number): number {
  if (maxTokens <= 0) return 0
  return Math.min(100, Math.max(0, (usedTokens / maxTokens) * 100))
}

export function usageTone(percent: number): 'normal' | 'warn' | 'danger' {
  if (percent >= 90) return 'danger'
  if (percent >= 70) return 'warn'
  return 'normal'
}
