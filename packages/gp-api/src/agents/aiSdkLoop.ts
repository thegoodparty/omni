import {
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
import { instrumentTool, ToolRefusalError, withToolSpan } from './agentRunSpans'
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

// A warehouse tool's result already in the run's saved messages.
const WarehouseResultSchema = z.object({
  type: z.literal('tool-result'),
  toolName: z.string(),
  output: z.object({ type: z.literal('json'), value: z.unknown() }),
})

// One tool result the run actually received, as the validation hook sees it.
// Only the tool's name and its JSON value: a hook that has to check a claim
// against evidence needs what the tools returned, not the model's prose.
export type ObservedToolResult = { toolName: string; value: unknown }

// The bound applies PER TOOL, after the results are narrowed to the tools the
// validator declared. A single shared window was wrong twice over: an early
// two-candidate codifier answer could be pushed out by a run's own page reads,
// and `readCodePdf` has no per-run call limit (cached re-reads and failures like
// `busy` both occupy a slot), so no tool may spend another tool's budget.
//
// A tool whose results are few — the two searches — therefore keeps all of them,
// and a tool that can be called many times keeps its newest window without
// touching the others.
export const MAX_OBSERVED_RESULTS_PER_TOOL = 24
const MAX_OBSERVED_BYTES_PER_TOOL = 256 * 1024

// Every tool result in a run's saved `AgentMessage.parts` rows. The persisted
// shape IS the AI SDK's tool-result part, so this reads the rows directly
// rather than re-parsing them as full model messages an `onArtifact` caller has
// no other use for.
export const observedToolResultsFromParts = (
  rows: { parts: unknown }[],
): ObservedToolResult[] => {
  const found: ObservedToolResult[] = []
  for (const row of rows) {
    if (!Array.isArray(row.parts)) continue
    for (const part of row.parts) {
      const result = WarehouseResultSchema.safeParse(part)
      if (result.success) {
        found.push({
          toolName: result.data.toolName,
          value: result.data.output.value,
        })
      }
    }
  }
  return found
}

// Every tool result in the run's messages, including the rows a killed attempt
// left behind (a resume reloads them). Unbounded: `boundObserved` is applied
// once the validator's own tools are known, so the caps only ever drop results
// the validator would have read.
export const observedToolResults = (
  messages: ModelMessage[],
): ObservedToolResult[] => {
  const found: ObservedToolResult[] = []
  for (const message of messages) {
    if (typeof message.content === 'string') continue
    for (const part of message.content) {
      const result = WarehouseResultSchema.safeParse(part)
      if (result.success) {
        found.push({
          toolName: result.data.toolName,
          value: result.data.output.value,
        })
      }
    }
  }
  return found
}

// The evidence a validator sees: only its declared tools, each with its own
// count and byte window, newest first. A result over a tool's byte cap is
// skipped rather than ending that tool's walk, so one oversized entry cannot
// erase the older valid ones behind it. Live and resumed runs pass through this
// same function on the same declared list, so submit and persist agree.
export const boundObserved = (
  results: ObservedToolResult[],
  tools: readonly string[] | undefined,
): ObservedToolResult[] => {
  if (!tools || tools.length === 0) return []
  // The indexes kept, so the output stays in the run's own order (oldest
  // first, as it was accumulated) while each tool spends only its own window.
  const kept = new Set<number>()
  for (const tool of tools) {
    let count = 0
    let bytes = 0
    for (let i = results.length - 1; i >= 0; i--) {
      if (results[i]?.toolName !== tool) continue
      if (count >= MAX_OBSERVED_RESULTS_PER_TOOL) break
      const size = JSON.stringify(results[i]).length
      if (bytes + size > MAX_OBSERVED_BYTES_PER_TOOL) continue
      bytes += size
      kept.add(i)
      count++
    }
  }
  return results.filter((_result, index) => kept.has(index))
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
      const result = WarehouseResultSchema.safeParse(part)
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

// The manifest's `data_required_unless`, applied as the broker applies it: the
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
  // The agent's anti-fabrication carve-out (defineAgent.ts). Absent means the
  // gate never applies, which is every agent that reads no warehouse table.
  dataRequiredUnless?: { field: string; values: readonly string[] }
  // An input-aware check on the output, run at submit, before anything is
  // accepted or stored. Refusals are the model's to fix and come back as a
  // `ToolRefusalError`, exactly like a schema miss, so a wrong artifact is a
  // retry rather than a failed run. `validateOutput` in defineAgent.ts is the
  // only producer today (the ordinance township rule).
  // Every agent's input carries `organizationSlug` (defineAgent's constraint),
  // so that is the erased shape the registry hands back.
  validateOutput?: (
    output: unknown,
    input: { organizationSlug: string },
    observed: ObservedToolResult[],
  ) => { problems: string[] } | null
  // The tools `validateOutput` reads. Evidence is narrowed to these before any
  // bound applies, so a run's page reads cannot crowd them out.
  validateOutputTools?: readonly string[]
  // The run's stored input, for a check that has to compare the two.
  runInput?: unknown
  toolContext: Omit<ToolContext, 'stepKey'>
  savedSteps: number
  maxSteps: number
  maxNudges: number
  stopRequested: () => boolean
  abortSignal: AbortSignal
  saveRows: (rows: AgentMessageRow[]) => Promise<void>
}

// Runs the agent on the AI SDK's own tool loop, saving the messages of every
// step as it ends (onStepFinish) so a retry continues from the last saved one.
// Stops after the current step when the job is told to stop.
export const runAgentLoop = async (args: AgentLoopArgs): Promise<unknown> => {
  const saved = submittedOutput(args.messages, args.output)
  if (saved.found) return saved.value
  if (args.savedSteps >= args.maxSteps) {
    throw new RunBudgetError(args.agentName, args.maxSteps)
  }

  const messages = [...args.messages]
  // Tool results seen this attempt. Inside one streamText the model calls tools
  // and submits without the outer `messages` being rebuilt, so the saved rows
  // alone read empty for a same-step submit — the same reason the warehouse
  // counter is kept here. Seeded from the messages a resume reloaded.
  const observed: ObservedToolResult[] = observedToolResults(args.messages)
  let currentStep = args.savedSteps
  let callsThisStep = new Map<string, number>()
  const stepKey = (toolName: string): string => {
    const n = callsThisStep.get(toolName) ?? 0
    callsThisStep.set(toolName, n + 1)
    return `${currentStep}:${toolName}:${n}`
  }

  // A resumed attempt whose last saved row is the model's own reply (the one
  // before it ended without submitting) would send that reply as a prefill,
  // which the provider refuses, so it gets the nudge it never received.
  if (messages.at(-1)?.role === 'assistant') {
    await args.saveRows([nudgeRow(FINISH_NUDGE)])
    messages.push({ role: 'user', content: FINISH_NUDGE })
  }
  const warehouseTools = Object.entries(args.tools)
    .filter(([, agentTool]) => agentTool.readsWarehouse === true)
    .map(([name]) => name)
  let warehouseQueries = savedWarehouseQueriesSucceeded(
    messages,
    warehouseTools,
  )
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
    const parsed = args.output.safeParse(output)
    if (!parsed.success) {
      const problems = describeIssues(parsed.error.issues, ['output'])
      throw new ToolRefusalError(
        'schema',
        `The output does not match the schema. Fix these and call ${SUBMIT_TOOL} again:\n${problems.join('\n')}`,
      )
    }
    // An input-aware refusal, after the schema check so the model gets the
    // cheaper fix first. This is a refusal the model can answer with a
    // corrected submission; it is not a failure of the run.
    const runInput = args.runInput
    const inputAware =
      args.validateOutput &&
      typeof runInput === 'object' &&
      runInput !== null &&
      'organizationSlug' in runInput
        ? args.validateOutput(
            parsed.data,
            {
              ...runInput,
              organizationSlug: String(runInput.organizationSlug),
            },
            // What the run's tools actually returned, so a hook can check a
            // claim against evidence instead of against the model's own prose.
            // Includes results from the step in flight, which `messages` does
            // not hold yet, and is narrowed and bounded exactly as a resumed
            // seed would be.
            boundObserved(observed, args.validateOutputTools),
          )
        : null
    if (inputAware && inputAware.problems.length > 0) {
      throw new ToolRefusalError(
        'input_conflict',
        `The output conflicts with this run's input. Fix these and call ` +
          `${SUBMIT_TOOL} again:\n${inputAware.problems.join('\n')}`,
      )
    }
    // The anti-fabrication gate. Distinct from the schema check above on
    // purpose: an invented output is schema-valid, and the only evidence
    // that this one is not is that no warehouse query returned a row.
    if (
      warehouseTools.length > 0 &&
      warehouseQueries === 0 &&
      !carveOutApplies(parsed.data, args.dataRequiredUnless)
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
        const value = await instrumented.execute(input, {
          ...args.toolContext,
          stepKey: stepKey(name),
        })
        if (warehouseTools.includes(name) && warehouseQuerySucceeded(value)) {
          warehouseQueries++
        }
        observed.push({ toolName: name, value })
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
        recordInputs: false,
        recordOutputs: false,
      },
      prepareStep: ({ messages: stepMessages }) => {
        callsThisStep = new Map()
        return { messages: withCacheBreakpoint(stepMessages) }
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
        streamError = error
      },
      onStepFinish: async (step) => {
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
          currentStep++
        } catch (err) {
          saveError = err
        }
      },
    })
    await result.consumeStream()
    if (saveError !== undefined) throw saveError
    if (streamError !== undefined) throw streamError
    messages.push(...(await result.response).messages)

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
