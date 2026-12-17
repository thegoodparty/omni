import {
  ChatClarifyQuestionSchema,
  isToolRefusal,
  type ChatAnchor,
} from '@goodparty_org/contracts'
import { excerpt, type Annotate } from './annotation'

export type AgentRunStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'superseded'

// One background agent run, read through the base URL alone.
export type AgentRunResult = {
  runId: string
  engine?: string
  status: AgentRunStatus
  // The validated artifact, as the route returns it. Absent until the run has
  // completed.
  artifact: unknown
  // The run's failure text, when it failed. Null otherwise.
  error: string | null
}

// Signed in as this run's test user, and scoped to its org. Paths are relative
// to the API root (`<baseUrl>/api`), the same base the e2e suite's clients use.
export type EvalApi = {
  get: <T = unknown>(
    path: string,
    config?: { params?: Record<string, unknown> },
  ) => Promise<T>
  post: <T = unknown>(path: string, body?: unknown) => Promise<T>
  put: <T = unknown>(path: string, body?: unknown) => Promise<T>
}

export type EvalContext = {
  api: EvalApi
  // A POST whose body is an SSE stream, returned as the raw text. A chat turn
  // is the stream itself, so there is no JSON body to read: reading it through
  // `api.post` would have axios try the whole thing as JSON and hand back an
  // object for any single-frame body that happened to parse.
  postEventStream: (path: string, body: { content: string }) => Promise<string>
  // Writes one line of evidence onto the running test. A chat is several turns
  // of prose and the grader sees only the transcript, so the turns are what a
  // reader of a failed attempt needs to see.
  annotate: Annotate

  // The arm's webapp root: dev for the base arm, a PR preview for the candidate.
  baseUrl: string
  // The org the bootstrap created for this run's test user, so nothing has to
  // create one.
  org: { slug: string }
  // The only background helper. The route starts a gp-api agent run, so a
  // suite never reaches into the engine itself.
  runAgent: (name: string, input: unknown) => Promise<AgentRunResult>
}

// The one way the judge reaches a background agent: two routes on the arm's own
// base URL. The judge holds no AWS, S3, SQS or Databricks access, and never
// learns which engine ran the agent.
//
//   POST /agents/:name/runs   { input }  -> { runId }
//   GET  /agents/runs/:runId             -> { status, artifact, error }
//
// Signed in as the run's test user, like any other org route.

export type RunAgentTransport = {
  // A JSON POST, already authed as the run's user. Resolves to the parsed body.
  post: (path: string, body: unknown) => Promise<unknown>
  get: (path: string) => Promise<unknown>
}

const STATUSES: readonly AgentRunStatus[] = [
  'queued',
  'running',
  'completed',
  'failed',
  'superseded',
]

export const parseRunStatus = (value: unknown): AgentRunStatus => {
  if (
    typeof value !== 'string' ||
    !STATUSES.includes(value as AgentRunStatus)
  ) {
    throw new Error(`Unrecognised agent run status '${String(value)}'`)
  }
  return value as AgentRunStatus
}

