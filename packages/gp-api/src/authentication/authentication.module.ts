import { Logger, Module } from '@nestjs/common'
import { JwtModule } from '@nestjs/jwt'
import { ClerkModule } from '@/vendors/clerk/clerk.module'
import { VercelOidcService } from './vercelOidc.service'
import { GithubOidcService } from './githubOidc.service'

const JWT_EXPIRATION = '1y'

if (!process.env.TRANSCRIPTION_SECRET) {
  const logger = new Logger('AuthenticationModule')
  const msg =
    'TRANSCRIPTION_SECRET is required for application startup — run `npm run setup`'
  logger.error(msg)
  throw new Error(msg)
}

@Module({
  providers: [VercelOidcService, GithubOidcService],
  imports: [
    ClerkModule,
    JwtModule.register({
      global: true,
      secret: process.env.TRANSCRIPTION_SECRET,
      signOptions: { expiresIn: JWT_EXPIRATION },
    }),
  ],
  exports: [VercelOidcService, GithubOidcService, JwtModule, ClerkModule],
})
export class AuthenticationModule {}
