import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Body,
  UseGuards,
  UsePipes,
} from '@nestjs/common'
import { ZodValidationPipe } from 'nestjs-zod'
import { M2MOnly } from '@/authentication/guards/M2MOnly.guard'
import { JobsService } from '@/jobs/jobs.service'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import {
  DispatchableJobsSchema,
  DispatchJobDto,
  DispatchJobResultSchema,
} from './schemas/adminJobDispatch.schema'

// Staff-run jobs (src/jobs/AGENTS.md § Dispatchable jobs). The registry is the
// whole surface: a job appears here only by being marked `dispatchable`, and
// its payload form is rendered from the schema it already declares.
@Controller('admin/jobs')
@UseGuards(M2MOnly)
@UsePipes(ZodValidationPipe)
export class AdminJobDispatchController {
  constructor(private readonly jobs: JobsService) {}

  @Get()
  @ResponseSchema(DispatchableJobsSchema)
  list() {
    return this.jobs.listDispatchable()
  }

  @Post(':name')
  @HttpCode(HttpStatus.ACCEPTED)
  @ResponseSchema(DispatchJobResultSchema)
  async dispatch(@Param('name') name: string, @Body() body: DispatchJobDto) {
    return { jobId: await this.jobs.dispatch(name, body.data) }
  }
}
