import { Controller, Get, Query, UsePipes } from '@nestjs/common'
import { TopIssuesService } from './topIssues.service'
import { ZodValidationPipe } from 'nestjs-zod'

@Controller('top-issues')
@UsePipes(ZodValidationPipe)
export class TopIssuesController {
  constructor(private readonly topIssuesService: TopIssuesService) {}

  @Get()
  listTopIssues() {
    return this.topIssuesService.list()
  }

  @Get('by-location')
  getByLocation(@Query('zip') zip: string) {
    return this.topIssuesService.getByLocation(zip)
  }
}
