import { z } from 'zod'

// A chat agent's assertion case list: the `<suite>.cases.json` file next to
// its `<suite>.eval.ts`. The suite runs `active`. `knownFailing` holds cases
// that reproduce a failure the agent still has, mostly drafted by the case
// scout; they run only when JUDGE_KNOWN_FAILING is '1', never in the PR guard,
// and a case moves to `active` in the PR that fixes the agent.
export const ASSERTION_CASE_MAX_STATEMENTS = 4
export const ASSERTION_STATEMENT_MAX_CHARS = 240

const nonBlank = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => value.trim().length > 0, 'must not be blank')

export const AssertionCaseSchema = z.strictObject({
  id: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[A-Za-z0-9_-]+$/),
  turns: z.array(nonBlank(4_000)).min(1).max(10),
  // Win suites only: the campaign's plan for this case, Pro unless 'free'.
  // Hand-written cases only; the case scout's drafts never carry it.
  plan: z.enum(['pro', 'free']).optional(),
  // For people and the scout's duplicate check. The statement judge never
  // sees it, so every statement has to stand on its own.
  condition: nonBlank(2_000),
  statements: z
    .array(nonBlank(ASSERTION_STATEMENT_MAX_CHARS))
    .min(1)
    .max(ASSERTION_CASE_MAX_STATEMENTS),
})
export type AssertionCase = z.infer<typeof AssertionCaseSchema>

export const AssertionCaseListSchema = z
  .strictObject({
    // What `run` sets up for every case, for the case scout's drafter.
    fixture: nonBlank(2_000).optional(),
    active: z.array(AssertionCaseSchema).min(1),
    knownFailing: z.array(AssertionCaseSchema),
  })
  .refine(
    ({ active, knownFailing }) => {
      const ids = [...active, ...knownFailing].map(({ id }) => id)
      return new Set(ids).size === ids.length
    },
    { message: 'a case id appears twice across active and knownFailing' },
  )
export type AssertionCaseList = z.infer<typeof AssertionCaseListSchema>
