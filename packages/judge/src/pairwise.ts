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
// all of them: a case's three runs on each arm are six identities with that
// same profile, so only the account differs between runs.
export type EvalMode = 'win' | 'serve'

export type SuiteProfile = {
  // The name the test identity is given, so a case's runs read as one person
  // under several accounts. Leave it unset unless a case reads the name: it is
  // also the campaign slug, and gp-api gives up after 100 suffixes on a shared
  // dev database, so a suite that reuses one name fails every run at test-user
  // setup once that namespace is full.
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

export type NotJudgedCase = {
  caseId: string
  side: ArmName | 'grader'
  runs: Pick<AgentRunResult, 'runId' | 'status'>[]
  error: string
  // The grader's tries, when every one of them failed a retryable way.
  failedTries?: FailedTry[]
}

export type PairwiseGrading = {
  // Which arm was shown as Group A in this case's judgment.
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
  return { ...definition, name }
}

// The verdict, read case by case rather than pooled. A suite compares two
// builds of one agent, so the evidence for a change is one case where the
// grader read one build's three runs as materially better than the other's.
// Nothing here is a significance test: one judgment per case decides it.

export type ChangeDirection = 'better' | 'worse'

export type PairPreference = 'base' | 'candidate' | 'same'

// One case's judgment, already oriented to the arms: "base" means the candidate
// was read worse.
export type PairReading = {
  preference: PairPreference
  reason: string
}

export type ConfirmedChange = {
  caseId: string
  direction: ChangeDirection
  reason: string
}

// Runs of one case on each arm. Both arms run at once with three runs each,
// and one judge call reads the two groups of three.
export const RUNS_PER_ARM = 3

export type CaseVerdictLabel =
  | 'BETTER'
  | 'WORSE'
  | 'NO DIFFERENCE FOUND'
  | "CAN'T JUDGE"

export type CaseTally = {
  caseId: string
  verdict: CaseVerdictLabel
  // Judged and unjudged pairs of this case: one judgment per case, so each is
  // 0 or 1.
  judged: number
  notJudged: number
  // The judge's reason, empty when the case went unjudged.
  reason: string
}

// A case's verdict, from its one judgment. A missing arm run or a grader
// failure leaves the case unjudged, which is CAN'T JUDGE rather than a quality
// reading. A regression wins outright: an improvement in the same case, or in
// any other, does not cancel it.
export const readCaseVerdict = ({
  caseId,
  reading,
}: {
  caseId: string
  reading?: PairReading
}): CaseTally => {
  if (reading === undefined)
    return {
      caseId,
      verdict: "CAN'T JUDGE",
      judged: 0,
      notJudged: 1,
      reason: '',
    }
  const verdict: CaseVerdictLabel =
    reading.preference === 'base'
      ? 'WORSE'
      : reading.preference === 'candidate'
        ? 'BETTER'
        : 'NO DIFFERENCE FOUND'
  return {
    caseId,
    verdict,
    judged: 1,
    notJudged: 0,
    reason: reading.reason,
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
  // Cases whose pair did not receive a grade.
  notJudged: number
}

const bySeverity = (left: ConfirmedChange, right: ConfirmedChange) =>
  left.direction === right.direction
    ? left.caseId.localeCompare(right.caseId)
    : left.direction === 'worse'
      ? -1
      : 1

// A suite with any unjudged case is CAN'T JUDGE before it considers quality.
// The report keeps the evidence but the suite is incomplete. That is an
// execution status about the run, never a statement about quality.
//
// Otherwise WORSE if any case read a regression, BETTER if no case read one and
// some case read an improvement, and NO DIFFERENCE FOUND when nothing was
// confirmed. Neither direction pools votes across cases.
export const readVerdict = ({
  cases,
}: {
  cases: readonly CaseTally[]
}): SuiteVerdict => {
  const judged = cases.filter(({ judged }) => judged > 0).length
  const notJudged = cases.filter(({ notJudged }) => notJudged > 0).length
  const confirmed = cases
    .flatMap(({ caseId, verdict, reason }): ConfirmedChange[] =>
      verdict === 'WORSE'
        ? [{ caseId, direction: 'worse', reason }]
        : verdict === 'BETTER'
          ? [{ caseId, direction: 'better', reason }]
          : [],
    )
    .sort(bySeverity)
  const label: SuiteVerdictLabel =
    notJudged > 0 || judged === 0
      ? "CAN'T JUDGE"
      : confirmed.some(({ direction }) => direction === 'worse')
        ? 'WORSE'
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
  run: number,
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
      run,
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
    let tools: ToolSet | undefined
    let candidateStart: string | undefined
    const cases: CaseTally[] = []
    const notJudged: NotJudgedCase[] = []
    const arms: PairwiseArmVersions = { base: [], candidate: [] }
    vitest.beforeAll(async () => {
      if (!urls.base || !urls.candidate) throw new Error(message)
      if (!env.CLERK_SECRET_KEY) throw new Error('CLERK_SECRET_KEY is not set')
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

    for (const [caseIndex, theCase] of suite.cases.entries()) {
      vitest.it.concurrent(
        theCase.id,
        async (context) => {
          const annotate = annotateWith(context)
          const task = `Suite: ${suite.name}\nCase: ${theCase.id}\nInput: ${JSON.stringify(theCase.input)}`
          const missed: NotJudgedCase[] = []
          const runs = await Promise.all(
            ARMS.flatMap((arm) =>
              Array.from({ length: RUNS_PER_ARM }, (_, index) =>
                runArm(
                  suite,
                  theCase,
                  arm,
                  urls[arm]!,
                  index + 1,
                  annotate,
                ).then((result) => ({ arm, result })),
              ),
            ),
          )
          const runsOf = (arm: ArmName) =>
            runs
              .filter((entry) => entry.arm === arm)
              .map(({ result }) => result)
          const [baseRuns, candidateRuns] = [
            runsOf('base'),
            runsOf('candidate'),
          ]
          for (const [side, armRuns] of [
            ['base', baseRuns],
            ['candidate', candidateRuns],
          ] as const)
            for (const { output, error, runs: runIds } of armRuns)
              if (output === undefined)
                missed.push({
                  caseId: theCase.id,
                  side,
                  runs: runIds,
                  error: error ?? 'no output',
                })
          const outputs = (armRuns: typeof baseRuns) =>
            armRuns.flatMap(({ output }) =>
              output === undefined ? [] : [output],
            )
          const [baseOutputs, candidateOutputs] = [
            outputs(baseRuns),
            outputs(candidateRuns),
          ]
          let reading: PairReading | undefined
          if (missed.length === 0) {
            // Alternating presentation order across cases: the first case shows
            // the base as Group A, the second the candidate, and so on, so
            // position bias is not systematic.
            const candidateIsA = caseIndex % 2 === 1
            const aArm: ArmName = candidateIsA ? 'candidate' : 'base'
            try {
              const result = await compareOutputs({
                tools,
                task,
                a: candidateIsA ? candidateOutputs : baseOutputs,
                b: candidateIsA ? baseOutputs : candidateOutputs,
              })
              const { preference, reason } = result.output
              const oriented: PairPreference =
                preference === 'same'
                  ? 'same'
                  : (preference === 'A') === candidateIsA
                    ? 'candidate'
                    : 'base'
              reading = { preference: oriented, reason }
              const decision: PairwiseGrading = {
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
                side: 'grader',
                runs: [...baseRuns, ...candidateRuns].flatMap(
                  ({ runs: runIds }) => runIds,
                ),
                error: excerpt(String(error)),
                ...(error instanceof GradingFailedError
                  ? { failedTries: error.failedTries }
                  : {}),
              })
              await annotate(
                `Case ${theCase.id}: ${excerpt(String(error))}`,
                'pairwise-not-judged',
              )
            }
          } else {
            await annotate(
              `Case ${theCase.id}: an arm produced no output (${[
                ...new Set(missed.map(({ side }) => side)),
              ].join(', ')})`,
              'pairwise-not-judged',
            )
          }
          const tally = readCaseVerdict({ caseId: theCase.id, reading })
          cases.push(tally)
          notJudged.push(...missed)
          if (missed.length > 0) {
            const sides = [...new Set(missed.map(({ side }) => side))].join(
              ', ',
            )
            throw new Error(
              `${suite.name}: CAN'T JUDGE case ${theCase.id}: ${sides} failed. See Not judged cases.`,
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
      const verdict = readVerdict({ cases })
      Object.assign(task.meta, {
        pairwiseVerdict: verdict,
        pairwiseNotJudged: notJudged,
        pairwiseArms: arms,
        pairwiseVoid: voided,
      })
      if (cases.length === 0) return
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
