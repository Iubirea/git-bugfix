// Restrict both CLI entry points to known tokens, even for hand-edited state files.
const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']

export function normalizeEffort(value) {
  return efforts.includes(value) ? value : ''
}

export function modelReasoning(item) {
  const options = item.supportedReasoningEfforts ?? item.reasoningEfforts ?? item.supported_reasoning_efforts
  if (!Array.isArray(options)) return {}
  const values = options.map(option => typeof option === 'string' ? option
    : option?.reasoningEffort ?? option?.effort ?? option?.reasoning_effort ?? option?.value)
  const supportedReasoningEfforts = efforts.filter(value => values.includes(value))
  if (!supportedReasoningEfforts.length) return {}
  const preferred = item.defaultReasoningEffort ?? item.default_reasoning_effort
  return {
    supportedReasoningEfforts,
    ...(supportedReasoningEfforts.includes(preferred) ? { defaultReasoningEffort: preferred } : {}),
  }
}

// A saved override can outlive its model, or be shared with an older CLI.
export function compatibleEffort(model, value) {
  const levels = model?.supportedReasoningEfforts
  if (!normalizeEffort(value) || !levels || levels.length < 2) return ''
  if (levels.includes(value)) return value
  if (model.defaultReasoningEffort) return model.defaultReasoningEffort
  const distance = level => Math.abs(efforts.indexOf(level) - efforts.indexOf(value))
  return levels.reduce((a, b) => distance(a) <= distance(b) ? a : b)
}
