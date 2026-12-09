import type { afterAll, beforeAll } from 'vitest'
import {
  annotateWith,
  suiteVerdictAnnotation,
  excerpt,
  renderValue,
  type Annotate,
} from './annotation'
import { createArmContext, probeArm, type ArmName, type ArmUser } from './arm'
import { createArmWatch, type ArmWatch } from './armVersion'
import { vitestGlobals, type VitestGlobals } from './expectedResult'
import {
  createGrader,
  DEFAULT_DIMENSIONS,
  GradingFailedError,
  type FailedTry,
  type GradedPair,
} from './grade'
import { registerAgenticPairwiseSuite } from './pairwise/suite'
import { resolveJudgeModel } from './model'
import { noisyCriteria } from './noiseList'
import {
  noPairsStop,
  readStop,
  readStopFile,
  stopMessage,
  stopRun,
  suiteStopped,
} from './stop'
import {
  ATTEMPTS_PER_PASS,
  readCaseVerdict,
  readRecheckedCase,
  readVerdict,
  type CaseTally,
  type RecheckSkip,
} from './stats'
import {
  createPairwiseAgentEvalSuite,
  type AgentRunResult,
  type EvalCase,
  type PairwiseAgentEvalSuite,
  type PairwiseAgentEvalSuiteDefinition,
} from './suite'

// A re-check is a second full pass of a case. Four bounds what a broadly
// broken candidate can add to one suite's spend.
export const MAX_RECHECKS = 4
const ARMS = ['base', 'candidate'] as const
const runArm = async <Input>(
  suite: PairwiseAgentEvalSuite<Input>,
  theCase: EvalCase<Input>,
  arm: ArmName,
  baseUrl: string,
  attempt: number,
  annotate: Annotate,
  watch: ArmWatch,
) => {
  const started = Date.now()
  let setupMs = 0
  let runMs = 0
  let user: ArmUser | undefined
  let output: string | undefined
  let error: string | undefined
  const runs: Pick<AgentRunResult, 'runId' | 'status' | 'engine'>[] = []
  try {
    await watch.observe(arm)
    if (watch.candidateMoved())
      throw new Error('the candidate arm changed mid-run')
    const context = await createArmContext({
      arm,
      baseUrl,
      profile: suite.profile,
      mode: suite.mode,
      annotate,
    })
    user = context.user
    const ctx = {
      ...context.ctx,
      runAgent: async (
        name: string,
        input: Parameters<typeof context.ctx.runAgent>[1],
      ) => {
        const { runId, status, engine, ...result } = await context.ctx.runAgent(
          name,
          input,
        )
        runs.push({ runId, status, engine: engine ?? 'not reported' })
        if (status === 'completed' && result.artifact === null)
          throw new Error('Agent run completed without an artifact')
        return { runId, status, engine, ...result }
      },
    }
    const setupStarted = Date.now()
    try {
      await theCase.setup?.(ctx)
    } finally {
      setupMs = Date.now() - setupStarted
    }
    const runStarted = Date.now()
    try {
      const result = await suite.run(theCase.input, ctx)
      if (typeof result !== 'string')
        throw new Error('The suite did not return a string')
      if (!result.trim()) throw new Error('The suite returned a blank string')
      output = result
    } finally {
      runMs = Date.now() - runStarted
    }
  } catch (thrown) {
    error = excerpt(thrown instanceof Error ? thrown.message : String(thrown))
  }
  await annotate(
    renderValue({
      arm,
      attempt,
      runs,
      setupMs,
      runMs,
      elapsedMs: Date.now() - started,
      status: error === undefined ? 'completed' : 'failed',
      clerkUserId: user?.clerkUserId,
      orgSlug: user?.orgSlug,
      output: output === undefined ? undefined : excerpt(output),
      error,
    }),
    'pairwise-run',
  )
  return { output, error, runs }
}

// A re-check compares the same two builds as pass 1, or it does not count:
// the candidate must not have moved, and dev must serve the commit it served
// when this case's pass 1 started.
const armsChanged = async (
  watch: ArmWatch,
  baseAtStart: string | undefined,
): Promise<RecheckSkip | undefined> => {
  const [base] = await Promise.all([
    watch.observe('base'),
    watch.observe('candidate'),
  ])
  if (watch.candidateMoved()) return 'candidate_changed'
  if (base === undefined || baseAtStart === undefined) return 'base_unreadable'
  return base === baseAtStart ? undefined : 'base_changed'
}

