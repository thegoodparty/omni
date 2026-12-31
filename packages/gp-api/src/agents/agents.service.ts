import { Injectable, NotFoundException } from '@nestjs/common'
import type { ModelMessage } from 'ai'
import { z } from 'zod'
import {
  AgentMessageRole,
  type AgentRun,
  AgentRunStatus,
  Prisma,
} from '@/generated/prisma'
import type { JobRun, WorkerContext } from '@/jobs/jobs.registry'
import { JobShutdownError, JobsService } from '@/jobs/jobs.service'
import { isPrivatePeopleTool } from '@/llm/tools/peopleDataReceipt'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { runInputRow, toModelMessages } from './agentMessages'
import { type AgentModel, resolveAgentModel } from './agentModels'
import { AGENT_RUN_QUEUE } from './agentRunQueue'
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
// Keep a persisted failure within the error column's limit.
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

// Postgres jsonb refuses U+0000 and Prisma refuses a lone UTF-16 surrogate,
// and fetched pages, search snippets and PDF text can carry both. A retry
// fetches the same text, so one would fail every attempt of the run.
const storableString = (value: string) =>
  value.replaceAll('\u0000', '\uFFFD').toWellFormed()

// Agent inputs and message parts are JSON by construction: the input schema
// parsed them, or the model produced them.
const toJson = (value: unknown): Prisma.InputJsonValue => {
  const text = JSON.stringify(
    value,
    (_key, item: Prisma.JsonValue | undefined) =>
      typeof item === 'string' ? storableString(item) : item,
  )
  const json = z.json().parse(JSON.parse(text))
  if (json === null) throw new Error('agent run state cannot be null')
  return json
}

// How much a step weighed, for the write-failure log line: a size the column
// refused and a character it refused read the same from the outside. A payload
// JSON.stringify cannot read reports no size rather than replacing the error
// that sent us here.
const rowsByteSize = (rows: unknown): number | undefined => {
  try {
    return Buffer.byteLength(JSON.stringify(rows))
  } catch {
    return undefined
  }
}

// gp-api's own agents (src/agents/AGENTS.md). A background run is an AgentRun
// whose AgentMessage rows are every message the run has written, chat and
// background sharing the one table. The agentRun job works a run; a retry loads
// the rows and calls the loop again.
@Injectable()
export class AgentsService extends createPrismaBase(MODELS.AgentRun) {
  constructor(private readonly jobs: JobsService) {
    super()
  }

