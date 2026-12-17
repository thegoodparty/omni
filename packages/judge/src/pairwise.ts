import type { TestModeElectionPreset } from '@goodparty_org/contracts'
import type { TestRace } from '@goodparty_org/test-users'
import type { afterAll, beforeAll } from 'vitest'
import type { ToolSet } from 'ai'
import { annotateWith, excerpt, renderValue, type Annotate } from './annotation'
import { vitestGlobals, type VitestGlobals } from './expectedResult'
import {
  compareOutputs,
  createWebSearchTools,
  GradingFailedError,
  resolveJudgeModel,
  type FailedTry,
  type TokenUsage,
} from './general-grader'
import {
  createArmContext,
  probeArm,
  readArmCommit,
  UNREADABLE,
  type ArmName,
} from './arm'
import type { AgentRunResult, EvalContext } from './chatTurns'

export type {
  AgentRunResult,
  AgentRunStatus,
  EvalApi,
  EvalContext,
} from './chatTurns'
export type { ArmName } from './arm'

// A suite declares which kind of test user its cases need, and one profile for
// all of them: a case's three attempts are three identities with that same
// profile, so only the account differs between attempts.
export type EvalMode = 'win' | 'serve'

export type SuiteProfile = {
  // The name the test identity is given, so a case's attempts read as one
  // person under three accounts. Leave it unset unless a case reads the name:
  // it is also the campaign slug, and gp-api gives up after 100 suffixes on a
  // shared dev database, so a suite that reuses one name fails every run at
  // test-user setup once that namespace is full.
  firstName?: string
  lastName?: string
  // win: the real office the campaign runs for. The district the agent sees is
  // derived from the race gp-api resolves for this office; it is not a separate
  // setting.
  race?: TestRace
  // win: the campaign's election state, computed by gp-api from its own clock.
  election?: TestModeElectionPreset
  // serve: the office the elected office is bound to, and its term. A position
  // id is what gives the org a district; an unbound office resolves no district
  // and every district-scoped agent read comes back unavailable.
  positionId?: string
  positionName?: string
  termStartDate?: string
  termEndDate?: string
}

