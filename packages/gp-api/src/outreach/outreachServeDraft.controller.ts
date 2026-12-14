import { randomUUID } from 'node:crypto'
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Put,
  UseInterceptors,
} from '@nestjs/common'
import {
  CreateOutreachDraftRequest,
  CreateOutreachDraftRequestSchema,
  ManagedInviteDraftResponse,
  ManagedInviteDraftResponseSchema,
  OutreachDetail,
  OutreachDetailSchema,
  UpdateOutreachDraftRequest,
  UpdateOutreachDraftRequestSchema,
} from '@goodparty_org/contracts'
import { CacheControls, MimeTypes } from 'http-constants-ts'
import { ZodValidationPipe } from 'nestjs-zod'
import { ReqUser } from '@/authentication/decorators/ReqUser.decorator'
import { ReqElectedOffice } from '@/electedOffice/decorators/ReqElectedOffice.decorator'
import { UseElectedOffice } from '@/electedOffice/decorators/UseElectedOffice.decorator'
import { FeaturesService } from '@/features/services/features.service'
import { ReqFile } from '@/files/decorators/ReqFiles.decorator'
import { FileUpload } from '@/files/files.types'
import { FilesInterceptor } from '@/files/interceptors/files.interceptor'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { ZodResponseInterceptor } from '@/shared/interceptors/ZodResponse.interceptor'
import { ASSET_DOMAIN } from '@/shared/util/appEnvironment.util'
import { SERVE_CITIZEN_PANELS_FLAG } from '@/shared/util/serveCitizenPanelsFlag.util'
import { SERVE_SELF_SERVE_POLLS_FLAG } from '@/shared/util/serveSelfServePollsFlag.util'
import { SERVE_SMS_FLAG } from '@/shared/util/serveSmsFlag.util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { ElectedOffice, User } from '../generated/prisma'
import {
  FlowDraftType,
  isFlowDraftType,
  OutreachDraftService,
} from './services/outreachDraft.service'

const draftImageInterceptor = FilesInterceptor('file', {
  mode: 'buffer',
  mimeTypes: [MimeTypes.IMAGE_JPEG, MimeTypes.IMAGE_GIF, MimeTypes.IMAGE_PNG],
})

// An elected official's saved drafts, scoped to their org with no campaign,
// so a Serve draft never lands in a Win campaign's history. Never capped:
// every official may keep several. Social, phone banking and door knocking
// post JSON; a text posts multipart, its image riding along.
@Controller('outreach/serve/drafts')
@UseElectedOffice()
@UseInterceptors(ZodResponseInterceptor)
export class OutreachServeDraftController {
  constructor(
    private readonly drafts: OutreachDraftService,
    private readonly features: FeaturesService,
    private readonly s3: S3Service,
  ) {}

  @Post()
  @UseInterceptors(draftImageInterceptor)
  @ResponseSchema(OutreachDetailSchema)
  async create(
    @ReqUser() user: User,
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Body(new ZodValidationPipe(CreateOutreachDraftRequestSchema))
    body: CreateOutreachDraftRequest,
    @ReqFile() image?: FileUpload,
  ): Promise<OutreachDetail> {
    const { organizationSlug } = electedOffice
    const type = requireServeDraftType(body)
    if (type === 'poll') await this.assertPollsEnabled(user)
    if (type !== 'text') {
      return this.drafts.createFlowDraft(
        { kind: 'serve', organizationSlug },
        type,
        body,
      )
    }
    // The civic panel invite rides the civic panel's gate, not texting's:
    // GoodParty sends it, so an office without texting still has one.
    if (isManagedInvite(body)) {
      await this.assertCivicPanelsEnabled(user)
      const id = await this.drafts.saveManagedInviteDraft(
        organizationSlug,
        body,
      )
      return this.drafts.findServeDraftDetail(organizationSlug, id)
    }
    await this.assertTextsEnabled(user)
    if (!image) {
      throw new BadRequestException('Image is required for a texting draft')
    }
    const { imageKey, imageUrl } = await this.uploadDraftImage(
      organizationSlug,
      image,
    )
    let id: number
    try {
      id = await this.drafts.createServeTextDraft(electedOffice, body, imageUrl)
    } catch (error) {
      await this.s3.deleteObject(ASSET_DOMAIN, imageKey).catch(() => undefined)
      throw error
    }
    return this.drafts.findServeDraftDetail(organizationSlug, id)
  }

  // The office's saved civic panel invite, which the chat card and the hub
  // both open, or null.
  @Get('managed-invite')
  @ResponseSchema(ManagedInviteDraftResponseSchema)
  async findManagedInvite(
    @ReqUser() user: User,
    @ReqElectedOffice() electedOffice: ElectedOffice,
  ): Promise<ManagedInviteDraftResponse> {
    await this.assertCivicPanelsEnabled(user)
    return {
      draft: await this.drafts.findManagedInviteDraft(
        electedOffice.organizationSlug,
      ),
    }
  }

