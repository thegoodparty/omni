import { Injectable, NotFoundException } from '@nestjs/common'
import {
  SERVE_CIVIC_PANEL_SIGN_UP_FLAG,
  type ResidentJoinOffice,
  type ResidentJoinLookupResponse,
  type ResidentJoinResponse,
} from '@goodparty_org/contracts'
import {
  ManagedCivicPanelStatus,
  Organization,
  OrganizationRole,
  User,
} from '../../generated/prisma'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { isUniqueConstraintError } from '@/prisma/util/prismaErrors.util'
import { FeaturesService } from '@/features/services/features.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { getUserFullName } from '@/users/util/users.util'

type ResidentJoinableOffice = {
  organization: Organization
  office: ResidentJoinOffice
}

// A resident signs themselves up for an elected official's civic panel. This
// service resolves which office is open to sign-up and writes the membership;
// the page and its copy live in gp-webapp.
//
// Everything here fails closed: an unknown slug, a Win org, an office with no
// approved panel, a stopped panel, a flag read that errors, or a flag that is
// off all read as "no such office", and the caller 404s. Nothing about a
// panel's members, goal or owner's account crosses to a logged-out visitor.
@Injectable()
export class ResidentJoinService extends createPrismaBase(
  MODELS.OrganizationMembership,
) {
  constructor(
    private readonly features: FeaturesService,
    private readonly organizations: OrganizationsService,
  ) {
    super()
  }

  async lookup(officeSlug: string): Promise<ResidentJoinLookupResponse> {
    const resolved = await this.resolveJoinableOfficeCached(officeSlug)
    return { office: resolved?.office ?? null }
  }

  // Idempotent, and additive only: an owner or an existing member of any role
  // gets their own role back and no row is touched, so joining a panel twice
  // can never overwrite a manager or a volunteer. There is no path here that
  // writes any role but `resident`, and none that grants staff or volunteer
  // access.
  async join(officeSlug: string, user: User): Promise<ResidentJoinResponse> {
    // Deliberately the uncached read: this one authorises a real membership
    // row, so it must see a panel the moment it closes rather than up to a
    // minute later.
    const resolved = await this.resolveJoinableOffice(officeSlug)
    // A 404, never a 403: an office that is not open to sign-up must not say
    // whether it exists.
    if (!resolved) throw new NotFoundException('Office not found')
    const { organization, office } = resolved

    if (organization.ownerId === user.id) {
      return { office, role: OrganizationRole.owner, alreadyMember: true }
    }

    const existing = await this.model.findUnique({
      where: {
        organizationSlug_userId: {
          organizationSlug: organization.slug,
          userId: user.id,
        },
      },
      select: { role: true },
    })
    if (existing) return { office, role: existing.role, alreadyMember: true }

    try {
      const created = await this.model.create({
        data: {
          organizationSlug: organization.slug,
          userId: user.id,
          role: OrganizationRole.resident,
        },
        select: { role: true },
      })
      return { office, role: created.role, alreadyMember: false }
    } catch (err) {
      // Two submits (a double-click, two tabs) race the read above.
      // @@unique([organizationSlug, userId]) keeps one row; read back the
      // winner rather than erroring, so the response is always the persisted
      // row and never the request.
      if (!isUniqueConstraintError(err)) throw err
      const raced = await this.model.findUniqueOrThrow({
        where: {
          organizationSlug_userId: {
            organizationSlug: organization.slug,
            userId: user.id,
          },
        },
        select: { role: true },
      })
      return { office, role: raced.role, alreadyMember: true }
    }
  }

  // The one predicate both routes share: a real Serve office (an `eo-` org
  // with an elected office on it), whose managed civic panel the official
  // approved and has not stopped, and whose owner's `serve-civic-panel-sign-up`
  // reads on. `paused` closes nothing here: pause holds the office's text
  // invites, and a resident can still join the panel. The flag is read for the
  // office's OWNER, never the visitor — the rollout follows the office, and a
  // logged-out visitor has no identity to bucket.
  // Keyed by slug, holding the resolved row (or null) and when it was read.
  // Not a Nest cache provider: the entry is per slug, not per request identity,
  // and the only invalidation that matters is the passage of time.
  private readonly joinableCache = new Map<
    string,
    { value: ResidentJoinableOffice | null; at: number }
  >()

  private static readonly JOINABLE_TTL_MS = 60_000
  private static readonly JOINABLE_CACHE_MAX = 1_000

  // Cheap in front of the reads below, which include a metered Amplitude call.
  //
  // The answer is the same for every visitor of a slug, so a repeat view of a
  // shared link costs nothing after the first. The trade is that turning a
  // panel's rollout flag (or stopping its panel) takes up to a minute to show,
  // which is well inside how fast a rollout propagates anyway. The miss path is
  // fatal-safe: `resolveJoinableOffice` throws on a real failure, and a thrown
  // read is never cached.
  private async resolveJoinableOfficeCached(
    officeSlug: string,
  ): Promise<ResidentJoinableOffice | null> {
    const cached = this.joinableCache.get(officeSlug)
    if (
      cached &&
      Date.now() - cached.at < ResidentJoinService.JOINABLE_TTL_MS
    ) {
      return cached.value
    }

    const value = await this.resolveJoinableOffice(officeSlug)
    if (this.joinableCache.size >= ResidentJoinService.JOINABLE_CACHE_MAX) {
      const oldest = this.joinableCache.keys().next()
      if (!oldest.done) this.joinableCache.delete(oldest.value)
    }
    this.joinableCache.set(officeSlug, { value, at: Date.now() })
    return value
  }

  private async resolveJoinableOffice(
    officeSlug: string,
  ): Promise<ResidentJoinableOffice | null> {
    const organization = await this.client.organization.findUnique({
      where: { slug: officeSlug },
      include: { owner: true },
    })
    if (!organization || !organization.slug.startsWith('eo-')) return null

    const [electedOffice, panel] = await Promise.all([
      this.client.electedOffice.findUnique({
        where: { organizationSlug: organization.slug },
        select: { id: true },
      }),
      this.client.managedCivicPanel.findUnique({
        where: { organizationSlug: organization.slug },
        select: { status: true },
      }),
    ])
    if (!electedOffice || !panel) return null
    if (panel.status === ManagedCivicPanelStatus.stopped) return null

    const enabled = await this.features.isFeatureEnabled({
      user: organization.ownerId,
      feature: SERVE_CIVIC_PANEL_SIGN_UP_FLAG,
    })
    if (!enabled) return null

    let officeName: string | null
    try {
      const { positionName } =
        await this.organizations.resolvePositionContextByOrgSlug(
          organization.slug,
        )
      officeName = positionName
    } catch (err) {
      // A dangling positionId is a repair job on a private office, and a
      // public page must not be the thing that reports it. Read as closed.
      this.logger.warn({
        err,
        officeSlug: organization.slug,
        msg: 'Resident sign-up office position did not resolve; treating it as closed',
      })
      return null
    }

    return {
      organization,
      office: {
        officeSlug: organization.slug,
        officeName,
        officialName: getUserFullName(organization.owner) || null,
      },
    }
  }
}
