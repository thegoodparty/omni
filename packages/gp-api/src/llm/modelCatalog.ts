export const modelCatalog = {
  bedrock: [
    'anthropic.claude-sonnet-4-6',
    'anthropic.claude-sonnet-5-5',
    'anthropic.claude-opus-4-7',
  ],
  fireworks: ['accounts/deepseek-v4p1-flash-1017'],
} as const

export type BedrockModelId = `bedrock.${(typeof modelCatalog.bedrock)[number]}`
type FireworksSlug =
  (typeof modelCatalog.fireworks)[number] extends `accounts/${infer Model}`
    ? Model
    : never
export type FireworksModelId = `fireworks.${FireworksSlug}`
export type InferenceModelId = BedrockModelId | FireworksModelId

const bedrockModels = new Set<string>(
  modelCatalog.bedrock.map((id) => `bedrock.${id}`),
)
const fireworksModels = new Set<string>(
  modelCatalog.fireworks.map(
    (id) => `fireworks.${id.slice('accounts/'.length)}`,
  ),
)

export const isBedrockModelId = (id: string): id is BedrockModelId =>
  bedrockModels.has(id)

export const isFireworksModelId = (id: string): id is FireworksModelId =>
  fireworksModels.has(id)

export const parseInferenceModelId = (id: string): InferenceModelId => {
  if (isBedrockModelId(id) || isFireworksModelId(id)) return id
  throw new Error(`Unsupported gp-api inference model: ${id}`)
}
