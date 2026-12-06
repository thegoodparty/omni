// OrganizationsModule must load BEFORE ElectionsModule. ElectionsModule
// transitively imports AiModule which uses forwardRef(OrganizationsModule); if
// Organizations starts loading after Elections, the forwardRef resolves to
// undefined during Nest's module scan and bootstrap fails.
import { OrganizationsModule } from '@/organizations/organizations.module'
import { ElectionsModule } from '@/elections/elections.module'
import { Module } from '@nestjs/common'
import { CommunityIssuesModule } from '@/communityIssues/communityIssues.module'
import { ContactsModule } from '@/contacts/contacts.module'
import { VotersModule } from '@/voters/voters.module'
import { PeopleQueryModule } from '@/peopleDb/peopleQuery.module'
import { PrioritiesModule } from '@/priorities/priorities.module'
import { OutreachReportBackModule } from '@/outreach/outreachReportBack.module'
import { DistrictResolverService } from '@/chats/briefing-chats/services/districtResolver.service'
import { GeneralChatStoreService } from '../services/generalChatStore.prisma'
import { CommunityIssueReadAdapter } from '../chief-of-staff/services/communityIssueRead.adapter'
import { COMMUNITY_ISSUE_READ_PORT } from '../chief-of-staff/services/communityIssueRead.port'
import {
  PRIORITY_FLOW_MODELS,
  PriorityFlowHandler,
} from './priorityFlow.handler'
import { PriorityFlowContextService } from './services/priorityFlowContext.service'
import { PriorityFlowOutreachService } from './services/priorityFlowOutreach.service'

export { PRIORITY_FLOW_MODELS }

// Registers the priority_flow scope handler. Exported so the general chats
// module can collect it into the scope registry.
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
    PriorityFlowHandler,
    PriorityFlowContextService,
    PriorityFlowOutreachService,
    GeneralChatStoreService,
    DistrictResolverService,
    CommunityIssueReadAdapter,
    {
      provide: COMMUNITY_ISSUE_READ_PORT,
      useClass: CommunityIssueReadAdapter,
    },
  ],
  exports: [PriorityFlowHandler],
})
export class PriorityFlowModule {}
