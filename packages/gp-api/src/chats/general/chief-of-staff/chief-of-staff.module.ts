// OrganizationsModule must load BEFORE ElectionsModule. ElectionsModule
// transitively imports AiModule which uses forwardRef(OrganizationsModule); if
// Organizations starts loading after Elections, the forwardRef resolves to
// undefined during Nest's module scan and bootstrap fails.
import { OrganizationsModule } from '@/organizations/organizations.module'
import { ElectionsModule } from '@/elections/elections.module'
import { Module } from '@nestjs/common'
import { PrioritiesModule } from '@/priorities/priorities.module'
import { OutreachReportBackModule } from '@/outreach/outreachReportBack.module'
import { DistrictResolverService } from '@/chats/briefing-chats/services/districtResolver.service'
import { CommunityIssuesModule } from '@/communityIssues/communityIssues.module'
import { ContactsModule } from '@/contacts/contacts.module'
import { VotersModule } from '@/voters/voters.module'
import { PeopleQueryModule } from '@/peopleDb/peopleQuery.module'
import { HelpCenterSearchService } from '../help-center/helpCenterSearch.service'
import { GeneralChatStoreService } from '../services/generalChatStore.prisma'
import { PriorityFlowOutreachService } from '../priority-flow/services/priorityFlowOutreach.service'
import {
  CHIEF_OF_STAFF_MODELS,
  ChiefOfStaffHandler,
} from './chiefOfStaff.handler'
import { ChiefOfStaffBriefingsService } from './services/chiefOfStaffBriefings.service'
import { ChiefOfStaffContextService } from './services/chiefOfStaffContext.service'
import { PrioritiesServiceAdapter } from './services/prioritiesService.adapter'
import { PRIORITIES_PORT } from './services/prioritiesPort'
import { CommunityIssueReadAdapter } from './services/communityIssueRead.adapter'
import { COMMUNITY_ISSUE_READ_PORT } from './services/communityIssueRead.port'

export { CHIEF_OF_STAFF_MODELS }

// Registers the chief_of_staff scope handler. The handler is exported so the
// general chats module can collect it into the scope registry.
@Module({
  imports: [
    PrioritiesModule,
    OrganizationsModule,
    ElectionsModule,
    CommunityIssuesModule,
    ContactsModule,
    VotersModule,
    PeopleQueryModule,
    OutreachReportBackModule,
  ],
  providers: [
    ChiefOfStaffHandler,
    ChiefOfStaffContextService,
    ChiefOfStaffBriefingsService,
    GeneralChatStoreService,
    PrioritiesServiceAdapter,
    DistrictResolverService,
    CommunityIssueReadAdapter,
    HelpCenterSearchService,
    PriorityFlowOutreachService,
    {
      provide: PRIORITIES_PORT,
      useClass: PrioritiesServiceAdapter,
    },
    {
      provide: COMMUNITY_ISSUE_READ_PORT,
      useClass: CommunityIssueReadAdapter,
    },
  ],
  exports: [ChiefOfStaffHandler],
})
export class ChiefOfStaffModule {}
