// Subject-agnostic plumbing for a forced-tool-call LLM judge.
//
// Kept apart from instrumentation-gaps.ts so a judge's caller owns only its prompt.
// Everything here is about *running* a judge safely — the budget, the truncation trap, and
// the graceful boundary. What is being judged, and the prompt that judges it, belongs to the
// caller.

import { createAnthropic } from '@ai-sdk/anthropic'
import { generateText, jsonSchema, type ToolSet } from 'ai'

export const OK_STATUSES = ['ok', 'no-candidates'] as const
export const NO_ITEMS_STATUS = 'no-candidates'
export type JudgeStatus = string

// Output budget. Measured on the gap judge: 25 verdicts cost 4.1k-4.8k output tokens
// (~185/verdict, and it varies run to run), so a constant cap sized near that is fragile —
// the old 4096 overflowed by ~45 tokens and truncated silently for a month. Per-item instead,
// with ~2x headroom, so the budget tracks the batch; the ceiling keeps worst-case spend per
// call provable. maxOutputTokens is only ever a ceiling: billing is on tokens emitted.
const FLOOR = 1024
const PER_ITEM = 400
const CEILING = 32_000

// The wall-clock ceiling for one judge call. Explicit rather than the provider default so an
// unattended governance run cannot hang on a stalled request.
export const JUDGE_TIMEOUT_MS = 180_000

// What a caller hands over: a named tool and the JSON Schema of its input. The caller keeps
// owning its own validation (zod, at its boundary), so nothing here knows a verdict shape.
export type JudgeTool = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export const maxTokensFor = (
  count: number,
  { floor = FLOOR, perItem = PER_ITEM, ceiling = CEILING } = {},
) => Math.min(floor + perItem * count, ceiling)

export type JudgeMessage = { role: 'user'; content: string }
export type JudgeItem = Record<string, unknown>

export type JudgeRequest = {
  model: string
  system: string
  messages: JudgeMessage[]
  tool: JudgeTool
  maxOutputTokens: number
}

export type JudgeResponse = {
  finishReason: string
  toolCalls: { toolName: string; input: unknown }[]
}

// The client seam. Injected everywhere so unit tests run without a network, and the only
// place a provider is named is the default factory below.
export type JudgeClient = (request: JudgeRequest) => Promise<JudgeResponse>

// `anthropic/<name>` and a bare provider model id both name an Anthropic model: the prefix
// only decides which provider factory is used, and this is the only provider there is.
export const makeAnthropicClient =
  (apiKey: string): JudgeClient =>
  async ({ model, system, messages, tool, maxOutputTokens }) => {
    const separator = model.indexOf('/')
    const provider = createAnthropic({ apiKey })
    const modelId = separator === -1 ? model : model.slice(separator + 1)
    const tools: ToolSet = {
      [tool.name]: {
        description: tool.description,
        inputSchema: jsonSchema(tool.inputSchema),
      },
    }
    const result = await generateText({
      model: provider(modelId),
      system,
      messages,
      tools,
      toolChoice: { type: 'tool', toolName: tool.name },
      maxOutputTokens,
      timeout: JUDGE_TIMEOUT_MS,
      maxRetries: 0,
    })
    return {
      finishReason: result.finishReason,
      toolCalls: result.toolCalls.map((call) => ({
        toolName: call.toolName,
        input: call.input,
      })),
    }
  }

