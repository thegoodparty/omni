import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { ZodResponseInterceptor } from '@/shared/interceptors/ZodResponse.interceptor'
import {
  RaceFullSchema,
  RaceListItemArraySchema,
} from '@goodparty_org/contracts'
import {
  Controller,
  Get,
  Query,
  UseGuards,
  UseInterceptors,
  UsePipes,
} from '@nestjs/common'
import { ZodValidationPipe } from 'nestjs-zod'
import { PublicAccess } from 'src/authentication/decorators/PublicAccess.decorator'
import { RaceByPositionSchema } from './schemas/RaceByPosition.schema'
import { RaceByIdSchema } from './schemas/RaceById.schema'
import { RacesByZipSchema } from './schemas/RacesByZip.schema'
import {
  GetDistrictNamesDTO,
  GetDistrictTypesDTO,
} from './schemas/districts.schema'
import { ElectionsRateLimitGuard } from './guards/electionsRateLimit.guard'
import { ElectionsService } from './services/elections.service'
import { RacesService } from './services/races.service'

@Controller('elections')
@PublicAccess()
@UsePipes(ZodValidationPipe)
@UseInterceptors(ZodResponseInterceptor)
@UseGuards(ElectionsRateLimitGuard)
export class ElectionsController {
  constructor(
    private readonly racesService: RacesService,
    private readonly elections: ElectionsService,
  ) {}

  @Get('races-by-year')
  @ResponseSchema(RaceListItemArraySchema)
  async getRacesByZipcode(
    @Query()
    { zipcode, level, name, officeType, timeframe }: RacesByZipSchema,
  ) {
    return await this.racesService.getRacesByZip({
      zipcode,
      level,
      name,
      officeType,
      timeframe,
    })
  }

  // Hydrates a listed office from the race row the list itself came from, so a
  // BallotReady race that is missing or re-dated upstream can no longer make a
  // listed office unselectable (ENG-11899). BallotReady still supplies the
  // fields the snapshot does not carry, but a miss is no longer fatal.
  @Get('race-by-id')
  @ResponseSchema(RaceFullSchema)
  async getRaceById(@Query() dto: RaceByIdSchema) {
    return this.racesService.getListedRaceById(dto.raceId)
  }

  @Get('race-by-position')
  @ResponseSchema(RaceFullSchema)
  async getRaceByPosition(@Query() dto: RaceByPositionSchema) {
    return this.racesService.getRaceByPositionAndDate(dto)
  }

  @Get('districts/types')
  async getValidDistrictTypes(@Query() dto: GetDistrictTypesDTO) {
    return await this.elections.getValidDistrictTypes(
      dto.state,
      dto.electionYear,
      dto.excludeInvalid,
    )
  }

  @Get('districts/names')
  async getValidDistrictNames(@Query() dto: GetDistrictNamesDTO) {
    return await this.elections.getValidDistrictNames(
      dto.L2DistrictType,
      dto.state,
      dto.electionYear,
      dto.excludeInvalid,
    )
  }
}
