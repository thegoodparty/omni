import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { OrganizationRole } from '../../generated/prisma'
import { ALLOW_VOLUNTEER_KEY } from '../decorators/AllowVolunteer.decorator'
import { OWNER_ONLY_KEY } from '../decorators/OwnerOnly.decorator'
import { isManagerOrAbove } from '../util/organizationRole.util'

// The roles @AllowVolunteer() admits, spelled as an allow-list rather than
// "any resolved role": a role added to the enum later must be denied until a
// route opts it in. `resident` is exactly that case — a civic panel member
// resolves as a member, and every volunteer surface has to keep shutting.
const VOLUNTEER_OR_MANAGER: readonly OrganizationRole[] = [
  OrganizationRole.owner,
  OrganizationRole.campaignAdmin,
  OrganizationRole.volunteer,
]

/**
 * Route-level guard enforcing the team-role line on org-scoped routes.
 *
 * Must run AFTER a scoping guard (UseOrganizationGuard / UseCampaignGuard)
 * has attached `request.organizationRole` — it never resolves a role
 * itself. Append it to a decorator's `UseGuards(...)` list, not register it
 * standalone.
 *
 * Semantics:
 * - no `@OwnerOnly()` / `@AllowVolunteer()`: owner or campaignAdmin
 * - `@OwnerOnly()`: owner only
 * - `@AllowVolunteer()`: owner, campaignAdmin or volunteer — never resident
 * - `request.organizationRole` unset (no scoping guard ran, or it ran with
 *   `continueIfNotFound` and found nothing): pass through unchanged —
 *   this guard only gates routes that actually have org context.
 */
@Injectable()
export class OrganizationRoleGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context
      .switchToHttp()
      .getRequest<{ organizationRole?: OrganizationRole }>()

    const role = request.organizationRole
    if (!role) return true

    const ownerOnly = this.reflector.getAllAndOverride<boolean>(
      OWNER_ONLY_KEY,
      [context.getHandler(), context.getClass()],
    )
    if (ownerOnly) {
      if (role === OrganizationRole.owner) return true
      throw new ForbiddenException('Organization owner access required')
    }

    const allowVolunteer = this.reflector.getAllAndOverride<boolean>(
      ALLOW_VOLUNTEER_KEY,
      [context.getHandler(), context.getClass()],
    )
    if (allowVolunteer) {
      if (VOLUNTEER_OR_MANAGER.includes(role)) return true
      throw new ForbiddenException('Organization member access required')
    }

    if (isManagerOrAbove(role)) return true

    throw new ForbiddenException('Organization manager access required')
  }
}
