import {
  Body,
  Controller,
  Delete,
  BadRequestException,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
  UsePipes,
} from '@nestjs/common'
import { FastifyReply } from 'fastify'
import { Campaign, Organization } from '../../generated/prisma'
import { ZodValidationPipe } from 'nestjs-zod'
import { ReqCampaign } from 'src/campaigns/decorators/ReqCampaign.decorator'
import { UseCampaign } from 'src/campaigns/decorators/UseCampaign.decorator'
import { ReqOrganization } from 'src/organizations/decorators/ReqOrganization.decorator'
import { UseOrganization } from 'src/organizations/decorators/UseOrganization.decorator'
import { OrganizationsService } from 'src/organizations/services/organizations.service'
import { CreateVoterFileFilterSchema } from '../schemas/CreateVoterFileFilterSchema'
import { UpdateVoterFileFilterSchema } from '../schemas/UpdateVoterFileFilterSchema'
import { VoterFileFilterService } from '../services/voterFileFilter.service'
import { ContactsService } from '@/contacts/services/contacts.service'
import { CanDownloadVoterFileGuard } from './guards/CanDownloadVoterFile.guard'
import { GetVoterFileSchema } from './schemas/GetVoterFile.schema'
import { VoterFileService } from './voterFile.service'
import { PinoLogger } from 'nestjs-pino'
import { ModuleRef } from '@nestjs/core'
import { shapePartCount } from '@goodparty_org/contracts'
import { PriorityResultsService } from '@/priorities/services/priorityResults.service'
import { unreachedAreaLabels } from '@/priorities/util/gridArea.util'

@Controller('voters/voter-file')
@UsePipes(ZodValidationPipe)
export class VoterFileController {
  constructor(
    private readonly voterFileService: VoterFileService,
    private readonly voterFileFilterService: VoterFileFilterService,
    // Safe here and not in VoterFileFilterService: nothing imports this
    // controller, so reaching into contacts closes no ES module cycle.
    private readonly contacts: ContactsService,
    private readonly organizationsService: OrganizationsService,
    // Priorities reach back into contacts, so the results service is
    // resolved lazily rather than imported into this module.
    private readonly moduleRef: ModuleRef,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(VoterFileController.name)
  }

  @Get()
  @UseCampaign({
    continueIfNotFound: true,
  })
  @UseGuards(CanDownloadVoterFileGuard)
  async getVoterFile(
    @ReqCampaign() campaign: Campaign,
    @Query() query: GetVoterFileSchema,
    @Res() res: FastifyReply,
  ) {
    if (!campaign) throw new NotFoundException('Campaign not found')

    const organization = await this.organizationsService.findFirstOrThrow({
      where: { slug: campaign.organizationSlug },
    })

    // @Res() puts this handler in manual-response mode (required for the CSV
    // stream), so the count branch sends its own JSON body.
    if (query.countOnly) {
      return res.send(await this.voterFileService.getCount(organization, query))
    }
    await this.voterFileService.streamCsv(organization, query, res)
  }

  // Not Pro-gated: a free candidate can save a
  // recommended list as a named list before upgrading. Update/delete and
  // any outreach use of the saved filter still go through
  // `filterAccessCheck`.
  @Post('filter')
  @UseOrganization()
  async createVoterFileFilter(
    @ReqOrganization() organization: Organization,
    @Body() voterFileFilter: CreateVoterFileFilterSchema,
  ) {
    if (voterFileFilter.unreachedAreaOfPriorityId !== undefined) {
      return this.createForUnreachedArea(
        organization,
        voterFileFilter,
        voterFileFilter.unreachedAreaOfPriorityId,
      )
    }
    // A draft's boundary resolves only once the list has an id, so a sample
    // drawn before saving would ignore it and hold people outside the shape.
    if (voterFileFilter.sample && voterFileFilter.geoPoly) {
      throw new BadRequestException(
        'A list drawn on the map cannot also be saved as a sample',
      )
    }
    return this.voterFileFilterService.create(
      organization.slug,
      voterFileFilter,
      voterFileFilter.geoPoly
        ? await this.contacts.resolveGeoMemberIds(
            organization,
            voterFileFilter.geoPoly,
          )
        : null,
      voterFileFilter.sample
        ? await this.contacts.drawListSample(
            organization,
            voterFileFilter,
            voterFileFilter.sample,
          )
        : null,
    )
  }