// Verdicts keyed by item id from a forced tool call, keeping only ids that were in the input
// (a hallucinated id is dropped, never trusted into state).
//
// Truncation is checked first and named explicitly. A max-token stop leaves the tool input
// incomplete, and reporting that as a schema error points the reader at the schema instead of
// the budget — read that way it once hid a month of un-judged candidates. A truncated
// response may also carry no complete tool call, so this precedes the lookup. `noun` only
// varies the message text (e.g. "candidates") for a caller whose status string surfaces
// verbatim to a human.
//
// `validate`, when given, runs against the *whole* tool payload before any id filtering and
// returns the payload to read `resultsField` from (throwing is how it rejects a bad payload).
// Order matters: a malformed verdict can ride in on an id that was never sent — a plausible
// failure mode of a forced-tool-call — and validating only after filtering would silently
// drop it instead of failing the batch. The caller owns what "valid" means; this module only
// enforces that the check runs before the filter.
export const parseToolResponse = (
  response: JudgeResponse,
  itemIds: string[],
  {
    idField = 'id',
    resultsField = 'verdicts',
    noun = 'items',
    validate,
  }: {
    idField?: string
    resultsField?: string
    noun?: string
    validate?: (payload: Record<string, unknown>) => Record<string, unknown>
  } = {},
): Record<string, Record<string, unknown>> => {
  if (response.finishReason === 'length') {
    throw new Error(
      `judge response truncated at max_tokens (${itemIds.length} ${noun}): ` +
        'the verdict batch did not fit the output budget',
    )
  }
  const call = response.toolCalls?.[0]
  if (!call || call.input === null || call.input === undefined) {
    throw new Error('no tool_use block in judge response')
  }
  const payload = validate
    ? validate(call.input as Record<string, unknown>)
    : (call.input as Record<string, unknown>)
  const results = (payload[resultsField] ?? []) as Record<string, unknown>[]
  const allowed = new Set(itemIds)
  return Object.fromEntries(
    results
      .filter((verdict) => allowed.has(String(verdict[idField])))
      .map((verdict) => [String(verdict[idField]), verdict]),
  )
}

export type JudgeBatchOptions = {
  model: string
  system: string
  tool: JudgeTool
  client: JudgeClient
  messageBuilder: (items: JudgeItem[]) => JudgeMessage[]
  maxOutputTokens?: number
  idField?: string
  resultsField?: string
  noun?: string
  validate?: (payload: Record<string, unknown>) => Record<string, unknown>
}

// One batched judgment call. The client is injected so this is unit-testable without network;
// it forces the tool so the result is a validated object rather than prose.
export const judgeBatch = async (
  items: readonly JudgeItem[],
  {
    model,
    system,
    tool,
    client,
    messageBuilder,
    maxOutputTokens,
    idField = 'id',
    resultsField = 'verdicts',
    noun = 'items',
    validate,
  }: JudgeBatchOptions,
): Promise<Record<string, Record<string, unknown>>> => {
  const response = await client({
    model,
    system,
    messages: messageBuilder([...items]),
    tool,
    maxOutputTokens: maxOutputTokens ?? maxTokensFor(items.length),
  })
  return parseToolResponse(
    response,
    items.map((item) => String(item[idField])),
    { idField, resultsField, noun, validate },
  )
}

export type RunGracefulOptions = {
  apiKey: string | null | undefined
  model: string
  tool: JudgeTool
  messageBuilder: (items: JudgeItem[]) => JudgeMessage[]
  systemFactory: () => string
  unavailableStatus: string
  clientFactory?: (apiKey: string) => JudgeClient
  idField?: string
  resultsField?: string
  noun?: string
  validate?: (payload: Record<string, unknown>) => Record<string, unknown>
}

// Graceful boundary around a judge. Never rejects: resolves to [verdictsById, status]. A
// missing key, an unreadable prompt source, a client/network error or a bad response all
// degrade to an empty result and a status string the caller reports — the run continues.
//
// systemFactory gets its own try so an unreadable prompt source reports `unavailableStatus`
// specifically; any other error from it — same as any error from building the client or
// calling the judge — degrades to the generic `failed: ...`, never propagates.
export const runGraceful = async (
  items: readonly JudgeItem[],
  {
    apiKey,
    model,
    tool,
    messageBuilder,
    systemFactory,
    unavailableStatus,
    clientFactory = makeAnthropicClient,
    idField = 'id',
    resultsField = 'verdicts',
    noun = 'items',
    validate,
  }: RunGracefulOptions,
): Promise<[Record<string, Record<string, unknown>>, JudgeStatus]> => {
  if (!items.length) return [{}, NO_ITEMS_STATUS]
  if (!apiKey) return [{}, 'skipped: ANTHROPIC_API_KEY unset']
  let system: string
  try {
    system = systemFactory()
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'EISDIR' || code === 'EACCES') {
      return [{}, unavailableStatus]
    }
    return [{}, `failed: ${(err as Error).message}`]
  }
  try {
    const verdicts = await judgeBatch(items, {
      model,
      system,
      tool,
      client: clientFactory(apiKey),
      messageBuilder,
      idField,
      resultsField,
      noun,
      validate,
    })
    return [verdicts, 'ok']
  } catch (err) {
    return [{}, `failed: ${(err as Error).message}`]
  }
}
