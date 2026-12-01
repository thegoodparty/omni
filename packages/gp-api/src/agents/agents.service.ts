import {
  briefingProgressApplies,
  type BriefingProgressLine,
} from './briefingProgress'
import { OTEL_SERVICE_ENVIRONMENT } from '@/shared/util/appEnvironment.util'
import { Injectable, NotFoundException } from '@nestjs/common'
import type { ModelMessage } from 'ai'
import { z } from 'zod'
import {
  AgentMessageRole,
  type AgentRun,
  AgentRunStatus,
  type Prisma,
} from '@/generated/prisma'
import type { JobRun, WorkerContext } from '@/jobs/jobs.registry'
import { JobShutdownError, JobsService } from '@/jobs/jobs.service'
import { PrismaService } from '@/prisma/prisma.service'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { runInputRow, toModelMessages } from './agentMessages'
import { type AgentModel, AgentModels } from './agentModels'
import { withAgentRunSpan } from './agentRunSpans'
import { AGENTS } from './agents.registry'
import { FINISH_INSTRUCTIONS, runAgentLoop, RunStoppedError } from './aiSdkLoop'
import type { AgentDefinition } from './defineAgent'
import {
  type AgentManifest,
  agentManifest,
  manifestShapeHash,
} from './manifest'

export type AgentRunJobData = { runId: string }

// The step budget of one run, across every attempt.
const MAX_STEPS_PER_RUN = 120
const MAX_NUDGES_PER_ATTEMPT = 5
// As AgentExperimentResultService truncates the PMF Engine's errors.
const MAX_ERROR_LENGTH = 1000
const TERMINAL: AgentRunStatus[] = [
  AgentRunStatus.completed,
  AgentRunStatus.failed,
  AgentRunStatus.superseded,
]

const definitionOf = (name: string): AgentDefinition => {
  const definition = AGENTS[name]
  if (!definition) throw new NotFoundException(`no agent named ${name}`)
  return definition
}

// Agent inputs and message parts are JSON by construction: the input schema
// parsed them, or the model produced them.
const toJson = (value: unknown): Prisma.InputJsonValue => {
  const json = z.json().parse(JSON.parse(JSON.stringify(value)))
  if (json === null) throw new Error('agent run state cannot be null')
  return json
}

// gp-api's own agents (src/agents/AGENTS.md). A background run is an AgentRun
// whose AgentMessage rows are every message the run has written, chat and
// background sharing the one table. The agentRun job works a run; a retry loads
// the rows and calls the loop again.
@Injectable()
export class AgentsService extends createPrismaBase(MODELS.AgentRun) {
  constructor(
    private readonly jobs: JobsService,
    private readonly models: AgentModels,
  ) {
    super()
  }

  // The only way to start an agent.
  async run(name: string, input: unknown): Promise<{ runId: string }> {
    return this.runInTransaction(name, input, this.client)
  }

  // The same start, on a client the caller already holds — a transaction.
  // A caller whose dispatch has to commit with its own row (a user-supplied
  // agenda is bound to the run that reads it) needs the run to be created and
  // enqueued inside that transaction, or the binding and the run it names can
  // be committed apart and a losing dispatcher leaves a run nobody bound.
  // `jobs.send` inserts through the same transaction, so the job is invisible
  // until the binding is.
  async runInTransaction(
    name: string,
    input: unknown,
    client: Prisma.TransactionClient | PrismaService,
  ): Promise<{ runId: string }> {
    const definition = definitionOf(name)
    const parsed = definition.input.parse(input)
    const create = (tx: Prisma.TransactionClient) =>
      this.createRun(tx, {
        name,
        organizationSlug: parsed.organizationSlug,
        input: parsed,
        manifest: agentManifest(definition),
      })
    // A caller that already opened a transaction has to hand its client, so
    // this never nests a second one.
    const runId =
      '$transaction' in client
        ? await client.$transaction(create)
        : await create(client)
    return { runId }
  }

