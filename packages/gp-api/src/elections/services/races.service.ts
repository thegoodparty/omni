import {
  RaceFull,
  RaceFullSchema,
  RaceListItem,
} from '@goodparty_org/contracts'
import { Injectable, NotFoundException } from '@nestjs/common'
import { RacesByZipSchema } from '../schemas/RacesByZip.schema'
import { expandLevelToDisplayLevels } from '../util/levelExpansion.util'
import { BallotReadyService } from './ballotReady.service'
import { ElectionsService } from './elections.service'

@Injectable()
export class RacesService {
  constructor(
    private readonly ballotReadyService: BallotReadyService,
    private readonly elections: ElectionsService,
  ) {}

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
}
