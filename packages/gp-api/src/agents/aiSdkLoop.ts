import {
  APICallError,
  dynamicTool,
  jsonSchema,
  type JSONSchema7,
  type LanguageModel,
  type ModelMessage,
  type StepResult,
  streamText,
  tool,
  type ToolSet,
} from 'ai'
import { z } from 'zod'
import { AgentMessageRole } from '@/generated/prisma'
import {
  type AgentMessageRow,
  nudgeRow,
  type StepUsage,
  stepRows,
} from './agentMessages'
import { isRecord } from '@/llm/tools/util/isRecord.util'
import { isPrivatePeopleTool } from '@/llm/tools/peopleDataReceipt'
import { instrumentTool, ToolRefusalError, withToolSpan } from './agentRunSpans'
import type { AgentDefinition, RecordedToolResults } from './defineAgent'
import type { AgentTool, ToolContext } from './tools/tool'

export const SUBMIT_TOOL = 'submitOutput'

export const FINISH_INSTRUCTIONS = `

## Finishing

When the work is done, call \`${SUBMIT_TOOL}\` once with your structured output as \`output\`. That ends the run. If it returns an error, fix the output and call it again.`

// Sonnet 4.6's ceiling. A large structured output in one submitOutput call
// runs past 32k tokens.
const MAX_OUTPUT_TOKENS = 64_000

const LENGTH_NUDGE = `Your last reply hit the output limit before \`${SUBMIT_TOOL}\` finished, so nothing was submitted. Call \`${SUBMIT_TOOL}\` with no text before it, and keep every field as short as the instruction allows.`

const FINISH_NUDGE = `You ended your turn without calling \`${SUBMIT_TOOL}\`. Carry on with the work, or if it is done, call \`${SUBMIT_TOOL}\` now with your structured output.`

// A provider failure the loop replaced, reduced to the fields that name it.
// The AI SDK's APICallError keeps the request body (the whole prompt) and the
// response body as own properties, and a run carrying private people tools may
// have put private rows in either, so the loop hands over these fields and
// never the error itself.
export type ModelCallFailure = {
  name: string
  status?: number
  // Provider text, only for the refusals below: see `modelCallFailure`.
  message?: string
  cause?: string
}

const MAX_FAILURE_TEXT = 500

// The refusals that name a fix and do not carry prompt content: Bedrock answers
// an unentitled or wrong-region model with a 403 whose text is the whole
// diagnosis. Everything else — a validation error quoting the bad value, a
// parse error quoting the stream, a retry wrapper — is logged as its type and
// status only, matching the chat path in llm.service.ts.
const REPORTED_REFUSALS = [401, 403, 404]

const errorName = (value: unknown): string =>
  value instanceof Error ? value.name : 'UnknownError'

const errorMessage = (value: unknown): string =>
  value instanceof Error
    ? value.message
    : typeof value === 'string'
      ? value
      : String(value)

// An HTTP status the provider or the SDK put on the error, from either field
// they use for it.
const httpStatus = (value: unknown): number | undefined => {
  if (!isRecord(value)) return undefined
  return [value.status, value.statusCode].find(
    (candidate): candidate is number =>
      typeof candidate === 'number' &&
      Number.isInteger(candidate) &&
      candidate >= 100 &&
      candidate < 600,
  )
}

// The provider call itself, under the SDK's retry wrapper when there is one:
// the refused call carries the status and the text, the wrapper only repeats
// them.
const providerCall = (error: unknown): unknown => {
  if (APICallError.isInstance(error)) return error
  if (isRecord(error) && APICallError.isInstance(error.lastError)) {
    return error.lastError
  }
  return undefined
}