  // The agentRun worker.
  async execute(
    job: JobRun<AgentRunJobData>,
    context: WorkerContext,
  ): Promise<void> {
    const run = await this.model.findUnique({ where: { id: job.data.runId } })
    if (!run || TERMINAL.includes(run.status)) return

    // pg-boss timing the attempt out stops tools and model calls at once. A
    // deploy only asks the run to stop after its current step.
    const timedOut = new AbortController()
    job.signal.addEventListener('abort', () => {
      if (!(job.signal.reason instanceof JobShutdownError)) {
        timedOut.abort(job.signal.reason)
      }
    })

    try {
      const definition = definitionOf(run.agentName)
      const manifest = agentManifest(definition)
      const shapeHash = manifestShapeHash(manifest)
      if (run.shapeHash !== shapeHash) {
        await this.supersede(run, manifest, definition)
        return
      }

      // Conditional, because the read above is not a lock: a product that
      // supersedes this run between the read and here (a losing dispatch, a
      // shape change) must not have its verdict undone by this attempt's own
      // bookkeeping. An attempt that matches no row has lost the run and stops
      // instead of calling a model whose output nothing would publish.
      const { count: started } = await this.model.updateMany({
        where: {
          id: run.id,
          status: { in: [AgentRunStatus.queued, AgentRunStatus.running] },
        },
        data: {
          status: AgentRunStatus.running,
          startedAt: run.startedAt ?? new Date(),
        },
      })
      if (started === 0) {
        this.logger.info(
          { runId: run.id },
          'agent run was not started: it is no longer queued or running',
        )
        return
      }
      const agentModel = this.models.resolve(definition.model)
      // An artifact on the run means an earlier attempt finished the loop and
      // died before onArtifact: the output is settled, so this attempt writes
      // it where the product reads it and never calls the model again.
      const output =
        run.artifact !== null
          ? run.artifact
          : await withAgentRunSpan(
              {
                runId: run.id,
                agent: run.agentName,
                shapeHash,
                model: agentModel.modelId,
                provider: agentModel.provider,
              },
              async () => {
                const loopOutput = await this.runLoop(
                  run,
                  definition,
                  agentModel,
                  context,
                  {
                    stopRequested: () =>
                      job.signal.aborted &&
                      job.signal.reason instanceof JobShutdownError,
                    abortSignal: timedOut.signal,
                  },
                )
                // Inside the span and before onArtifact, so a task that dies
                // in between finds it here and does not redo the loop.
                await this.model.update({
                  where: { id: run.id },
                  data: { artifact: toJson(loopOutput) },
                })
                return loopOutput
              },
            )
      await definition.onArtifact(
        output,
        { runId: run.id, input: definition.input.parse(run.input) },
        context,
      )
      await this.finish(run, AgentRunStatus.completed)
    } catch (err) {
      // A task shutting down requeues the job without spending an attempt,
      // even on its last one, so a run marked failed here would be dead on
      // arrival: the requeued attempt returns on the TERMINAL check. An error
      // inside a step that was in flight at SIGTERM arrives as itself, not as
      // RunStoppedError, so the deadline is the signal, not the error type.
      const shuttingDown =
        job.signal.aborted && job.signal.reason instanceof JobShutdownError
      const lastAttempt = job.retryCount >= job.retryLimit
      if (lastAttempt && !shuttingDown && !(err instanceof RunStoppedError)) {
        const message = err instanceof Error ? err.message : String(err)
        await this.finish(run, AgentRunStatus.failed, message)
        // After the row says failed, so a hook that re-reads the run sees it.
        // A hook failure must not change the outcome the row already records:
        // the run is failed either way, and the job's error is the real one.
        try {
          await definitionOf(run.agentName).onFailure?.(
            {
              runId: run.id,
              input: definitionOf(run.agentName).input.parse(run.input),
              error: message,
            },
            context,
          )
        } catch (hookError) {
          this.logger.error(
            { err: hookError, runId: run.id, agent: run.agentName },
            'agent onFailure hook threw',
          )
        }
      }
      throw err
    }
  }

  private async createRun(
    tx: Prisma.TransactionClient,
    args: {
      name: string
      organizationSlug: string
      input: unknown
      manifest: AgentManifest
    },
  ): Promise<string> {
    const input = toJson(args.input)
    const { id } = await tx.agentRun.create({
      data: {
        agentName: args.name,
        organizationSlug: args.organizationSlug,
        status: AgentRunStatus.queued,
        manifest: toJson(args.manifest),
        shapeHash: manifestShapeHash(args.manifest),
        input,
        // The run's input is its first message, so a resume and onArtifact both
        // read it from one place.
        messages: { create: { ...runInputRow(input), index: 0 } },
      },
      select: { id: true },
    })
    await this.jobs.send('agentRun', { runId: id }, { tx })
    return id
  }

