import { isDeepStrictEqual } from 'node:util'
import type { SuiteAPI, TestAPI, TestContext } from 'vitest'
import {
  excerpt,
  annotateWith,
  type Annotate,
  renderValue,
  summarizePrompt,
} from './annotation'
import { createJudgeModel, type JudgeModel } from './judgeModel'
import { judgeStatement } from './judgeStatement'

// An expected-result suite is a plain Vitest file. It grades a run against a
// result a person already ruled correct, where a pairwise suite compares two
// builds of the same agent against each other.
export const ATTEMPTS_PER_CASE = 3

export type { Annotate } from './annotation'

// A case's run may record its own steps, so a report says how the output came
// to be and not just what it was.
export type ExpectedResultRunContext = { annotate: Annotate }

export type ExpectedResultJudgeContext<Input> = {
  input: Input
  // One generateObject call, returning what the schema parsed. A suite that
  // never calls it needs no JUDGE_MODEL.
  judgeModel: JudgeModel
}

export type ExpectedResultEvalCase<Input, Judgment> = {
  id: string
  // The input is inferred from `run`, so a case whose input does not fit it
  // fails to compile instead of failing at run time.
  input: NoInfer<Input>
  // The judgment a person ruled correct. Every attempt must reproduce it.
  expected: NoInfer<Judgment>
}

export type ExpectedResultEvalSuite<Input, Output, Judgment> = {
  readonly isExpectedResultEvalSuite: true
  name: string
  run: (input: Input, ctx: ExpectedResultRunContext) => Promise<Output>
  judge: (
    output: Output,
    ctx: ExpectedResultJudgeContext<Input>,
  ) => Promise<Judgment>
  cases: ExpectedResultEvalCase<Input, Judgment>[]
}

export type ExpectedResultEvalSuiteDefinition<Input, Output, Judgment> = {
  run: (input: Input, ctx: ExpectedResultRunContext) => Promise<Output>
  judge: (
    output: Output,
    ctx: ExpectedResultJudgeContext<Input>,
  ) => Promise<Judgment>
  cases: ExpectedResultEvalCase<Input, Judgment>[]
}

export type ExpectedResultCheckContext<Output> = {
  output: Output
  expect: TestContext['expect']
  expectThat: (statement: string) => Promise<void>
}

export type ExpectedResultCheckCase<Input, Output> = {
  id: string
  input: NoInfer<Input>
  expected?: never
  check: (
    context: ExpectedResultCheckContext<NoInfer<Output>>,
  ) => void | Promise<void>
}

type CheckedSuiteDefinition<Input, Output> = {
  run: (input: Input, ctx: ExpectedResultRunContext) => Promise<Output>
  judge?: never
  cases: ExpectedResultCheckCase<Input, Output>[]
}

type CheckedSuite<Input, Output> = CheckedSuiteDefinition<Input, Output> & {
  readonly isExpectedResultEvalSuite: true
  name: string
}

export type VitestGlobals = { describe: SuiteAPI; it: TestAPI }

export const vitestGlobals = (): VitestGlobals | undefined => {
  const globals = globalThis as Partial<VitestGlobals>
  return globals.describe !== undefined && globals.it !== undefined
    ? { describe: globals.describe, it: globals.it }
    : undefined
}

// Wraps a model so every call a suite makes lands in the test's own record: the
// prompt it was given and the answer it produced.
export const annotateJudgeModel =
  (annotate: Annotate, model: JudgeModel): JudgeModel =>
  async (schema, prompt) => {
    await annotate(`judge prompt: ${summarizePrompt(prompt)}`, 'judge-prompt')
    const answer = await model(schema, prompt)
    await annotate(
      `judge answer: ${excerpt(renderValue(answer))}`,
      'judge-answer',
    )
    return answer
  }

const runOutput = async <Input, Output>(
  run: (input: Input, ctx: ExpectedResultRunContext) => Promise<Output>,
  theCase: { id: string; input: Input },
  attempt: number,
  annotate: Annotate,
): Promise<Output> => {
  await annotate(
    `${theCase.id}, attempt ${attempt} of ${ATTEMPTS_PER_CASE}`,
    'attempt',
  )
  const output = await run(theCase.input, { annotate })
  await annotate(`run output: ${excerpt(renderValue(output))}`, 'run-output')
  return output
}

