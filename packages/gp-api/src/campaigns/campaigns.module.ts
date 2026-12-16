import { OrganizationsModule } from '@/organizations/organizations.module'
import { ElectedOfficeModule } from '@/electedOffice/electedOffice.module'
import { ClerkModule } from '@/vendors/clerk/clerk.module'
import { LlmModule } from '@/llm/llm.module'
import { forwardRef, Global, Inject, Module } from '@nestjs/common'
import { PaymentsModule } from '@/payments/payments.module'
import { PurchaseService } from '@/payments/services/purchase.service'
import { PurchaseType } from '@/payments/purchase.types'
import { WrapperType } from '@/shared/types/utility.types'
import { CampaignPlanPurchaseService } from './plans/campaignPlanPurchase.service'
import { PlanExpiryService } from './plans/planExpiry.service'
import { AwsModule } from 'src/vendors/aws/aws.module'
import { ElectionsModule } from 'src/elections/elections.module'
import { EmailModule } from 'src/email/email.module'
import { UsersModule } from 'src/users/users.module'
import { ContactsModule } from 'src/contacts/contacts.module'
import { SlackModule } from 'src/vendors/slack/slack.module'
import { AnalyticsModule } from '../analytics/analytics.module'
import { CrmModule } from '../crm/crmModule'
import { ScheduledMessagingModule } from '../scheduled-messaging/scheduled-messaging.module'
import { GoogleModule } from '../vendors/google/google.module'
import { PeerlyModule } from '../vendors/peerly/peerly.module'
import { StripeModule } from '../vendors/stripe/stripe.module'
import { WebsitesModule } from '../websites/websites.module'
import { CampaignStoryModule } from '@/campaignStory/campaignStory.module'
import { CampaignsController } from './campaigns.controller'
import { FilingInstructionsService } from './filingInstructions/filingInstructions.service'
import { CampaignPositionsController } from './positions/campaignPositions.controller'
import { CampaignPositionsService } from './positions/campaignPositions.service'
import { CampaignPlanVersionsService } from './services/campaignPlanVersions.service'
import { CampaignsService } from './services/campaigns.service'
import { CampaignRaceBackfillService } from './services/campaignRaceBackfill.service'
import { CrmCampaignsService } from './services/crmCampaigns.service'
import { EligibilityService } from './services/eligibility.service'
import { CampaignTasksController } from './tasks/campaignTasks.controller'
import { CampaignTasksService } from './tasks/services/campaignTasks.service'
import { CampaignTrackerController } from './campaignTracker/campaignTracker.controller'
import { CampaignTrackerTasksService } from './campaignTracker/services/campaignTrackerTasks.service'
import { CampaignTrackerDispatchService } from './campaignTracker/services/campaignTrackerDispatch.service'
import { CampaignPlanSendRemindersService } from './campaignTracker/services/campaignPlanSendReminders.service'
import { CampaignTcrComplianceController } from './tcrCompliance/campaignTcrCompliance.controller'
import { CampaignTcrComplianceService } from './tcrCompliance/services/campaignTcrCompliance.service'
import { CvPreSubmissionValidationService } from './tcrCompliance/services/cvPreSubmissionValidation.service'
import { Nightly10DlcReportService } from './tcrCompliance/services/nightly10DlcReport.service'
import { CvStatusPollService } from './tcrCompliance/services/cvStatusPoll.service'
import { ComplianceStateService } from './tcrCompliance/services/complianceState.service'
import { WeeklyTasksDigestService } from './tasks/services/weeklyTasksDigest.service'
import { WeeklyTasksDigestHandlerService } from './tasks/services/weeklyTasksDigestHandler.service'
import { CampaignUpdateHistoryController } from './updateHistory/campaignUpdateHistory.controller'
import { CampaignUpdateHistoryService } from './updateHistory/campaignUpdateHistory.service'
import { CampaignVoterContactsController } from './voterContacts/campaignVoterContacts.controller'
import { CampaignVoterContactsService } from './voterContacts/services/campaignVoterContacts.service'
import { ContactInteractionModule } from '@/contactInteraction/contactInteraction.module'
import { PublicCampaignsController } from './controllers/public-campaigns.controller'
import { EligibilityController } from './controllers/eligibility.controller'
import { PublicCampaignsService } from './services/public-campaigns.service'

@Global()
@Module({
  imports: [
    AwsModule,
    EmailModule,
    ClerkModule,
    CrmModule,
    ElectionsModule,
    ContactInteractionModule,
    OrganizationsModule,
    forwardRef(() => ContactsModule),
    ScheduledMessagingModule,
    StripeModule,
    // PeerlyModule -> ContactsModule -> CampaignsModule -> PeerlyModule:
    // every edge of the cycle needs forwardRef
    forwardRef(() => PeerlyModule),
    GoogleModule,
    AnalyticsModule,
    UsersModule,
    WebsitesModule,
    CampaignStoryModule,
    SlackModule,
    ElectedOfficeModule,
    LlmModule,
    forwardRef(() => PaymentsModule),
  ],
  controllers: [
    CampaignsController,
    CampaignPositionsController,
    CampaignUpdateHistoryController,
    CampaignVoterContactsController,
    CampaignTasksController,
    CampaignTrackerController,
    CampaignTcrComplianceController,
    PublicCampaignsController,
    EligibilityController,
  ],
  providers: [
    CampaignsService,
    CampaignRaceBackfillService,
    FilingInstructionsService,
    CampaignPlanVersionsService,
    CampaignPositionsService,
    CampaignUpdateHistoryService,
    CampaignVoterContactsService,
    CrmCampaignsService,
    CampaignTasksService,
    CampaignTrackerTasksService,
    CampaignTrackerDispatchService,
    CampaignPlanSendRemindersService,
    CampaignTcrComplianceService,
    CvPreSubmissionValidationService,
    ComplianceStateService,
    Nightly10DlcReportService,
    CvStatusPollService,
    WeeklyTasksDigestService,
    WeeklyTasksDigestHandlerService,
    PublicCampaignsService,
    EligibilityService,
    CampaignPlanPurchaseService,
    PlanExpiryService,
  ],
  exports: [
    CampaignsService,
    // UseCampaignGuard (and its own consumers, scattered across most
    // feature modules) needs OrganizationMembershipService for role
    // resolution; re-exporting the module — CampaignsModule is @Global —
    // avoids adding OrganizationsModule to every one of those modules.
    OrganizationsModule,
    CampaignUpdateHistoryService,
    CrmCampaignsService,
    CampaignTcrComplianceService,
    CampaignTasksService,
    CampaignTrackerTasksService,
    Nightly10DlcReportService,
    CvStatusPollService,
    EligibilityService,
    ComplianceStateService,
    CampaignPlanPurchaseService,
  ],
})
export class CampaignsModule {
  constructor(
    @Inject(forwardRef(() => PurchaseService))
    purchaseService: WrapperType<PurchaseService>,
    campaignPlanPurchase: CampaignPlanPurchaseService,
  ) {
    purchaseService.registerPurchaseHandler(
      PurchaseType.PLAN,
      campaignPlanPurchase,
    )
    purchaseService.registerCheckoutSessionPostPurchaseHandler(
      PurchaseType.PLAN,
      (sessionId, metadata) =>
        campaignPlanPurchase.handlePlanPostPurchase(sessionId, metadata),
    )
  }
}
