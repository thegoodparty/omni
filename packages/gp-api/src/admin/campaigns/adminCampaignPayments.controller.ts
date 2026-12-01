import { Controller, Get, Param, ParseIntPipe, UseGuards } from '@nestjs/common'
import { AdminCampaignPaymentsSchema } from '@goodparty_org/contracts'
import { M2MOnly } from '@/authentication/guards/M2MOnly.guard'
import { ResponseSchema } from '@/shared/decorators/ResponseSchema.decorator'
import { AdminCampaignsService } from './adminCampaigns.service'

// M2M only, like the plan routes: the Stripe search reaches every payer's
// payments on the campaign, so a session user never reads it.
@Controller('admin/campaigns')
@UseGuards(M2MOnly)
export class AdminCampaignPaymentsController {
  constructor(private readonly adminCampaigns: AdminCampaignsService) {}

  @Get(':id/payments')
  @ResponseSchema(AdminCampaignPaymentsSchema)
  listPayments(@Param('id', ParseIntPipe) id: number) {
    return this.adminCampaigns.listPayments(id)
  }
}
