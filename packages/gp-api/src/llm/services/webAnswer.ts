import { z } from 'zod'

// Web Answer is an AWS-owned connector and exists in one Region only.
export const WEB_ANSWER_REGION = 'us-east-1'

// The Gateway names its tool `<target-name>___WebAnswer`. The suffix is the
// only stable part: a gateway with semantic search also lists its own search
// tool, and position in tools/list is not a contract.
export const WEB_ANSWER_TOOL_SUFFIX = '___WebAnswer'

export const WEB_ANSWER_GATEWAY_URL_ENV = 'AGENTCORE_WEB_ANSWER_GATEWAY_URL'

export type WebAnswerCitation = {
  url: string
  label: string
}

export type WebAnswer = {
  text: string
  sourceUrls: ReadonlySet<string>
  citations: readonly WebAnswerCitation[]
}

export type WebAnswerFailureReason =
  | 'not_configured'
  | 'tool_missing'
  | 'tool_error'
  | 'protocol_error'
  | 'no_answer'
  | 'transport_failed'
  | 'cancelled'

export type WebAnswerFailure = {
  ok: false
  reason: WebAnswerFailureReason
  status?: number
}

export type WebAnswerOutcome = ({ ok: true } & WebAnswer) | WebAnswerFailure

const FAILURE_MESSAGES: Record<WebAnswerFailureReason, string> = {
  not_configured: `${WEB_ANSWER_GATEWAY_URL_ENV} is not set, so web research cannot run`,
  tool_missing: 'AgentCore Web Answer is not exposed by the gateway',
  tool_error: 'AgentCore Web Answer could not answer the question',
  protocol_error: 'AgentCore Web Answer returned an unreadable result',
  no_answer: 'Web research returned no answer',
  transport_failed: 'The web research gateway call failed',
  cancelled: 'Web research was cancelled',
}

export const webAnswerFailureMessage = (reason: WebAnswerFailureReason) =>
  FAILURE_MESSAGES[reason]

const CitationSchema = z.object({
  url: z.string(),
  domain: z.string().optional(),
})

const AnswerBlockSchema = z.object({
  text: z.string(),
  citations: z.array(CitationSchema).optional(),
})

const StructuredContentSchema = z.object({
  answer: z.array(AnswerBlockSchema),
})

const httpUrl = (value: string): URL | undefined => {
  try {
    const url = new URL(value.trim())
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url
      : undefined
  } catch {
    return undefined
  }
}

// The citations list is the only source of truth. The answer text carries
// `[[1](url)]` markers a model can type, so a URL that appears only there is
// not a page Web Answer cited. Every block is read: AWS documents one block
// today and a list, not a single block, as the shape.
export const parseWebAnswer = (
  structuredContent: unknown,
): WebAnswerOutcome => {
  const parsed = StructuredContentSchema.safeParse(structuredContent)
  if (!parsed.success) return { ok: false, reason: 'protocol_error' }

  const text = parsed.data.answer
    .map((block) => block.text.trim())
    .filter(Boolean)
    .join('\n\n')
  if (text.length === 0) return { ok: false, reason: 'no_answer' }

  const sourceUrls = new Set<string>()
  const seen = new Set<string>()
  const citations: WebAnswerCitation[] = []
  for (const block of parsed.data.answer) {
    for (const citation of block.citations ?? []) {
      const parsedUrl = httpUrl(citation.url)
      if (!parsedUrl) continue
      const identity = parsedUrl.toString()
      if (seen.has(identity)) continue
      seen.add(identity)
      const url = citation.url.trim()
      sourceUrls.add(url)
      citations.push({ url, label: citation.domain?.trim() || parsedUrl.host })
    }
  }

  return { ok: true, text, sourceUrls, citations }
}
