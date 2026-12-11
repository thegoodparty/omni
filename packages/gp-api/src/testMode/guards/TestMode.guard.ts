import { IncomingRequest } from '@/authentication/authentication.types'
import { IS_NON_PROD_DEPLOY } from '@/shared/util/appEnvironment.util'
import { isInternalUser } from '@/users/util/users.util'
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common'

// Authorizes on the SESSION user, never the effective user: an admin
// impersonating a candidate must not reach Test mode on that candidate's
// behalf, and the global SessionGuard admits M2M tokens without a user.
// GET /v1/test-mode/access returns this same answer to the webapp, so the
// UI and the API cannot disagree about who may use Test mode.
// Non-prod only, so test orgs never land in prod analytics. IS_NON_PROD_DEPLOY
// is a fail-closed allowlist: an unset or unexpected deploy env denies.
export const canUseTestMode = (req: IncomingRequest): boolean => {
  const user = req.user
  return Boolean(
    IS_NON_PROD_DEPLOY &&
    user &&
    !user.impersonating &&
    !req.actorUser &&
    !req.m2mToken &&
    !req.agentToken &&
    isInternalUser({ email: user.email }),
  )
}

@Injectable()
export class TestModeGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<IncomingRequest>()
    if (!canUseTestMode(req)) {
      throw new ForbiddenException()
    }
    return true
  }
}
