import {
  PRO_STATUS_FILTER,
  USER_PLAN,
  USER_TYPE,
  type ProStatusFilter,
  type UserPlan,
  type UserType,
} from '@goodparty_org/contracts'
import {
  CampaignPlanLevel,
  CampaignPlanPurchaseStatus,
  ElectedOfficeWinSource,
  PlanPricingModel,
  Prisma,
} from '../../generated/prisma'

// The admin users list's Pro status and user type, in two forms that must
// agree: Prisma `where` clauses for filtering, and classifiers for the rows a
// page returns. Change one and change the other; the tests hold them together.
//
// Dates are compared as calendar days in UTC. `campaign.details.electionDate`
// is a string, usually 'YYYY-MM-DD' and sometimes a full ISO timestamp; both
// sort correctly against a 'YYYY-MM-DD' bound. The 1900/3000 bounds keep
// blank and non-ISO values (such as '11/05/2024') out of both candidate
// types, so a campaign with no usable election date counts as neither.

const ELECTION_DATE_PATH = ['electionDate']
const MIN_ELECTION_DATE = '1900-01-01'
const MAX_ELECTION_DATE = '3000-01-01'
const ISO_DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/

export const todayUtc = (now: Date = new Date()): string =>
  now.toISOString().slice(0, 10)

const startOfDayUtc = (day: string): Date => new Date(`${day}T00:00:00Z`)

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

const ACTIVE_PRO: Prisma.CampaignWhereInput = {
  isPro: true,
  planEndedAt: null,
}

const HAS_PAID_PURCHASE: Prisma.CampaignWhereInput = {
  planPurchases: { some: { status: CampaignPlanPurchaseStatus.paid } },
}

const TEAM_CAMPAIGN: Prisma.CampaignWhereInput = {
  AND: [ACTIVE_PRO, HAS_PAID_PURCHASE, { plan: CampaignPlanLevel.team }],
}

const NEW_PRO_CAMPAIGN: Prisma.CampaignWhereInput = {
  AND: [
    ACTIVE_PRO,
    HAS_PAID_PURCHASE,
    { plan: CampaignPlanLevel.pro },
    { planPricingModel: PlanPricingModel.one_time },
  ],
}

// Every other active Pro: subscriptions, and comps with no purchase.
const LEGACY_PRO_CAMPAIGN: Prisma.CampaignWhereInput = {
  AND: [ACTIVE_PRO, { NOT: [TEAM_CAMPAIGN, NEW_PRO_CAMPAIGN] }],
}

export const proStatusWhere = (
  filter: ProStatusFilter | undefined,
): Prisma.UserWhereInput => {
  switch (filter) {
    case undefined:
      return {}
    case PRO_STATUS_FILTER.ALL_PRO:
      return { campaigns: { some: ACTIVE_PRO } }
    case PRO_STATUS_FILTER.TEAM:
      return { campaigns: { some: TEAM_CAMPAIGN } }
    case PRO_STATUS_FILTER.NEW_PRO:
      return {
        AND: [
          { campaigns: { some: NEW_PRO_CAMPAIGN } },
          { campaigns: { none: TEAM_CAMPAIGN } },
        ],
      }
    case PRO_STATUS_FILTER.LEGACY_PRO:
      return {
        AND: [
          { campaigns: { some: LEGACY_PRO_CAMPAIGN } },
          { campaigns: { none: TEAM_CAMPAIGN } },
          { campaigns: { none: NEW_PRO_CAMPAIGN } },
        ],
      }
    case PRO_STATUS_FILTER.NOT_PRO:
      return { campaigns: { none: ACTIVE_PRO } }
  }
}

export type PlanCampaign = {
  isPro: boolean | null
  planEndedAt: Date | null
  plan: CampaignPlanLevel
  planPricingModel: PlanPricingModel | null
  planPurchases: readonly unknown[]
}

const campaignPlan = (c: PlanCampaign): UserPlan => {
  if (c.isPro !== true || c.planEndedAt !== null) return USER_PLAN.NOT_PRO
  const paid = c.planPurchases.length > 0
  if (paid && c.plan === CampaignPlanLevel.team) return USER_PLAN.TEAM
  if (
    paid &&
    c.plan === CampaignPlanLevel.pro &&
    c.planPricingModel === PlanPricingModel.one_time
  ) {
    return USER_PLAN.NEW_PRO
  }
  return USER_PLAN.LEGACY_PRO
}

