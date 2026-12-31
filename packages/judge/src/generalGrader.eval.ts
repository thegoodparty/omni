// Every case in general_grader.cases.json is de-identified fiction. Omni is a
// public repo: never commit a real sample.
import { expect } from 'vitest'
import { z } from 'zod'
import type { Annotate } from './annotation'
import { defineExpectedResultEvalSuite } from './expectedResult'
import {
  compareOutputs,
  createWebSearchTools,
  type Comparison,
  type GenerateTextFn,
} from './general-grader'
import rawCases from './general_grader.cases.json'

const GraderCaseSchema = z.object({
  id: z.string().min(1),
  agent: z.string().min(1),
  task: z.string().min(1),
  base: z.string(),
  candidate: z.string(),
  expectedVerdict: z.enum(['base', 'candidate', 'tie']),
  reasoning: z.string().min(1),
})

const GraderCasesFileSchema = z.object({
  fixture: z.string().min(1).optional(),
  cases: z.array(GraderCaseSchema).min(1),
})

export type GraderCase = z.infer<typeof GraderCaseSchema>

export const loadCases = (input: unknown): GraderCase[] =>
  GraderCasesFileSchema.parse(input).cases

export const verdictFor = (preference: Comparison['preference']) =>
  preference === 'A' ? 'base' : preference === 'B' ? 'candidate' : 'tie'

export const checkGraderCase =
  (theCase: GraderCase) =>
  ({ output }: { output: Comparison }) => {
    const verdict = verdictFor(output.preference)
    expect(
      verdict,
      `general grader preferred ${output.preference} (${verdict}), expected ${theCase.expectedVerdict}. Grader reason: ${output.reason} Human reasoning: ${theCase.reasoning}`,
    ).toBe(theCase.expectedVerdict)
  }

export const runGraderCase = async (
  input: GraderCase,
  {
    annotate,
    generateTextFn,
  }: { annotate: Annotate; generateTextFn?: GenerateTextFn },
): Promise<Comparison> => {
  const { output } = await compareOutputs({
    task: input.task,
    a: [input.base],
    b: [input.candidate],
    tools: await createWebSearchTools(),
    ...(generateTextFn === undefined ? {} : { generateTextFn }),
  })
  await annotate(`grader reason: ${output.reason}`, 'grader-reason')
  return output
}

const cases = loadCases(rawCases)

export default defineExpectedResultEvalSuite<GraderCase, Comparison>(
  'general_grader',
  {
    run: (input, { annotate }) => runGraderCase(input, { annotate }),
    cases: cases.map((theCase) => ({
      id: theCase.id,
      input: theCase,
      check: checkGraderCase(theCase),
    })),
  },
)
