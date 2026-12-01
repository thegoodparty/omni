import type { afterAll, beforeAll } from 'vitest'
import {
  annotateRedacted,
  annotateWith,
  suiteVerdictAnnotation,
  excerpt,
  redactSecrets,
  redactedJson,
  renderValue,
  type Annotate,
} from './annotation'
import { createArmContext, probeArm, type ArmName, type ArmUser } from './arm'
import { createArmWatch, type ArmWatch } from './armVersion'
import { vitestGlobals, type VitestGlobals } from './expectedResult'
import { createGrader, DEFAULT_DIMENSIONS, type GradedPair } from './grade'
import { resolveJudgeModel } from './model'
import { noisyCriteria } from './noiseList'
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
    let rechecks = 0
    vitest.beforeAll(async () => {
      if (!urls.base || !urls.candidate) throw new Error(message)
      if (!env.JUDGE_MODEL) throw new Error('JUDGE_MODEL is not set')
      if (!env.CLERK_SECRET_KEY) throw new Error('CLERK_SECRET_KEY is not set')
      grader = createGrader({ model: resolveJudgeModel(env.JUDGE_MODEL) })
      const reachability = await Promise.all([
        probeArm(urls.base),
        probeArm(urls.candidate),
      ])
      const failures = reachability.filter((arm) => !arm.ok)
      if (failures.length)
        throw new Error(
          redactSecrets(failures.map((arm) => arm.detail).join('\n')),
        )
      watch = createArmWatch({ base: urls.base, candidate: urls.candidate })
      await watch.start()
    }, 90_000)

    for (const theCase of suite.cases) {
      vitest.it.concurrent(
        theCase.id,
        async (context) => {
          const annotate = annotateWith(context)
          const annotateJson = annotateRedacted(context)
          const armWatch = watch!
          const grading = theCase.grading ?? {}
          const dimensions = Object.entries({
            ...DEFAULT_DIMENSIONS,
            ...grading.dimensions,
          }).map(([name, question]) => ({ name, question }))
          // Pass 2's attempts are numbered 4 to 6, so annotations, the
          // not-judged list and the reporter stay keyed by attempt alone.
          const runPass = async (pass: 1 | 2) => {
            const pairs: GradedPair[] = []
            await Promise.all(
              Array.from({ length: ATTEMPTS_PER_PASS }, async (_, index) => {
                const attempt = (pass - 1) * ATTEMPTS_PER_PASS + index + 1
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
                for (const [side, arm] of [
                  ['base', base!],
                  ['candidate', candidate!],
                ] as const) {
                  if (arm.output === undefined) {
                    notJudged.push({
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
                  } of pair.orders) {
                    await annotateJson(
                      redactedJson({
                        attempt,
                        aArm,
                        reasoning,
                        handledWhen: handled,
                        changes,
                      }),
                      'pairwise-order',
                    )
                  }
                  await annotateJson(
                    redactedJson({
                      attempt,
                      changes: pair.changes,
                      disagreements: pair.disagreements,
                    }),
                    'pairwise-decision',
                  )
                  pairs.push(pair)
                } catch (error) {
                  notJudged.push({
                    caseId: theCase.id,
                    attempt,
                    side: 'grader',
                    runs: [...base!.runs, ...candidate!.runs].map(
                      ({ runId, status }) => ({ runId, status }),
                    ),
                    error: excerpt(String(error)),
                  })
                  await annotate(
                    `Attempt ${attempt}: ${excerpt(String(error))}`,
                    'pairwise-not-judged',
                  )
                }
              }),
            )
            return pairs
          }

          attempted += ATTEMPTS_PER_PASS
          const baseAtStart = await armWatch.observe('base')
          const first = await runPass(1)
          let second: GradedPair[] | undefined
          let skipped: RecheckSkip | undefined
          if (
            readCaseVerdict({ caseId: theCase.id, readings: first }).verdict ===
            'WORSE'
          ) {
            if (rechecks >= MAX_RECHECKS) skipped = 'over_cap'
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
          // The tally goes in first, so a case that judged nothing is in the
          // report and in the suite's coverage, and then fails on its own.
          if (first.length === 0)
            throw new Error(`No pairs could be judged for ${theCase.id}`)
        },
        140 * 60_000,
      )
    }

    vitest.afterAll(async ({}, task) => {
      const armWatch = watch
      if (armWatch !== undefined)
        await Promise.all(ARMS.map((arm) => armWatch.observe(arm)))
      const voided = armWatch?.candidateMoved() ?? false
      const verdict = readVerdict({
        cases,
        notJudged:
          attempted - cases.reduce((total, tally) => total + tally.judged, 0),
      })
      Object.assign(task.meta, {
        pairwiseVerdict: suiteVerdictAnnotation(verdict),
        // Redacted per string, not after stringify: the broad pattern would eat
        // the `n` of an escaped newline and leave invalid JSON.
        pairwiseNotJudged: {
          type: 'pairwise-not-judged',
          message: redactedJson(notJudged),
        },
        pairwiseArms: armWatch?.seen() ?? { base: [], candidate: [] },
        pairwiseVoid: voided,
      })
      if (!attempted) return
      // A candidate that changed mid-run means the pairs compare more than
      // one candidate, so no label read from them stands.
      if (voided) throw new Error(`${suite.name}: VOID`)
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
  if (vitest && beforeAll && afterAll)
    registerPairwiseSuite(suite, { ...vitest, beforeAll, afterAll })
  return suite
}