const PLAN_RANK: readonly UserPlan[] = [
  USER_PLAN.TEAM,
  USER_PLAN.NEW_PRO,
  USER_PLAN.LEGACY_PRO,
  USER_PLAN.NOT_PRO,
]

export const userPlan = (campaigns: readonly PlanCampaign[]): UserPlan => {
  const plans = new Set(campaigns.map(campaignPlan))
  return PLAN_RANK.find((p) => plans.has(p)) ?? USER_PLAN.NOT_PRO
}

// ---------------------------------------------------------------------------
// User type
// ---------------------------------------------------------------------------

const KNOWN_WIN: Prisma.ElectedOfficeWhereInput = {
  OR: [
    { winSource: null },
    { winSource: { not: ElectedOfficeWinSource.pending } },
  ],
}

export const userTypeWhere = (
  type: UserType | undefined,
  today: string = todayUtc(),
): Prisma.UserWhereInput => {
  switch (type) {
    case undefined:
      return {}
    case USER_TYPE.ACTIVE_CANDIDATE:
      return {
        campaigns: {
          some: {
            AND: [
              { details: { path: ELECTION_DATE_PATH, gte: today } },
              { details: { path: ELECTION_DATE_PATH, lt: MAX_ELECTION_DATE } },
            ],
          },
        },
      }
    case USER_TYPE.INACTIVE_CANDIDATE:
      return {
        campaigns: {
          some: {
            AND: [
              {
                details: { path: ELECTION_DATE_PATH, gte: MIN_ELECTION_DATE },
              },
              { details: { path: ELECTION_DATE_PATH, lt: today } },
            ],
          },
        },
      }
    case USER_TYPE.ACTIVE_EO:
      return {
        electedOffices: {
          some: {
            AND: [KNOWN_WIN, { termEndDate: { gte: startOfDayUtc(today) } }],
          },
        },
      }
    case USER_TYPE.FORMER_EO:
      return {
        electedOffices: {
          some: {
            AND: [KNOWN_WIN, { termEndDate: { lt: startOfDayUtc(today) } }],
          },
        },
      }
  }
}

export type TypeCampaign = { details: Prisma.JsonValue }

export type TypeElectedOffice = {
  termEndDate: Date | null
  winSource: ElectedOfficeWinSource | null
}

const electionDateOf = (details: Prisma.JsonValue): string | null => {
  if (!details || typeof details !== 'object' || Array.isArray(details)) {
    return null
  }
  const value = (details as Prisma.JsonObject).electionDate
  return typeof value === 'string' && ISO_DATE_PREFIX.test(value) ? value : null
}

export const userTypes = (
  campaigns: readonly TypeCampaign[],
  electedOffices: readonly TypeElectedOffice[],
  today: string = todayUtc(),
): UserType[] => {
  const types = new Set<UserType>()
  for (const c of campaigns) {
    const date = electionDateOf(c.details)
    if (!date || date < MIN_ELECTION_DATE || date >= MAX_ELECTION_DATE) {
      continue
    }
    types.add(
      date >= today ? USER_TYPE.ACTIVE_CANDIDATE : USER_TYPE.INACTIVE_CANDIDATE,
    )
  }
  for (const eo of electedOffices) {
    if (eo.winSource === ElectedOfficeWinSource.pending || !eo.termEndDate) {
      continue
    }
    types.add(
      todayUtc(eo.termEndDate) >= today
        ? USER_TYPE.ACTIVE_EO
        : USER_TYPE.FORMER_EO,
    )
  }
  const order: readonly UserType[] = [
    USER_TYPE.ACTIVE_CANDIDATE,
    USER_TYPE.INACTIVE_CANDIDATE,
    USER_TYPE.ACTIVE_EO,
    USER_TYPE.FORMER_EO,
  ]
  return order.filter((t) => types.has(t))
}

// What listUsers selects for each row so the classifiers above can run.
export const USER_SEGMENT_INCLUDE = {
  campaigns: {
    select: {
      isPro: true,
      planEndedAt: true,
      plan: true,
      planPricingModel: true,
      details: true,
      planPurchases: {
        where: { status: CampaignPlanPurchaseStatus.paid },
        select: { id: true },
        take: 1,
      },
    },
  },
  electedOffices: {
    select: { termEndDate: true, winSource: true },
  },
} satisfies Prisma.UserInclude
