import { Module } from '@nestjs/common'
import { AuthenticationModule } from 'src/authentication/authentication.module'
import { EmailModule } from 'src/email/email.module'
import { OrganizationsModule } from 'src/organizations/organizations.module'
import { ArtifactReviewModule } from 'src/artifactReview/artifactReview.module'
import { ElectedOfficeModule } from 'src/electedOffice/electedOffice.module'
import { ElectionsModule } from 'src/elections/elections.module'
import { StripeModule } from 'src/vendors/stripe/stripe.module'
import { AdminCampaignPlanController } from './campaigns/adminCampaignPlan.controller'
import { AdminCampaignPaymentsController } from './campaigns/adminCampaignPayments.controller'
import { AdminCampaignMagicLinkController } from './campaigns/adminCampaignMagicLink.controller'
import { AdminCampaignsService } from './campaigns/adminCampaigns.service'
import { AdminUsersController } from './users/adminUsers.controller'
import { AdminElectedOfficeController } from './electedOffice/adminElectedOffice.controller'
import { AdminBackgroundAgentRunsController } from './backgroundAgentRuns/adminBackgroundAgentRuns.controller'
import { AdminBackgroundAgentRunsService } from './backgroundAgentRuns/services/adminBackgroundAgentRuns.service'
import { AdminBriefingsController } from './briefings/adminBriefings.controller'
import { AdminBriefingsService } from './briefings/services/adminBriefings.service'
import { AdminJobDeadLettersController } from './jobDeadLetters/adminJobDeadLetters.controller'
import { AdminJobDispatchController } from './jobDispatch/adminJobDispatch.controller'
import { AdminJobDeadLettersService } from './jobDeadLetters/services/adminJobDeadLetters.service'

@Module({
  imports: [
    EmailModule,
    AuthenticationModule,
    OrganizationsModule,
    ArtifactReviewModule,
    ElectedOfficeModule,
    ElectionsModule,
    StripeModule,
  ],
  controllers: [
    AdminCampaignMagicLinkController,
    AdminCampaignPlanController,
    AdminCampaignPaymentsController,
    AdminUsersController,
    AdminElectedOfficeController,
    AdminBackgroundAgentRunsController,
    AdminBriefingsController,
    AdminJobDeadLettersController,
    AdminJobDispatchController,
  ],
  providers: [
    AdminCampaignsService,
    AdminBackgroundAgentRunsService,
    AdminBriefingsService,
    AdminJobDeadLettersService,
  ],
})
export class AdminModule {}
