import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  StreamableFile,
  UseInterceptors,
  UsePipes,
} from '@nestjs/common'
import {
  OnboardingFocusSchema,
  OnboardingPriorityOptionsSchema,
  PriorityReadStatusSchema,
  type PriorityReadStatus,
  PriorityResultsSchema,
  PrioritySchema,
  PriorityThemeCommentsSchema,
  SetOnboardingFocusResultSchema,
  parsePriorityStatus,
} from '@goodparty_org/contracts'
import { ZodValidationPipe } from 'nestjs-zod'
import { ReqUser } from 'src/authentication/decorators/ReqUser.decorator'
import { ReqElectedOffice } from 'src/electedOffice/decorators/ReqElectedOffice.decorator'
import { UseElectedOffice } from 'src/electedOffice/decorators/UseElectedOffice.decorator'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { ZodResponseInterceptor } from '@/shared/interceptors/ZodResponse.interceptor'
import { McpTool } from '@/mcp/decorators/McpTool.decorator'
import { FeaturesService } from '@/features/services/features.service'
import { SERVE_CITIZEN_PANELS_FLAG } from '@/shared/util/serveCitizenPanelsFlag.util'
import { z } from 'zod'
import { isDevOnlyRouteEnabled } from '@/constituentFeedback/util/devOnlyRoute.util'
import {
  ElectedOffice,
  Priority,
  PrioritySource,
  User,
} from '../generated/prisma'
import {
  CreatePriorityDto,
  PriorityIdParamDto,
  PriorityThemeCommentsExportQueryDto,
  PriorityThemeParamDto,
  SetOnboardingFocusDto,
  SetOnboardingPrioritiesDto,
  UpdatePriorityDto,
} from './schemas/priority.schema'
import { PriorityStatusResponseSchema } from './schemas/priorityStatus.schema'
import {
  RoundTwoDrawResponseSchema,
  RoundTwoOutreachParamDto,
} from './schemas/roundTwoDraw.schema'
import { PrioritiesService } from './services/priorities.service'
import { PriorityFocusService } from './services/priorityFocus.service'
import { PriorityOnboardingService } from './services/priorityOnboarding.service'
import { PriorityResultsService } from './services/priorityResults.service'
import { PriorityRoundTwoDrawService } from './services/priorityRoundTwoDraw.service'
import { PriorityThemeCommentsService } from './services/priorityThemeComments.service'
import { shownNextAction } from './services/priorityStatus.service'
import { currentStepOf, priorityToApi } from './util/priority.util'

@Controller('priorities')
@UsePipes(ZodValidationPipe)
@UseInterceptors(ZodResponseInterceptor)
@UseElectedOffice()
export class PrioritiesController {
  constructor(
    private readonly prioritiesService: PrioritiesService,
    private readonly onboarding: PriorityOnboardingService,
    private readonly focus: PriorityFocusService,
    private readonly priorityResults: PriorityResultsService,
    private readonly features: FeaturesService,
    private readonly roundTwo: PriorityRoundTwoDrawService,
    private readonly themeComments: PriorityThemeCommentsService,
  ) {}

  @Get()
  @McpTool({ description: 'List priorities for the elected office.' })
  @ResponseSchema(z.array(PrioritySchema))
  async list(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @ReqUser() user: User,
  ) {
    const [priorities, names, resultsOn] = await Promise.all([
      this.prioritiesService.listActive(electedOffice.id),
      this.officialNames(electedOffice),
      this.features.isFeatureEnabled({
        user,
        feature: SERVE_CITIZEN_PANELS_FLAG,
      }),
    ])
    // How many have answered, so the list can say results are in without
    // waiting for the agent's next turn to move the step.
    const reads = resultsOn
      ? await this.priorityResults.readStatuses(
          electedOffice.organizationSlug,
          priorities.map(({ id }) => id),
        )
      : new Map<string, PriorityReadStatus>()
    return priorities.map((priority) => {
      const answers = reads.get(priority.id)?.answers
      const dto = this.toApi(priority, names)
      return answers === undefined ? dto : { ...dto, answers }
    })
  }

  // The office's official, whose name a shown nextAction must not use.
  private async officialNames(
    electedOffice: ElectedOffice,
  ): Promise<(string | null)[]> {
    const user = await this.prioritiesService.client.user.findUnique({
      where: { id: electedOffice.userId },
      select: { firstName: true, lastName: true },
    })
    return [user?.firstName ?? null, user?.lastName ?? null]
  }

  private toApi(priority: Priority, names: (string | null)[]) {
    const dto = priorityToApi(priority)
    return { ...dto, nextAction: shownNextAction(dto.nextAction, names) }
  }

  @Get('onboarding')
  @ResponseSchema(OnboardingPriorityOptionsSchema)
  async onboardingOptions(@ReqElectedOffice() electedOffice: ElectedOffice) {
    const [options, searchPending] = await Promise.all([
      this.onboarding.options(electedOffice),
      this.onboarding.searchPending(electedOffice),
    ])
    return { options, searchPending }
  }

  @Put('onboarding')
  @HttpCode(HttpStatus.NO_CONTENT)
  async setOnboarding(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Body() body: SetOnboardingPrioritiesDto,
  ) {
    await this.onboarding.set(electedOffice, body)
  }

