import { campaignWasEverPro } from '@goodparty_org/contracts'
import { isAfter, isBefore, isValid, subDays, subMonths } from 'date-fns'
import { toZonedTime } from 'date-fns-tz'
import { Campaign, ElectedOfficeWinSource } from '../../generated/prisma'
import {
  getMidnightForDate,
  ISO_DATE_ONLY_RE,
  parseIsoDateAsUTC,
} from '@/shared/util/date.util'

export type WinState =
  | { state: 'won'; source: ElectedOfficeWinSource }
  | { state: 'not_won' }
  | { state: 'unknown' }

type WinFields = Pick<Campaign, 'didWin' | 'details' | 'data'>

const hubSpotResult = (data: WinFields['data']): boolean | null => {
  const raw = data?.hubSpotUpdates?.election_results?.trim().toLowerCase()
  if (raw === 'won general') return true
  if (raw === 'lost general') return false
  return null
}

const parseElectionDay = (electionDate: string | undefined): Date | null => {
  const value = electionDate?.slice(0, 10)
  if (!value || !ISO_DATE_ONLY_RE.test(value)) return null
  const date = parseIsoDateAsUTC(value)
  return isValid(date) ? date : null
}

const isFutureElection = (electionDate: string | undefined, now: Date) => {
  const date = parseElectionDay(electionDate)
  return date !== null && isAfter(date, getMidnightForDate(now))
}

/**
 * What a campaign's result says about the office its win created. The most
 * deliberate record wins: `didWin` (staff, or the data pipeline's DDHQ
 * write-back), then the candidate's own `details.wonGeneral`, then the
 * DDHQ-matched HubSpot `election_results`. HubSpot's value carries no race,
 * so with an election still ahead (a candidate running again, whose own
 * result `resetStaleElectionResults` cleared) it is the last race's and the
 * campaign has no win. The sweep reads the same rule in SQL
 * (winOffice.service.ts).
 */
export const campaignWinState = (
  campaign: WinFields,
  now: Date = new Date(),
): WinState => {
  const wonGeneral = campaign.details?.wonGeneral
  const [result, source] =
    campaign.didWin !== null
      ? [campaign.didWin, ElectedOfficeWinSource.ddhq]
      : typeof wonGeneral === 'boolean'
        ? [wonGeneral, ElectedOfficeWinSource.self_reported]
        : isFutureElection(campaign.details?.electionDate, now)
          ? [false, ElectedOfficeWinSource.ddhq]
          : [hubSpotResult(campaign.data), ElectedOfficeWinSource.ddhq]
  if (result === null) return { state: 'unknown' }
  return result ? { state: 'won', source } : { state: 'not_won' }
}

/**
 * How long after its election date an ever-Pro campaign with no result still
 * gets an office prepared. Past it a missing result is the pipeline's
 * problem, not a race, and the office would sit dormant behind a candidate who
 * may never enter Serve.
 */
export const PREPARE_WINDOW_DAYS = 30

type PrepareFields = WinFields & Pick<Campaign, 'isPro'>

export const CONFIRMED_WIN_RESEARCH_MONTHS = 12

export const canResearchWelcome = (
  campaign: Pick<PrepareFields, 'isPro' | 'details'>,
  { now = new Date(), backfill = false } = {},
): boolean => {
  if (!campaignWasEverPro(campaign)) return false
  const electionDate = parseElectionDay(campaign.details?.electionDate)
  if (!electionDate) return false
  const date = toZonedTime(electionDate, 'UTC')
  const today = toZonedTime(getMidnightForDate(now), 'UTC')
  const prepareCutoff = subDays(today, PREPARE_WINDOW_DAYS)
  if (!backfill) return !isAfter(date, today) && !isBefore(date, prepareCutoff)
  return (
    isBefore(date, prepareCutoff) &&
    !isBefore(date, subMonths(today, CONFIRMED_WIN_RESEARCH_MONTHS))
  )
}

/**
 * Whether the prepared sweep may build this campaign's office ahead of its
 * result: ever Pro, no result on record, and an election date that has passed
 * no more than PREPARE_WINDOW_DAYS ago. The sweep reads the same rule in SQL
 * (winOffice.service.ts).
 */
export const canPrepareOffice = (
  campaign: PrepareFields,
  now: Date = new Date(),
): boolean =>
  campaignWinState(campaign, now).state === 'unknown' &&
  canResearchWelcome(campaign, { now })

export type ServeParty =
  | 'independent'
  | 'nonpartisan'
  | 'democratic'
  | 'republican'

// Same mapping as the webapp's Pro handoff (app/serve/onboarding/winParty.ts),
// so an office the server creates for a win matches one the client creates.
export const servePartyFromCampaign = (
  details: Pick<PrismaJson.CampaignDetails, 'party' | 'otherParty'>,
): ServeParty | undefined => {
  const named = details.party?.trim()
  const raw =
    !named || named.toLowerCase() === 'other'
      ? details.otherParty?.trim()
      : named
  const party = raw?.toLowerCase().replace(/[^a-z]/g, '')
  if (!party) return undefined
  if (party === 'nonpartisan') return 'nonpartisan'
  if (party.startsWith('democrat')) return 'democratic'
  if (party.startsWith('republican')) return 'republican'
  return 'independent'
}
