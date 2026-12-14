import { createMockLogger } from '@/shared/test-utils/mockLogger.util'
import { ExecutionContext, NotFoundException } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { Organization, OrganizationRole } from '../../generated/prisma'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RequireOrganizationMetadata } from '../decorators/UseOrganization.decorator'
import { OrganizationMembershipService } from '../services/organizationMembership.service'
import { UseOrganizationGuard } from './UseOrganization.guard'

const mockOrg: Organization = {
  slug: 'campaign-100',
  ownerId: 1,
  positionId: null,
  overrideDistrictId: null,
  customPositionName: null,
  testModeCreatedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
}

describe('UseOrganizationGuard', () => {
  let guard: UseOrganizationGuard
  let organizationMembership: OrganizationMembershipService
  let reflector: Reflector

  function buildContext(
    headers: Record<string, string> = {},
    userId: number | null = 1,
    actorUserId?: number,
  ): ExecutionContext {
    // null = unauthenticated: user is absent entirely on @PublicAccess
    // requests. (null rather than undefined — an explicit undefined
    // argument would re-trigger the default value.)
    const req = {
      headers,
      user: userId === null ? undefined : { id: userId },
      // actorUser mirrors what SessionGuard sets for an impersonating
      // admin — present here to prove the guard never reads it.
      actorUser: actorUserId != null ? { id: actorUserId } : undefined,
      organization: undefined,
      organizationRole: undefined,
    }
    return {
      switchToHttp: () => ({ getRequest: () => req }),
      getHandler: () => ({}),
      getClass: () => ({}),
    } as unknown as ExecutionContext
  }

  function mockMetadata(meta: RequireOrganizationMetadata = {}) {
    vi.spyOn(reflector, 'getAllAndOverride').mockReturnValue(meta)
  }

  beforeEach(() => {
    organizationMembership = {
      resolveRole: vi.fn(),
    } as unknown as OrganizationMembershipService

    reflector = {
      getAllAndOverride: vi.fn().mockReturnValue({}),
    } as unknown as Reflector

    guard = new UseOrganizationGuard(
      organizationMembership,
      reflector,
      createMockLogger(),
    )
  })

  describe('header present', () => {
    it('attaches org and owner role and returns true when resolved', async () => {
      mockMetadata()
      vi.spyOn(organizationMembership, 'resolveRole').mockResolvedValue({
        role: OrganizationRole.owner,
        organization: mockOrg,
      })

      const ctx = buildContext({ 'x-organization-slug': 'campaign-100' })
      const result = await guard.canActivate(ctx)

      expect(result).toBe(true)
      expect(organizationMembership.resolveRole).toHaveBeenCalledWith(
        'campaign-100',
        1,
      )
      const req = ctx.switchToHttp().getRequest() as {
        organization?: Organization
        organizationRole?: OrganizationRole
      }
      expect(req.organization).toEqual(mockOrg)
      expect(req.organizationRole).toBe(OrganizationRole.owner)
    })

    it('attaches the resolved membership role for a non-owner member', async () => {
      mockMetadata()
      vi.spyOn(organizationMembership, 'resolveRole').mockResolvedValue({
        role: OrganizationRole.campaignAdmin,
        organization: mockOrg,
      })

      const ctx = buildContext({ 'x-organization-slug': 'campaign-100' }, 2)
      const result = await guard.canActivate(ctx)

      expect(result).toBe(true)
      expect(organizationMembership.resolveRole).toHaveBeenCalledWith(
        'campaign-100',
        2,
      )
      const req = ctx.switchToHttp().getRequest() as {
        organizationRole?: OrganizationRole
      }
      expect(req.organizationRole).toBe(OrganizationRole.campaignAdmin)
    })

    it('throws NotFoundException when no role resolves (non-member)', async () => {
      mockMetadata()
      vi.spyOn(organizationMembership, 'resolveRole').mockResolvedValue(null)

      const ctx = buildContext({ 'x-organization-slug': 'nonexistent' })

      await expect(guard.canActivate(ctx)).rejects.toThrow(NotFoundException)
    })

    // Phase 1.5: this guard now only resolves and attaches. A volunteer
    // membership is a resolved member like any other — OrganizationRoleGuard
    // (next in the chain) is the one that 403s a volunteer on an
    // undecorated route, not this guard with a 404.
    it('attaches org and volunteer role and returns true when resolved', async () => {
      mockMetadata()
      vi.spyOn(organizationMembership, 'resolveRole').mockResolvedValue({
        role: OrganizationRole.volunteer,
        organization: mockOrg,
      })

      const ctx = buildContext({ 'x-organization-slug': 'campaign-100' }, 2)
      const result = await guard.canActivate(ctx)

      expect(result).toBe(true)
      const req = ctx.switchToHttp().getRequest() as {
        organization?: Organization
        organizationRole?: OrganizationRole
      }
      expect(req.organization).toEqual(mockOrg)
      expect(req.organizationRole).toBe(OrganizationRole.volunteer)
    })

    // continueIfNotFound only changes behavior when nothing resolves — a
    // resolved volunteer attaches exactly like any other resolved member.
    it('attaches a volunteer role under continueIfNotFound too', async () => {
      mockMetadata({ continueIfNotFound: true })
      vi.spyOn(organizationMembership, 'resolveRole').mockResolvedValue({
        role: OrganizationRole.volunteer,
        organization: mockOrg,
      })

      const ctx = buildContext({ 'x-organization-slug': 'campaign-100' }, 2)
      const result = await guard.canActivate(ctx)

      expect(result).toBe(true)
      const req = ctx.switchToHttp().getRequest() as {
        organization?: Organization
        organizationRole?: OrganizationRole
      }
      expect(req.organization).toEqual(mockOrg)
      expect(req.organizationRole).toBe(OrganizationRole.volunteer)
    })

    // A resident is a civic panel member, not team access to the office. A
    // route that degrades an unusable slug to "no organization"
    // (continueIfNotFound, e.g. GET /v1/experiment/variants) must degrade a
    // resident the same way instead of handing them the office's context —
    // otherwise that one call 403s and every flag in the session reads off.
    it('attaches nothing for a resident under continueIfNotFound', async () => {
      mockMetadata({ continueIfNotFound: true })
      vi.spyOn(organizationMembership, 'resolveRole').mockResolvedValue({
        role: OrganizationRole.resident,
        organization: mockOrg,
      })

      const ctx = buildContext({ 'x-organization-slug': 'eo-panel' }, 2)
      const result = await guard.canActivate(ctx)

      expect(result).toBe(true)
      const req = ctx.switchToHttp().getRequest() as {
        organization?: Organization
        organizationRole?: OrganizationRole
      }
      expect(req.organization).toBeUndefined()
      expect(req.organizationRole).toBeUndefined()
    })

    it('attaches a resident role when the route requires an organization', async () => {
      mockMetadata()
      vi.spyOn(organizationMembership, 'resolveRole').mockResolvedValue({
        role: OrganizationRole.resident,
        organization: mockOrg,
      })

      const ctx = buildContext({ 'x-organization-slug': 'eo-panel' }, 2)
      const result = await guard.canActivate(ctx)

      // Still resolved, so OrganizationRoleGuard can 403 it rather than the
      // scoping guard 404ing a member out of a route they can at least reach.
      expect(result).toBe(true)
      const req = ctx.switchToHttp().getRequest() as {
        organizationRole?: OrganizationRole
      }
      expect(req.organizationRole).toBe(OrganizationRole.resident)
    })

    it('returns true without org when continueIfNotFound', async () => {
      mockMetadata({ continueIfNotFound: true })
      vi.spyOn(organizationMembership, 'resolveRole').mockResolvedValue(null)

      const ctx = buildContext({ 'x-organization-slug': 'nonexistent' })
      const result = await guard.canActivate(ctx)

      expect(result).toBe(true)
      const req = ctx.switchToHttp().getRequest() as {
        organization?: Organization
      }
      expect(req.organization).toBeUndefined()
    })

    it('throws NotFoundException when the requesting user is not a member', async () => {
      mockMetadata()
      vi.spyOn(organizationMembership, 'resolveRole').mockResolvedValue(null)

      const ctx = buildContext({ 'x-organization-slug': 'campaign-100' }, 999)

      await expect(guard.canActivate(ctx)).rejects.toThrow(NotFoundException)
      expect(organizationMembership.resolveRole).toHaveBeenCalledWith(
        'campaign-100',
        999,
      )
    })

    // Impersonation (ENG-10818 correction): all five scoping guards resolve
    // against request.user.id, never request.actorUser — switching would
    // 404 every org-scoped route for an impersonating admin. request.user is
    // already the impersonated subject by the time SessionGuard runs, so
    // this proves the guard resolves that user's role and never the actor's.
    it('resolves the impersonated user role, not the admin actor', async () => {
      mockMetadata()
      vi.spyOn(organizationMembership, 'resolveRole').mockResolvedValue({
        role: OrganizationRole.campaignAdmin,
        organization: mockOrg,
      })

      const memberId = 2
      const adminActorId = 999
      const ctx = buildContext(
        { 'x-organization-slug': 'campaign-100' },
        memberId,
        adminActorId,
      )
      const result = await guard.canActivate(ctx)

      expect(result).toBe(true)
      expect(organizationMembership.resolveRole).toHaveBeenCalledWith(
        'campaign-100',
        memberId,
      )
      const req = ctx.switchToHttp().getRequest() as {
        organizationRole?: OrganizationRole
      }
      expect(req.organizationRole).toBe(OrganizationRole.campaignAdmin)
    })

    // Same correction, for a volunteer: an admin impersonating a volunteer
    // must be treated as that volunteer (403 downstream at
    // OrganizationRoleGuard), not as whatever the admin's own role would be.
    it('resolves the impersonated user as a volunteer, not the admin actor', async () => {
      mockMetadata()
      vi.spyOn(organizationMembership, 'resolveRole').mockResolvedValue({
        role: OrganizationRole.volunteer,
        organization: mockOrg,
      })

      const memberId = 2
      const adminActorId = 999
      const ctx = buildContext(
        { 'x-organization-slug': 'campaign-100' },
        memberId,
        adminActorId,
      )
      const result = await guard.canActivate(ctx)

      expect(result).toBe(true)
      expect(organizationMembership.resolveRole).toHaveBeenCalledWith(
        'campaign-100',
        memberId,
      )
      const req = ctx.switchToHttp().getRequest() as {
        organizationRole?: OrganizationRole
      }
      expect(req.organizationRole).toBe(OrganizationRole.volunteer)
    })
  })

  describe('no header', () => {
    it('throws NotFoundException', async () => {
      mockMetadata()

      const ctx = buildContext()

      await expect(guard.canActivate(ctx)).rejects.toThrow(NotFoundException)
    })

    it('returns true when continueIfNotFound', async () => {
      mockMetadata({ continueIfNotFound: true })

      const ctx = buildContext()
      const result = await guard.canActivate(ctx)

      expect(result).toBe(true)
    })
  })

  // Unauthenticated requests reach this guard on @PublicAccess routes
  // (e.g. onboarding stats) — request.user is absent entirely.
  describe('no authenticated user', () => {
    it('continues without an org when continueIfNotFound, even with a slug header', async () => {
      mockMetadata({ continueIfNotFound: true })

      const ctx = buildContext({ 'x-organization-slug': 'campaign-100' }, null)
      const result = await guard.canActivate(ctx)

      expect(result).toBe(true)
      expect(organizationMembership.resolveRole).not.toHaveBeenCalled()
      const req = ctx.switchToHttp().getRequest() as {
        organization?: unknown
      }
      expect(req.organization).toBeUndefined()
    })

    it('throws NotFoundException without continueIfNotFound', async () => {
      mockMetadata()

      const ctx = buildContext({ 'x-organization-slug': 'campaign-100' }, null)

      await expect(guard.canActivate(ctx)).rejects.toThrow(NotFoundException)
    })
  })
})
