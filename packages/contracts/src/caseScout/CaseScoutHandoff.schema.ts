import { z } from 'zod'
import { AssertionCaseSchema } from './AssertionCaseList.schema'

// The case scout's nightly handoff from gp-api to the Delegate swarm, which
// writes the cases into the chat assertion suites' case lists and opens the PR. One batch
// per night, signed per the Standard Webhooks spec. Every free-text string
// here is a drafter-written string that passed the scout's PII gate
// (gp-api src/caseScout/util/gate.util.ts, `outboundStrings`); nothing in it
// points back at a conversation, a session or a user.

export const CASE_SCOUT_HANDOFF_VERSION = 2

// The assertion suites Delegate writes to, named as their files are:
// packages/gp-api/src/chats/general/*/<suite>.eval.ts, whose cases live in
// <suite>.cases.json (AssertionCaseListSchema). A prod batch's case goes to
// that file's `active` list in its own PR with an attempt to fix the agent
// (the reviewer may move it to `knownFailing`); a dev batch's cases go to
// `knownFailing`. See docs/adr/2026-12-11-delegate-adds-each-scout-case-and-tries-to-fix-it.md.
export const CASE_SCOUT_SUITES = [
  'chief_of_staff_checks',
  'campaign_assistant_checks',
] as const
export const CaseScoutSuiteSchema = z.enum(CASE_SCOUT_SUITES)
export type CaseScoutSuite = z.infer<typeof CaseScoutSuiteSchema>

const SeveritySchema = z.int().min(0).max(3)

// The case as it lands in the list, plus the suite and a severity.
export const CaseScoutHandoffCaseSchema = AssertionCaseSchema.extend({
  suite: CaseScoutSuiteSchema,
  severity: SeveritySchema,
})
export type CaseScoutHandoffCase = z.infer<typeof CaseScoutHandoffCaseSchema>

// A failure the suite's fixture cannot reproduce yet: no case, only what the
// fixture would need.
export const CaseScoutHandoffNeedsSetupSchema = z.strictObject({
  suite: CaseScoutSuiteSchema,
  what: z.string().min(1),
  severity: SeveritySchema,
})
export type CaseScoutHandoffNeedsSetup = z.infer<
  typeof CaseScoutHandoffNeedsSetupSchema
>

export const CaseScoutHandoffSchema = z.strictObject({
  version: z.literal(CASE_SCOUT_HANDOFF_VERSION),
  // The UTC date of the night, yyyy-mm-dd.
  runId: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  environment: z.enum(['dev', 'prod']),
  cases: z.array(CaseScoutHandoffCaseSchema),
  needsSetup: z.array(CaseScoutHandoffNeedsSetupSchema),
})
export type CaseScoutHandoff = z.infer<typeof CaseScoutHandoffSchema>