  // The area is drawn here, not by the caller, so its people are known
  // before the save and a sample can be drawn within them.
  private async createForUnreachedArea(
    organization: Organization,
    body: CreateVoterFileFilterSchema,
    priorityId: string,
  ) {
    const voterFileFilter = { ...body, unreachedAreaOfPriorityId: undefined }
    if (voterFileFilter.geoPoly) {
      throw new BadRequestException(
        'A list kept to the parts not reached yet cannot also be drawn on the map',
      )
    }
    const area = await this.moduleRef
      .get(PriorityResultsService, { strict: false })
      .unreachedAreaFor(organization.slug, priorityId)
    if (!area) {
      throw new BadRequestException(
        'Every part of the district has answered on this priority',
      )
    }
    const geoMemberIds = await this.contacts.resolveGeoMemberIds(
      organization,
      area,
    )
    return this.voterFileFilterService.create(
      organization.slug,
      {
        ...voterFileFilter,
        geoPoly: area,
        geoPolyLabels: unreachedAreaLabels(shapePartCount(area)),
      },
      geoMemberIds,
      voterFileFilter.sample
        ? await this.contacts.drawListSample(organization, voterFileFilter, {
            ...voterFileFilter.sample,
            withinPersonIds: geoMemberIds,
          })
        : null,
    )
  }

  @Get('filters')
  @UseOrganization()
  async listVoterFileFilters(
    @ReqOrganization() organization: Organization,
    @Query('includeDoorKnockingCounts') includeDoorKnockingCounts?: string,
  ) {
    const filters =
      await this.voterFileFilterService.findUsableByOrganizationSlug(
        organization,
      )
    if (includeDoorKnockingCounts !== 'true') return filters
    return this.contacts.attachDoorKnockingHouseholds(organization, filters)
  }

  // Whether a chat card's list has been created yet, so the card can render
  // as the list once it has. 404 is the ordinary "not yet" answer.
  @Get('filter/by-proposal-key/:proposalKey')
  @UseOrganization()
  async getVoterFileFilterByProposalKey(
    @Param('proposalKey', ParseUUIDPipe) proposalKey: string,
    @ReqOrganization() organization: Organization,
  ) {
    const filter =
      await this.voterFileFilterService.findByProposalKeyAndOrganizationSlug(
        proposalKey,
        organization.slug,
      )
    if (!filter) {
      throw new NotFoundException('Voter file filter not found')
    }
    return filter
  }

  @Get('filter/:id')
  @UseOrganization()
  async getVoterFileFilter(
    @Param('id', ParseIntPipe) id: number,
    @ReqOrganization() organization: Organization,
  ) {
    const filter =
      await this.voterFileFilterService.findByIdAndOrganizationSlug(
        id,
        organization.slug,
      )
    if (!filter) {
      throw new NotFoundException('Voter file filter not found')
    }
    return filter
  }

  @Put('filter/:id')
  @UseOrganization()
  async updateVoterFileFilter(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: UpdateVoterFileFilterSchema,
    @ReqOrganization() organization: Organization,
  ) {
    await this.voterFileFilterService.filterAccessCheck(organization.slug)
    const filter =
      await this.voterFileFilterService.findByIdAndOrganizationSlug(
        id,
        organization.slug,
      )
    if (!filter) {
      throw new NotFoundException('Voter file filter not found')
    }
    return this.voterFileFilterService.updateByIdAndOrganizationSlug(
      id,
      organization.slug,
      body,
      body.geoPoly
        ? await this.contacts.resolveGeoMemberIds(organization, body.geoPoly)
        : null,
    )
  }

  @Delete('filter/:id')
  @UseOrganization()
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteVoterFileFilter(
    @Param('id', ParseIntPipe) id: number,
    @ReqOrganization() organization: Organization,
  ) {
    await this.voterFileFilterService.filterAccessCheck(organization.slug)
    await this.voterFileFilterService.deleteByIdAndOrganizationSlug(
      id,
      organization.slug,
    )
  }
}
