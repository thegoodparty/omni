import type { LanguageModel } from 'ai'
import type { InferenceModelId } from '@/llm/modelCatalog'
import { resolveInferenceModel } from '@/llm/services/inferenceModels'

export type AgentModel = {
  model: LanguageModel
  modelId: string
  provider: string
}

export const resolveAgentModel = (modelId: InferenceModelId): AgentModel => {
  const model = resolveInferenceModel(modelId)
  return {
    model,
    modelId,
    provider: model.provider.split('.')[0] ?? model.provider,
  }
}
