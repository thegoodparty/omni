import type { z } from 'zod'
import type { Prisma } from '@/generated/prisma'
import type { WorkerContext } from '@/jobs/jobs.registry'
import { isFireworksModelId, type InferenceModelId } from '@/llm/modelCatalog'
import { isPrivatePeopleTool } from '@/llm/tools/peopleDataReceipt'
import type { AgentTool } from './tools/tool'

export type RecordedToolResults = ReadonlyMap<
  string,
  readonly Awaited<ReturnType<AgentTool['execute']>>[]
>

type AgentValidationContext = WorkerContext & {
  runId: string
  phase: 'before' | 'after'
}

type AgentCompletion<I> =
  | { status: 'failed'; error: string }
  | { status: 'continue'; input: I; startAfter: Date }

export type AgentDefinition<
  I extends z.ZodType<{ organizationSlug: string }> = z.ZodType<{
    organizationSlug: string
  }>,
  O extends z.ZodType = z.ZodType,
> = {
  // The run's input. organizationSlug is the run's owner, and the whole input
  // is AgentRun.input and the run's first message.
  input: I
  // Checked when the model calls submitOutput. The agent schemas and tool
  // contracts are the run's manifest, hashed as shapeHash (manifest.ts).
  output: O
  model: InferenceModelId
  // The system prompt.
  prompt: string
  // Every tool the agent has, by name. The name is the agent's, not the tool's:
  // the loop turns each entry into an AI SDK tool under its key.
  tools: Record<string, AgentTool>
  // The PMF Engine broker's anti-fabrication gate, same contract
  // (`scope.data_required_unless` in
  // packages/gp-ai/broker/endpoints/artifact_publish.py): an agent whose tool
  // reads a warehouse table may not submit an output that no successful query
  // backs, unless its `field` carries one of `values`. Declared here rather
  // than derived, because the carve-out's values are the agent's own
  // vocabulary.
  dataRequiredUnless?: { field: string; values: readonly string[] }
  validateRun?: (
    input: z.infer<I>,
    context: AgentValidationContext,
  ) => Promise<void>
  // A schema-valid output that explicitly omits modeled evidence.
  allowWithoutWarehouseData?: (
    artifact: z.infer<O>,
    results: RecordedToolResults,
  ) => boolean
  validateOutputEvidence?: (
    artifact: z.infer<O>,
    results: RecordedToolResults,
  ) => string | undefined
  // A deterministic check on a schema-valid output, run before submitOutput
  // accepts it. Returning a message refuses the submission and shows the model
  // the message to correct.
  validateOutput?: (
    artifact: z.infer<O>,
    input: z.infer<I>,
  ) => string | undefined
  // Saves the validated output where the product reads it. It can run twice
  // for one run, so make it an upsert.
  onArtifact: (
    artifact: z.infer<O>,
    run: { runId: string; input: z.infer<I> },
    context: WorkerContext,
  ) => Promise<void>
  completion?: (
    artifact: z.infer<O>,
    input: z.infer<I>,
  ) => AgentCompletion<z.infer<I>> | undefined
  onContinuation?: (
    runId: string,
    continuationId: string,
    tx: Prisma.TransactionClient,
  ) => Promise<void>
  // Rebind product rows before a replacement job can start.
  onSuperseded?: (
    runId: string,
    replacementId: string,
    tx: Prisma.TransactionClient,
  ) => Promise<void>
  // Staff may reopen a failed run only if its failure hook and product writes
  // are safe to repeat, including after newer work has started.
  allowDeadLetterRedrive: boolean
  // A run that ended `failed` after a completion decision or its last attempt.
  // An agent whose product chains off its completion needs this:
  // without it a failed link leaves the next one waiting on a run that never
  // lands, and the page polls a chain that will never settle. Runs after the
  // failure is recorded. If a redriven run fails again, this hook runs again
  // for the same run ID.
  onFailure?: (
    run: { runId: string; input: z.infer<I>; error: string | null },
    context: WorkerContext,
  ) => Promise<void>
}

// Erases the definition's own input and output types so every agent fits one
// registry type. onArtifact parses on the way in, so the runner can hand it
// whatever the run submitted and stored.
export const defineAgent = <
  I extends z.ZodType<{ organizationSlug: string }>,
  O extends z.ZodType,
>(
  definition: AgentDefinition<I, O>,
): AgentDefinition => {
  if (
    isFireworksModelId(definition.model) &&
    Object.keys(definition.tools).some(isPrivatePeopleTool)
  ) {
    throw new Error('Agents with private people tools must use a Claude model')
  }
  const {
    completion,
    onFailure,
    validateRun,
    allowWithoutWarehouseData,
    validateOutputEvidence,
    validateOutput,
    ...rest
  } = definition
  return {
    ...rest,
    ...(validateRun && {
      validateRun: (input, context) =>
        validateRun(definition.input.parse(input), context),
    }),
    onArtifact: async (artifact, run, context) =>
      definition.onArtifact(
        definition.output.parse(artifact),
        { runId: run.runId, input: definition.input.parse(run.input) },
        context,
      ),
    ...(allowWithoutWarehouseData && {
      allowWithoutWarehouseData: (artifact, results) =>
        allowWithoutWarehouseData(definition.output.parse(artifact), results),
    }),
    ...(validateOutputEvidence && {
      validateOutputEvidence: (artifact, results) =>
        validateOutputEvidence(definition.output.parse(artifact), results),
    }),
    ...(validateOutput && {
      validateOutput: (artifact, input) =>
        validateOutput(
          definition.output.parse(artifact),
          definition.input.parse(input),
        ),
    }),
    ...(completion && {
      completion: (artifact, input) =>
        completion(
          definition.output.parse(artifact),
          definition.input.parse(input),
        ),
    }),
    ...(onFailure && {
      onFailure: async (run, context) =>
        onFailure(
          {
            runId: run.runId,
            input: definition.input.parse(run.input),
            error: run.error,
          },
          context,
        ),
    }),
  }
}
