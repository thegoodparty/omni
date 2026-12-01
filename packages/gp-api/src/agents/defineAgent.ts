import type { Prisma } from '@/generated/prisma'
import type { z } from 'zod'
import type { ObservedToolResult } from './aiSdkLoop'
import type { WorkerContext } from '@/jobs/jobs.registry'
import type { AgentTool } from './tools/tool'

export type AgentDefinition<
  I extends z.ZodType<{ organizationSlug: string }> = z.ZodType<{
    organizationSlug: string
  }>,
  O extends z.ZodType = z.ZodType,
> = {
  // The run's input. organizationSlug is the run's owner, and the whole input
  // is AgentRun.input and the run's first message.
  input: I
  // Checked when the model calls submitOutput. The input and output schemas
  // are the run's manifest, and their hash is its shapeHash (manifest.ts).
  output: O
  model: string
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
  // than derived, because gp-api's manifest is only the input and output
  // schemas, and the carve-out's values are the agent's own vocabulary.
  dataRequiredUnless?: { field: string; values: readonly string[] }
  // The agent's own check on a submitted output, against the tool results the
  // run actually saw (`observedToolResults`). Return a message to refuse the
  // submission — the model is told what is wrong and may fix it — or null to
  // accept. Unlike the schema and no-data gates this is the agent's own rule,
  // so it lives with the agent. Absent means no such check.
  validateOutput?: (
    output: z.infer<O>,
    observed: readonly ObservedToolResult[],
  ) => string | null
  // Saves the validated output where the product reads it. It can run twice
  // for one run, so make it an upsert.
  onArtifact: (
    artifact: z.infer<O>,
    run: { runId: string; input: z.infer<I> },
    context: WorkerContext,
  ) => Promise<void>
  // A run that ended `failed` (its last attempt threw and is not a deploy
  // shutdown). An agent whose product chains off its completion needs this:
  // without it a failed link leaves the next one waiting on a run that never
  // lands, and the page polls a chain that will never settle. Runs after the
  // failure is recorded and never on a requeue, so one failure is one call.
  onFailure?: (
    run: { runId: string; input: z.infer<I>; error: string | null },
    context: WorkerContext,
  ) => Promise<void>
  // Runs FIRST inside the supersede transaction, before any row of the old run
  // is touched. A product whose own writers take a lock (the agenda slot lock)
  // takes it here, in the same order they do, so supersede can never hold the
  // run row while waiting for a slot lock that a finalize holds while waiting
  // for that same row — the deadlock this hook exists to make impossible.
  //
  // Returning false means "this run is no longer the one I am waiting for": no
  // successor is created, because a successor would be a live run nothing
  // points at that can still publish over what replaced it.
  onSupersedeStart?: (
    args: { runId: string; input: z.infer<I> },
    tx: Prisma.TransactionClient,
  ) => Promise<boolean>
  // A shape change superseded this run and started `successorRunId` from the
  // same input in the same transaction. An agent whose product binds a run to
  // something (a stored document, a slot row) has to move that binding to the
  // successor here, or the successor runs with nothing pointing at it and the
  // product treats it as a run it never dispatched. Called inside the
  // transaction that creates the successor, so the binding and the run it
  // names commit together.
  onSuperseded?: (
    args: {
      runId: string
      successorRunId: string
      // The stored input, unparsed: defineAgent parses it with the agent's own
      // schema exactly as it does for onFailure.
      input: unknown
    },
    tx: Prisma.TransactionClient,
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
  const { onFailure, onSuperseded, onSupersedeStart, validateOutput, ...rest } =
    definition
  return {
    ...rest,
    onArtifact: async (artifact, run, context) =>
      definition.onArtifact(
        definition.output.parse(artifact),
        { runId: run.runId, input: definition.input.parse(run.input) },
        context,
      ),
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
    ...(onSupersedeStart && {
      // The caller already parsed (it needed the shape for its own call), so
      // this only re-states the declared type the erased registry entry wants.
      onSupersedeStart: (args, tx) =>
        onSupersedeStart(
          // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
          args as { runId: string; input: z.infer<I> },
          tx,
        ),
    }),
    ...(validateOutput && {
      // The engine validated the output against this same schema before calling
      // the hook, so re-parsing here is what makes the typed shape true rather
      // than asserted.
      validateOutput: (output, observed) => {
        const parsed = definition.output.safeParse(output)
        // Unparseable is not "acceptable": the engine validated it a moment
        // ago, so this only fires if the two schemas disagree, and passing it
        // would silently drop the agent's own check.
        if (!parsed.success) {
          return 'The output could not be re-read against its own schema; submit it again.'
        }
        return validateOutput(parsed.data, observed)
      },
    }),
    ...(onSuperseded && {
      // Parsed here, once, from the stored JSON — the same way onFailure is.
      // The engine hands over whatever `AgentRun.input` holds, not a shape it
      // has already validated.
      onSuperseded: async (args, tx) =>
        onSuperseded(
          {
            runId: args.runId,
            successorRunId: args.successorRunId,
            input: definition.input.parse(args.input),
          },
          tx,
        ),
    }),
  }
}