export type EvalCase<Input> = {
  id: string
  input: Input
  // State the case needs before the agent runs. Through public routes, or by
  // running another agent: never by writing rows.
  setup?: (ctx: EvalContext) => Promise<void>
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

export type PairwiseAgentEvalSuite<Input> = {
  readonly isPairwiseAgentEvalSuite: true
  name: string
  mode: EvalMode
  profile: SuiteProfile
  // Method syntax on purpose. A suite's `run` takes its own input type, and the
  // runner holds discovered suites with that type erased: method parameters are
  // compared bivariantly, so a typed suite is assignable to the erased view
  // instead of needing a cast at the boundary. `cases` is covariant already.
  run(input: Input, ctx: EvalContext): Promise<string>
  cases: EvalCase<Input>[]
}

// A suite as the runner sees it, after discovery: the input type is erased
// because nothing outside the suite knows it, and the only caller of `run` is
// the runner, handing back the same case's own input.
export type AnyPairwiseAgentEvalSuite = PairwiseAgentEvalSuite<unknown>

export type PairwiseAgentEvalSuiteDefinition<Input> = {
  mode: EvalMode
  profile: SuiteProfile
  run: (input: Input, ctx: EvalContext) => Promise<string>
  cases: EvalCase<Input>[]
}

export const createPairwiseAgentEvalSuite = <Input>(
  name: string,
  definition: PairwiseAgentEvalSuiteDefinition<Input>,
): PairwiseAgentEvalSuite<Input> => {
  if (!name) throw new Error('A suite needs a name')
  if (definition.cases.length === 0) {
    throw new Error(`Suite '${name}' has no cases`)
  }
  const ids = new Set<string>()
  for (const theCase of definition.cases) {
    if (!theCase.id) throw new Error(`Suite '${name}' has a case with no id`)
    if (ids.has(theCase.id)) {
      throw new Error(`Suite '${name}' has two cases with id '${theCase.id}'`)
    }
    ids.add(theCase.id)
  }
  return { ...definition, name, isPairwiseAgentEvalSuite: true }
}

export const isPairwiseAgentEvalSuite = (
  value: unknown,
): value is PairwiseAgentEvalSuite<unknown> =>
  typeof value === 'object' &&
  value !== null &&
  (value as { isPairwiseAgentEvalSuite?: unknown }).isPairwiseAgentEvalSuite ===
    true

// The verdict, read case by case rather than pooled. A suite compares two
// builds of one agent, so the evidence for a change is a case whose behavior
// moved the same way more than once. Nothing here is a significance test: two
// attempts of one case agreeing on a preference is the bar for a regression,
// which must then repeat on a re-check of the same case, and all three
// first-pass attempts are the bar for an improvement. The bar is about
// repetition of an observed behavior, not about a p-value.

export type ChangeDirection = 'better' | 'worse'

export type PairPreference = 'base' | 'candidate' | 'same'

// One attempt's preference, already oriented to the arms: "base" means the
// candidate was read worse.
export type PairReading = {
  attempt: number
  preference: PairPreference
  reason?: string
}

export type ConfirmedChange = {
  caseId: string
  direction: ChangeDirection
  attempts: { attempt: number; reason: string }[]
}

// The fewest attempts of one case that confirm a regression. Two of three: a
// single attempt cannot tell a repeated behavior from one reading that happened
// to move, and requiring all three would let one flaky attempt bury a defect.
export const CONFIRMING_ATTEMPTS = 2

// Attempts of one case in one pass, on each arm. Also the fewest first-pass
// attempts that confirm an improvement: nothing re-checks one, and on identical
// code about one Campaign Assistant run in ten read BETTER on two of three.
export const ATTEMPTS_PER_PASS = 3

// Of the six attempts across a case's two passes, the fewest that must read a
// regression worse, with none reading it better. A plain repeat (two of three,
// twice) still left about one no-change suite in eight WORSE in the noise
// audit; five of six is the per-case test that data supports.
export const REPEAT_ATTEMPTS = 5

export type CaseVerdictLabel = 'BETTER' | 'WORSE' | 'NO DIFFERENCE FOUND'

export type RecheckSkip = 'over_cap'

export type RecheckOutcome = 'confirmed' | 'not_repeated' | 'not_rechecked'

export type CaseRecheck = {
  outcome: RecheckOutcome
  reason?: RecheckSkip
  second?: CaseTally
}

export type CaseTally = {
  caseId: string
  verdict: CaseVerdictLabel
  // Judged pairs and attempts of this case that went unjudged, for this pass.
  judged: number
  notJudged: number
  confirmed: ConfirmedChange[]
  // Attempts the grader read as no material difference.
  ties: number
  // Present only when pass 1 confirmed a regression.
  recheck?: CaseRecheck
}

const confirmedAttempts = (
  caseId: string,
  direction: ChangeDirection,
  readings: readonly PairReading[],
): ConfirmedChange => ({
  caseId,
  direction,
  attempts: readings.map(({ attempt, reason }) => ({
    attempt,
    reason: reason ?? '',
  })),
})

const verdictOf = (confirmed: readonly ConfirmedChange[]): CaseVerdictLabel =>
  confirmed.some(({ direction }) => direction === 'worse')
    ? 'WORSE'
    : confirmed.some(({ direction }) => direction === 'better')
      ? 'BETTER'
      : 'NO DIFFERENCE FOUND'

// A case's verdict, from the preferences its own attempts read. A confirmed
// regression wins outright: an improvement in the same case, or in any other,
// does not cancel it.
export const readCaseVerdict = ({
  caseId,
  readings,
  notJudged = 0,
}: {
  caseId: string
  readings: readonly PairReading[]
  notJudged?: number
}): CaseTally => {
  const worse = readings.filter(({ preference }) => preference === 'base')
  const better = readings.filter(({ preference }) => preference === 'candidate')
  const confirmed: ConfirmedChange[] = []
  if (worse.length >= CONFIRMING_ATTEMPTS)
    confirmed.push(confirmedAttempts(caseId, 'worse', worse))
  else if (better.length >= ATTEMPTS_PER_PASS)
    confirmed.push(confirmedAttempts(caseId, 'better', better))
  return {
    caseId,
    verdict: verdictOf(confirmed),
    judged: readings.length,
    notJudged,
    confirmed,
    ties: readings.filter(({ preference }) => preference === 'same').length,
  }
}

// A case after its re-check. `first` and `second` are the two passes'
// readings, pass 2's attempts numbered after pass 1's; `second` is absent when
// pass 2 never ran, and `skipped` says why it did not run.
//
// A regression pass 1 confirmed stays confirmed only when pass 2 confirms it
// too, at least REPEAT_ATTEMPTS of the six attempts read it worse and none reads
// the candidate better. Improvements are pass 1's alone: pass 2's tally is kept
// in `recheck.second` for the record and never read for one.
export const readRecheckedCase = ({
  caseId,
  first,
  second,
  notJudged = 0,
  secondNotJudged = 0,
  skipped,
}: {
  caseId: string
  first: readonly PairReading[]
  second?: readonly PairReading[]
  notJudged?: number
  secondNotJudged?: number
  skipped?: RecheckSkip
}): CaseTally => {
  const tally = readCaseVerdict({ caseId, readings: first, notJudged })
  if (!tally.confirmed.some(({ direction }) => direction === 'worse'))
    return tally
  const counted = skipped === undefined ? second : undefined
  const secondTally =
    counted === undefined
      ? undefined
      : readCaseVerdict({
          caseId,
          readings: counted,
          notJudged: secondNotJudged,
        })
  const readings = [...first, ...(counted ?? [])]
  const worseAttempts = readings.filter(
    ({ preference }) => preference === 'base',
  )
  const betterAttempts = readings.filter(
    ({ preference }) => preference === 'candidate',
  )
  const repeated =
    secondTally?.confirmed.some(({ direction }) => direction === 'worse') ===
      true &&
    worseAttempts.length >= REPEAT_ATTEMPTS &&
    betterAttempts.length === 0
  const outcome: RecheckOutcome =
    skipped !== undefined
      ? 'not_rechecked'
      : secondTally === undefined
        ? 'not_rechecked'
        : repeated
          ? 'confirmed'
          : 'not_repeated'
  const confirmed = repeated
    ? [confirmedAttempts(caseId, 'worse', worseAttempts)]
    : []
  return {
    ...tally,
    verdict: verdictOf(confirmed),
    confirmed,
    recheck: {
      outcome,
      ...(skipped === undefined ? {} : { reason: skipped }),
      ...(secondTally === undefined ? {} : { second: secondTally }),
    },
  }
}

export type SuiteVerdictLabel =
  | 'BETTER'
  | 'WORSE'
  | 'NO DIFFERENCE FOUND'
  | "CAN'T JUDGE"

export type SuiteVerdict = {
  label: SuiteVerdictLabel
  // Every confirmed change the run found, regressions first: this is the
  // evidence a reader acts on, and it names the case.
  confirmed: ConfirmedChange[]
  cases: CaseTally[]
  judged: number
  // Pairs that did not receive a grade, across both passes.
  notJudged: number
}

const bySeverity = (left: ConfirmedChange, right: ConfirmedChange) =>
  left.direction === right.direction
    ? left.caseId.localeCompare(right.caseId)
    : left.direction === 'worse'
      ? -1
      : 1

// A run with any unjudged pair is CAN'T JUDGE before it considers quality.
// The report keeps the evidence but the suite is incomplete. That is an
// execution status about the run, never a statement about quality.
//
// Otherwise WORSE if any case confirmed a regression on both passes. A re-check
// that could not run is CAN'T JUDGE: a flagged case was left unanswered. Only
// the re-check cap is exempt, because it is a spend bound the suite chose, not
// a failure.
//
// Otherwise BETTER if some case confirmed an improvement in all three
// first-pass attempts — no confirmed regression exists by this point — and NO
// DIFFERENCE FOUND when nothing was confirmed. Neither direction pools votes
// across cases.
export const readVerdict = ({
  cases,
  notJudged,
}: {
  cases: readonly CaseTally[]
  notJudged: number
}): SuiteVerdict => {
  const judged = cases.reduce(
    (total, tally) =>
      total + tally.judged + (tally.recheck?.second?.judged ?? 0),
    0,
  )
  const confirmed = cases.flatMap((tally) => tally.confirmed).sort(bySeverity)
  const unanswered = cases.some(
    ({ recheck }) =>
      recheck?.outcome === 'not_rechecked' && recheck.reason !== 'over_cap',
  )
  const label: SuiteVerdictLabel =
    notJudged > 0
      ? "CAN'T JUDGE"
      : confirmed.some(({ direction }) => direction === 'worse')
        ? 'WORSE'
        : unanswered || judged === 0
          ? "CAN'T JUDGE"
          : confirmed.some(({ direction }) => direction === 'better')
            ? 'BETTER'
            : 'NO DIFFERENCE FOUND'
  return {
    label,
    confirmed,
    cases: [...cases],
    judged,
    notJudged,
  }
}

// A re-check is a second full pass of a case. Four bounds what a broadly
// broken candidate can add to one suite's spend.
export const MAX_RECHECKS = 4
const ARMS = ['base', 'candidate'] as const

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
      tools = await createWebSearchTools()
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
                    runArm(suite, theCase, arm, urls[arm]!, attempt, annotate),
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
                  readingsOf.set(attempt, {
                    attempt,
                    preference: oriented,
                    reason,
                  })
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
      if (!arms.candidate.includes(candidateEnd))
        arms.candidate.push(candidateEnd)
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
