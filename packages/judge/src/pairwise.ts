import type { afterAll, beforeAll } from 'vitest'
import type { ToolSet } from 'ai'
import {
  annotateWith,
  excerpt,
  renderValue,
  type Annotate,
} from './annotation'
import { createArmContext, probeArm, type ArmName, type ArmUser } from './arm'
import { UNREADABLE, readArmCommit } from './armVersion'
import { vitestGlobals, type VitestGlobals } from './expectedResult'
import {
  compareOutputs,
  GradingFailedError,
  type FailedTry,
  type TokenUsage,
} from './grade'
import { resolveJudgeModel } from './model'
import { isNoisyCase } from './noiseList'
import {
  ATTEMPTS_PER_PASS,
  readCaseVerdict,
  readRecheckedCase,
  readVerdict,
  type CaseTally,
  type PairPreference,
  type PairReading,
  type RecheckSkip,
} from './stats'
import {
  createPairwiseAgentEvalSuite,
  type AgentRunResult,
  type EvalCase,
  type PairwiseAgentEvalSuite,
  type PairwiseAgentEvalSuiteDefinition,
} from './suite'
import { createWebSearchTools, webSearchEnabled } from './webSearch'

// A re-check is a second full pass of a case. Four bounds what a broadly
// broken candidate can add to one suite's spend.
export const MAX_RECHECKS = 4
const ARMS = ['base', 'candidate'] as const

export type NotJudgedAttempt = {
  caseId: string
  attempt: number
  side: ArmName | 'grader'
  runs: Pick<AgentRunResult, 'runId' | 'status'>[]
  error: string
  // The grader's tries, when every one of them failed a retryable way.
  failedTries?: FailedTry[]
}

export type PairwiseGrading = {
  attempt: number
  // Which arm was shown as output A in this attempt.
  aArm: ArmName
  preference: PairPreference
  reason: string
  usage: TokenUsage
  finishReason: string
  tries: number
}

export type PairwiseArmVersions = {
  base: string[]
  candidate: string[]
}

export type PairwiseVitest = VitestGlobals & {
  beforeAll: typeof beforeAll
  afterAll: typeof afterAll
}

const readCommitOrUnreadable = async (baseUrl: string) =>
  (await readArmCommit(baseUrl)) ?? UNREADABLE