export const modelCallFailure = (error: unknown): ModelCallFailure => {
  const call = providerCall(error)
  const status = httpStatus(call) ?? httpStatus(error)
  const named = {
    name: call === undefined ? errorName(error) : errorName(call),
    ...(status !== undefined && { status }),
  }
  if (
    call === undefined ||
    status === undefined ||
    !REPORTED_REFUSALS.includes(status)
  ) {
    return named
  }
  const cause = isRecord(call) ? call.cause : undefined
  return {
    ...named,
    message: errorMessage(call).slice(0, MAX_FAILURE_TEXT),
    ...(cause !== undefined && {
      cause: `${errorName(cause)}: ${errorMessage(cause)}`.slice(
        0,
        MAX_FAILURE_TEXT,
      ),
    }),
  }
}

export class RunStoppedError extends Error {
  constructor() {
    super('run stopped after its current step; the job resumes it')
    this.name = 'RunStoppedError'
  }
}

export class RunBudgetError extends Error {
  constructor(agentName: string, maxSteps: number) {
    super(`${agentName} used its ${maxSteps} steps without submitting`)
    this.name = 'RunBudgetError'
  }
}

const SubmitCallSchema = z.object({
  type: z.literal('tool-call'),
  toolCallId: z.string(),
  toolName: z.literal(SUBMIT_TOOL),
  input: z.object({ output: z.unknown() }),
})

const SubmitResultSchema = z.object({
  type: z.literal('tool-result'),
  toolCallId: z.string(),
  toolName: z.literal(SUBMIT_TOOL),
  output: z.object({ type: z.enum(['text', 'json']) }),
})

// Every warehouse tool reports its outcome as `ok`, so this reads what the run
// actually got back rather than what it asked for: a rejected query, a timeout
// and a warehouse error all carry `ok: false`.
export const warehouseQuerySucceeded = (value: unknown): boolean =>
  isRecord(value) && value.ok === true

const JsonToolResultSchema = z.object({
  type: z.literal('tool-result'),
  toolName: z.string(),
  output: z.object({ type: z.literal('json'), value: z.unknown() }),
})

type ToolResultValue = z.infer<typeof JsonToolResultSchema>['output']['value']

export const recordedToolResults = (
  messages: ModelMessage[],
  results = new Map<string, ToolResultValue[]>(),
): RecordedToolResults => {
  for (const message of messages) {
    if (message.role !== 'tool') continue
    for (const part of message.content) {
      const result = JsonToolResultSchema.safeParse(part)
      if (!result.success) continue
      const { toolName, output } = result.data
      const values = results.get(toolName)
      if (values) values.push(output.value)
      else results.set(toolName, [output.value])
    }
  }
  return results
}

// How many warehouse queries a run has already had back, counting the rows a
// killed attempt left behind. The loop counts the rest as they happen: inside
// one streamText the model queries and submits without the outer message list
// being rebuilt, so a count taken from it would read zero for every run.
export const savedWarehouseQueriesSucceeded = (
  messages: ModelMessage[],
  warehouseTools: readonly string[],
): number => {
  let succeeded = 0
  for (const message of messages) {
    if (typeof message.content === 'string') continue
    for (const part of message.content) {
      const result = JsonToolResultSchema.safeParse(part)
      if (
        result.success &&
        warehouseTools.includes(result.data.toolName) &&
        warehouseQuerySucceeded(result.data.output.value)
      ) {
        succeeded++
      }
    }
  }
  return succeeded
}

// The legacy `data_required_unless` contract, applied as the broker applies it: the
// gate is skipped only when the named top-level field of the artifact carries
// one of the listed values. A malformed carve-out fails closed, so a typo
// costs a refused submit rather than an ungated one.
const carveOutApplies = (
  output: unknown,
  carveOut: { field: string; values: readonly string[] } | undefined,
): boolean => {
  if (!carveOut || !isRecord(output)) return false
  const value = output[carveOut.field]
  return typeof value === 'string' && carveOut.values.includes(value)
}

