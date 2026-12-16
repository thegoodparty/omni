import { Injectable } from '@nestjs/common'
import { PinoLogger } from 'nestjs-pino'
import type { RaceFull } from '@goodparty_org/contracts'
import type { JobRun } from '@/jobs/jobs.registry'
import { ElectionsService } from '@/elections/services/elections.service'
import { RacesService } from '@/elections/services/races.service'
import { WinOfficeService } from '@/electedOffice/services/winOffice.service'
import { ElectedOfficeWinSource } from '../../generated/prisma'
import { CampaignTrackerTasksService } from '../campaignTracker/services/campaignTrackerTasks.service'
import { CampaignRaceChangedError, CampaignsService } from './campaigns.service'

export interface CampaignRaceMove {
  campaignId: number
  fromRaceId: string
  toRaceId: string
}

export type CampaignRaceMoveOutcome =
  | 'moved'
  | 'would_move'
  | 'campaign_not_found'
  | 'race_changed'
  | 'from_race_not_flagged'
  | 'to_race_unavailable'
  | 'different_position'
  | 'to_race_passed'
  | 'ballotready_unavailable'
  | 'ballotready_mismatch'

export interface CampaignRaceMoveResult extends CampaignRaceMove {
  outcome: CampaignRaceMoveOutcome
  fromElectionDate?: string
  toElectionDate?: string
  // Race fields the new race has no value for, which the move removes from
  // the campaign. Reported on a dry run so the list can be checked first.
  missingFields?: string[]
}

/**
 * Moves campaigns off a race BallotReady no longer returns and onto the race
 * that replaced it, from a reviewed list (gp-data-platform's
 * `int__win_campaign_race_replacements`). Users are not asked: the campaign is
 * written exactly as choosing the new office in the picker writes it, through
 * the same update, so everything keyed on the race follows the way it does
 * after a user change:
 *
 * - the campaign strategy notices the new raceId on its next read and
 *   regenerates (the old race stays in its history);
 * - race target metrics are computed live from the race;
 * - the open default tracker tasks are aligned to the new election date, which
 *   leaves tasks the candidate rescheduled or put off alone;
 * - the win office is reconciled and the CRM company is synced.
 *
 * Every move is re-checked against live data before it is written, so a list
 * that has gone stale, or a campaign the user has since changed, is skipped.
 * A dry run writes nothing and reports what each move would do.
 */