export type RunAgentOptions = {
  transport: RunAgentTransport
  // How often to ask, and for how long. A background run is minutes; the
  // default gives it an hour before giving up.
  pollIntervalMs?: number
  timeoutMs?: number
  // Injected so a test drives the clock instead of waiting.
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  onPoll?: (runId: string, status: AgentRunStatus) => void
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

export const runAgentThroughRoutes = async (
  name: string,
  input: unknown,
  options: RunAgentOptions,
): Promise<AgentRunResult> => {
  const {
    transport,
    pollIntervalMs = 5_000,
    timeoutMs = 60 * 60 * 1_000,
    now = Date.now,
    sleep = defaultSleep,
    onPoll,
  } = options

  const created = await transport.post(`/v1/agents/${name}/runs`, { input })
  const runId = (created as { runId?: unknown } | null)?.runId
  if (typeof runId !== 'string' || !runId) {
    throw new Error(
      `POST /v1/agents/${name}/runs did not return a runId: ${JSON.stringify(created)}`,
    )
  }

  const deadline = now() + timeoutMs
  for (;;) {
    const polled = (await transport.get(`/v1/agents/runs/${runId}`)) as {
      engine?: unknown
      status?: unknown
      artifact?: unknown
      error?: unknown
    } | null
    const status = parseRunStatus(polled?.status)
    onPoll?.(runId, status)
    const engine =
      typeof polled?.engine === 'string' ? { engine: polled.engine } : {}

    if (status === 'completed') {
      return {
        runId,
        status,
        ...engine,
        artifact: polled?.artifact ?? null,
        error: null,
      }
    }
    if (status === 'failed' || status === 'superseded') {
      const error =
        typeof polled?.error === 'string' && polled.error
          ? polled.error
          : `run ${status}`
      return {
        runId,
        status,
        ...engine,
        artifact: polled?.artifact ?? null,
        error,
      }
    }
    if (now() >= deadline) {
      throw new Error(
        `agent run ${runId} (${name}) was still ${status} after ${timeoutMs}ms`,
      )
    }
    await sleep(pollIntervalMs)
  }
}

// Driving a chat agent through the routes the webapp itself uses. A chat has no
// run route: the turn streams, and the reply is the SSE body, so the arm posts
// each turn to the conversation it opened as the case's own test user.
//
//   POST /v1/chats                     { scope, anchor? } -> { conversationId }
//   POST /v1/chats/:id/messages?scope= { content }        -> text/event-stream
//
// briefing_annotation opens on its own route, because its conversation is
// made together with the annotation it hangs off; POST /v1/chats refuses that
// scope on purpose. Its turns go to the shared route like every other scope.
//
//   POST /v1/briefing-chats            { meetingDate, anchor } -> { conversationId }
//
// The org header is already on the arm's client (`createArmContext`), so every
// path here
// is relative to the arm's API root and scoped to the org bootstrap created.

export type BriefingChatAnchor = {
  jsonPath: string | null
  start: number | null
  end: number | null
}

// One input per scope. ordinance_flow and priority_flow refuse a conversation
// with no anchor: the thread is keyed to the ordinance step or the priority.
// A briefing anchor of all nulls opens on the whole briefing.
export type ChatTurnsInput =
  | { scope: 'chief_of_staff' | 'campaign_assistant'; turns: readonly string[] }
  | {
      scope: 'ordinance_flow' | 'priority_flow'
      anchor: ChatAnchor
      turns: readonly string[]
    }
  | {
      scope: 'briefing_annotation'
      meetingDate: string
      anchor: BriefingChatAnchor
      turns: readonly string[]
    }

export type ChatScope = ChatTurnsInput['scope']

type ChatFrame = {
  type?: unknown
  delta?: unknown
  message?: unknown
  toolName?: unknown
  toolCallId?: unknown
  args?: unknown
  result?: unknown
}

const framesOf = (body: string): ChatFrame[] => {
  const frames: ChatFrame[] = []
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue
    const json = line.slice('data:'.length).trim()
    if (json === '') continue
    frames.push(JSON.parse(json) as ChatFrame)
  }
  return frames
}

// The tool's rules keep the question out of the chat text: the webapp draws
// it from the call's args as a card with answer buttons and an "Or write your
// own..." field. Without it a reply that ends on a card reads as cut off.
// As in the webapp, args that fail the schema draw no card, a card the tool
// refused is removed, and a question written right above a card is dropped.
const questionCardOf = (frame: ChatFrame): string | null => {
  if (frame.type !== 'tool_call' || frame.toolName !== 'ask_clarify_question') {
    return null
  }
  const parsed = ChatClarifyQuestionSchema.safeParse(frame.args)
  if (!parsed.success) return null
  const { question, options, multiSelect } = parsed.data
  return [
    `[Question card] ${question}`,
    ...options.map((option) => `- ${option.label}`),
    multiSelect
      ? '(pick any or write your own)'
      : '(pick one or write your own)',
  ].join('\n')
}

