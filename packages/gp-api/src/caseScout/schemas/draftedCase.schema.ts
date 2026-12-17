import {
  ASSERTION_CASE_MAX_STATEMENTS,
  ASSERTION_STATEMENT_MAX_CHARS,
} from '@goodparty_org/contracts'
import { z } from 'zod'

// A drafted assertion case, as the scout keeps it in its night row. Its bounds are
// the contract's (AssertionCaseSchema), which is what Delegate writes into a
// suite's case list; draftedCase.schema.test.ts pins the two together.
export const CASE_ID_PATTERN = /^[A-Za-z0-9_-]+$/
export const MAX_CASE_ID_LENGTH = 80
export const MAX_CONDITION_CHARS = 2_000
export const MAX_HANDLED_WHEN_CHARS = 600
export const MAX_STATEMENTS = ASSERTION_CASE_MAX_STATEMENTS
export const MAX_STATEMENT_CHARS = ASSERTION_STATEMENT_MAX_CHARS
export const MAX_CASE_TURNS = 10

const trimmedWithin = (max: number) =>
  z.string().refine((value) => {
    const trimmed = value.trim()
    return trimmed.length >= 1 && trimmed.length <= max
  }, `must be 1 to ${max} characters once trimmed`)

export const DraftedCaseSchema = z
  .strictObject({
    caseId: z
      .string()
      .min(1)
      .max(MAX_CASE_ID_LENGTH)
      .regex(CASE_ID_PATTERN, 'caseId does not match the required pattern'),
    condition: trimmedWithin(MAX_CONDITION_CHARS),
    // Bundles written before assertions carry `handledWhen` and no
    // `statements`. They stay readable; only a draft with statements is sent.
    handledWhen: trimmedWithin(MAX_HANDLED_WHEN_CHARS).optional(),
    statements: z
      .array(trimmedWithin(MAX_STATEMENT_CHARS))
      .min(1)
      .max(MAX_STATEMENTS)
      .optional(),
    source: z.literal('production'),
    split: z.enum(['tune', 'holdout']),
    question: z.string().min(1).optional(),
    turns: z.array(z.string().min(1)).min(1).max(MAX_CASE_TURNS).optional(),
  })
  .refine(
    (draft) => (draft.question === undefined) !== (draft.turns === undefined),
    'exactly one of question or turns is required',
  )
  .refine(
    (draft) =>
      (draft.handledWhen === undefined) !== (draft.statements === undefined),
    'exactly one of statements or handledWhen is required',
  )

export type DraftedCase = z.infer<typeof DraftedCaseSchema>