@Injectable()
export class CampaignRaceBackfillService {
  constructor(
    private readonly campaigns: CampaignsService,
    private readonly elections: ElectionsService,
    private readonly races: RacesService,
    private readonly winOffices: WinOfficeService,
    private readonly trackerTasks: CampaignTrackerTasksService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CampaignRaceBackfillService.name)
  }

  async run(
    job: JobRun<{ dryRun: boolean; moves: CampaignRaceMove[] }>,
  ): Promise<CampaignRaceMoveResult[]> {
    const { dryRun, moves } = job.data
    const results: CampaignRaceMoveResult[] = []
    // One at a time: each move writes one campaign and calls BallotReady once.
    for (const move of moves) {
      results.push(await this.moveOne(move, dryRun))
    }
    const counts = results.reduce<Record<string, number>>((acc, result) => {
      acc[result.outcome] = (acc[result.outcome] ?? 0) + 1
      return acc
    }, {})
    this.logger.info({ dryRun, counts, results }, 'campaign race backfill')
    return results
  }

  async moveOne(
    move: CampaignRaceMove,
    dryRun: boolean,
  ): Promise<CampaignRaceMoveResult> {
    const result = (
      outcome: CampaignRaceMoveOutcome,
      extra: Partial<CampaignRaceMoveResult> = {},
    ): CampaignRaceMoveResult => ({ ...move, outcome, ...extra })

    const campaign = await this.campaigns.findUnique({
      where: { id: move.campaignId },
    })
    if (!campaign) return result('campaign_not_found')
    // The user, or an earlier run, has changed the race since the list was
    // made. Never overwrite a choice made after it.
    if (campaign.details?.raceId !== move.fromRaceId) {
      return result('race_changed')
    }

    const [from, to] = await Promise.all([
      this.elections.getRaceStateByBrHashId(move.fromRaceId),
      this.elections.getRaceStateByBrHashId(move.toRaceId),
    ])
    if (!from?.isMissingUpstream) return result('from_race_not_flagged')
    if (!to || to.isMissingUpstream || !to.brPositionId) {
      return result('to_race_unavailable')
    }
    const dates = {
      fromElectionDate: from.electionDate,
      toElectionDate: to.electionDate,
    }
    if (from.brPositionId !== to.brPositionId) {
      return result('different_position', dates)
    }
    if (to.electionDate < new Date().toISOString().slice(0, 10)) {
      return result('to_race_passed', dates)
    }

    // The same live read the picker does when the office is chosen, so the
    // campaign gets BallotReady's current dates and filing periods.
    let race: RaceFull
    try {
      race = await this.races.getRaceByPositionAndDate({
        brPositionId: to.brPositionId,
        electionDate: to.electionDate,
      })
    } catch (error) {
      this.logger.warn(
        { error, ...move },
        'campaign race backfill: BallotReady read failed',
      )
      return result('ballotready_unavailable', dates)
    }
    // BallotReady answered with another race on that date (e.g. a primary and
    // a general on one day): not the reviewed replacement, so skip it.
    if (race.id !== move.toRaceId) return result('ballotready_mismatch', dates)

    const details = officeDetails(race)
    const missing = {
      ...dates,
      missingFields: RACE_DETAIL_KEYS.filter((key) => !(key in details)),
    }
    if (dryRun) return result('would_move', missing)

    let updated
    try {
      updated = await this.campaigns.updateJsonFields(
        campaign.id,
        { details },
        true,
        undefined,
        undefined,
        {
          // As the user's own race change: a result recorded for the old race
          // is cleared, and a stale primary date with it, once the date moves.
          resetStaleElectionResults: true,
          resultChangeSkipsReset: true,
          // Re-checked under the row lock: the user may have picked another
          // office while BallotReady was being read.
          expectedRaceId: move.fromRaceId,
          // A race field the new race has no value for is removed, not left
          // holding the old race's value (a 2027 filing window on a 2028 race).
          removeDetailsKeys: [...RACE_DETAIL_KEYS],
        },
      )
    } catch (error) {
      if (error instanceof CampaignRaceChangedError) {
        return result('race_changed', missing)
      }
      throw error
    }
    if (!updated) return result('campaign_not_found', missing)

    await this.winOffices.reconcile(campaign.id, ElectedOfficeWinSource.staff)
    await this.trackerTasks
      .alignTrackerTaskDates(updated)
      .catch((err: unknown) =>
        // The tracker read aligns them too, so a miss here repairs itself.
        this.logger.error(
          { err, campaignId: campaign.id },
          'campaign race backfill: tracker date alignment failed',
        ),
      )
    return result('moved', missing)
  }
}

/** Every details key the office picker derives from the chosen race. */
export const RACE_DETAIL_KEYS = [
  'raceId',
  'electionId',
  'electionDate',
  'state',
  'city',
  'officeTermLength',
  'ballotLevel',
  'primaryElectionDate',
  'primaryElectionId',
  'partisanType',
  'hasPrimary',
  'filingPeriodsStart',
  'filingPeriodsEnd',
] as const

/**
 * The campaign details the office picker saves for a chosen race
 * (gp-webapp `OfficeStep`), from the same live race read. A value the race does
 * not have is left out, as the picker leaves it out, rather than nulled.
 */
export const officeDetails = (race: RaceFull): Record<string, unknown> => {
  const { position, election, filingPeriods } = race
  const frequency = position.electionFrequencies?.[0]?.frequency
  const details: Record<(typeof RACE_DETAIL_KEYS)[number], unknown> = {
    raceId: race.id,
    electionId: election.id,
    electionDate: election.electionDay,
    state: election.state,
    city: race.city,
    officeTermLength:
      frequency && frequency.length > 0 ? `${frequency} years` : undefined,
    ballotLevel: position.level,
    primaryElectionDate: election.primaryElectionDate,
    primaryElectionId: election.primaryElectionId,
    partisanType: position.partisanType,
    hasPrimary: position.hasPrimary,
    filingPeriodsStart: filingPeriods?.[0]?.startOn,
    filingPeriodsEnd: filingPeriods?.[0]?.endOn,
  }
  return Object.fromEntries(
    Object.entries(details).filter(
      ([, value]) => value !== undefined && value !== null,
    ),
  )
}
