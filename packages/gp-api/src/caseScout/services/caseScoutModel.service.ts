import { Injectable } from '@nestjs/common'
import {
  APICallError,
  generateText,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
  RetryError,
  type LanguageModelUsage,
  type SystemModelMessage,
} from 'ai'
import { resolveInferenceModel } from '@/llm/services/inferenceModels'
import { retryIf } from '@/shared/util/retry-if'
import {
  productMapReference,
  SCORING_MODEL,
  SECOND_READ_PROMPT,
  SCORING_PROMPT,
  secondReadMessage,
} from '../caseScout.prompts'
import {
  ScoreResponseSchema,
  type ScoreResponse,
} from '../schemas/caseScoutModel.schema'
import { SecondReadCallError } from '../util/gate.util'
import { measuredCostUsd } from '../util/measuredCost.util'

const CALL_TIMEOUT_MS = 60_000
const SCORE_MAX_TOKENS = 4_096
const DRAFT_MAX_TOKENS = 2_048
const SECOND_READ_MAX_TOKENS = 512
const DRAFT_CALL_RETRIES = 2
const DRAFT_RETRY_MIN_TIMEOUT_MS = 500

// The reply could not be read as the scoring shape; worth one more call.
export class ScoreParseError extends Error {}

// Told each call's cost once the API answers, before the reply is parsed,
// so a reply that fails to parse is still counted. A call that errors or
// times out reports no usage and is never counted.
export type CostMeter = (costUsd: number) => void

const metered =
  (meter: CostMeter | undefined, provider: string) =>
  ({ totalUsage }: { totalUsage: LanguageModelUsage }) =>
    meter?.(
      measuredCostUsd(
        totalUsage,
        provider === 'bedrock.anthropic.messages' ? 'bedrock' : 'anthropic',
      ),
    )

// Transcripts are in every prompt here, so spans carry neither inputs nor
// outputs.
const telemetry = (functionId: string) =>
  ({
    isEnabled: true,
    functionId,
    metadata: { catalogModelId: SCORING_MODEL },
    recordInputs: false,
    recordOutputs: false,
  }) as const

const withTimeout = (signal: AbortSignal): AbortSignal =>
  AbortSignal.any([signal, AbortSignal.timeout(CALL_TIMEOUT_MS)])

const isTransientCallError = (error: unknown): boolean =>
  APICallError.isInstance(error)
    ? error.isRetryable
    : RetryError.isInstance(error) &&
      APICallError.isInstance(error.lastError) &&
      error.lastError.isRetryable

const cached = (content: string): SystemModelMessage => ({
  role: 'system',
  content,
  providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
})

// The scope's product map leads the scoring system prompt, so a night of
// scoring calls in one scope reads it from the cache instead of paying for it
// each time. The drafter is never given it: its privacy rules lost out to the
// map in the de-identifier eval.
export const scoringSystem = (scope: string): SystemModelMessage[] => [
  cached(productMapReference(scope)),
  cached(SCORING_PROMPT),
]

// The scout's three model calls. None of them is ever given a tool: the model
// reads untrusted chat text, so all it can do is return text that is then
// schema-checked and gated. One attempt each, with no SDK retries, as the
// Python reader made them; the callers own the retry rules.
@Injectable()
export class CaseScoutModelService {
  async scoreTranscript(
    scope: string,
    transcript: string,
    signal: AbortSignal,
    meter?: CostMeter,
  ): Promise<ScoreResponse> {
    try {
      const abortSignal = withTimeout(signal)
      const model = resolveInferenceModel(SCORING_MODEL)
      const result = await generateText({
        model,
        system: scoringSystem(scope),
        prompt: transcript,
        maxOutputTokens: SCORE_MAX_TOKENS,
        maxRetries: 0,
        abortSignal,
        output: Output.object({ schema: ScoreResponseSchema }),
        // Never fall back to a JSON tool: the scoring call has no tools.
        providerOptions: {
          anthropic: { structuredOutputMode: 'outputFormat' },
        },
        experimental_telemetry: telemetry('caseScout.score'),
        onFinish: metered(meter, model.provider),
      })
      return result.output
    } catch (err) {
      if (
        NoObjectGeneratedError.isInstance(err) ||
        NoOutputGeneratedError.isInstance(err)
      ) {
        throw new ScoreParseError(err.message)
      }
      throw err
    }
  }

  async draftCase(
    system: string,
    transcript: string,
    signal: AbortSignal,
    meter?: CostMeter,
  ): Promise<string> {
    const abortSignal = withTimeout(signal)
    const model = resolveInferenceModel(SCORING_MODEL)
    return retryIf(
      async () => {
        const result = await generateText({
          model,
          system,
          prompt: transcript,
          maxOutputTokens: DRAFT_MAX_TOKENS,
          maxRetries: 0,
          abortSignal,
          experimental_telemetry: telemetry('caseScout.draft'),
          onFinish: metered(meter, model.provider),
        })
        return result.text
      },
      {
        shouldRetry: (err) => !abortSignal.aborted && isTransientCallError(err),
        retries: DRAFT_CALL_RETRIES,
        minTimeout: DRAFT_RETRY_MIN_TIMEOUT_MS,
        factor: 2,
      },
    )
  }

  async secondRead(
    draftText: string,
    sourceText: string,
    signal: AbortSignal,
    meter?: CostMeter,
  ): Promise<string> {
    try {
      const abortSignal = withTimeout(signal)
      const model = resolveInferenceModel(SCORING_MODEL)
      const result = await generateText({
        model,
        system: SECOND_READ_PROMPT,
        prompt: secondReadMessage(draftText, sourceText),
        maxOutputTokens: SECOND_READ_MAX_TOKENS,
        maxRetries: 0,
        abortSignal,
        experimental_telemetry: telemetry('caseScout.secondRead'),
        onFinish: metered(meter, model.provider),
      })
      return result.text
    } catch (err) {
      if (signal.aborted) throw err
      throw new SecondReadCallError(
        err instanceof Error ? err.message : 'second read call failed',
      )
    }
  }
}
