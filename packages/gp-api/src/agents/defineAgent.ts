import type { z } from 'zod'
import type { WorkerContext } from '@/jobs/jobs.registry'
import type { ObservedToolResult } from './aiSdkLoop'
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
  // An input-aware check on the output, run at submit BEFORE anything is
  // accepted: a refusal comes back to the model as a tool error it can fix, so
  // a corrected submission succeeds in the same run rather than the run
  // failing. Use it only for a rule that needs BOTH the input and the output;
  // anything the output alone can decide belongs in `output`'s own refinement.
  // It runs again as a backstop in `onArtifact`'s caller, so a bad artifact is
  // never persisted even if a submit ever slipped through.
  // Method syntax on purpose: its parameters are bivariant, so the concrete
  // agent's shapes erase to the registry's `AgentDefinition` the way
  // `JobDefinition.worker` erases to `JobDefinition<object>`.
  validateOutput?(
    output: z.infer<O>,
    input: z.infer<I>,
    // What the run's tools actually returned, narrowed to
    // `validateOutputTools`, newest first and bounded.
    observed: ObservedToolResult[],
  ): { problems: string[] } | null
  // The tools `validateOutput` reads. Evidence is filtered to these BEFORE any
  // count or byte bound, so unrelated page reads in the same run cannot crowd
  // them out; declare exactly what the check parses.
  validateOutputTools?: readonly string[]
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
  const { onFailure, validateOutput, validateOutputTools, ...rest } = definition
  return {
    ...rest,
    ...(validateOutput && { validateOutputTools }),
    ...(validateOutput && {
      // Typed here, untyped for the registry: the loop hands both as `unknown`,
      // and this is the one place they become the agent's own shapes.
      validateOutput: (
        output: unknown,
        input: unknown,
        observed: ObservedToolResult[],
      ) =>
        validateOutput(
          definition.output.parse(output),
          definition.input.parse(input),
          observed,
        ),
    }),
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
  }
}
