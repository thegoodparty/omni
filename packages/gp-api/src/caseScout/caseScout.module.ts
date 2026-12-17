import { Module } from '@nestjs/common'
import { DistrictsModule } from '@/electionDb/districts/districts.module'
import { PositionsModule } from '@/electionDb/positions/positions.module'
import { SlackModule } from '@/vendors/slack/slack.module'
import { CaseScoutCaseListsService } from './services/caseScoutCaseLists.service'
import { CaseScoutDraftService } from './services/caseScoutDraft.service'
import { CaseScoutHandoffService } from './services/caseScoutHandoff.service'
import { CaseScoutMessagesService } from './services/caseScoutMessages.service'
import { CaseScoutModelService } from './services/caseScoutModel.service'
import { CaseScoutNightlyService } from './services/caseScoutNightly.service'
import { CaseScoutScoreService } from './services/caseScoutScore.service'
import { CaseScoutStateService } from './services/caseScoutState.service'

@Module({
  imports: [PositionsModule, DistrictsModule, SlackModule],
  providers: [
    CaseScoutCaseListsService,
    CaseScoutDraftService,
    CaseScoutHandoffService,
    CaseScoutMessagesService,
    CaseScoutModelService,
    CaseScoutNightlyService,
    CaseScoutScoreService,
    CaseScoutStateService,
  ],
})
export class CaseScoutModule {}
