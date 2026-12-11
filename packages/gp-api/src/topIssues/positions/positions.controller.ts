import { Controller, Get, UsePipes } from '@nestjs/common'
import { ZodValidationPipe } from 'nestjs-zod'
import { PositionsService } from './positions.service'

@Controller('positions')
@UsePipes(ZodValidationPipe)
export class PositionsController {
  constructor(private readonly positionsService: PositionsService) {}

  @Get()
  list() {
    return this.positionsService.findAll()
  }
}
