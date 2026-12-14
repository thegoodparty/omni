import { SetMetadata } from '@nestjs/common'

export const ALLOW_VOLUNTEER_KEY = 'allowVolunteerDecorator'

/**
 * Tells OrganizationRoleGuard to admit owner, campaignAdmin and volunteer.
 * Without it, OrganizationRoleGuard defaults to manager-or-above (owner |
 * campaignAdmin) and 403s volunteer members. Apply to any route that should be
 * accessible to volunteers.
 *
 * Deliberately an allow-list rather than "any resolved member": a resident
 * membership is resolved like any other, and this decorator must keep denying
 * it. Adding a role to `OrganizationRole` must never widen the surfaces a
 * volunteer's work is scoped to (see the volunteer surface map in
 * `src/organizations/AGENTS.md`).
 */
export const AllowVolunteer = () => SetMetadata(ALLOW_VOLUNTEER_KEY, true)