const runArm = async <Input>(
  suite: PairwiseAgentEvalSuite<Input>,
  theCase: EvalCase<Input>,
  arm: ArmName,
  baseUrl: string,
  attempt: number,
  annotate: Annotate,
) => {
  let user: ArmUser | undefined
  let output: string | undefined
  let error: string | undefined
  const runs: Pick<AgentRunResult, 'runId' | 'status'>[] = []
  try {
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
        runs.push({ runId, status })
        if (status === 'completed' && result.artifact === null)
          throw new Error('Agent run completed without an artifact')
        return { runId, status, engine, ...result }
      },
    }
    await theCase.setup?.(ctx)
    const result = await suite.run(theCase.input, ctx)
    if (typeof result !== 'string')
      throw new Error('The suite did not return a string')
    if (!result.trim()) throw new Error('The suite returned a blank string')
    output = result
  } catch (thrown) {
    error = excerpt(thrown instanceof Error ? thrown.message : String(thrown))
  }
  await annotate(
    renderValue({
      arm,
      attempt,
      runs,
      status: error === undefined ? 'completed' : 'failed',
      output: output === undefined ? undefined : excerpt(output),
      error,
    }),
    'pairwise-run',
  )
  return { output, error, runs }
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
    let model: ReturnType<typeof resolveJudgeModel>
    let tools: ToolSet | undefined
    let candidateStart: string | undefined
    const cases: CaseTally[] = []
    const notJudged: NotJudgedAttempt[] = []
    const arms: PairwiseArmVersions = { base: [], candidate: [] }
    let attempted = 0
    let graded = 0
    let rechecks = 0
    vitest.beforeAll(async () => {
      if (!urls.base || !urls.candidate) throw new Error(message)
      if (!env.JUDGE_MODEL) throw new Error('JUDGE_MODEL is not set')
      if (!env.CLERK_SECRET_KEY) throw new Error('CLERK_SECRET_KEY is not set')
      model = resolveJudgeModel(env.JUDGE_MODEL)
      tools = webSearchEnabled(env) ? await createWebSearchTools() : undefined
      const reachability = await Promise.all([
        probeArm(urls.base),
        probeArm(urls.candidate),
      ])
      const failures = reachability.filter((arm) => !arm.ok)
      if (failures.length)
        throw new Error(failures.map((arm) => arm.detail).join('\n'))
      const [base, candidate] = await Promise.all([
        readCommitOrUnreadable(urls.base),
        readCommitOrUnreadable(urls.candidate),
      ])
      candidateStart = candidate
      arms.base.push(base)
      arms.candidate.push(candidate)
    }, 90_000)

    for (const theCase of suite.cases) {
      vitest.it.concurrent(
        theCase.id,
        async (context) => {
          const annotate = annotateWith(context)
          const grading = theCase.grading ?? {}
          const task = `Suite: ${suite.name}\nCase: ${theCase.id}\nInput: ${JSON.stringify(theCase.input)}`
          const missed: NotJudgedAttempt[] = []
          const readingsOf = new Map<number, PairReading>()
          // Pass 2's attempts are numbered 4 to 6, so annotations and the
          // not-judged list stay keyed by attempt alone.
          const runPass = async (pass: 1 | 2) => {
            await Promise.all(
              Array.from({ length: ATTEMPTS_PER_PASS }, async (_, index) => {
                const attempt = (pass - 1) * ATTEMPTS_PER_PASS + index + 1
                attempted += 1
                // Alternating presentation order: attempts 1 and 3 show the
                // base as A, attempt 2 the candidate, and the re-check mirrors
                // the first pass.
                const candidateIsA = index % 2 === 1
                const aArm: ArmName = candidateIsA ? 'candidate' : 'base'
                const [base, candidate] = await Promise.all(
                  ARMS.map((arm) =>
                    runArm(
                      suite,
                      theCase,
                      arm,
                      urls[arm]!,
                      attempt,
                      annotate,
                    ),
                  ),
                )
                for (const [side, arm] of [
                  ['base', base!],
                  ['candidate', candidate!],
                ] as const) {
                  if (arm.output === undefined) {
                    missed.push({
                      caseId: theCase.id,
                      attempt,
                      side,
                      runs: arm.runs,
                      error: arm.error ?? 'no output',
                    })
                  }
                }
                const baseOutput = base!.output
                const candidateOutput = candidate!.output
                if (baseOutput === undefined || candidateOutput === undefined)
                  return
                try {
                  const result = await compareOutputs({
                    model,
                    tools,
                    task,
                    grading,
                    a: candidateIsA ? candidateOutput : baseOutput,
                    b: candidateIsA ? baseOutput : candidateOutput,
                  })
                  const { preference, reason } = result.output
                  const oriented: PairPreference =
                    preference === 'same'
                      ? 'same'
                      : (preference === 'A') === candidateIsA
                        ? 'candidate'
                        : 'base'
                  readingsOf.set(attempt, { attempt, preference: oriented, reason })
                  const decision: PairwiseGrading = {
                    attempt,
                    aArm,
                    preference: oriented,
                    reason,
                    usage: result.usage,
                    finishReason: result.finishReason,
                    tries: result.tries,
                  }
                  await annotate(JSON.stringify(decision), 'pairwise-decision')
                } catch (error) {
                  missed.push({
                    caseId: theCase.id,
                    attempt,
                    side: 'grader',
                    runs: [...base!.runs, ...candidate!.runs],
                    error: excerpt(String(error)),
                    ...(error instanceof GradingFailedError
                      ? { failedTries: error.failedTries }
                      : {}),
                  })
                  await annotate(
                    `Attempt ${attempt}: ${excerpt(String(error))}`,
                    'pairwise-not-judged',
                  )
                }
              }),
            )
            const readings = [...readingsOf.entries()]
              .filter(([attempt]) =>
                pass === 1
                  ? attempt <= ATTEMPTS_PER_PASS
                  : attempt > ATTEMPTS_PER_PASS,
              )
              .sort(([left], [right]) => left - right)
              .map(([, reading]) => reading)
            graded += readings.length
            return readings
          }

          const first = await runPass(1)
          let second: PairReading[] | undefined
          let skipped: RecheckSkip | undefined
          if (
            readCaseVerdict({ caseId: theCase.id, readings: first }).verdict ===
            'WORSE'
          ) {
            if (rechecks >= MAX_RECHECKS) skipped = 'over_cap'
            else {
              rechecks += 1
              second = await runPass(2)
            }
          }
          const tally = readRecheckedCase({
            caseId: theCase.id,
            first,
            second,
            noisy: isNoisyCase(suite.name, theCase.id),
            notJudged: ATTEMPTS_PER_PASS - first.length,
            secondNotJudged:
              second === undefined ? 0 : ATTEMPTS_PER_PASS - second.length,
            skipped,
          })
          cases.push(tally)
          notJudged.push(...missed)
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
      const [baseEnd, candidateEnd] = await Promise.all([
        readCommitOrUnreadable(urls.base!),
        readCommitOrUnreadable(urls.candidate!),
      ])
      if (!arms.base.includes(baseEnd)) arms.base.push(baseEnd)
      if (!arms.candidate.includes(candidateEnd)) arms.candidate.push(candidateEnd)
      // The candidate is this PR's preview: a new commit means a push or a
      // merge landed mid-run. The base is only recorded; whether its change
      // matters is the guard's call, made with git.
      const voided =
        candidateStart !== undefined && candidateEnd !== candidateStart
      const verdict = readVerdict({
        cases,
        notJudged: attempted - graded,
      })
      Object.assign(task.meta, {
        pairwiseVerdict: verdict,
        pairwiseNotJudged: notJudged,
        pairwiseArms: arms,
        pairwiseVoid: voided,
      })
      if (!attempted) return
      // A candidate that changed mid-run means the pairs compare more than
      // one candidate, so no label read from them stands.
      if (voided) throw new Error(`${suite.name}: VOID`)
      if (verdict.label === 'WORSE' || verdict.label === "CAN'T JUDGE")
        throw new Error(`${suite.name}: ${verdict.label}`)
    }, 90_000)
  })
}

export const definePairwiseAgentEvalSuite = <Input>(
  name: string,
  definition: PairwiseAgentEvalSuiteDefinition<Input>,
): PairwiseAgentEvalSuite<Input> => {
  const suite = createPairwiseAgentEvalSuite(name, definition)
  const vitest = vitestGlobals()
  vitest?.describe.skip(suite.name, () => {
    for (const theCase of suite.cases) vitest.it(theCase.id, () => {})
  })
  return suite
}
