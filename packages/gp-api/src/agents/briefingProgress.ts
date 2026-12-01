import type { StepUsage } from './agentMessages'

const BRIEFING_PROGRESS_AGENT = 'meeting_briefing'

export const briefingProgressApplies = (
  agentName: string,
  environment: string | undefined,
): boolean => agentName === BRIEFING_PROGRESS_AGENT && environment === 'preview'

// One line per completed step, and one on submission.
//
// What it may contain: numbers, category labels, and the run id. What it may
// NOT contain, and does not: any prompt text, fetched page text, tool arguments
// or results, tool names as they appear in an artifact, URLs, or credentials.
// The counts are of calls per severity band only, so a reader can tell a run
// that is working from one that is looping without seeing what it read.
//
// The problem this addresses: a run stalled at 60 minutes left no trace beyond
// "job sent and polling" — HTTP 200 polls and no step progress — so the only
// available hypothesis was "the prompt is too long", which is not a diagnosis.
export type BriefingProgressStep = {
  runId: string
  step: number
  elapsedMs: number
  toolCalls: number
  toolFailures: number
  toolMs: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
}

export type BriefingProgressSubmit = {
  runId: string
  step: number
  elapsedMs: number
  // 'accepted' or the refusal category ('schema' | 'no_data' | 'unsupported' |
  // 'crash'). A category is not a message: no refusal text is logged, because
  // it quotes the artifact.
  outcome: string
}

// The only two shapes this logger emits, so a test can assert on what is
// written without knowing the sink.
export type BriefingProgressLine =
  | { event: 'step'; fields: BriefingProgressStep }
  | { event: 'submit'; fields: BriefingProgressSubmit }

export type BriefingProgressSink = (line: BriefingProgressLine) => void

// Usage totals for a step, from the numbers the engine already reports.
export const stepProgressCounts = (
  usage: StepUsage,
  toolCalls: number,
  toolFailures: number,
  toolMs: number,
): Pick<
  BriefingProgressStep,
  | 'toolCalls'
  | 'toolFailures'
  | 'toolMs'
  | 'inputTokens'
  | 'outputTokens'
  | 'cacheReadTokens'
> => ({
  toolCalls,
  toolFailures,
  toolMs,
  inputTokens: usage.inputTokens,
  outputTokens: usage.outputTokens,
  cacheReadTokens: usage.cacheReadTokens,
})