export type NotJudgedAttempt = {
  caseId: string
  attempt: number
  side: ArmName | 'grader'
  runs: Pick<AgentRunResult, 'runId' | 'status'>[]
  error: string
  // The grader's tries, when every one of them failed a retryable way.
  failedTries?: FailedTry[]
}

// An arm's whole output, or why it has none. The `pairwise-run` annotation
// carries only an excerpt.
export type ArmReply = { output?: string; error?: string }

export type PairwiseReply = {
  attempt: number
  base: ArmReply
  candidate: ArmReply
}

export type PairwiseVitest = VitestGlobals & {
  beforeAll: typeof beforeAll
  afterAll: typeof afterAll
}

export const registerPairwiseSuite = <Input>(
  suite: PairwiseAgentEvalSuite<Input>,
  vitest: PairwiseVitest,
  env = process.env,
) => {
  const urls = { base: env.JUDGE_BASE_URL, candidate: env.JUDGE_CANDIDATE_URL }
  // A worker in this invocation already stopped it and left its reason behind.
  // Vitest's pool starts suite files as workers free up, so this is where a
  // queued file is kept from starting at all: no arm run, no test user, no
  // grading call. The suite still FAILS rather than skipping, because the
  // harness failing is a failure of this file too, and the run's exit code is
  // what the job reads.
  const inherited = env.JUDGE_STOP_FILE
    ? readStopFile(env.JUDGE_STOP_FILE)
    : undefined
  if (inherited !== undefined) {
    stopRun(inherited)
    vitest.describe(suite.name, () => {
      vitest.beforeAll(async () => {
        throw new Error(stopMessage(suite.name, inherited))
      }, 90_000)
      for (const theCase of suite.cases)
        vitest.it.concurrent(theCase.id, async () => {
          throw new Error(stopMessage(suite.name, inherited))
        })
      vitest.afterAll(async ({}, task) => {
        Object.assign(task.meta, {
          pairwiseVerdict: suiteVerdictAnnotation(
            readVerdict({ cases: [], notJudged: 0, stopped: inherited }),
          ),
          pairwiseArms: { base: [], candidate: [] },
          pairwiseVoid: false,
          pairwiseStopped: {
            type: 'pairwise-stopped',
            message: JSON.stringify(inherited),
          },
        })
      })
    })
    return
  }
  const missing = [
    !urls.base && 'JUDGE_BASE_URL',
    !urls.candidate && 'JUDGE_CANDIDATE_URL',
  ].filter(Boolean)
  const message = `Pairwise eval ${suite.name}: set ${missing.join(' and ')}`
  if (missing.length && env.JUDGE_REQUIRE_PAIRWISE !== 'true') {
    console.info(message)
    vitest.describe.skip(suite.name, () => {
      for (const theCase of suite.cases)
        vitest.it.concurrent(theCase.id, () => {})
    })
    return
  }

  vitest.describe(suite.name, () => {
    let grader: ReturnType<typeof createGrader>
    let watch: ArmWatch | undefined
    const cases: CaseTally[] = []
    const notJudged: NotJudgedAttempt[] = []
    let attempted = 0
    let graded = 0
    let rechecks = 0
    vitest.beforeAll(async () => {
      if (!urls.base || !urls.candidate) throw new Error(message)
      if (!env.JUDGE_MODEL) throw new Error('JUDGE_MODEL is not set')
      if (!env.CLERK_SECRET_KEY) throw new Error('CLERK_SECRET_KEY is not set')
      grader = createGrader({ model: resolveJudgeModel(env.JUDGE_MODEL) })
      // A reason from a previous suite in this process means a stop was
      // recorded without a file to write it to; this suite starts nothing.
      const alreadyStopped = suiteStopped()
      if (alreadyStopped !== undefined)
        throw new Error(stopMessage(suite.name, alreadyStopped))
      const reachability = await Promise.all([
        probeArm(urls.base),
        probeArm(urls.candidate),
      ])
      const failures = reachability.filter((arm) => !arm.ok)
      if (failures.length)
        throw new Error(failures.map((arm) => arm.detail).join('\n'))
      watch = createArmWatch({ base: urls.base, candidate: urls.candidate })
      await watch.start()
    }, 90_000)

    for (const theCase of suite.cases) {
      vitest.it.concurrent(
        theCase.id,
        async (context) => {
          const annotate = annotateWith(context)
          // Test meta, not an annotation: Vitest's default reporter prints a
          // failed test's annotations into the log, and a reply can be long.
          const replies: PairwiseReply[] = []
          Object.assign(context.task.meta, { pairwiseReplies: replies })
          const armWatch = watch!
          // A case that arrives after the run stopped schedules nothing: no
          // test user, no agent run, no grading call. Its test fails, because
          // the harness failing is a failure here too, not a quiet skip.
          const arrivedStopped = suiteStopped()
          if (arrivedStopped !== undefined) {
            attempted += ATTEMPTS_PER_PASS
            const message = stopMessage(suite.name, arrivedStopped)
            await annotate(message, 'pairwise-stopped')
            throw new Error(message)
          }
          const grading = theCase.grading ?? {}
          const dimensions = Object.entries({
            ...DEFAULT_DIMENSIONS,
            ...grading.dimensions,
          }).map(([name, question]) => ({ name, question }))
          const missed: NotJudgedAttempt[] = []
          // Pass 2's attempts are numbered 4 to 6, so annotations, the
          // not-judged list and the reporter stay keyed by attempt alone.
          const runPass = async (pass: 1 | 2) => {
            const pairs: GradedPair[] = []
            await Promise.all(
              Array.from({ length: ATTEMPTS_PER_PASS }, async (_, index) => {
                const attempt = (pass - 1) * ATTEMPTS_PER_PASS + index + 1
                attempted += 1
                // An attempt dispatched after the run stopped schedules
                // nothing: what stopped it is a configuration failure every
                // later call meets too, so it would only spend again. Attempts
                // already running are not recalled, and a background run
                // already dispatched cannot be cancelled through the run
                // routes.
                if (suiteStopped() !== undefined) return
                const [base, candidate] = await Promise.all(
                  ARMS.map((arm) =>
                    runArm(
                      suite,
                      theCase,
                      arm,
                      urls[arm]!,
                      attempt,
                      annotate,
                      armWatch,
                    ),
                  ),
                )
                replies.push({
                  attempt,
                  base: { output: base!.output, error: base!.error },
                  candidate: {
                    output: candidate!.output,
                    error: candidate!.error,
                  },
                })
                for (const [side, arm] of [
                  ['base', base!],
                  ['candidate', candidate!],
                ] as const) {
                  if (arm.output === undefined) {
                    missed.push({
                      caseId: theCase.id,
                      attempt,
                      side,
                      runs: arm.runs.map(({ runId, status }) => ({
                        runId,
                        status,
                      })),
                      error: arm.error ?? 'no output',
                    })
                  }
                }
                const baseOutput = base!.output
                const candidateOutput = candidate!.output
                if (baseOutput === undefined || candidateOutput === undefined)
                  return
                // An attempt still to grade when another stopped the run is
                // work that cannot change the answer: a stop arrives from a
                // provider refusing credentials, so this call would be refused
                // too. Already-dispatched agent runs are not cancellable and
                // are not claimed as stopped; only the grading call is skipped.
                if (suiteStopped() !== undefined) return
                try {
                  const pair = await grader.gradePair({
                    caseId: theCase.id,
                    attempt,
                    grading,
                    dimensions,
                    baseOutput,
                    candidateOutput,
                    task: `Suite: ${suite.name}\nCase: ${theCase.id}\nInput: ${JSON.stringify(theCase.input)}`,
                  })
                  for (const {
                    aArm,
                    reasoning,
                    handled,
                    changes,
                    tries,
                    finishReason,
                    usage,
                  } of pair.orders) {
                    await annotate(
                      JSON.stringify({
                        attempt,
                        aArm,
                        reasoning,
                        handledWhen: handled,
                        changes,
                        tries,
                        finishReason,
                        usage,
                      }),
                      'pairwise-order',
                    )
                  }
                  await annotate(
                    JSON.stringify({
                      attempt,
                      changes: pair.changes,
                      disagreements: pair.disagreements,
                    }),
                    'pairwise-decision',
                  )
                  pairs.push(pair)
                } catch (error) {
                  missed.push({
                    caseId: theCase.id,
                    attempt,
                    side: 'grader',
                    runs: [...base!.runs, ...candidate!.runs].map(
                      ({ runId, status }) => ({ runId, status }),
                    ),
                    error: excerpt(String(error)),
                    ...(error instanceof GradingFailedError
                      ? { failedTries: error.failedTries }
                      : {}),
                  })
                  await annotate(
                    `Attempt ${attempt}: ${excerpt(String(error))}`,
                    'pairwise-not-judged',
                  )
                  // A grader a provider refuses is configuration, not the
                  // moment's: nothing left in this case or this run can be
                  // graded, so it stops here rather than spending the rest.
                  const stop = readStop(error, theCase.id)
                  if (stop === undefined) return
                  stopRun(stop)
                  await annotate(
                    stopMessage(suite.name, stop),
                    'pairwise-stopped',
                  )
                }
              }),
            )
            graded += pairs.length
            return pairs
          }

          const baseAtStart = await armWatch.observe('base')
          const first = await runPass(1)
          // Nothing is re-checked after a stop: pass 2 spends twice on the same
          // refusal, and a stopped run's readings decide nothing anyway.
          const stoppedAfterPass = suiteStopped()
          let second: GradedPair[] | undefined
          let skipped: RecheckSkip | undefined =
            stoppedAfterPass === undefined ? undefined : 'stopped'
          if (
            stoppedAfterPass === undefined &&
            readCaseVerdict({ caseId: theCase.id, readings: first }).verdict ===
              'WORSE'
          ) {
            if (first.length < ATTEMPTS_PER_PASS) skipped = 'unjudged_pairs'
            else if (rechecks >= MAX_RECHECKS) skipped = 'over_cap'
            else {
              rechecks += 1
              skipped = await armsChanged(armWatch, baseAtStart)
              if (skipped === undefined) {
                second = await runPass(2)
                skipped = await armsChanged(armWatch, baseAtStart)
              }
            }
          }
          const tally = readRecheckedCase({
            caseId: theCase.id,
            first,
            second,
            noisy: noisyCriteria(suite.name, theCase.id),
            notJudged: ATTEMPTS_PER_PASS - first.length,
            secondNotJudged:
              second === undefined ? 0 : ATTEMPTS_PER_PASS - second.length,
            skipped,
          })
          cases.push(tally)
          notJudged.push(...missed)
          // The tally goes in first, so a case that judged nothing is in the
          // report and in the suite's coverage, and then stops the run. Nothing
          // was compared, and no later case can improve on that answer.
          if (first.length === 0 && suiteStopped() === undefined)
            stopRun(
              noPairsStop(
                theCase.id,
                missed.map(({ side }) => side),
              ),
            )
          const stopped = suiteStopped()
          if (stopped !== undefined) {
            const message = stopMessage(suite.name, stopped)
            await annotate(message, 'pairwise-stopped')
            throw new Error(message)
          }
          if (missed.length > 0) {
            const attempts = missed
              .map(({ attempt, side }) => `attempt ${attempt} (${side})`)
              .join(', ')
            throw new Error(
              `${suite.name}: CAN'T JUDGE case ${theCase.id}: ${attempts}. See Not judged attempts.`,
            )
          }
        },
        140 * 60_000,
      )
    }

    vitest.afterAll(async ({}, task) => {
      const armWatch = watch
      if (armWatch !== undefined)
        await Promise.all(ARMS.map((arm) => armWatch.observe(arm)))
      const voided = armWatch?.candidateMoved() ?? false
      const stopped = suiteStopped()
      const verdict = readVerdict({
        cases,
        notJudged: attempted - graded,
        ...(stopped === undefined ? {} : { stopped }),
      })
      Object.assign(task.meta, {
        pairwiseVerdict: suiteVerdictAnnotation(verdict),
        pairwiseNotJudged: {
          type: 'pairwise-not-judged',
          message: JSON.stringify(notJudged),
        },
        pairwiseArms: armWatch?.seen() ?? { base: [], candidate: [] },
        pairwiseVoid: voided,
        ...(stopped === undefined
          ? {}
          : {
              pairwiseStopped: {
                type: 'pairwise-stopped',
                message: JSON.stringify(stopped),
              },
            }),
      })
      if (!attempted && stopped === undefined) return
      // A candidate that changed mid-run means the pairs compare more than
      // one candidate, so no label read from them stands.
      if (voided) throw new Error(`${suite.name}: VOID`)
      if (stopped !== undefined && !voided)
        throw new Error(stopMessage(suite.name, stopped))
      if (verdict.label === 'WORSE' || verdict.label === "CAN'T JUDGE") {
        throw new Error(`${suite.name}: ${verdict.label}`)
      }
    }, 90_000)
  })
}

export const definePairwiseAgentEvalSuite = <Input>(
  name: string,
  definition: PairwiseAgentEvalSuiteDefinition<Input>,
): PairwiseAgentEvalSuite<Input> => {
  const suite = createPairwiseAgentEvalSuite(name, definition)
  const vitest = vitestGlobals()
  const { beforeAll, afterAll } = globalThis as Partial<PairwiseVitest>
  if (vitest && process.env.JUDGE_PAIRWISE === 'agentic') {
    registerAgenticPairwiseSuite(suite, vitest)
  } else if (vitest && beforeAll && afterAll) {
    registerPairwiseSuite(suite, { ...vitest, beforeAll, afterAll })
  }
  return suite
}
