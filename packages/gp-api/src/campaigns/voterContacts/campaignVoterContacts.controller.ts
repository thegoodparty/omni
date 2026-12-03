import { Controller, Get } from '@nestjs/common'
import { CampaignVoterContactsSchema } from '@goodparty_org/contracts'
import { Campaign } from '@/generated/prisma'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { ReqCampaign } from '../decorators/ReqCampaign.decorator'
import { UseCampaign } from '../decorators/UseCampaign.decorator'
import { CampaignVoterContactsService } from './services/campaignVoterContacts.service'

@Controller('campaigns/mine/voter-contacts')
export class CampaignVoterContactsController {
  constructor(private readonly voterContacts: CampaignVoterContactsService) {}

  @Get()
  @UseCampaign()
  @ResponseSchema(CampaignVoterContactsSchema)
  get(@ReqCampaign() campaign: Campaign) {
    return this.voterContacts.forCampaign(campaign)
  }
}
