import { HttpModule } from '@nestjs/axios'
import { Global, Module } from '@nestjs/common'
import { AwsModule } from '@/vendors/aws/aws.module'
import { AuthenticationModule } from '@/authentication/authentication.module'
import { ContactUploadFilesModule } from '@/contactUploads/contactUploadFiles.module'
import { CrmModule } from '@/crm/crmModule'
import { PersonProfilesModule } from '@/personProfiles/personProfiles.module'
import { SlackModule } from '@/vendors/slack/slack.module'
import { StripeModule } from '@/vendors/stripe/stripe.module'
import { CrmUsersService } from './services/crmUsers.service'
import { UsersService } from './services/users.service'
import { UserAvatarService } from './services/userAvatar.service'
import { UserClerkIdBackfillService } from './services/userClerkIdBackfill.service'
import { UsersController } from './users.controller'

@Global()
@Module({
  controllers: [UsersController],
  providers: [
    UsersService,
    CrmUsersService,
    UserAvatarService,
    UserClerkIdBackfillService,
  ],
  exports: [
    UsersService,
    CrmUsersService,
    UserAvatarService,
    UserClerkIdBackfillService,
  ],
  imports: [
    AwsModule,
    AuthenticationModule,
    ContactUploadFilesModule,
    CrmModule,
    HttpModule,
    PersonProfilesModule,
    SlackModule,
    StripeModule,
  ],
})
export class UsersModule {}
