import type { LanguageModel } from 'ai'
import { resolveClaudeInference } from '@/llm/services/inferenceModels'

export type AgentModel = {
  model: LanguageModel
  modelId: string
  provider: string
}

export const resolveAgentModel = (modelId: string): AgentModel =>
  resolveClaudeInference(modelId)
