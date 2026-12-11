import { Module } from '@nestjs/common'
import { FeaturesModule } from '@/features/features.module'
import { OrganizationsModule } from '@/organizations/organizations.module'
import { JoinRateLimitGuard } from './guards/joinRateLimit.guard'
import { JoinController } from './join.controller'
import { JoinService } from './services/join.service'

@Module({
  imports: [FeaturesModule, OrganizationsModule],
  controllers: [JoinController],
  providers: [JoinService, JoinRateLimitGuard],
})
export class JoinModule {}
