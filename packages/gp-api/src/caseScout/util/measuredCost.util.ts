import type { LanguageModelUsage } from 'ai'
import { SCORING_MODEL } from '../caseScout.prompts'

type PricesPerMillionTokens = {
  input: number
  cacheWrite: number
  cacheRead: number
  output: number
}

export type CaseScoutInferenceProvider = 'anthropic' | 'bedrock'

// Anthropic's list prices on the first-party API with default (global)
// routing, from https://platform.claude.com/docs/en/about-claude/pricing.
// The scout's cache breakpoints are the default 5-minute kind, so a cache
// write is priced at that rate. Keyed by the model, so changing SCORING_MODEL
// does not compile until its prices are added here.
const PRICES = {
  'bedrock.anthropic.claude-opus-4-7': {
    anthropic: { input: 5, cacheWrite: 6.25, cacheRead: 0.5, output: 25 },
    bedrock: { input: 5.5, cacheWrite: 6.875, cacheRead: 0.55, output: 27.5 },
  },
} satisfies Record<
  typeof SCORING_MODEL,
  Record<CaseScoutInferenceProvider, PricesPerMillionTokens>
>

// What one call cost, from the token usage the API reported for it.
export const measuredCostUsd = (
  usage: LanguageModelUsage,
  provider: CaseScoutInferenceProvider = 'anthropic',
): number => {
  const prices = PRICES[SCORING_MODEL][provider]
  const { noCacheTokens, cacheWriteTokens, cacheReadTokens } =
    usage.inputTokenDetails
  return (
    ((noCacheTokens ?? 0) * prices.input +
      (cacheWriteTokens ?? 0) * prices.cacheWrite +
      (cacheReadTokens ?? 0) * prices.cacheRead +
      (usage.outputTokens ?? 0) * prices.output) /
    1_000_000
  )
}
