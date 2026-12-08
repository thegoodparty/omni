import { createBedrockAnthropic } from '@ai-sdk/amazon-bedrock/anthropic'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createFireworks } from '@ai-sdk/fireworks'
import { defaultProvider } from '@aws-sdk/credential-provider-node'
import { createProviderRegistry, type ProviderRegistryProvider } from 'ai'

const registry: ProviderRegistryProvider = createProviderRegistry({
  bedrock: createBedrockAnthropic({
    region: 'us-west-2',
    // An ambient Bedrock bearer token would bypass the task role.
    apiKey: '',
    credentialProvider: defaultProvider(),
  }),
  fireworks: createFireworks(),
})
const localAnthropic = createAnthropic()

export const resolveInferenceModel = (ref: string) => {
  const separator = ref.indexOf(':')
  if (separator >= 0) {
    return registry.languageModel(
      `${ref.slice(0, separator)}:${ref.slice(separator + 1)}`,
    )
  }
  return process.env.NODE_ENV === 'production'
    ? registry.languageModel(`bedrock:us.anthropic.${ref}`)
    : localAnthropic(ref)
}
