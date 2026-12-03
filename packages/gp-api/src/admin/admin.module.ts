import { Module } from '@nestjs/common'
import { AuthenticationModule } from 'src/authentication/authentication.module'
import { EmailModule } from 'src/email/email.module'
import { OrganizationsModule } from 'src/organizations/organizations.module'
import { AwsModule } from 'src/vendors/aws/aws.module'
import { AgentExperimentsModule } from 'src/agentExperiments/agentExperiments.module'
import { ArtifactReviewModule } from 'src/artifactReview/artifactReview.module'
import { ElectedOfficeModule } from 'src/electedOffice/electedOffice.module'
import { ElectionsModule } from 'src/elections/elections.module'
import { StripeModule } from 'src/vendors/stripe/stripe.module'
import { AdminCampaignsController } from './campaigns/adminCampaigns.controller'
import { AdminCampaignPlanController } from './campaigns/adminCampaignPlan.controller'
import { AdminCampaignPaymentsController } from './campaigns/adminCampaignPayments.controller'
import { AdminCampaignMagicLinkController } from './campaigns/adminCampaignMagicLink.controller'
import { AdminCampaignsService } from './campaigns/adminCampaigns.service'
import { AdminUsersController } from './users/adminUsers.controller'
import { AdminElectedOfficeController } from './electedOffice/adminElectedOffice.controller'
import { AdminAgentRunsController } from './agentRuns/adminAgentRuns.controller'
import { AdminAgentRunsService } from './agentRuns/services/adminAgentRuns.service'
import { AdminBackgroundAgentRunsController } from './backgroundAgentRuns/adminBackgroundAgentRuns.controller'
import { AdminBackgroundAgentRunsService } from './backgroundAgentRuns/services/adminBackgroundAgentRuns.service'
import { AdminBriefingsController } from './briefings/adminBriefings.controller'
import { AdminBriefingsService } from './briefings/services/adminBriefings.service'
import { AdminJobDeadLettersController } from './jobDeadLetters/adminJobDeadLetters.controller'
import { AdminJobDeadLettersService } from './jobDeadLetters/services/adminJobDeadLetters.service'

@Module({
  imports: [
    EmailModule,
    AuthenticationModule,
    OrganizationsModule,
    AwsModule,
    AgentExperimentsModule,
    ArtifactReviewModule,
    ElectedOfficeModule,
    ElectionsModule,
    StripeModule,
  ],
  controllers: [
    AdminCampaignsController,
    AdminCampaignMagicLinkController,
    AdminCampaignPlanController,
    AdminCampaignPaymentsController,
    AdminUsersController,
    AdminElectedOfficeController,
    AdminAgentRunsController,
    AdminBackgroundAgentRunsController,
    AdminBriefingsController,
    AdminJobDeadLettersController,
  ],
  providers: [
    AdminCampaignsService,
    AdminAgentRunsService,
    AdminBackgroundAgentRunsService,
    AdminBriefingsService,
    AdminJobDeadLettersService,
  ],
})
export class AdminModule {}