// The run's output is the input of the last accepted submitOutput call,
// whether it was made in this attempt or found in the saved rows.
export const submittedOutput = (
  messages: ModelMessage[],
  output: z.ZodType,
): { found: true; value: unknown } | { found: false } => {
  const accepted = new Set<string>()
  const calls = new Map<string, unknown>()
  for (const message of messages) {
    if (typeof message.content === 'string') continue
    for (const part of message.content) {
      const call = SubmitCallSchema.safeParse(part)
      if (call.success) calls.set(call.data.toolCallId, call.data.input.output)
      const result = SubmitResultSchema.safeParse(part)
      if (result.success) accepted.add(result.data.toolCallId)
    }
  }
  const last = [...accepted].filter((id) => calls.has(id)).at(-1)
  return last === undefined
    ? { found: false }
    : { found: true, value: output.parse(calls.get(last)) }
}

// Anthropic caches the prompt up to a breakpoint. Moving it to the newest
// message each step means every step re-reads the run so far from cache.
const withCacheBreakpoint = (messages: ModelMessage[]): ModelMessage[] =>
  messages.map((message, index) =>
    index === messages.length - 1
      ? {
          ...message,
          providerOptions: {
            ...message.providerOptions,
            anthropic: { cacheControl: { type: 'ephemeral' } },
          },
        }
      : message,
  )

const stepUsage = (step: StepResult<ToolSet>): StepUsage => ({
  inputTokens: step.usage.inputTokens ?? 0,
  outputTokens: step.usage.outputTokens ?? 0,
  cacheReadTokens: step.usage.inputTokenDetails.cacheReadTokens ?? 0,
  cacheWriteTokens: step.usage.inputTokenDetails.cacheWriteTokens ?? 0,
})

// Zod's own summary of a failed top-level union is "Invalid input" with no
// path, which tells the model nothing. Follow the branch that came closest.
const describeIssues = (
  issues: z.core.$ZodIssue[],
  path: PropertyKey[] = [],
): string[] =>
  issues
    .flatMap((issue) => {
      const at = [...path, ...issue.path]
      if (issue.code === 'invalid_union' && issue.errors.length > 0) {
        const closest = issue.errors.reduce((best, branch) =>
          branch.length < best.length ? branch : best,
        )
        return describeIssues(closest, at)
      }
      return [`- ${at.map(String).join('.') || '(root)'}: ${issue.message}`]
    })
    .slice(0, 50)

const isJsonSchema = (value: unknown): value is JSONSchema7 =>
  typeof value === 'object' && value !== null

export type AgentLoopArgs = {
  agentName: string
  model: LanguageModel
  modelId: string
  system: string
  // Every saved message of the run, in index order.
  messages: ModelMessage[]
  tools: Record<string, AgentTool>
  output: z.ZodType
  input: { organizationSlug: string }
  validateOutput?: AgentDefinition['validateOutput']
  // The agent's anti-fabrication carve-out (defineAgent.ts). Absent means the
  // gate never applies, which is every agent that reads no warehouse table.
  dataRequiredUnless?: { field: string; values: readonly string[] }
  allowWithoutWarehouseData?: AgentDefinition['allowWithoutWarehouseData']
  validateOutputEvidence?: AgentDefinition['validateOutputEvidence']
  toolContext: Omit<ToolContext, 'stepKey'>
  savedSteps: number
  maxSteps: number
  maxNudges: number
  stopRequested: () => boolean
  abortSignal: AbortSignal
  // The provider's own failure, called only when the loop replaces it with a
  // message the run can store: without it a run with private people tools
  // records nothing about why the model call failed.
  onModelCallError?: (failure: ModelCallFailure) => void
  saveRows: (rows: AgentMessageRow[]) => Promise<void>
}

