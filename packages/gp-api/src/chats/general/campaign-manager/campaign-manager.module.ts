// OrganizationsModule must load BEFORE ElectionsModule (mirrors the Chief of
// Staff module): ElectionsModule transitively imports AiModule which uses
// forwardRef(OrganizationsModule), so loading Elections first resolves the
// forwardRef to undefined and bootstrap fails.
import { OrganizationsModule } from '@/organizations/organizations.module'
import { ElectionsModule } from '@/elections/elections.module'
import { Module } from '@nestjs/common'
import { ChatsModule } from '@/chats/chats.module'
import { CampaignStoryModule } from '@/campaignStory/campaignStory.module'
import { WebsitesModule } from '@/websites/websites.module'
import { CampaignStrategyModule } from '@/campaignStrategy/campaignStrategy.module'
import { ContactsModule } from '@/contacts/contacts.module'
import { VotersModule } from '@/voters/voters.module'
import { PeopleQueryModule } from '@/peopleDb/peopleQuery.module'
import { PersonProfilesModule } from '@/personProfiles/personProfiles.module'
import { DistrictResolverService } from '@/chats/briefing-chats/services/districtResolver.service'
import { HelpCenterSearchService } from '../help-center/helpCenterSearch.service'
import { GeneralChatStoreService } from '../services/generalChatStore.prisma'
import { CampaignStoryIntakeService } from './campaignStoryIntake.service'
import {
  CAMPAIGN_MANAGER_MODELS,
  CampaignManagerHandler,
} from './campaignManager.handler'
import { PriorityFlowOutreachService } from '../priority-flow/services/priorityFlowOutreach.service'

export { CAMPAIGN_MANAGER_MODELS }

// Registers the campaign_assistant scope handler. Exported so the general chats
// module can collect it into the scope registry. Imports ChatsModule for the
// shared ChatStoreService (greeting seeding), Organizations/Elections for the
// reused constituent-data tool's district resolution, PeopleQuery for the
// turn's people dataset, and
// CampaignStory/Websites/CampaignStrategy for the Campaign Story intake (story +
// website bio/issues + plan generation), and PersonProfiles for the public
// profile's publish gate and canonical address.

@Module({
  imports: [
    ChatsModule,
    OrganizationsModule,
    ElectionsModule,
    CampaignStoryModule,
    WebsitesModule,
    CampaignStrategyModule,
    ContactsModule,
    VotersModule,
    PeopleQueryModule,
    PersonProfilesModule,
  ],
  providers: [
    CampaignManagerHandler,
    GeneralChatStoreService,
    DistrictResolverService,
    CampaignStoryIntakeService,
    HelpCenterSearchService,
    PriorityFlowOutreachService,
  ],
  exports: [CampaignManagerHandler],
})
export class CampaignManagerModule {}
