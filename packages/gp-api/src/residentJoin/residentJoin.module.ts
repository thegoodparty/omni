import { Module } from '@nestjs/common'
import { ContactInteractionModule } from '@/contactInteraction/contactInteraction.module'
import { ContactsModule } from '@/contacts/contacts.module'
import { ElectionsModule } from '@/elections/elections.module'
import { EmailModule } from '@/email/email.module'
import { FeaturesModule } from '@/features/features.module'
import { OrganizationsModule } from '@/organizations/organizations.module'
import { PeopleQueryModule } from '@/peopleDb/peopleQuery.module'
import { ClerkModule } from '@/vendors/clerk/clerk.module'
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
    // The resident's panel join writes the layered contact status through the
    // one service every other civic-panel write goes through.
    ContactInteractionModule,
    // The phone step reads the resident's verified primary from Clerk; the
    // request carries no phone.
    ClerkModule,
    // The address step reads the office's state to refuse an address in
    // another one.
    ElectionsModule,
    // The thank-you email once setup is done.
    EmailModule,
  ],
  controllers: [ResidentJoinController],
  providers: [
    ResidentJoinService,
    ResidentMatchService,
    ResidentMatchRateLimitGuard,
  ],
})
export class ResidentJoinModule {}