  // The welcome's Priorities step: a few cards, one pick. No flag is read
  // here: the welcome is behind serve-warm-welcome in the webapp.
  @Get('onboarding/focus')
  @ResponseSchema(OnboardingFocusSchema)
  onboardingFocus(@ReqElectedOffice() electedOffice: ElectedOffice) {
    return this.focus.forOnboarding(electedOffice)
  }

  @Put('onboarding/focus')
  @ResponseSchema(SetOnboardingFocusResultSchema)
  setOnboardingFocus(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Body() body: SetOnboardingFocusDto,
  ) {
    return this.focus.set(electedOffice, body)
  }

  @Get(':id/status')
  @ResponseSchema(PriorityStatusResponseSchema)
  async status(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Param() { id }: PriorityIdParamDto,
  ) {
    const priority = await this.prioritiesService.findFirst({
      where: { id, electedOfficeId: electedOffice.id, archivedAt: null },
    })
    if (!priority) {
      throw new NotFoundException('Priority not found')
    }
    return {
      status: parsePriorityStatus(priority.status),
      currentStep: currentStepOf(priority),
      nextAction: shownNextAction(
        priority.nextAction,
        await this.officialNames(electedOffice),
      ),
    }
  }

  @Get(':id/results')
  @ResponseSchema(PriorityResultsSchema)
  async results(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @ReqUser() user: User,
    @Param() { id }: PriorityIdParamDto,
  ) {
    // 404 rather than 403 when the flag is off: a surface the user has not
    // been rolled out to should not advertise that it exists.
    const enabled = await this.features.isFeatureEnabled({
      user,
      feature: SERVE_CITIZEN_PANELS_FLAG,
    })
    if (!enabled) throw new NotFoundException()
    return this.priorityResults.resultsFor(electedOffice, id)
  }

  // What people said behind one theme, words only (PriorityThemeComments).
  @Get(':id/results/themes/:themeId/comments')
  @ResponseSchema(PriorityThemeCommentsSchema)
  async resultsThemeComments(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @ReqUser() user: User,
    @Param() { id, themeId }: PriorityThemeParamDto,
  ) {
    await this.assertResultsEnabled(user)
    return this.themeComments.commentsFor(electedOffice, id, themeId)
  }

  // The comments as a CSV of comment and theme, one theme's or every
  // theme's. A file, so no @ResponseSchema; the webapp links to it
  // directly, as the polls download does.
  @Get(':id/results/comments/download')
  async downloadComments(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @ReqUser() user: User,
    @Param() { id }: PriorityIdParamDto,
    @Query() { themeId }: PriorityThemeCommentsExportQueryDto,
  ): Promise<StreamableFile> {
    await this.assertResultsEnabled(user)
    return this.themeComments.commentsCsv(electedOffice, id, themeId)
  }

  private async assertResultsEnabled(user: User): Promise<void> {
    const enabled = await this.features.isFeatureEnabled({
      user,
      feature: SERVE_CITIZEN_PANELS_FLAG,
    })
    if (!enabled) throw new NotFoundException()
  }

  @Get(':id/read-status')
  @ResponseSchema(PriorityReadStatusSchema)
  async readStatus(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @ReqUser() user: User,
    @Param() { id }: PriorityIdParamDto,
  ) {
    const enabled = await this.features.isFeatureEnabled({
      user,
      feature: SERVE_CITIZEN_PANELS_FLAG,
    })
    if (!enabled) throw new NotFoundException()
    return this.priorityResults.readStatusFor(electedOffice, id)
  }

  // Dev and preview only: draws one of the office's round 2 texts now,
  // whatever its send date, so a reviewer need not wait for the job.
  @Post('round-two/:outreachId/draw')
  @ResponseSchema(RoundTwoDrawResponseSchema)
  async drawRoundTwo(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Param() { outreachId }: RoundTwoOutreachParamDto,
  ) {
    // 404, not 403: on prod the route should not admit it exists.
    if (!isDevOnlyRouteEnabled()) throw new NotFoundException()
    return this.roundTwo.drawForOffice(
      electedOffice.organizationSlug,
      outreachId,
    )
  }

  @Get(':id')
  @ResponseSchema(PrioritySchema)
  async get(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Param() { id }: PriorityIdParamDto,
  ) {
    const priority = await this.prioritiesService.findFirst({
      where: { id, electedOfficeId: electedOffice.id, archivedAt: null },
    })
    if (!priority) {
      throw new NotFoundException('Priority not found')
    }
    return this.toApi(priority, await this.officialNames(electedOffice))
  }

  @Post()
  @ResponseSchema(PrioritySchema)
  async create(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Body() body: CreatePriorityDto,
  ) {
    const created = await this.prioritiesService.create(
      electedOffice.id,
      { title: body.title, description: body.description },
      PrioritySource.user_stated,
      'priorities_page',
    )
    return this.toApi(created, await this.officialNames(electedOffice))
  }

  @Put(':id')
  @ResponseSchema(PrioritySchema)
  async update(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Param() { id }: PriorityIdParamDto,
    @Body() body: UpdatePriorityDto,
  ) {
    const updated = await this.prioritiesService.update(id, electedOffice.id, {
      title: body.title,
      description: body.description,
    })
    if (!updated) {
      throw new NotFoundException('Priority not found')
    }
    return this.toApi(updated, await this.officialNames(electedOffice))
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Param() { id }: PriorityIdParamDto,
  ) {
    const archived = await this.prioritiesService.archive(
      id,
      electedOffice.id,
      'priorities_page',
    )
    if (!archived) {
      throw new NotFoundException('Priority not found')
    }
  }
}