// Runs the agent on the AI SDK's own tool loop, saving the messages of every
// step as it ends (onStepFinish) so a retry continues from the last saved one.
// Stops after the current step when the job is told to stop.
export const runAgentLoop = async (args: AgentLoopArgs): Promise<unknown> => {
  const saved = submittedOutput(args.messages, args.output)
  if (saved.found) return saved.value
  args.abortSignal.throwIfAborted()
  if (args.stopRequested()) throw new RunStoppedError()
  if (args.savedSteps >= args.maxSteps) {
    throw new RunBudgetError(args.agentName, args.maxSteps)
  }

  let currentStep = args.savedSteps
  let callsThisStep = new Map<string, number>()
  const stepKey = (toolName: string): string => {
    const n = callsThisStep.get(toolName) ?? 0
    callsThisStep.set(toolName, n + 1)
    return `${currentStep}:${toolName}:${n}`
  }

  const messages = [...args.messages]
  // A resumed attempt whose last saved row is the model's own reply (the one
  // before it ended without submitting) would send that reply as a prefill,
  // which the provider refuses, so it gets the nudge it never received.
  if (messages.at(-1)?.role === 'assistant') {
    await args.saveRows([nudgeRow(FINISH_NUDGE)])
    messages.push({ role: 'user', content: FINISH_NUDGE })
  }
  const hasPrivatePeopleTools = Object.keys(args.tools).some(
    isPrivatePeopleTool,
  )
  const warehouseTools = Object.entries(args.tools)
    .filter(([, agentTool]) => agentTool.readsWarehouse === true)
    .map(([name]) => name)
  let warehouseQueries = savedWarehouseQueriesSucceeded(
    messages,
    warehouseTools,
  )
  const evidence = new Map<string, ToolResultValue[]>()
  const checksEvidence =
    args.allowWithoutWarehouseData || args.validateOutputEvidence
  if (checksEvidence) recordedToolResults(messages, evidence)
  const submitJsonSchema: unknown = z.toJSONSchema(
    z.object({ output: args.output }),
    { unrepresentable: 'any' },
  )
  if (!isJsonSchema(submitJsonSchema)) {
    throw new Error(`${args.agentName}: output schema has no JSON schema`)
  }
  // The model sees the schema, but the AI SDK does not check against it: its
  // error repeats the whole input, which for a large output is tens of
  // thousands of tokens added to the context on every miss. Zod's own list of
  // what is wrong is enough to fix it.
  const submitOutput = async ({ output }: { output?: unknown }) => {
    args.abortSignal.throwIfAborted()
    const parsed = args.output.safeParse(output)
    if (!parsed.success) {
      const problems = describeIssues(parsed.error.issues, ['output'])
      throw new ToolRefusalError(
        'schema',
        `The output does not match the schema. Fix these and call ${SUBMIT_TOOL} again:\n${problems.join('\n')}`,
      )
    }
    const outputProblem = args.validateOutput?.(parsed.data, args.input)
    if (outputProblem) throw new ToolRefusalError('schema', outputProblem)
    const problem = args.validateOutputEvidence?.(parsed.data, evidence)
    if (problem) throw new ToolRefusalError('no_data', problem)
    // The anti-fabrication gate. Distinct from the schema check above on
    // purpose: an invented output is schema-valid, and the only evidence
    // that this one is not is that no warehouse query returned a row.
    if (
      warehouseTools.length > 0 &&
      warehouseQueries === 0 &&
      !carveOutApplies(parsed.data, args.dataRequiredUnless) &&
      !args.allowWithoutWarehouseData?.(parsed.data, evidence)
    ) {
      throw new ToolRefusalError(
        'no_data',
        `No warehouse query succeeded, so this output cannot be submitted: ` +
          `it would report data this run never read. Run ${warehouseTools.join(' or ')} ` +
          `and read its result before calling ${SUBMIT_TOOL} again.`,
      )
    }
    return 'accepted'
  }
  const tools: ToolSet = {
    [SUBMIT_TOOL]: tool({
      description:
        'Submit the output. Call once, at the end, with the whole structured output.',
      inputSchema: jsonSchema<{ output?: unknown }>(submitJsonSchema),
      execute: (input) =>
        withToolSpan(
          SUBMIT_TOOL,
          { ...args.toolContext, stepKey: stepKey(SUBMIT_TOOL) },
          () => submitOutput(input),
        ),
    }),
  }
  // The one place an agent's tools become AI SDK tools, for every agent.
  for (const [name, agentTool] of Object.entries(args.tools)) {
    const instrumented = instrumentTool(name, agentTool)
    tools[name] = dynamicTool({
      description: agentTool.description,
      inputSchema: agentTool.input,
      execute: async (input) => {
        args.abortSignal.throwIfAborted()
        const value = await instrumented.execute(input, {
          ...args.toolContext,
          stepKey: stepKey(name),
        })
        if (warehouseTools.includes(name) && warehouseQuerySucceeded(value)) {
          warehouseQueries++
        }
        return value
      },
    })
  }

  let saveError: unknown
  let cutOff = 0
  for (let nudges = 0; ; nudges++) {
    let seen = 0
    let streamError: unknown
    // Streamed even though nothing reads the tokens as they come: a
    // non-streaming call sends no headers until the whole reply is written,
    // and Node's fetch gives up on headers after five minutes, which a long
    // final output passes.
    const result = streamText({
      model: args.model,
      system: args.system,
      messages,
      tools,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      maxRetries: 4,
      abortSignal: args.abortSignal,
      experimental_telemetry: {
        isEnabled: true,
        functionId: `agent.${args.agentName}`,
        metadata: { catalogModelId: args.modelId },
        recordInputs: false,
        recordOutputs: false,
      },
      prepareStep: ({ messages: stepMessages }) => {
        args.abortSignal.throwIfAborted()
        if (args.stopRequested()) throw new RunStoppedError()
        callsThisStep = new Map()
        return hasPrivatePeopleTools
          ? { messages: stepMessages }
          : { messages: withCacheBreakpoint(stepMessages) }
      },
      stopWhen: [
        ({ steps }) =>
          steps.at(-1)?.toolResults.some((r) => r.toolName === SUBMIT_TOOL) ??
          false,
        () => saveError !== undefined,
        () => args.stopRequested(),
        () => currentStep >= args.maxSteps,
        ({ steps }) => steps.at(-1)?.finishReason === 'length',
      ],
      onError: ({ error }) => {
        if (hasPrivatePeopleTools && !(error instanceof RunStoppedError)) {
          streamError = new Error('Model generation failed')
          args.onModelCallError?.(modelCallFailure(error))
          return
        }
        streamError = error
      },
      onStepFinish: async (step) => {
        // The SDK drops finish-step on abort. One already delivered can
        // still commit so the next attempt can resume from it.
        const fresh = step.response.messages.slice(seen)
        seen = step.response.messages.length
        const rows = stepRows(fresh, stepUsage(step), args.modelId)
        // A step whose reply was cut off before any content saves nothing, so
        // it must not spend a step number: a resume counts saved assistant
        // rows, and a number it never saw would come back round and hand a
        // second step the same stepKey.
        if (!rows.some((row) => row.role === AgentMessageRole.assistant)) return
        try {
          await args.saveRows(rows)
          if (checksEvidence) recordedToolResults(fresh, evidence)
          currentStep++
        } catch (err) {
          saveError = err
        }
      },
    })
    await result.consumeStream()
    args.abortSignal.throwIfAborted()
    if (saveError !== undefined) throw saveError
    if (streamError !== undefined) throw streamError
    messages.push(...(await result.response).messages)
    args.abortSignal.throwIfAborted()

    const submitted = submittedOutput(messages, args.output)
    if (submitted.found) return submitted.value
    if (args.stopRequested()) throw new RunStoppedError()
    if (currentStep >= args.maxSteps) {
      throw new RunBudgetError(args.agentName, args.maxSteps)
    }
    if ((await result.steps).at(-1)?.finishReason === 'length') {
      cutOff++
      if (cutOff >= 2) {
        throw new Error(
          `${args.agentName} hit the output limit twice without submitting`,
        )
      }
      await args.saveRows([nudgeRow(LENGTH_NUDGE)])
      messages.push({ role: 'user', content: LENGTH_NUDGE })
      continue
    }
    if (nudges >= args.maxNudges) {
      throw new Error(`${args.agentName} ended without submitting its output`)
    }
    await args.saveRows([nudgeRow(FINISH_NUDGE)])
    messages.push({ role: 'user', content: FINISH_NUDGE })
  }
}
