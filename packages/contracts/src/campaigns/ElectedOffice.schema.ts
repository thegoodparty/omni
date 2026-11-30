import { z } from 'zod'

// Wire shape of an elected office as emitted by gp-api's `electedOfficeToApi`
// serializer: dates are date-only ('YYYY-MM-DD') or ISO strings, never Date
// objects, because the SDK consumes the JSON response without re-parsing.
// `isActive` and `termLengthDays` are derived server-side from the term dates.
export const ElectedOfficeSchema = z.object({
  id: z.string(),
  organizationSlug: z.string(),
  electedDate: z.string().nullable(),
  swornInDate: z.string().nullable(),
  termStartDate: z.string().nullable(),
  termEndDate: z.string().nullable(),
  termLengthDays: z.number().nullable(),
  isActive: z.boolean(),
  party: z.string().nullable(),
  pledgedAt: z.string().nullable(),
  onboardingCompletedAt: z.string().nullable(),
  // True when the holder self-reported their office/term via the net-new serve
  // onboarding flow (vs a sales/BallotReady prefill).
  selfReported: z.boolean(),
  // Resume checkpoint: the furthest serve-onboarding step the holder reached.
  onboardingStep: z.string().nullable(),
  // When the holder asked for one text the moment their first Meeting
  // Briefing is ready (ISO), or null. Written with the boolean
  // `briefingTextReminder` on PUT /v1/elected-office/:id.
  briefingTextReminderAt: z.string().nullable(),
  // When the holder confirmed their term dates themselves (ISO), or null.
  // Written with `termConfirmed: true` on PUT /v1/elected-office/:id.
  termConfirmedAt: z.string().nullable(),
  userId: z.number(),
  campaignId: z.number().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export type ElectedOffice = z.infer<typeof ElectedOfficeSchema>

// `GET /v1/elected-office/current`: the office plus the holder's own vote
// count in the race that won it, from the office's linked Win campaign. Null
// when the office came from no campaign or no source has sent a count.
export const CurrentElectedOfficeSchema = ElectedOfficeSchema.extend({
  votesReceived: z.number().int().nullable(),
})

export type CurrentElectedOffice = z.infer<typeof CurrentElectedOfficeSchema>

// `GET /v1/elected-office/mine`: each of the caller's offices, plus what its
// linked Win campaign says. The active org can be the office's own `eo-*`
// org, where the client has no campaign to read, so the server answers.
export const MyElectedOfficeSchema = CurrentElectedOfficeSchema.extend({
  hasWinIssues: z.boolean(),
  campaignWasEverPro: z.boolean(),
  // An office prepared ahead of an ever-Pro campaign's result: dormant, and
  // not a win, so Serve onboarding must send its holder to report the result
  // rather than adopt it. PUT /v1/elected-office/:id refuses the pledge.
  prepared: z.boolean(),
})

export type MyElectedOffice = z.infer<typeof MyElectedOfficeSchema>
