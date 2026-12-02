import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Put,
  UseInterceptors,
} from '@nestjs/common'
import {
  CreateOutreachDraftRequest,
  CreateOutreachDraftRequestSchema,
  OutreachDetail,
  OutreachDetailSchema,
  UpdateOutreachDraftRequest,
  UpdateOutreachDraftRequestSchema,
} from '@goodparty_org/contracts'
import { ZodValidationPipe } from 'nestjs-zod'
import { ReqElectedOffice } from '@/electedOffice/decorators/ReqElectedOffice.decorator'
import { UseElectedOffice } from '@/electedOffice/decorators/UseElectedOffice.decorator'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { ZodResponseInterceptor } from '@/shared/interceptors/ZodResponse.interceptor'
import { ElectedOffice } from '../generated/prisma'
import {
  FlowDraftType,
  isFlowDraftType,
  OutreachDraftService,
} from './services/outreachDraft.service'

// An elected official's saved social, phone banking and door knocking drafts, scoped to
// their org with no campaign, so a Serve draft never lands in a Win
// campaign's history. Never capped: every official may keep several.
@Controller('outreach/serve/drafts')
@UseElectedOffice()
@UseInterceptors(ZodResponseInterceptor)
export class OutreachServeDraftController {
  constructor(private readonly drafts: OutreachDraftService) {}

  @Post()
  @ResponseSchema(OutreachDetailSchema)
  create(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Body(new ZodValidationPipe(CreateOutreachDraftRequestSchema))
    body: CreateOutreachDraftRequest,
  ): Promise<OutreachDetail> {
    return this.drafts.createFlowDraft(
      { kind: 'serve', organizationSlug: electedOffice.organizationSlug },
      requireServeDraftType(body),
      body,
    )
  }

  @Put(':id')
  @ResponseSchema(OutreachDetailSchema)
  update(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Param('id', ParseIntPipe) id: number,
    @Body(new ZodValidationPipe(UpdateOutreachDraftRequestSchema))
    body: UpdateOutreachDraftRequest,
  ): Promise<OutreachDetail> {
    return this.drafts.updateFlowDraft(
      { kind: 'serve', organizationSlug: electedOffice.organizationSlug },
      requireServeDraftType(body),
      id,
      body,
    )
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.drafts.deleteServeDraft(electedOffice.organizationSlug, id)
  }
}

// Serve texts and polls have their own flows; only these three save drafts
// here, and a Serve flow has no campaign-plan task to carry.
const requireServeDraftType = (
  body: CreateOutreachDraftRequest,
): FlowDraftType => {
  if (!isFlowDraftType(body.outreachType)) {
    throw new BadRequestException(
      'Only social, phone banking and door knocking drafts are saved here',
    )
  }
  if (body.trackerTaskId !== undefined) {
    throw new BadRequestException('trackerTaskId is not accepted on Serve')
  }
  return body.outreachType
}
