import { ContactUploadFilesModule } from '@/contactUploads/contactUploadFiles.module'
import { OrganizationsModule } from '@/organizations/organizations.module'
import { PersonProfilesModule } from '@/personProfiles/personProfiles.module'
import { StateTransitionsModule } from '@/testFixtures/stateTransitions.module'
import { Module } from '@nestjs/common'
import { TestModeGuard } from './guards/TestMode.guard'
import { TestModeService } from './services/testMode.service'
import { TestModeCivicPanelService } from './services/testModeCivicPanel.service'
import { TestModeController } from './testMode.controller'
import { TestModeAccessController } from './testModeAccess.controller'

@Module({
  imports: [
    ContactUploadFilesModule,
    OrganizationsModule,
    PersonProfilesModule,
    StateTransitionsModule,
  ],
  controllers: [TestModeAccessController, TestModeController],
  providers: [TestModeService, TestModeCivicPanelService, TestModeGuard],
})
export class TestModeModule {}