const runAttempt = async <Input, Output, Judgment>(
  suite: ExpectedResultEvalSuite<Input, Output, Judgment>,
  theCase: ExpectedResultEvalCase<Input, Judgment>,
  attempt: number,
  model: JudgeModel,
  annotate: Annotate,
): Promise<Judgment> => {
  const output = await runOutput(suite.run, theCase, attempt, annotate)
  const judgment = await suite.judge(output, {
    input: theCase.input,
    judgeModel: annotateJudgeModel(annotate, model),
  })
  await annotate(`judgment: ${excerpt(renderValue(judgment))}`, 'judgment')
  if (!isDeepStrictEqual(judgment, theCase.expected)) {
    await annotate(
      `expected: ${renderValue(theCase.expected)}\n` +
        `actual: ${renderValue(judgment)}`,
      'expected-vs-actual',
    )
  }
  return judgment
}

const runAttempts = async <Result>(
  run: (attempt: number) => Promise<Result>,
): Promise<Result[]> => {
  const attempts = await Promise.allSettled(
    Array.from({ length: ATTEMPTS_PER_CASE }, (_, index) => run(index + 1)),
  )
  const judgments: Result[] = []
  const failures: string[] = []
  for (const [index, attempt] of attempts.entries()) {
    if (attempt.status === 'fulfilled') judgments.push(attempt.value)
    else {
      const error = attempt.reason
      failures.push(
        `attempt ${index + 1}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  if (failures.length) throw new Error(failures.join('\n'))
  return judgments
}

// Exported so a unit test can drive it with fake globals and a fake model.
// Every attempt runs before any of them is asserted, so a mismatch's record
// says which attempts disagreed instead of stopping at the first.
export const registerSuite = <Input, Output, Judgment>(
  suite: ExpectedResultEvalSuite<Input, Output, Judgment>,
  vitest: VitestGlobals,
  model: JudgeModel,
): void => {
  vitest.describe(suite.name, () => {
    for (const theCase of suite.cases) {
      vitest.it.concurrent(theCase.id, async (context) => {
        const annotate = annotateWith(context)
        const judgments = await runAttempts((attempt) =>
          runAttempt(suite, theCase, attempt, model, annotate),
        )
        for (const [index, judgment] of judgments.entries()) {
          context
            .expect(judgment, `attempt ${index + 1}`)
            .toEqual(theCase.expected)
        }
      })
    }
  })
}

const registerCheckedSuite = <Input, Output>(
  suite: CheckedSuite<Input, Output>,
  vitest: VitestGlobals,
) => {
  vitest.describe(suite.name, () => {
    for (const theCase of suite.cases) {
      vitest.it.concurrent(theCase.id, async (context) => {
        const annotate = annotateWith(context)
        await runAttempts(async (attempt) => {
          const output = await runOutput(suite.run, theCase, attempt, annotate)
          await theCase.check({
            output,
            expect: context.expect,
            expectThat: async (statement) => {
              const { holds, reason } = await judgeStatement(statement, {
                on: renderValue(output),
              })
              context.expect(holds, `${statement}\n${reason}`).toBe(true)
            },
          })
        })
      })
    }
  })
}

export function defineExpectedResultEvalSuite<Input, Output, Judgment>(
  name: string,
  definition: ExpectedResultEvalSuiteDefinition<Input, Output, Judgment>,
): ExpectedResultEvalSuite<Input, Output, Judgment>
export function defineExpectedResultEvalSuite<Input, Output>(
  name: string,
  definition: CheckedSuiteDefinition<Input, Output>,
): CheckedSuite<Input, Output>
export function defineExpectedResultEvalSuite<Input, Output, Judgment>(
  name: string,
  definition:
    | ExpectedResultEvalSuiteDefinition<Input, Output, Judgment>
    | CheckedSuiteDefinition<Input, Output>,
):
  | ExpectedResultEvalSuite<Input, Output, Judgment>
  | CheckedSuite<Input, Output> {
  if (!name) throw new Error('An eval suite needs a name')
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
  const suite = {
    ...definition,
    name,
    isExpectedResultEvalSuite: true as const,
  }
  const vitest = vitestGlobals()
  if (vitest) {
    if (suite.judge === undefined) registerCheckedSuite(suite, vitest)
    else registerSuite(suite, vitest, createJudgeModel())
  }
  return suite
}
