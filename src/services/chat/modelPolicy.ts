import type { ChatModel } from '../api/types.js'
import { getContextRounds } from './reply.js'
import type { Message } from './types.js'

export const ATTACHMENT_MODEL_HINT = '强力模式下附件不可用，请切换到快速模式'
export const hasContextAttachments = (history: Message[]) =>
  getContextRounds(history).some(([question]) => question.files.length > 0)
export const conflictsWithAttachments = (model: ChatModel, history: Message[], attachmentCount = 0) =>
  model === 'deepseek-v4-pro' && (attachmentCount > 0 || hasContextAttachments(history))
