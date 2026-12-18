// A window measures the latest request, never the sum billed over a thread.
export function reportUsage(conversation, usage, window) {
  const latest = usage?.last ?? usage?.last_token_usage ?? usage
  const input = latest?.inputTokens ?? latest?.input_tokens
  const output = latest?.outputTokens ?? latest?.output_tokens
  const total = latest?.totalTokens ?? latest?.total_tokens ??
    (Number.isSafeInteger(input) && Number.isSafeInteger(output) ? input + output : input)
  const limit = window ?? usage?.modelContextWindow ?? usage?.model_context_window ?? usage?.context_window
  const usedTokens = Number.isSafeInteger(total) && total >= 0 ? total : null
  const maxTokens = Number.isSafeInteger(limit) && limit > 0 ? limit : null
  conversation?.onContext?.({ usedTokens, maxTokens })
}
