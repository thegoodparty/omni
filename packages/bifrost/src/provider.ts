import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { LanguageModelV3 } from '@ai-sdk/provider'
import {
  createRetryingFetch,
  DEFAULT_BIFROST_BASE_URL,
  type RetryingFetchOptions,
} from './retry'

export const BIFROST_API_KEY_VARIABLE = 'BIFROST_API_KEY'
export const BIFROST_BASE_URL_VARIABLE = 'BIFROST_BASE_URL'

export type BifrostProviderOptions = Omit<RetryingFetchOptions, 'baseURL'> & {
  baseURL?: string
  apiKey?: string
  env?: NodeJS.ProcessEnv
  // A key is not needed to build a provider when a caller supplies its own
  // fetch, which is how tests reach the gateway's wire shape without a network.
  requireKey?: boolean
}

export const createBifrost = (options: BifrostProviderOptions = {}) => {
  const env = options.env ?? process.env
  const baseURL = (
    options.baseURL ??
    env[BIFROST_BASE_URL_VARIABLE] ??
    DEFAULT_BIFROST_BASE_URL
  ).replace(/\/+$/, '')
  const apiKey = options.apiKey ?? env[BIFROST_API_KEY_VARIABLE]
  if (options.requireKey !== false && !apiKey) {
    throw new Error(
      `Set ${BIFROST_API_KEY_VARIABLE} to a Bifrost virtual key, or pass apiKey. The gateway answers 401 without one.`,
    )
  }
  const fetchFn = createRetryingFetch({
    ...options,
    baseURL,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  })
  const compatible = createOpenAICompatible({
    name: 'bifrost',
    baseURL,
    ...(apiKey === undefined ? {} : { apiKey }),
    fetch: fetchFn,
    includeUsage: true,
    supportsStructuredOutputs: true,
  })
  const languageModel = (modelId: string): LanguageModelV3 =>
    compatible.chatModel(modelId)
  return {
    provider: compatible,
    baseURL,
    languageModel,
  }
}