// Mirrors withoutTrailingQuestion in gp-webapp's agent-chat/turnBlocks.tsx;
// keep the two in step.
const SENTENCE_BREAK = /[.!?]+[*_]*["')\]]?\s+(?=[*_]*["'([]?[A-Za-z])/g
// "U.S. Census", "Dr. Smith", "Gov. Stein", "Maple Ave. Housing": a known
// title, office or street abbreviation, or single letters joined by dots ("U.S.", "e.g."), before a
// period is read as an abbreviation. Every other word ends its sentence, since
// a short word like "On." does far more often than not.
const ABBREVIATION =
  /(?:^|\s)(?:Dr|Mr|Ms|Mrs|St|Mt|Ave|Blvd|Rd|Ln|Jr|Sr|Gov|Sen|Rep|Dept|vs|(?:[A-Za-z]\.)+[A-Za-z])\.$/

// The last line goes when it ends in "?". When statements open that line,
// only the closing run of questions goes, unless the whole line is wrapped in
// emphasis, where cutting it would leave an unclosed marker.
const withoutTrailingQuestion = (text: string): string => {
  const trimmed = text.trimEnd()
  const lineStart = trimmed.lastIndexOf('\n') + 1
  const line = trimmed.slice(lineStart)
  if (!/\?[*_]*$/.test(line)) return text
  let cut = 0
  if (!/^[*_].*[*_]$/.test(line)) {
    for (const match of line.matchAll(SENTENCE_BREAK)) {
      if (!/[!.]/.test(match[0])) continue
      if (ABBREVIATION.test(line.slice(0, match.index + 1))) continue
      cut = match.index + match[0].length
    }
  } else if (lineStart === 0 && line.search(SENTENCE_BREAK) !== -1) {
    // A bolded line that carries context ahead of its question, with nothing
    // above it to keep: cutting inside would leave an unclosed marker, and
    // dropping it would lose the context, so it stays whole.
    return text
  }

  // A cut inside a bold span would leave its marker open, so it backs off to
  // where that span starts.
  if ((line.slice(0, cut).match(/\*\*/g) ?? []).length % 2 !== 0) {
    cut = line.lastIndexOf('**', cut)
  }
  return (trimmed.slice(0, lineStart) + line.slice(0, cut)).trimEnd()
}

// Any other tool call is a segment of its own in the webapp, so it keeps the
// text on either side apart, and a question above it is not above the card.
type ReplyBlock =
  | { kind: 'text'; text: string }
  | { kind: 'card'; text: string; toolCallId: string | undefined }
  | { kind: 'tool' }

// The turn's text, or a sentence naming what the stream said instead. A turn
// that errored, or that stopped before its `done` frame, has no reply to
// grade: returning the text so far would compare two truncated answers.
const replyOf = (body: string, conversationId: string): string => {
  let blocks: ReplyBlock[] = []
  let done = false
  for (const frame of framesOf(body)) {
    if (frame.type === 'error') {
      const message =
        typeof frame.message === 'string' ? frame.message : 'no message'
      throw new Error(
        `chat conversation ${conversationId} streamed an error: ${message}`,
      )
    }
    if (frame.type === 'text' && typeof frame.delta === 'string') {
      const last = blocks[blocks.length - 1]
      if (last?.kind === 'text') last.text += frame.delta
      else blocks.push({ kind: 'text', text: frame.delta })
    }
    const toolCallId =
      typeof frame.toolCallId === 'string' ? frame.toolCallId : undefined
    const card = questionCardOf(frame)
    if (card !== null) blocks.push({ kind: 'card', text: card, toolCallId })
    if (
      frame.type === 'tool_call' &&
      frame.toolName !== 'ask_clarify_question'
    ) {
      blocks.push({ kind: 'tool' })
    }
    if (
      frame.type === 'tool_result' &&
      toolCallId !== undefined &&
      isToolRefusal(frame.result)
    ) {
      blocks = blocks.filter(
        (block) => block.kind !== 'card' || block.toolCallId !== toolCallId,
      )
    }
    if (frame.type === 'done') done = true
  }
  if (!done) {
    throw new Error(
      `chat conversation ${conversationId} ended without a done frame`,
    )
  }
  // A removed card can leave two text blocks side by side; they were one run.
  const merged: ReplyBlock[] = []
  for (const block of blocks) {
    const last = merged[merged.length - 1]
    if (block.kind === 'text' && last?.kind === 'text') {
      merged[merged.length - 1] = { kind: 'text', text: last.text + block.text }
    } else merged.push(block)
  }
  return merged
    .map((block, i) => {
      if (block.kind === 'tool') return ''
      return block.kind === 'text' && merged[i + 1]?.kind === 'card'
        ? withoutTrailingQuestion(block.text)
        : block.text
    })
    .map((text) => text.trim())
    .filter((text) => text !== '')
    .join('\n\n')
}

const converse = async (
  ctx: EvalContext,
  messages: {
    scope: string
    conversationId: string
    path: string
    turns: readonly string[]
  },
): Promise<string> => {
  const { scope, conversationId, path, turns } = messages
  const exchanges: string[] = []
  for (const [index, content] of turns.entries()) {
    const body = await ctx.postEventStream(path, { content })
    const reply = replyOf(body, conversationId)
    await ctx.annotate(
      `Turn ${index + 1} (${scope}, conversation ${conversationId}): ` +
        excerpt(reply),
      'chat-turn',
    )
    exchanges.push(`User: ${content}\nAssistant: ${reply}`)
  }
  return exchanges.join('\n\n')
}

const openConversation = async (
  ctx: EvalContext,
  input: ChatTurnsInput,
): Promise<string> => {
  const created =
    input.scope === 'briefing_annotation'
      ? await ctx.api.post<{ conversationId: string }>('/v1/briefing-chats', {
          meetingDate: input.meetingDate,
          anchor: input.anchor,
        })
      : await ctx.api.post<{ conversationId: string }>('/v1/chats', {
          scope: input.scope,
          ...('anchor' in input ? { anchor: input.anchor } : {}),
        })
  return created.conversationId
}

export const chatTurns = async (
  ctx: EvalContext,
  input: ChatTurnsInput,
): Promise<string> => {
  const conversationId = await openConversation(ctx, input)
  return converse(ctx, {
    scope: input.scope,
    conversationId,
    path: `/v1/chats/${conversationId}/messages?scope=${encodeURIComponent(input.scope)}`,
    turns: input.turns,
  })
}
