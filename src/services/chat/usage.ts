import type { ChatModel } from '../api/types.js'
import type { AssistantMessage } from './types.js'

// 模型窗口包含输入与输出：https://api-docs.deepseek.com/api/list-models/
const CONTEXT_WINDOWS: Record<ChatModel, number> = {
  'deepseek-flash': 1048576,
  'deepseek-v4-pro': 1048576,
}

/** 新的 HTTP 请求开始时封存旧统计，后续 SSE 只更新当前请求。 */
export const beginUsageRequest = (reply: AssistantMessage): AssistantMessage =>
  reply.usage
    ? { ...reply, usageHistory: [...(reply.usageHistory ?? []), reply.usage], usage: undefined }
    : reply

export const summarizeUsage = (reply: AssistantMessage) => {
  const records = [...(reply.usageHistory ?? []), ...(reply.usage ? [reply.usage] : [])]
  if (!records.length) { return null }
  const sums = records.reduce((total, usage) => ({
    cacheHit: total.cacheHit + usage.cache_read_input_tokens,
    cacheMiss: total.cacheMiss + usage.input_tokens,
    cacheCreation: total.cacheCreation + usage.cache_creation_input_tokens,
    output: total.output + usage.output_tokens,
  }), { cacheHit: 0, cacheMiss: 0, cacheCreation: 0, output: 0 })
  const input = sums.cacheHit + sums.cacheMiss + sums.cacheCreation
  const window = reply.model ? CONTEXT_WINDOWS[reply.model] : undefined
  const latest = reply.usage
  const contextTokens = latest
    ? latest.input_tokens + latest.cache_read_input_tokens + latest.cache_creation_input_tokens + latest.output_tokens
    : undefined
  return {
    ...sums, input, total: input + sums.output, requests: records.length,
    context: contextTokens !== undefined && window
      ? { tokens: contextTokens, window, percent: contextTokens / window * 100 }
      : null,
  }
}