  @Put(':id')
  @UseInterceptors(draftImageInterceptor)
  @ResponseSchema(OutreachDetailSchema)
  async update(
    @ReqUser() user: User,
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Param('id', ParseIntPipe) id: number,
    @Body(new ZodValidationPipe(UpdateOutreachDraftRequestSchema))
    body: UpdateOutreachDraftRequest,
    @ReqFile() image?: FileUpload,
  ): Promise<OutreachDetail> {
    const { organizationSlug } = electedOffice
    const type = requireServeDraftType(body)
    if (type === 'poll') await this.assertPollsEnabled(user)
    if (type !== 'text') {
      return this.drafts.updateFlowDraft(
        { kind: 'serve', organizationSlug },
        type,
        id,
        body,
      )
    }
    if (isManagedInvite(body)) {
      await this.assertCivicPanelsEnabled(user)
      await this.drafts.updateServeTextDraft(
        organizationSlug,
        id,
        body,
        undefined,
      )
      return this.drafts.findServeDraftDetail(organizationSlug, id)
    }
    await this.assertTextsEnabled(user)
    if (!image) {
      await this.drafts.updateServeTextDraft(
        organizationSlug,
        id,
        body,
        undefined,
      )
      return this.drafts.findServeDraftDetail(organizationSlug, id)
    }
    const { imageKey, imageUrl } = await this.uploadDraftImage(
      organizationSlug,
      image,
    )
    try {
      await this.drafts.updateServeTextDraft(
        organizationSlug,
        id,
        body,
        imageUrl,
      )
    } catch (error) {
      await this.s3.deleteObject(ASSET_DOMAIN, imageKey).catch(() => undefined)
      throw error
    }
    return this.drafts.findServeDraftDetail(organizationSlug, id)
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @ReqElectedOffice() electedOffice: ElectedOffice,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.drafts.deleteServeDraft(electedOffice.organizationSlug, id)
  }

  // The same rollout gates as the Serve text and poll creates: a surface the
  // office has not been given should not advertise that it exists.
  private async assertTextsEnabled(user: User): Promise<void> {
    const enabled = await this.features.isFeatureEnabled({
      user,
      feature: SERVE_SMS_FLAG,
    })
    if (!enabled) throw new NotFoundException()
  }

  private async assertCivicPanelsEnabled(user: User): Promise<void> {
    const enabled = await this.features.isFeatureEnabled({
      user,
      feature: SERVE_CITIZEN_PANELS_FLAG,
    })
    if (!enabled) throw new NotFoundException()
  }

  private async assertPollsEnabled(user: User): Promise<void> {
    const enabled = await this.features.isFeatureEnabled({
      user,
      feature: SERVE_SELF_SERVE_POLLS_FLAG,
    })
    if (!enabled) throw new NotFoundException()
  }

  // Uploaded here, never taken as a URL from the client: a draft's delete
  // removes its image, so the object has to be one this route wrote.
  private async uploadDraftImage(
    organizationSlug: string,
    image: FileUpload,
  ): Promise<{ imageKey: string; imageUrl: string }> {
    if (!image.filename || !image.mimetype) {
      throw new BadRequestException(
        'Image filename and MIME type are required for a texting draft',
      )
    }
    const imageKey = this.s3.buildKey(
      `serve-text/${organizationSlug}/draft/${randomUUID()}`,
      image.filename,
    )
    const imageUrl = await this.s3.uploadFile(
      ASSET_DOMAIN,
      image.data,
      imageKey,
      {
        contentType: image.mimetype,
        cacheControl: `${CacheControls.MAX_AGE}=${31_536_000}`,
        baseUrl: `https://${ASSET_DOMAIN}`,
      },
    )
    return { imageKey, imageUrl }
  }
}

const isManagedInvite = (body: CreateOutreachDraftRequest): boolean =>
  body.outreachType === 'text' && body.draftState?.channel === 'managed_invite'

// Robocalls and Win texts are not Serve channels. A Serve flow has no
// campaign-plan task to carry.
const requireServeDraftType = (
  body: CreateOutreachDraftRequest,
): FlowDraftType | 'text' => {
  if (body.outreachType !== 'text' && !isFlowDraftType(body.outreachType)) {
    throw new BadRequestException(
      'Only text, social, phone banking, door knocking and poll drafts are ' +
        'saved here',
    )
  }
  if (body.trackerTaskId !== undefined) {
    throw new BadRequestException('trackerTaskId is not accepted on Serve')
  }
  return body.outreachType
}
