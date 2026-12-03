import { Module } from '@nestjs/common'
import { AwsModule } from './aws/aws.module'
import { CallhubModule } from './callhub/callhub.module'
import { GeoapifyModule } from './geoapify/geoapify.module'
import { PeerlyModule } from './peerly/peerly.module'
import { ScaleToWinModule } from './scaleToWin/scaleToWin.module'
import { SlackModule } from './slack/slack.module'
import { VendorDriftProbeService } from './vendorDriftProbe.service'
import { VercelModule } from './vercel/vercel.module'

// Registered on its own because no existing module imports all five vendor
// modules. The vendorDriftProbe schedule probes only the vendors live here
// (all on prod, the LIVE_VENDORS ones on dev) and returns at once if none.
@Module({
  imports: [
    SlackModule,
    PeerlyModule,
    CallhubModule,
    GeoapifyModule,
    VercelModule,
    AwsModule,
    ScaleToWinModule,
  ],
  providers: [VendorDriftProbeService],
})
export class VendorDriftProbeModule {}
