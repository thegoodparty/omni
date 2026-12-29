import { existsSync, readFileSync } from 'node:fs'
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

export const GRADER_CASES_ENV = 'JUDGE_GRADER_CASES'

const GraderCaseSchema = z.object({
  id: z.string().min(1),
  agent: z.string().min(1),
  task: z.string().min(1),
  base: z.string(),
  candidate: z.string(),
  expectedVerdict: z.enum(['base', 'candidate', 'tie']),
  reasoning: z.string().min(1),
})

export type GraderCase = z.infer<typeof GraderCaseSchema>

export const loadCases = (file: string): GraderCase[] =>
  readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .flatMap((line, index) => {
      const trimmed = line.trim()
      if (!trimmed) return []
      try {
        return [GraderCaseSchema.parse(JSON.parse(trimmed))]
      } catch (error) {
        throw new Error(
          `${file}:${index + 1}: invalid grader case: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    })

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

const casesFile = process.env[GRADER_CASES_ENV]
let cases: GraderCase[] = []
let skip = true
if (!casesFile) {
  console.info(
    `general_grader eval skipped: set ${GRADER_CASES_ENV} to a private cases JSONL file`,
  )
} else if (!existsSync(casesFile)) {
  console.info(
    `general_grader eval skipped: ${GRADER_CASES_ENV} does not point to an existing file`,
  )
} else {
  cases = loadCases(casesFile)
  if (cases.length === 0) {
    console.info(
      `general_grader eval skipped: ${GRADER_CASES_ENV} contains no cases`,
    )
  } else {
    skip = false
  }
}

export default defineExpectedResultEvalSuite<GraderCase, Comparison>(
  'general_grader',
  {
    skip,
    run: (input, { annotate }) => runGraderCase(input, { annotate }),
    cases: cases.map((theCase) => ({
      id: theCase.id,
      input: theCase,
      check: checkGraderCase(theCase),
    })),
  },
)
