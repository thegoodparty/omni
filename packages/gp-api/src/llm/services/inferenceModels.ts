import { createBedrockAnthropic } from '@ai-sdk/amazon-bedrock/anthropic'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createFireworks } from '@ai-sdk/fireworks'
import { defaultProvider } from '@aws-sdk/credential-provider-node'
import { createProviderRegistry, type ProviderRegistryProvider } from 'ai'
import { isFireworksModelId, parseInferenceModelId } from '../modelCatalog'

const registry: ProviderRegistryProvider = createProviderRegistry({
  bedrock: createBedrockAnthropic({
    region: 'us-west-2',
    // An ambient Bedrock bearer token would bypass the task role.
    apiKey: '',
    credentialProvider: defaultProvider(),
  }),
  fireworks: createFireworks(),
})
const anthropic = createAnthropic()

export const resolveInferenceModel = (ref: string) => {
  const id = parseInferenceModelId(ref)
  if (isFireworksModelId(id)) {
    const slug = id.slice('fireworks.'.length)
    return registry.languageModel(`fireworks:accounts/fireworks/models/${slug}`)
  }
  const foundationId = id.slice('bedrock.'.length)
  return process.env.NODE_ENV === 'production'
    ? registry.languageModel(`bedrock:us.${foundationId}`)
    : anthropic(foundationId.slice('anthropic.'.length))
}
