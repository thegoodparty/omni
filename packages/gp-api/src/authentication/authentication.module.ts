import { Logger, Module } from '@nestjs/common'
import { AuthenticationService } from './authentication.service'
import { JwtModule } from '@nestjs/jwt'
import { EmailModule } from 'src/email/email.module'
import { ClerkModule } from '@/vendors/clerk/clerk.module'
import { VercelOidcService } from './vercelOidc.service'
import { GithubOidcService } from './githubOidc.service'

const JWT_EXPIRATION = '1y'

if (!process.env.AUTH_SECRET) {
  const logger = new Logger('AuthenticationModule')
  const msg =
    'AUTH_SECRET is required for application startup — run `npm run setup`'
  logger.error(msg)
  throw new Error(msg)
}

@Module({
  providers: [AuthenticationService, VercelOidcService, GithubOidcService],
  imports: [
    ClerkModule,
    JwtModule.register({
      global: true,
      secret: process.env.AUTH_SECRET,
      signOptions: { expiresIn: JWT_EXPIRATION },
    }),
    EmailModule,
  ],
  exports: [
    AuthenticationService,
    VercelOidcService,
    GithubOidcService,
    JwtModule,
    ClerkModule,
  ],
})
export class AuthenticationModule {}
