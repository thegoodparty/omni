import {
  RaceFull,
  RaceFullSchema,
  RaceListItem,
} from '@goodparty_org/contracts'
import { Injectable, NotFoundException } from '@nestjs/common'
import { PinoLogger } from 'nestjs-pino'
import { RacesByZipSchema } from '../schemas/RacesByZip.schema'
import { expandLevelToDisplayLevels } from '../util/levelExpansion.util'
import { BallotReadyService } from './ballotReady.service'
import { ElectionsService } from './elections.service'

@Injectable()
export class RacesService {
  constructor(
    private readonly ballotReadyService: BallotReadyService,
    private readonly elections: ElectionsService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(RacesService.name)
  }

  async getRaceById(raceId: string) {
    const raceNode = await this.ballotReadyService.fetchRaceById(raceId)
    if (raceNode && raceNode?.node) {
      return raceNode.node
    }
    return null
  }

  // Note: results >50 zip codes likely indicate a statewide race;
  // callers may want to skip or handle that case separately.
  async getZipCodesByRaceId(raceId: string): Promise<string[]> {
    const race = await this.getRaceById(raceId)
    const brPositionId = race?.position?.id
    if (!brPositionId) {
      throw new NotFoundException(`No position found for race ${raceId}`)
    }
    return this.elections.getZipCodesByBrPositionId(brPositionId)
  }

  async getNormalizedPosition(raceId: string) {
    return await this.ballotReadyService.fetchRaceNormalizedPosition(raceId)
  }

  getPrimaryRaceId(generalRaceId: string): Promise<string | null> {
    return this.ballotReadyService.fetchPrimaryRaceId(generalRaceId)
  }

  async getRacesByZip({
    zipcode,
    level,
    name,
    officeType,
    timeframe,
  }: RacesByZipSchema): Promise<RaceListItem[]> {
    return this.elections.searchPositions({
      zip: zipcode,
      name,
      officeType,
      displayOfficeLevels: expandLevelToDisplayLevels(level),
      timeframe,
    })
  }

  async getRaceByPositionAndDate(params: {
    brPositionId: string
    electionDate: string
  }): Promise<RaceFull> {
    const node =
      await this.ballotReadyService.fetchRaceByPositionAndDate(params)
    if (!node) {
      throw new NotFoundException(
        `No race found for position ${params.brPositionId}, date ${params.electionDate}`,
      )
    }
    return RaceFullSchema.parse(node)
  }

  /**
   * Hydrate a race the picker listed, keyed on the elections-database id that
   * the list row already carries.
   *
   * The snapshot row is the record: it is what the office list was served
   * from, so a listed office resolves here whether or not BallotReady still
   * has a race for that office and date. BallotReady is asked only for the
   * fields the snapshot cannot carry (election id/name/timezone, the primary
   * date and id, position hasPrimary/mtfcc/tier), and its absence — or an
   * outage — leaves those blank instead of failing the read, because the
   * picker completes happily on the snapshot row alone.
   */
  async getListedRaceById(raceId: string): Promise<RaceFull> {
    const listed = await this.elections.getRaceFullById(raceId)
    if (!listed) {
      this.logger.warn(
        { raceId },
        'no elections-db race for a listed office; the list this race came from has gone stale',
      )
      throw new NotFoundException(`No race found for id ${raceId}`)
    }
    const hydrated = await this.enrichFromBallotReady(listed)
    // Without a BallotReady race hash there is nothing the rest of the product
    // can resolve this office by — campaign strategy, filing fee, milestones and
    // the elected-office term all read `details.raceId` as that hash — so the
    // snapshot's own uuid is never handed out in its place.
    if (!hydrated.brHashId) {
      this.logger.warn(
        { raceId },
        'listed office has no BallotReady race hash; refusing to hand over the elections-db id',
      )
      throw new NotFoundException(`No race hash found for id ${raceId}`)
    }
    return hydrated
  }

  private async enrichFromBallotReady(listed: RaceFull): Promise<RaceFull> {
    const params = {
      brPositionId: listed.position.id,
      electionDate: listed.election.electionDay,
    }
    let live: RaceFull
    try {
      const node =
        await this.ballotReadyService.fetchRaceByPositionAndDate(params)
      if (!node) {
        this.logger.warn(
          { ...params, raceId: listed.id },
          'BallotReady has no race for a listed office; serving the elections-db row',
        )
        return listed
      }
      live = RaceFullSchema.parse(node)
    } catch (error) {
      this.logger.warn(
        { ...params, raceId: listed.id, error },
        'BallotReady race lookup failed; serving the elections-db row',
      )
      return listed
    }
    // BallotReady wins the fields it answers, which keeps this response
    // identical to the pre-ENG-11899 one for every office it still carries;
    // the snapshot row fills whatever it leaves out.
    //
    // One hash goes on both `id` and `brHashId`. The live read can answer with
    // a different BallotReady race than the snapshot recorded — a re-hash, or a
    // primary and a general sharing a date — and every reader resolves
    // `details.raceId` against our own `Race.br_hash_id`, which is the
    // snapshot's record of the office the list served. The two pickers save
    // `id` and `brHashId` on different paths, so the fields must not diverge.
    // A snapshot row the ingest has no hash for still gets the live one.
    const brHashId = listed.brHashId ?? live.id
    return {
      ...listed,
      ...live,
      id: brHashId,
      brHashId,
      position: { ...listed.position, ...live.position },
      election: { ...listed.election, ...live.election },
    }
  }
}
