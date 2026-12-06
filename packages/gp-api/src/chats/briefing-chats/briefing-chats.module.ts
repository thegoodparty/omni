// OrganizationsModule must load BEFORE ElectionsModule. ElectionsModule
// transitively imports AiModule which uses forwardRef(OrganizationsModule);
// if Organizations starts loading after Elections, the forwardRef resolves
// to undefined during Nest's module scan and bootstrap fails.
import { OrganizationsModule } from '@/organizations/organizations.module'
import { ChatsModule } from '@/chats/chats.module'
import { ElectionsModule } from '@/elections/elections.module'
import { AwsModule } from '@/vendors/aws/aws.module'
import { PeopleQueryModule } from '@/peopleDb/peopleQuery.module'
import { Module } from '@nestjs/common'
import { BriefingAnnotationHandler } from './briefingAnnotation.handler'
import { BriefingChatsController } from './controllers/briefing-chats.controller'
import { BriefingChatsService } from './services/briefing-chats.service'
import { BriefingArtifactCacheService } from './services/briefingArtifactCache.service'
import { BriefingChatCreateService } from './services/briefingChatCreate.service'
import { BriefingContextService } from './services/briefingContext.service'
import { BriefingNotesService } from './services/briefingNotes.service'
import { DistrictResolverService } from './services/districtResolver.service'

@Module({
  imports: [
    ChatsModule,
    AwsModule,
    OrganizationsModule,
    ElectionsModule,
    PeopleQueryModule,
  ],
  controllers: [BriefingChatsController],
  providers: [
    BriefingChatsService,
    BriefingChatCreateService,
    BriefingContextService,
    BriefingArtifactCacheService,
    BriefingNotesService,
    DistrictResolverService,
    {
      // Republishes the instance BriefingChatsService already built from these
      // same deps, so briefing chat registers as a scope on the one handler
      // this module wires.
      provide: BriefingAnnotationHandler,
      useFactory: (chats: BriefingChatsService) => chats.handler,
      inject: [BriefingChatsService],
    },
  ],
  exports: [BriefingChatsService, BriefingAnnotationHandler],
})
export class BriefingChatsModule {}