  // The saved rows were written under another manifest, so they stay on this
  // run (readable, and counted toward its tokens) and a fresh run starts in
  // their place from the same input.
  private async supersede(
    run: AgentRun,
    manifest: AgentManifest,
    definition: AgentDefinition,
  ): Promise<void> {
    const shapeHash = manifestShapeHash(manifest)
    const freshId = await this.client.$transaction(async (tx) => {
      // The product's own lock first, so this transaction takes locks in the
      // same order its other writers do (slot, then run). False means the run
      // is no longer the one the product is waiting for — a finalize replaced
      // its upload while this attempt was queued — and a successor would be a
      // live run nothing points at that could still publish over the
      // replacement.
      if (definition.onSupersedeStart) {
        const stillCurrent = await definition.onSupersedeStart(
          {
            runId: run.id,
            // The stored JSON, parsed by the agent's own schema — the hook's
            // declared type, and the same input the successor will start from.
            input: definition.input.parse(run.input),
          },
          tx,
        )
        if (!stillCurrent) {
          this.logger.info(
            { runId: run.id, shapeHash },
            'agent run is no longer current; a shape change starts no successor',
          )
          return null
        }
      }

      // Conditional: a run a product already moved to a terminal state (a
      // superseded, failed or completed one) must not be relabelled or have a
      // successor minted for it. `execute` reads the run outside any lock, so
      // this is the one place the verdict is decided.
      const { count: retired } = await tx.agentRun.updateMany({
        where: {
          id: run.id,
          status: { in: [AgentRunStatus.queued, AgentRunStatus.running] },
        },
        data: { status: AgentRunStatus.superseded, finishedAt: new Date() },
      })
      if (retired === 0) {
        this.logger.info(
          { runId: run.id, shapeHash },
          'agent run was already terminal; a shape change starts no successor',
        )
        return null
      }
      const successorRunId = await this.createRun(tx, {
        name: run.agentName,
        organizationSlug: run.organizationSlug,
        input: run.input,
        manifest,
      })
      // In the same transaction that starts the successor, so a product that
      // bound the old run to something either moves that binding or the whole
      // supersede rolls back. Without it the successor is a run nothing points
      // at: it cannot read the document it was dispatched for, and the product
      // treats its slot as still owned by the superseded run.
      if (definition.onSuperseded) {
        await definition.onSuperseded(
          { runId: run.id, successorRunId, input: run.input },
          tx,
        )
      }
      return successorRunId
    })
    if (freshId === null) return
    this.logger.info(
      { runId: run.id, supersededBy: freshId, shapeHash },
      'agent run shape changed; started a fresh run',
    )
  }

  private async finish(
    run: AgentRun,
    status: AgentRunStatus,
    error?: string,
  ): Promise<void> {
    await this.model.update({
      where: { id: run.id },
      data: {
        status,
        finishedAt: new Date(),
        ...(error !== undefined && {
          error: error.slice(0, MAX_ERROR_LENGTH),
        }),
      },
    })
  }

  private async runLoop(
    run: AgentRun,
    definition: AgentDefinition,
    agentModel: AgentModel,
    context: WorkerContext,
    control: {
      stopRequested: () => boolean
      abortSignal: AbortSignal
    },
  ): Promise<unknown> {
    const rows = await this.client.agentMessage.findMany({
      where: { agentRunId: run.id },
      orderBy: { index: 'asc' },
    })
    const messages: ModelMessage[] = toModelMessages(rows)
    const savedSteps = rows.filter(
      (row) => row.role === AgentMessageRole.assistant,
    ).length

    return runAgentLoop({
      agentName: run.agentName,
      model: agentModel.model,
      modelId: agentModel.modelId,
      system: definition.prompt + FINISH_INSTRUCTIONS,
      messages,
      tools: definition.tools,
      output: definition.output,
      ...(definition.dataRequiredUnless && {
        dataRequiredUnless: definition.dataRequiredUnless,
      }),
      ...(definition.validateOutput && {
        validateOutput: definition.validateOutput,
      }),
      toolContext: {
        runId: run.id,
        organizationSlug: run.organizationSlug,
        signal: control.abortSignal,
        get: context.get,
      },
      // Preview-only, briefing-only progress: numbers and a run id, so a
      // stalled run can be told apart from a busy one in the logs.
      ...(briefingProgressApplies(run.agentName, OTEL_SERVICE_ENVIRONMENT) && {
        onProgress: (line: BriefingProgressLine) => {
          this.logger.info(
            { agentProgress: line.event, ...line.fields },
            `agent progress: ${line.event}`,
          )
        },
      }),
      savedSteps,
      maxSteps: MAX_STEPS_PER_RUN,
      maxNudges: MAX_NUDGES_PER_ATTEMPT,
      stopRequested: control.stopRequested,
      abortSignal: control.abortSignal,
      saveRows: async (newRows) => {
        // Read from the table, not counted in memory: rows a killed attempt
        // wrote are here, and a resume starts after them.
        const highest = await this.client.agentMessage.findFirst({
          where: { agentRunId: run.id },
          orderBy: { index: 'desc' },
          select: { index: true },
        })
        const start = (highest?.index ?? -1) + 1
        await this.client.agentMessage.createMany({
          data: newRows.map((row, offset) => ({
            agentRunId: run.id,
            index: start + offset,
            role: row.role,
            parts: toJson(row.parts),
            model: row.model ?? null,
            inputTokens: row.inputTokens ?? null,
            outputTokens: row.outputTokens ?? null,
            cacheReadTokens: row.cacheReadTokens ?? null,
            cacheWriteTokens: row.cacheWriteTokens ?? null,
          })),
        })
      },
    })
  }
}
