import {
  Body,
  Controller,
  Delete,
  forwardRef,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  UseInterceptors,
} from '@nestjs/common'
import { PinoLogger } from 'nestjs-pino'
import { ZodValidationPipe } from 'nestjs-zod'
import { z } from 'zod'
import { Campaign } from '../../generated/prisma'
import { CampaignTrackerTasksService } from './services/campaignTrackerTasks.service'
import { ReqCampaign } from '../decorators/ReqCampaign.decorator'
import { UseCampaign } from '../decorators/UseCampaign.decorator'
import { McpTool } from '@/mcp/decorators/McpTool.decorator'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { ZodResponseInterceptor } from '@/shared/interceptors/ZodResponse.interceptor'
import { IS_NON_PROD_DEPLOY } from '@/shared/util/appEnvironment.util'
import { AnalyticsService } from '@/analytics/analytics.service'
import { WrapperType } from '@/shared/types/utility.types'
import { EVENTS } from 'src/vendors/segment/segment.types'
import { toDateOnlyString } from 'src/shared/util/date.util'
import {
  completeTaskBodySchema,
  CompleteTaskBodySchema,
} from '../tasks/schemas/completeTaskBody.schema'
import { CampaignTrackerTaskResponseSchema } from './schemas/trackerTaskResponse.schema'
import { SkipTaskBody, skipTaskBodySchema } from './schemas/skipTaskBody.schema'
import {
  RescheduleTaskBody,
  rescheduleTaskBodySchema,
} from './schemas/rescheduleTaskBody.schema'

@Controller('campaigns/tracker-tasks')
@UseCampaign()
export class CampaignTrackerController {
  constructor(
    private readonly trackerTasksService: CampaignTrackerTasksService,
    private readonly logger: PinoLogger,
    @Inject(forwardRef(() => AnalyticsService))
    private readonly analytics: WrapperType<AnalyticsService>,
  ) {
    this.logger.setContext(CampaignTrackerController.name)
  }

  @Get()
  @McpTool({
    description:
      "List the calling candidate's current campaign tracker tasks, each " +
      'with its title, phase, channel, due date, and whether it is completed. ' +
      'Use this in weekly mode to see what was generated before and which ' +
      'tasks the candidate already finished, so you can carry forward ' +
      'incomplete-but-important work and avoid repeating completed tasks.',
  })
  @ResponseSchema(z.array(CampaignTrackerTaskResponseSchema))
  @UseInterceptors(ZodResponseInterceptor)
  async listCampaignTrackerTasks(@ReqCampaign() campaign: Campaign) {
    return this.trackerTasksService.readTrackerTasks(campaign)
  }

  // Manual generation override. In prod the weekly cron is the only trigger;
  // this route lets a candidate dispatch a run for their own campaign in
  // non-prod (dev/qa/preview), where the cron is disabled. Gated on the
  // fail-closed IS_NON_PROD_DEPLOY allowlist so it 404s in prod (and on any
  // unexpected env value) rather than exposing on-demand paid runs there.
  @Post('generate')
  @HttpCode(HttpStatus.ACCEPTED)
  async generateTasks(@ReqCampaign() campaign: Campaign) {
    if (!IS_NON_PROD_DEPLOY) {
      throw new NotFoundException()
    }
    await this.trackerTasksService.generateNow(campaign)
  }

  @Put('complete/:id')
  async completeTask(
    @ReqCampaign() campaign: Campaign,
    @Param('id') id: string,
    @Body() body: Partial<CompleteTaskBodySchema> = {},
  ) {
    const voterContact =
      Object.keys(body).length > 0
        ? completeTaskBodySchema.parse(body)
        : undefined
    return this.trackerTasksService.completeTask(campaign, id, voterContact)
  }

  @Put('skip/:id')
  async skipTask(
    @ReqCampaign() campaign: Campaign,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(skipTaskBodySchema)) { reason }: SkipTaskBody,
  ) {
    return this.trackerTasksService.skipTask(campaign, id, reason)
  }

  @Put('reschedule/:id')
  async rescheduleTask(
    @ReqCampaign() campaign: Campaign,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(rescheduleTaskBodySchema))
    body: RescheduleTaskBody,
  ) {
    const { task, previousDate } =
      await this.trackerTasksService.rescheduleTask(campaign, id, body)
    void this.analytics
      .track(campaign.userId, EVENTS.CampaignPlan.TaskRescheduled, {
        campaignPlanTaskId: task.id,
        taskTitle: task.title,
        channel: task.flowType ?? undefined,
        previousDate: toDateOnlyString(previousDate),
        newDate: body.date,
        source: body.source,
      })
      .catch((err: unknown) =>
        this.logger.error(
          { err, campaignId: campaign.id, taskId: task.id },
          'Task rescheduled emit failed',
        ),
      )
    return task
  }

  @Delete('skip/:id')
  async unSkipTask(@ReqCampaign() campaign: Campaign, @Param('id') id: string) {
    return this.trackerTasksService.unSkipTask(campaign, id)
  }

  @Delete('complete/:id')
  async unCompleteTask(
    @ReqCampaign() campaign: Campaign,
    @Param('id') id: string,
  ) {
    return this.trackerTasksService.unCompleteTask(campaign, id)
  }
}