  // The only way to start an agent.
  async run(
    name: string,
    input: unknown,
    options: { tx?: Prisma.TransactionClient } = {},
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
    const runId = options.tx
      ? await create(options.tx)
      : await this.client.$transaction(create)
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
    const abortExpiredAttempt = () => {
      if (!(job.signal.reason instanceof JobShutdownError)) {
        timedOut.abort(job.signal.reason)
      }
    }
    if (job.signal.aborted) abortExpiredAttempt()
    else
      job.signal.addEventListener('abort', abortExpiredAttempt, { once: true })

    try {
      const definition = definitionOf(run.agentName)
      const manifest = agentManifest(definition)
      const shapeHash = manifestShapeHash(manifest)
      if (run.shapeHash !== shapeHash) {
        if (!definition.input.safeParse(run.input).success) {
          await this.finish(
            run,
            AgentRunStatus.failed,
            'Stored run input is incompatible with the current agent',
          )
          return
        }
        await this.supersede(run, manifest, definition.onSuperseded)
        return
      }

      await this.model.update({
        where: { id: run.id },
        data: {
          status: AgentRunStatus.running,
          startedAt: run.startedAt ?? new Date(),
        },
      })
      const input = definition.input.parse(run.input)
      const validation = { ...context, runId: run.id }
      await definition.validateRun?.(input, {
        ...validation,
        phase: run.artifact === null ? 'before' : 'after',
      })
      // An artifact on the run means an earlier attempt finished the loop and
      // died before onArtifact: the output is settled, so this attempt writes
      // it where the product reads it and never calls the model again.
      let output: Parameters<typeof definition.onArtifact>[0] = run.artifact
      if (output === null) {
        const agentModel = resolveAgentModel(definition.model)
        output = await withAgentRunSpan(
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
            await definition.validateRun?.(input, {
              ...validation,
              phase: 'after',
            })
            timedOut.signal.throwIfAborted()
            // Inside the span and before onArtifact, so a task that dies
            // in between finds it here and does not redo the loop.
            await this.model.update({
              where: { id: run.id },
              data: { artifact: toJson(loopOutput) },
            })
            return loopOutput
          },
        )
      }
      timedOut.signal.throwIfAborted()
      await definition.onArtifact(output, { runId: run.id, input }, context)
      const completion = definition.completion?.(output, input)
      if (completion?.status === 'continue') {
        const nextInput = definition.input.parse(completion.input)
        await this.client.$transaction(async (tx) => {
          const claim = await tx.agentRun.updateMany({
            where: { id: run.id, status: AgentRunStatus.running },
            data: {
              status: AgentRunStatus.superseded,
              finishedAt: new Date(),
            },
          })
          if (claim.count === 0) return
          const continuationId = await this.createRun(tx, {
            name: run.agentName,
            organizationSlug: run.organizationSlug,
            input: nextInput,
            manifest,
            startAfter: completion.startAfter,
          })
          await definition.onContinuation?.(run.id, continuationId, tx)
        })
        return
      }
      if (completion?.status === 'failed') {
        await this.fail(run, completion.error, context)
        return
      }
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
        await this.fail(
          run,
          err instanceof Error ? err.message : String(err),
          context,
        )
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
      startAfter?: Date
    },
  ): Promise<string> {
    const input = toJson(args.input)
    await tx.$executeRaw`SET LOCAL app.compat_dispatch = 'on'`
    const { id } = await tx.agentRun.create({
      data: {
        agentName: args.name,
        organizationSlug: args.organizationSlug,
        status: AgentRunStatus.queued,
        dispatchGeneration: 'compat',
        manifest: toJson(args.manifest),
        shapeHash: manifestShapeHash(args.manifest),
        input,
        // The run's input is its first message, so a resume and onArtifact both
        // read it from one place.
        messages: { create: { ...runInputRow(input), index: 0 } },
      },
      select: { id: true },
    })
    await this.jobs.send(
      AGENT_RUN_QUEUE,
      { runId: id },
      {
        tx,
        startAfter: args.startAfter,
      },
    )
    return id
  }

  // The saved rows were written under another manifest, so they stay on this
  // run (readable, and counted toward its tokens) and a fresh run starts in
  // their place from the same input.
  private async supersede(
    run: AgentRun,
    manifest: AgentManifest,
    onSuperseded: AgentDefinition['onSuperseded'],
  ): Promise<void> {
    const shapeHash = manifestShapeHash(manifest)
    const freshId = await this.client.$transaction(async (tx) => {
      await tx.agentRun.update({
        where: { id: run.id },
        data: { status: AgentRunStatus.superseded, finishedAt: new Date() },
      })
      const replacementId = await this.createRun(tx, {
        name: run.agentName,
        organizationSlug: run.organizationSlug,
        input: run.input,
        manifest,
      })
      await onSuperseded?.(run.id, replacementId, tx)
      return replacementId
    })
    this.logger.info(
      { runId: run.id, supersededBy: freshId, shapeHash },
      'agent run shape changed; started a fresh run',
    )
  }

  private async fail(run: AgentRun, error: string, context: WorkerContext) {
    await this.finish(run, AgentRunStatus.failed, error)
    // After the row says failed, so a hook that re-reads the run sees it.
    // A hook failure must not change the outcome the row already records:
    // the run is failed either way, and the job's error is the real one.
    try {
      const definition = definitionOf(run.agentName)
      await definition.onFailure?.(
        { runId: run.id, input: definition.input.parse(run.input), error },
        context,
      )
    } catch (hookError) {
      this.logger.error(
        { err: hookError, runId: run.id, agent: run.agentName },
        'agent onFailure hook threw',
      )
    }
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
          error: storableString(error.slice(0, MAX_ERROR_LENGTH)),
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
    const hasPrivatePeopleTools = Object.keys(definition.tools).some(
      isPrivatePeopleTool,
    )

    return runAgentLoop({
      agentName: run.agentName,
      model: agentModel.model,
      modelId: agentModel.modelId,
      system: definition.prompt + FINISH_INSTRUCTIONS,
      messages,
      tools: definition.tools,
      output: definition.output,
      input: definition.input.parse(run.input),
      ...(definition.validateOutput && {
        validateOutput: definition.validateOutput,
      }),
      ...(definition.dataRequiredUnless && {
        dataRequiredUnless: definition.dataRequiredUnless,
      }),
      ...(definition.allowWithoutWarehouseData && {
        allowWithoutWarehouseData: definition.allowWithoutWarehouseData,
      }),
      ...(definition.validateOutputEvidence && {
        validateOutputEvidence: definition.validateOutputEvidence,
      }),
      toolContext: {
        runId: run.id,
        organizationSlug: run.organizationSlug,
        runInput: z.json().parse(run.input),
        signal: control.abortSignal,
        get: context.get,
      },
      savedSteps,
      maxSteps: MAX_STEPS_PER_RUN,
      maxNudges: MAX_NUDGES_PER_ATTEMPT,
      stopRequested: control.stopRequested,
      abortSignal: control.abortSignal,
      // The only record of why a private-tools model call failed: the loop
      // stores a generic message, and the provider's own error would carry the
      // prompt. ENG-11846.
      onModelCallError: (failure) =>
        this.logger.error(
          {
            ...failure,
            runId: run.id,
            agent: run.agentName,
            model: agentModel.modelId,
          },
          'agent model call failed',
        ),
      saveRows: async (newRows) => {
        // Read from the table, not counted in memory: rows a killed attempt
        // wrote are here, and a resume starts after them.
        const highest = await this.client.agentMessage.findFirst({
          where: { agentRunId: run.id },
          orderBy: { index: 'desc' },
          select: { index: true },
        })
        const start = (highest?.index ?? -1) + 1
        try {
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
        } catch (err) {
          if (!hasPrivatePeopleTools) throw err
          const code =
            err instanceof Prisma.PrismaClientKnownRequestError
              ? err.code
              : undefined
          // Metadata only. These rows can hold private people and voter data,
          // and Prisma's own message can echo a value it refused to validate,
          // so neither the error nor its message is logged: the safe wrapper
          // below stays the whole disclosure. Without these fields a dead
          // letter names no cause at all (ENG-11839).
          this.logger.error(
            {
              runId: run.id,
              agent: run.agentName,
              stepIndex: start,
              rows: newRows.length,
              bytes: rowsByteSize(newRows),
              errName: err instanceof Error ? err.name : typeof err,
              errCode: code,
            },
            'agent message write failed',
          )
          const message = 'Failed to persist background agent messages'
          throw Object.assign(
            new Error(code ? `${message} (${code})` : message),
            { name: 'AgentMessageWriteError', ...(code && { code }) },
          )
        }
      },
    })
  }
}
