import { randomUUID } from 'node:crypto'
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
import { CacheControls, MimeTypes } from 'http-constants-ts'
import { ZodValidationPipe } from 'nestjs-zod'
import { ReqCampaign } from '@/campaigns/decorators/ReqCampaign.decorator'
import { UseCampaign } from '@/campaigns/decorators/UseCampaign.decorator'
import { ReqFile } from '@/files/decorators/ReqFiles.decorator'
import { FileUpload } from '@/files/files.types'
import { FilesInterceptor } from '@/files/interceptors/files.interceptor'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { ZodResponseInterceptor } from '@/shared/interceptors/ZodResponse.interceptor'
import { ASSET_DOMAIN } from '@/shared/util/appEnvironment.util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { Campaign } from '../generated/prisma'
import {
  isFlowDraftType,
  OutreachDraftService,
} from './services/outreachDraft.service'

// Drafts deliberately live off OutreachController: that controller carries
// OutreachNotificationInterceptor, which Slacks CAS on a failure. A draft is
// not a send attempt, so a failure here must not page anyone — the same
// reasoning that keeps GET :id on the social controller. No Pro gate either:
// drafting is what a candidate who cannot send yet is here to do, and a paid
// one saves drafts to finish later.
@Controller('outreach')
@UseCampaign()
@UseInterceptors(ZodResponseInterceptor)
export class OutreachDraftController {
  constructor(
    private readonly drafts: OutreachDraftService,
    private readonly s3: S3Service,
  ) {}

  // One route for both channels. p2p posts multipart (its image rides along);
  // a robocall draft has no file and may arrive as multipart or JSON — the
  // interceptor passes a non-multipart request straight through.
  @Post('drafts')
  @UseInterceptors(
    FilesInterceptor('file', {
      mode: 'buffer',
      mimeTypes: [
        MimeTypes.IMAGE_JPEG,
        MimeTypes.IMAGE_GIF,
        MimeTypes.IMAGE_PNG,
      ],
    }),
  )
  @ResponseSchema(OutreachDetailSchema)
  async create(
    @ReqCampaign() campaign: Campaign,
    @Body(new ZodValidationPipe(CreateOutreachDraftRequestSchema))
    body: CreateOutreachDraftRequest,
    @ReqFile() image?: FileUpload,
  ): Promise<OutreachDetail> {
    refuseServeOnlyType(body)
    // Cap + list ownership BEFORE the upload: a rejected create must not leave
    // an orphaned object in the bucket.
    await this.drafts.preflight(campaign, body)

    if (isFlowDraftType(body.outreachType)) {
      return this.drafts.createFlowDraft(
        { kind: 'win', campaign },
        body.outreachType,
        body,
      )
    }

    if (body.outreachType === 'p2p') {
      if (!image) {
        throw new BadRequestException('Image is required for a texting draft')
      }
      const { imageKey, imageUrl } = await this.uploadDraftImage(
        campaign,
        image,
      )
      let id: number
      try {
        id = await this.drafts.createP2pDraft(campaign, body, imageUrl)
      } catch (error) {
        // preflight is a plain read; the transaction inside createP2pDraft
        // is the real cap, and when it rejects a racing second create the
        // object uploaded above has no row to belong to.
        await this.s3
          .deleteObject(ASSET_DOMAIN, imageKey)
          .catch(() => undefined)
        throw error
      }
      // The row is committed and points at the image: from here on a failure
      // must not delete it.
      return this.drafts.findDraftDetail(campaign, id)
    }

    const { audioKey, callbackNumber } = body
    if (!audioKey || !callbackNumber) {
      throw new BadRequestException(
        'audioKey and callbackNumber are required for a robocall draft',
      )
    }
    // Same scoping check the paid robocall create makes: a caller must not
    // bind another campaign's recording to their draft.
    if (!audioKey.startsWith(`robocall/${campaign.id}/`)) {
      throw new BadRequestException('Audio does not belong to this campaign')
    }
    return this.drafts.createRobocallDraft(
      campaign,
      body,
      audioKey,
      callbackNumber,
    )
  }

  // The flow's save on every step and on Exit: a full replace of the draft.
  // A texting draft keeps its image unless the request carries a new one.
  @Put('drafts/:id')
  @UseInterceptors(
    FilesInterceptor('file', {
      mode: 'buffer',
      mimeTypes: [
        MimeTypes.IMAGE_JPEG,
        MimeTypes.IMAGE_GIF,
        MimeTypes.IMAGE_PNG,
      ],
    }),
  )
  @ResponseSchema(OutreachDetailSchema)
  async update(
    @ReqCampaign() campaign: Campaign,
    @Param('id', ParseIntPipe) id: number,
    @Body(new ZodValidationPipe(UpdateOutreachDraftRequestSchema))
    body: UpdateOutreachDraftRequest,
    @ReqFile() image?: FileUpload,
  ): Promise<OutreachDetail> {
    refuseServeOnlyType(body)
    if (isFlowDraftType(body.outreachType)) {
      return this.drafts.updateFlowDraft(
        { kind: 'win', campaign },
        body.outreachType,
        id,
        body,
      )
    }
    if (body.outreachType === 'p2p') {
      if (!image) {
        await this.drafts.updateP2pDraft(campaign, id, body, undefined)
        return this.drafts.findDraftDetail(campaign, id)
      }
      const { imageKey, imageUrl } = await this.uploadDraftImage(
        campaign,
        image,
      )
      try {
        await this.drafts.updateP2pDraft(campaign, id, body, imageUrl)
      } catch (error) {
        await this.s3
          .deleteObject(ASSET_DOMAIN, imageKey)
          .catch(() => undefined)
        throw error
      }
      // The row points at the new image now: from here a failure must not
      // delete it.
      return this.drafts.findDraftDetail(campaign, id)
    }
    const { audioKey, callbackNumber } = body
    if (!audioKey || !callbackNumber) {
      throw new BadRequestException(
        'audioKey and callbackNumber are required for a robocall draft',
      )
    }
    if (!audioKey.startsWith(`robocall/${campaign.id}/`)) {
      throw new BadRequestException('Audio does not belong to this campaign')
    }
    return this.drafts.updateRobocallDraft(
      campaign,
      id,
      body,
      audioKey,
      callbackNumber,
    )
  }

  // The send path's key embeds the send date; a draft has none, so a folder
  // of its own per upload keeps two drafts (the hub's and a card's) from
  // sharing an object that either one's cleanup could take.
  private async uploadDraftImage(
    campaign: Campaign,
    image: FileUpload,
  ): Promise<{ imageKey: string; imageUrl: string }> {
    if (!image.filename || !image.mimetype) {
      throw new BadRequestException(
        'Image filename and MIME type are required for a texting draft',
      )
    }
    const imageKey = this.s3.buildKey(
      `scheduled-campaign/${campaign.slug}/p2p/draft/${randomUUID()}`,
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

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @ReqCampaign() campaign: Campaign,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    await this.drafts.deleteDraft(campaign, id)
  }
}

// A campaign's text is `p2p`; `text` and `poll` are an elected official's,
// saved on the Serve route.
const refuseServeOnlyType = (body: CreateOutreachDraftRequest): void => {
  if (body.outreachType === 'text') {
    throw new BadRequestException('Texting drafts here are p2p')
  }
  if (body.outreachType === 'poll') {
    throw new BadRequestException('Poll drafts are saved on the Serve route')
  }
}
