import { z } from 'zod'

// A user's plan, as the admin users list shows and filters it. Exactly one
// applies per user: Team outranks New Pro, which outranks Legacy Pro.
//   new_pro     a paid one-time Pro purchase (the per-campaign pricing model)
//   team        a paid Team purchase
//   legacy_pro  any other active Pro: a monthly subscription, or a comp with
//               no purchase behind it
//   not_pro     no active Pro campaign
export const USER_PLAN = {
  NEW_PRO: 'new_pro',
  TEAM: 'team',
  LEGACY_PRO: 'legacy_pro',
  NOT_PRO: 'not_pro',
} as const

export const UserPlanSchema = z.enum([
  USER_PLAN.NEW_PRO,
  USER_PLAN.TEAM,
  USER_PLAN.LEGACY_PRO,
  USER_PLAN.NOT_PRO,
])

export type UserPlan = z.infer<typeof UserPlanSchema>

// The Pro status filter: one plan, or every Pro plan at once.
export const PRO_STATUS_FILTER = {
  ...USER_PLAN,
  ALL_PRO: 'all_pro',
} as const

export const ProStatusFilterSchema = z.enum([
  PRO_STATUS_FILTER.ALL_PRO,
  PRO_STATUS_FILTER.NEW_PRO,
  PRO_STATUS_FILTER.TEAM,
  PRO_STATUS_FILTER.LEGACY_PRO,
  PRO_STATUS_FILTER.NOT_PRO,
])

export type ProStatusFilter = z.infer<typeof ProStatusFilterSchema>

// What a user is to GoodParty. Unlike the plan, a user can be several at
// once, such as a sitting official running for the next term. A user whose
// status is unknown (a campaign with no election date, an office with no
// term end or an unconfirmed win) has none of these.
//   active_candidate    a campaign whose election date is today or later
//   inactive_candidate  a campaign whose election date has passed
//   active_eo           an elected office whose term ends today or later
//   former_eo           an elected office whose term has ended
export const USER_TYPE = {
  ACTIVE_CANDIDATE: 'active_candidate',
  INACTIVE_CANDIDATE: 'inactive_candidate',
  ACTIVE_EO: 'active_eo',
  FORMER_EO: 'former_eo',
} as const

export const UserTypeSchema = z.enum([
  USER_TYPE.ACTIVE_CANDIDATE,
  USER_TYPE.INACTIVE_CANDIDATE,
  USER_TYPE.ACTIVE_EO,
  USER_TYPE.FORMER_EO,
])

export type UserType = z.infer<typeof UserTypeSchema>
