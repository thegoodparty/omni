import type { SuiteAPI, TestAPI } from 'vitest'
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

export type ExpectedResultCheckContext<Output> = {
  output: Output
  expectResult: (statement: string) => void
  // One generateObject call, returning what the schema parsed. A suite that
  // never calls it needs no JUDGE_MODEL.
  judgeModel: JudgeModel
}

export type ExpectedResultEvalCase<Input, Output> = {
  id: string
  // The input is inferred from `run`, so a case whose input does not fit it
  // fails to compile instead of failing at run time.
  input: Input
  check: (context: ExpectedResultCheckContext<Output>) => void | Promise<void>
}

export type ExpectedResultEvalSuiteDefinition<Input, Output> = {
  skip?: boolean
  run: (input: Input, ctx: ExpectedResultRunContext) => Promise<Output>
  cases: NoInfer<ExpectedResultEvalCase<Input, Output>[]>
}

export type ExpectedResultEvalSuite<Input, Output> =
  ExpectedResultEvalSuiteDefinition<Input, Output> & {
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
const annotateJudgeModel =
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

// Exported so a unit test can drive it with fake globals and a fake model.
export const registerSuite = <Input, Output>(
  suite: ExpectedResultEvalSuite<Input, Output>,
  vitest: VitestGlobals,
  model: JudgeModel,
): void => {
  const describe = suite.skip ? vitest.describe.skip : vitest.describe
  describe(suite.name, () => {
    for (const theCase of suite.cases) {
      vitest.it.concurrent(theCase.id, async (context) => {
        const annotateOutput = annotateWith(context)
        const attempts = await Promise.allSettled(
          Array.from({ length: ATTEMPTS_PER_CASE }, async (_, index) => {
            const annotate: Annotate = (message, type) =>
              annotateOutput(`attempt ${index + 1}: ${message}`, type)
            await annotate(
              `${theCase.id} (${index + 1} of ${ATTEMPTS_PER_CASE})`,
              'attempt',
            )
            const output = await suite.run(theCase.input, { annotate })
            const text = renderValue(output)
            await annotate(`run output: ${excerpt(text)}`, 'run-output')
            const statements: string[] = []
            await theCase.check({
              output,
              judgeModel: annotateJudgeModel(annotate, model),
              expectResult: (statement) => {
                statements.push(statement)
              },
            })
            for (const statement of statements) {
              const { holds, reason } = await judgeStatement(statement, {
                on: text,
              })
              await annotate(excerpt(`${statement}\n${reason}`), 'judge-answer')
              if (!holds) throw new Error(`${statement}\n${reason}`)
            }
          }),
        )
        const failures = attempts.flatMap((attempt, index) => {
          if (attempt.status === 'fulfilled') return []
          const cause = attempt.reason
          const reason = cause instanceof Error ? cause.message : String(cause)
          return [new Error(`attempt ${index + 1}: ${reason}`, { cause })]
        })
        if (failures.length)
          throw new AggregateError(
            failures,
            failures.map((failure) => failure.message).join('\n'),
          )
      })
    }
  })
}

export const defineExpectedResultEvalSuite = <Input, Output>(
  name: string,
  definition: ExpectedResultEvalSuiteDefinition<Input, Output>,
): ExpectedResultEvalSuite<Input, Output> => {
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
  if (vitest) registerSuite(suite, vitest, createJudgeModel())
  return suite
}
