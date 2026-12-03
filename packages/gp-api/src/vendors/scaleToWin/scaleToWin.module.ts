import { HttpModule } from '@nestjs/axios'
import { Module } from '@nestjs/common'
import { ScaleToWinCampaignService } from './services/scaleToWinCampaign.service'
import { ScaleToWinContactsService } from './services/scaleToWinContacts.service'
import { ScaleToWinHttpService } from './services/scaleToWinHttp.service'
import { ScaleToWinKeyService } from './services/scaleToWinKey.service'

@Module({
  imports: [HttpModule],
  providers: [
    ScaleToWinHttpService,
    ScaleToWinCampaignService,
    ScaleToWinContactsService,
    ScaleToWinKeyService,
  ],
  exports: [
    ScaleToWinCampaignService,
    ScaleToWinContactsService,
    ScaleToWinKeyService,
  ],
})
export class ScaleToWinModule {}
