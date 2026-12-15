import { ClerkModule } from '@/vendors/clerk/clerk.module'
import { ContactInteractionModule } from '@/contactInteraction/contactInteraction.module'
import { ContactNoteModule } from '@/contactNote/contactNote.module'
import { forwardRef, Module } from '@nestjs/common'
import { CampaignsModule } from 'src/campaigns/campaigns.module'
import { ElectionsModule } from 'src/elections/elections.module'
import { OrganizationsModule } from 'src/organizations/organizations.module'
import { VotersModule } from 'src/voters/voters.module'
import { PeopleQueryModule } from '@/peopleDb/peopleQuery.module'
import { ContactInteractionsController } from './contactInteractions.controller'
import { ContactNotesController } from './contactNotes.controller'
import { ContactsController } from './contacts.controller'
import { CensusCompositionModule } from '@/priorities/censusComposition.module'
import { ContactsService } from './services/contacts.service'
import { IndependentAffinityColumnService } from './services/independentAffinityColumn.service'
import { CivicPanelSummaryService } from './services/civicPanelSummary.service'
import { CivicPanelReachService } from './services/civicPanelReach.service'
import { ManagedCivicPanelService } from './services/managedCivicPanel.service'
import { ManagedCivicPanelPlanService } from './services/managedCivicPanelPlan.service'
import { ManagedPanelWaveDrawService } from './services/managedPanelWaveDraw.service'
import { CensusTractNameService } from './services/censusTractName.service'
import { CensusTractShapeService } from './services/censusTractShape.service'
import { TextOptOutListService } from './services/textOptOutList.service'
import { GeoapifyModule } from '@/vendors/geoapify/geoapify.module'

@Module({
  imports: [
    ClerkModule,
    forwardRef(() => CampaignsModule),
    // Contacts -> Voters -> Peerly -> Contacts: every cycle edge needs
    // forwardRef
    forwardRef(() => VotersModule),
    ElectionsModule,
    OrganizationsModule,
    ContactInteractionModule,
    ContactNoteModule,
    PeopleQueryModule,
    CensusCompositionModule,
    GeoapifyModule,
  ],
  controllers: [
    ContactsController,
    ContactNotesController,
    ContactInteractionsController,
  ],
  providers: [
    ContactsService,
    CivicPanelSummaryService,
    CivicPanelReachService,
    ManagedCivicPanelService,
    ManagedCivicPanelPlanService,
    ManagedPanelWaveDrawService,
    CensusTractNameService,
    CensusTractShapeService,
    IndependentAffinityColumnService,
    TextOptOutListService,
  ],
  exports: [
    ContactsService,
    CivicPanelReachService,
    ManagedCivicPanelService,
    ManagedPanelWaveDrawService,
    IndependentAffinityColumnService,
  ],
})
export class ContactsModule {}
