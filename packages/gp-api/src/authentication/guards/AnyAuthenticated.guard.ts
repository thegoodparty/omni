import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common'
import { IncomingRequest } from '@/authentication/authentication.types'

/**
 * Any authenticated caller: a signed-in user or a machine token.
 *
 * Only the test-fixture controllers use this. Playwright provisions users with
 * the session token it minted for them, while a few fixture calls come from a
 * machine, so neither `M2MOnly` nor a session-only route works. It grants no
 * privilege beyond being logged in, which `SessionGuard` has already
 * established by the time this runs; the routes themselves are gated to
 * non-prod deploys by `@NonProdDeployOnly()`.
 *
 * Do not reuse this for a staff surface. Admin access is `M2MOnly`.
 */
@Injectable()
export class AnyAuthenticatedGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<IncomingRequest>()
    return Boolean(request.user || request.m2mToken)
  }
}
