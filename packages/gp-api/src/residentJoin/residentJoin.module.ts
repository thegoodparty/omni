import { Module } from '@nestjs/common'
import { FeaturesModule } from '@/features/features.module'
import { OrganizationsModule } from '@/organizations/organizations.module'
import { ResidentJoinController } from './residentJoin.controller'
import { ResidentJoinService } from './services/residentJoin.service'

@Module({
  imports: [FeaturesModule, OrganizationsModule],
  controllers: [ResidentJoinController],
  providers: [ResidentJoinService],
})
export class ResidentJoinModule {}
