import { Module } from '@nestjs/common'
import { ContactsModule } from '@/contacts/contacts.module'
import { FeaturesModule } from '@/features/features.module'
import { OrganizationsModule } from '@/organizations/organizations.module'
import { PeopleQueryModule } from '@/peopleDb/peopleQuery.module'
import { ResidentJoinController } from './residentJoin.controller'
import { ResidentMatchRateLimitGuard } from './guards/residentMatchRateLimit.guard'
import { ResidentJoinService } from './services/residentJoin.service'
import { ResidentMatchService } from './services/residentMatch.service'

@Module({
  imports: [
    FeaturesModule,
    OrganizationsModule,
    // The match reads one person through the contact-import engine, which
    // means the contacts service (district + eligibility) and the voter query
    // it fans out to. Nothing here writes a contact upload.
    ContactsModule,
    PeopleQueryModule,
  ],
  controllers: [ResidentJoinController],
  providers: [
    ResidentJoinService,
    ResidentMatchService,
    ResidentMatchRateLimitGuard,
  ],
})
export class ResidentJoinModule {}
