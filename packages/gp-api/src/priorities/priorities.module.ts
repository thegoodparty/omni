import { PersonsModule } from '@/electionDb/persons/persons.module'
import { Module, forwardRef } from '@nestjs/common'
import { ElectedOfficeModule } from '@/electedOffice/electedOffice.module'
import { ElectionsModule } from '@/elections/elections.module'
import { LlmModule } from '@/llm/llm.module'
import { OrganizationsModule } from '@/organizations/organizations.module'
import { PersonProfilesModule } from '@/personProfiles/personProfiles.module'
import { CensusCompositionModule } from './censusComposition.module'
import { PrioritiesController } from './priorities.controller'
import { PrioritiesService } from './services/priorities.service'
import { PriorityAnswerCodingService } from './services/priorityAnswerCoding.service'
import { PriorityFocusService } from './services/priorityFocus.service'
import { PriorityFocusRatingService } from './services/priorityFocusRating.service'
import { PriorityQuestionParaphraseService } from './services/priorityQuestionParaphrase.service'
import { PriorityOnboardingService } from './services/priorityOnboarding.service'
import { PriorityReadService } from './services/priorityRead.service'
import { PriorityResultsService } from './services/priorityResults.service'
import { PriorityResultsSummaryService } from './services/priorityResultsSummary.service'
import { PriorityRoundTwoDrawService } from './services/priorityRoundTwoDraw.service'
import { PriorityStatusService } from './services/priorityStatus.service'
import { PriorityThemeCommentsService } from './services/priorityThemeComments.service'

@Module({
  imports: [
    forwardRef(() => ElectedOfficeModule),
    CensusCompositionModule,
    ElectionsModule,
    LlmModule,
    OrganizationsModule,
    PersonProfilesModule,
    PersonsModule,
  ],
  controllers: [PrioritiesController],
  providers: [
    PrioritiesService,
    PriorityStatusService,
    PriorityOnboardingService,
    PriorityFocusService,
    PriorityFocusRatingService,
    PriorityReadService,
    PriorityResultsService,
    PriorityResultsSummaryService,
    PriorityAnswerCodingService,
    PriorityQuestionParaphraseService,
    PriorityRoundTwoDrawService,
    PriorityThemeCommentsService,
  ],
  exports: [
    PrioritiesService,
    PriorityStatusService,
    PriorityResultsService,
    PriorityFocusService,
  ],
})
export class PrioritiesModule {}
