import { createBedrockAnthropic } from '@ai-sdk/amazon-bedrock/anthropic'
import { defaultProvider } from '@aws-sdk/credential-provider-node'
import type { ReviewModel } from './runner'

export const modelId =
  process.env.PR_REVIEW_MODEL || 'us.anthropic.claude-sonnet-5-5'

export const reviewModel = () => {
  const bedrock = createBedrockAnthropic({
    region: 'us-west-2',
    // Use SigV4 even if a Bedrock bearer token is set in the environment.
    apiKey: '',
    credentialProvider: defaultProvider(),
  })
  return {
    model: bedrock(modelId),
    providerOptions: {
      bedrock: { structuredOutputMode: 'outputFormat', effort: 'low' },
    },
  } satisfies ReviewModel
}
