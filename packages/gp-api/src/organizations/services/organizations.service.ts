import { ElectionsService } from '@/elections/services/elections.service'
import { VoterIssueLevel } from '@/elections/types/elections.types'
import { getVoterIssueLevelFromPositionLevel } from '@/elections/util/getVoterIssueLevelFromPositionLevel.util'
import {
  BallotReadyPositionLevel,
  cityFromDistrictName,
  cityNameCase,
} from '@goodparty_org/contracts'
import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common'
import {
  Campaign,
  ElectedOffice,
  Organization,
  OrganizationRole,
  Prisma,
} from '../../generated/prisma'
import pmap from 'p-map'
import { createPrismaBase, MODELS } from 'src/prisma/util/prisma.util'
import {
  AdminListOrganizationsDto,
  AdminPatchOrganizationDto,
  PatchOrganizationDto,
} from '../schemas/organization.schema'

import { OrgDistrict } from '../organizations.types'
import { getUserFullName } from '@/users/util/users.util'
import { isHeldOffice } from '@/campaigns/util/eligibility.util'
import { isPreparedOffice } from '@/electedOffice/util/electedOffice.util'

export type FriendlyOrganization = {
  slug: string
  hasDistrictOverride: boolean
  customPositionName: string | null
  testModeCreatedAt: Date | null
  position: {
    id: string
    name: string
    state: string
    brPositionId: string
  } | null
  district: OrgDistrict | null
  campaign: Campaign | null
  electedOffice: ElectedOffice | null
}

/**
 * Puts an office the user currently holds at the head of their org list.
 *
 * The order of this list is the answer to "which organization am I in" for a
 * user who has not picked one: the webapp selects the first entry, the org
 * switcher lists them in this order, and the post-login redirect seeds the
 * org-slug cookie from it. Somebody who holds office should land in Serve, so
 * that rule lives here — one ordering, at the source — rather than as a second
 * opinion in the client, where it could disagree with the order the picker
 * actually displays.
 *
 * Only an office that has BEGUN and not yet ended leads:
 *
 * - Not ended: `isHeldOffice`, the same term-date predicate behind the `status`
 *   the picker greys out as "Past", so this can never promote a seat the picker
 *   is calling over, and a former office holder running again is not stranded
 *   in a dashboard for an office they no longer hold. An office with no term
 *   dates yet is not held by that same rule, unless a win created it and its
 *   winner finished the warm welcome.
 * - Begun: `isHeldOffice` derives from `termEndDate` alone and does not look at
 *   `termStartDate` (see `deriveIsActive`), so an office whose term starts in
 *   the future already reads as held — its end date is years out. That is not
 *   hypothetical: `selectPreferredOfficeHolder` deliberately prefers a term
 *   starting within the next FUTURE_OFFICEHOLDER_WINDOW_MONTHS when prefilling
 *   a provisioned office, and nothing downstream filters it. Leading with it
 *   would drop someone into the Serve dashboard weeks before they take office,
 *   so the start bound is checked here.
 *
 * The start check is deliberately local to this ordering rather than folded
 * into `deriveIsActive`: that predicate also produces the `isActive` field on
 * every elected-office response and the `status` on every org list, so teaching
 * it about start dates would change what a not-yet-sworn-in official sees
 * across the app. That is a product decision, and a separate change. This one
 * only declines to promote such an office, which changes nothing else about it.
 *
 * Campaigns come next, then every other office; each rank keeps the query's
 * order, so this is a no-op for the many users who hold no office at all, and
 * it never reorders one campaign against another. A user's own pick always
 * outranks it: the webapp only consults this order when the org-slug cookie
 * names nothing that user can see.
 */
export const sortOrganizations = <
  T extends {
    electedOffice: ElectedOffice | null
    role?: OrganizationRole
  },
>(
  organizations: T[],
  now: Date,
): T[] => {
  // A null termStartDate is "no start bound", not "starts now": it preserves
  // today's behavior for the offices that simply lack term data.
  const hasBegun = (office: ElectedOffice) =>
    office.termStartDate === null ||
    office.termStartDate.getTime() <= now.getTime()
  // 0: an onboarded, held, begun office. 1: a campaign (no office). 2: any
  // other office (dormant, ended, not yet begun).
  // A win creates a dormant office for every winner, newer than its campaign,
  // so under the query's newest-first order it must rank behind campaigns or
  // it would become the default and open Serve on its own.
  const rank = (org: T) => {
    if (!org.electedOffice) return 1
    return org.electedOffice.onboardingCompletedAt !== null &&
      isHeldOffice(org.electedOffice, now) &&
      hasBegun(org.electedOffice)
      ? 0
      : 2
  }
  // toSorted, not sort: the input is Prisma's own result array, and reordering
  // it in place is a side effect no caller asked for. Both are stable, so
  // same-rank orgs keep the query's ordering.
  return organizations.toSorted((a, b) => rank(a) - rank(b))
}

@Injectable()
export class OrganizationsService extends createPrismaBase(
  MODELS.Organization,
) {
  constructor(private readonly electionsService: ElectionsService) {
    super()
  }

  static campaignOrgSlug(campaignId: number): string {
    return `campaign-${campaignId}`
  }

  static electedOfficeOrgSlug(electedOfficeId: string): string {
    return `eo-${electedOfficeId}`
  }

  async resolvePositionNameByOrganizationSlug(
    organizationSlug: string,
  ): Promise<string | null> {
    const { positionName } =
      await this.resolvePositionContextByOrgSlug(organizationSlug)
    return positionName
  }

  async resolvePositionContextByOrgSlug(organizationSlug: string): Promise<{
    ballotReadyPositionId: string | null
    positionName: string | null
  }> {
    const organization = await this.findUnique({
      where: { slug: organizationSlug },
    })

    return this.resolvePositionContext({
      customPositionName: organization?.customPositionName,
      positionId: organization?.positionId,
    })
  }

  async listOrganizations(userId: number) {
    const orgs = await this.model.findMany({
      where: {
        OR: [
          { ownerId: userId },
          {
            // Transitional: a legacy `resident` row is not an org membership,
            // so it must not put the panel office in the list. Dropped with
            // the enum value in the contract migration.
            memberships: {
              some: { userId, role: { not: OrganizationRole.resident } },
            },
            testModeCreatedAt: null,
          },
        ],
      },
      // Newest first, so a user with several campaigns defaults to the one
      // they created last; `sortOrganizations` still promotes a held office
      // ahead of every campaign. Slug (the @id, so unique) breaks
      // exact-timestamp ties.
      // Without an explicit order Postgres may return these rows in any order,
      // and heap order moves — an UPDATE can relocate a row — so the list
      // silently reshuffled over a user's lifetime, taking the default org and
      // the picker's order with it. See `sortOrganizations` for why the order
      // of this list is load-bearing.
      orderBy: [
        { createdAt: Prisma.SortOrder.desc },
        { slug: Prisma.SortOrder.asc },
      ],
      include: {
        campaign: true,
        electedOffice: true,
        owner: true,
        // Scoped to this viewer: an owner-owned org has none, a member org
        // has exactly one (the unique [organizationSlug, userId] index).
        memberships: {
          where: { userId, role: { not: OrganizationRole.resident } },
        },
      },
    })
    return await Promise.all(
      sortOrganizations(
        orgs
          .filter(
            (org) => !org.electedOffice || !isPreparedOffice(org.electedOffice),
          )
          .map((org) => ({ ...org, role: this.viewerRole(org, userId) })),
        new Date(),
      ).map(async (org) => {
        const friendly = await this.makeFriendly(org, {
          tolerateElectionDbFailure: true,
        })
        return {
          ...friendly,
          role: org.role,
          ownerName: getUserFullName(org.owner) || null,
        }
      }),
    )
  }

  // The `memberships` relation on `org` is already scoped to `userId` by the
  // include `where` above, so a non-owner match from the OR filter is
  // guaranteed to have exactly one row here — surfaced loudly rather than
  // read as `[0]` if that invariant is ever wrong.
  private viewerRole(
    org: Organization & { memberships: { role: OrganizationRole }[] },
    userId: number,
  ): OrganizationRole {
    if (org.ownerId === userId) {
      return OrganizationRole.owner
    }
    const membership = org.memberships[0]
    if (!membership) {
      throw new InternalServerErrorException(
        'Organization matched the owned-or-member filter but has no membership row',
      )
    }
    return membership.role
  }

  async getOrganization(userId: number, slug: string) {
    const org = await this.model.findUnique({
      where: { slug, ownerId: userId },
      include: { campaign: true, electedOffice: true },
    })
    if (!org) {
      throw new NotFoundException('Organization not found')
    }

    return this.makeFriendly(org)
  }

  async adminGetOrganization(slug: string) {
    const org = await this.model.findUnique({
      where: { slug },
      include: { campaign: true, electedOffice: true },
    })
    if (!org) {
      throw new NotFoundException('Organization not found')
    }

    return this.makeFriendly(org)
  }

  async patchOrganization(
    userId: number,
    slug: string,
    updates: PatchOrganizationDto,
  ) {
    const org = await this.getOrganization(userId, slug)
    return this.applyPatch(org, updates)
  }

  async adminPatchOrganization(
    slug: string,
    updates: AdminPatchOrganizationDto,
  ) {
    return this.applyPatch(await this.adminGetOrganization(slug), updates)
  }

  private async applyPatch(
    org: FriendlyOrganization,
    updates: AdminPatchOrganizationDto,
  ) {
    // `undefined` leaves the stored link alone. Writing `org.position?.id`
    // instead would null a positionId that is merely unresolvable right now
    // (a deleted or reloading election-db row) on any unrelated edit, which
    // is exactly the repair path a stale row needs.
    let positionId: string | null | undefined

    if ('ballotReadyPositionId' in updates) {
      if (updates.ballotReadyPositionId === null) {
        positionId = null
      } else if (updates.ballotReadyPositionId) {
        const position = await this.electionsService.getPositionByBallotReadyId(
          updates.ballotReadyPositionId,
          { includeDistrict: true },
        )

        if (!position) {
          throw new BadRequestException('Position not found')
        }
        positionId = position.id
      }
    }

    // Changing the position link must also drop a stale custom name:
    // resolvePositionContext prefers customPositionName, so leaving it in
    // place would keep shadowing the resolved position (or survive an
    // unlink) everywhere downstream, including the HubSpot
    // candidate_office sync.
    const clearsStaleCustomName =
      'ballotReadyPositionId' in updates && !('customPositionName' in updates)

    const updated = await this.client.organization.update({
      where: { slug: org.slug },
      data: {
        positionId,
        overrideDistrictId: updates.overrideDistrictId,
        customPositionName: clearsStaleCustomName
          ? null
          : updates.customPositionName,
      },
      include: { campaign: true, electedOffice: true },
    })

    return this.makeFriendly(updated)
  }

  async adminListOrganizations(query: AdminListOrganizationsDto) {
    const OR: Prisma.OrganizationWhereInput[] = []
    if (query.slug) {
      OR.push({ slug: query.slug })
    }
    if (query.email) {
      OR.push({ owner: { email: { contains: query.email } } })
    }

    const organizations = await this.client.organization.findMany({
      where: { OR },
      include: { owner: true, campaign: true, electedOffice: true },
      // This is important to prevent the query from scanning the whole table.
      take: 25,
    })

    return pmap(
      organizations,
      async (org) => {
        const orgWithPosition = await this.makeFriendly(org)
        return { ...orgWithPosition, owner: org.owner }
      },
      {
        concurrency: 5,
      },
    )
  }

  /**
   * Resolves positionId, customPositionName, and overrideDistrictId from
   * campaign data by calling the election API.
   */
  async resolveOrgData(params: {
    ballotReadyPositionId?: string | null
    customPositionName?: string | null
    state?: string
    L2DistrictType?: string
    L2DistrictName?: string
  }): Promise<{
    positionId: string | null
    customPositionName: string | null
    overrideDistrictId: string | null
  }> {
    const {
      ballotReadyPositionId,
      customPositionName,
      state,
      L2DistrictType,
      L2DistrictName,
    } = params

    const positionId = ballotReadyPositionId
      ? await this.resolvePositionId(ballotReadyPositionId)
      : null

    let overrideDistrictId: string | null = null
    if (state && L2DistrictType && L2DistrictName) {
      overrideDistrictId = await this.resolveOverrideDistrictId({
        positionId,
        state,
        L2DistrictType,
        L2DistrictName,
      })
    }

    return {
      positionId,
      customPositionName: customPositionName ?? null,
      overrideDistrictId,
    }
  }

  /**
   * Resolves the election-api position ID from a BallotReady position ID.
   * Returns null if the position is not found in the election-api.
   * Throws if the election-api call fails (e.g. API down).
   */
  async resolvePositionId(
    ballotReadyPositionId: string,
  ): Promise<string | null> {
    const position = await this.electionsService.getPositionByBallotReadyId(
      ballotReadyPositionId,
    )
    return position?.id ?? null
  }

  async resolveBallotReadyPositionId(
    positionId: string,
  ): Promise<string | null> {
    const position = await this.electionsService.getPositionById(positionId)
    return position?.brPositionId ?? null
  }

  async resolvePositionContext(params: {
    customPositionName?: string | null
    positionId?: string | null
  }): Promise<{
    ballotReadyPositionId: string | null
    positionName: string | null
  }> {
    const { customPositionName, positionId } = params

    if (!positionId) {
      return {
        ballotReadyPositionId: null,
        positionName: customPositionName ?? null,
      }
    }

    const position = await this.electionsService.getPositionById(positionId)
    if (!position) {
      throw new InternalServerErrorException(
        `Stored positionId ${positionId} does not exist in election-api`,
      )
    }
    return {
      ballotReadyPositionId: position.brPositionId ?? null,
      positionName: customPositionName || position.name || null,
    }
  }

  /**
   * Resolves the override district ID for a given position and district selection.
   * Returns null if the selected district exactly matches the position's natural
   * district (no override needed), or the district UUID if it differs.
   */
  async resolveOverrideDistrictId(params: {
    positionId?: string | null
    state: string
    L2DistrictType: string
    L2DistrictName: string
  }): Promise<string | null> {
    const { positionId, state, L2DistrictType } = params
    const L2DistrictName = this.electionsService.cleanDistrictName(
      params.L2DistrictName,
    )

    if (positionId) {
      const position = await this.electionsService.getPositionById(positionId, {
        includeDistrict: true,
      })

      const isExactMatch =
        position?.district?.L2DistrictType === L2DistrictType &&
        position?.district?.L2DistrictName === L2DistrictName

      if (isExactMatch) return null
    }

    return this.electionsService.getDistrictId(
      state,
      L2DistrictType,
      L2DistrictName,
    )
  }

  /**
   * Derives a city slug for an organization by resolving its position and district
   * from the election-api, then extracting city name + state.
   *
   * The slug format matches the meeting_pipeline convention:
   *   "Fayetteville", "NC" → "fayetteville-NC"
   *   "Canal Winchester", "OH" → "canal-winchester-OH"
   *
   * City name extraction is best-effort: L2DistrictName for city-level positions
   * is usually just the city name, but ward/district positions may include suffixes
   * like "Fayetteville Ward 4" or prefixes like "City of Kyle". These are stripped
   * using known patterns. If extraction is unclear, returns null.
   *
   * Callers should treat a null return as "city not resolvable" and fall back
   * to a stored value or manual configuration.
   */
  async resolveCitySlug(org: Organization): Promise<string | null> {
    const [district, position] = await Promise.all([
      this.resolveDistrict(org),
      org.positionId
        ? this.electionsService.getPositionById(org.positionId, {
            includeDistrict: false,
          })
        : Promise.resolve(null),
    ])

    const state = position?.state
    if (!state || !district?.l2Name) return null

    const city = OrganizationsService.extractCityFromDistrictName(
      district.l2Name,
    )
    if (!city) return null

    const citySlug = city
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[.']/g, '')
    return `${citySlug}-${state.toUpperCase()}`
  }

  // Extracts a clean city name from an L2DistrictName string. Lives in
  // contracts so the webapp names the same place.
  static extractCityFromDistrictName(districtName: string): string | null {
    const city = cityFromDistrictName(districtName)
    return city ? cityNameCase(city) : null
  }

  async getDistrictForOrgSlug(slug: string): Promise<OrgDistrict | null> {
    const org = await this.model.findUnique({ where: { slug } })
    if (!org) return null

    return this.resolveDistrict(org)
  }

  // Resolves both the district and the office's voter-issue level in a single
  // position fetch, so the onboarding voter-issues endpoint can scope issues to
  // the candidate's jurisdiction without a second election-api round-trip.
  async getDistrictAndLevelForOrgSlug(slug: string): Promise<{
    district: OrgDistrict | null
    level: VoterIssueLevel | null
  }> {
    const org = await this.findUnique({ where: { slug } })
    if (!org) return { district: null, level: null }

    const [position, overrideDistrict] = await Promise.all([
      org.positionId
        ? this.electionsService.getPositionById(org.positionId, {
            includeDistrict: true,
          })
        : Promise.resolve(null),
      org.overrideDistrictId
        ? this.electionsService.getDistrict(org.overrideDistrictId)
        : Promise.resolve(null),
    ])

    const rawDistrict = overrideDistrict ?? position?.district
    const district: OrgDistrict | null = rawDistrict
      ? {
          id: rawDistrict.id,
          state: rawDistrict.state,
          l2Type: rawDistrict.L2DistrictType,
          l2Name: rawDistrict.L2DistrictName,
        }
      : null

    return {
      district,
      level: getVoterIssueLevelFromPositionLevel(position?.level),
    }
  }

  // Server-authoritative ballot level for an org slug: the election-api
  // position's level, which — unlike campaign.details.ballotLevel — the user
  // cannot edit. Returned with the district so the voter-file download guard
  // resolves both from a single position fetch.
  async getDistrictAndBallotLevelForOrgSlug(slug: string): Promise<{
    district: OrgDistrict | null
    ballotLevel: BallotReadyPositionLevel | null
  }> {
    const org = await this.findUnique({ where: { slug } })
    if (!org) return { district: null, ballotLevel: null }

    const [position, overrideDistrict] = await Promise.all([
      org.positionId
        ? this.electionsService.getPositionById(org.positionId, {
            includeDistrict: true,
          })
        : Promise.resolve(null),
      org.overrideDistrictId
        ? this.electionsService.getDistrict(org.overrideDistrictId)
        : Promise.resolve(null),
    ])

    const rawDistrict = overrideDistrict ?? position?.district
    const district: OrgDistrict | null = rawDistrict
      ? {
          id: rawDistrict.id,
          state: rawDistrict.state,
          l2Type: rawDistrict.L2DistrictType,
          l2Name: rawDistrict.L2DistrictName,
        }
      : null

    return { district, ballotLevel: position?.level ?? null }
  }

  // CRM sync needs both the district/ballot-level and the position-name context
  // for a single org slug. Fetching the org row and the election-api position
  // once here avoids the duplicate lookups that separate calls to
  // getDistrictAndBallotLevelForOrgSlug + resolvePositionContextByOrgSlug would
  // incur. Output is the union of those two methods' results.
  async getCrmCompanyOrgContextByOrgSlug(slug: string): Promise<{
    district: OrgDistrict | null
    ballotLevel: BallotReadyPositionLevel | null
    positionName: string | null
    ballotReadyPositionId: string | null
  }> {
    const org = await this.findUnique({ where: { slug } })
    if (!org) {
      return {
        district: null,
        ballotLevel: null,
        positionName: null,
        ballotReadyPositionId: null,
      }
    }

    const { positionId, overrideDistrictId } = org
    const [positionLookup, districtLookup] = await Promise.all([
      positionId
        ? this.lookupElectionRow(
            org,
            () =>
              this.electionsService.getPositionById(positionId, {
                includeDistrict: true,
              }),
            { field: 'positionId', id: positionId },
          )
        : { value: null, failed: false },
      overrideDistrictId
        ? this.lookupElectionRow(
            org,
            () => this.electionsService.getDistrict(overrideDistrictId),
            { field: 'overrideDistrictId', id: overrideDistrictId },
          )
        : { value: null, failed: false },
    ])
    const position = positionLookup.value
    const overrideDistrict = districtLookup.value

    // Preserve resolvePositionContext's invariant: a stored positionId must
    // resolve to a real election-api position.
    if (positionId && !positionLookup.failed && !position) {
      throw new InternalServerErrorException(
        `Stored positionId ${positionId} does not exist in election-api`,
      )
    }

    // An override exists because the position's district is the wrong scope
    // for the org, so a stale override must not fall back to it.
    const rawDistrict =
      overrideDistrictId && !overrideDistrict
        ? null
        : (overrideDistrict ?? position?.district)
    const district: OrgDistrict | null = rawDistrict
      ? {
          id: rawDistrict.id,
          state: rawDistrict.state,
          l2Type: rawDistrict.L2DistrictType,
          l2Name: rawDistrict.L2DistrictName,
        }
      : null

    return {
      district,
      ballotLevel: position?.level ?? null,
      positionName: positionId
        ? org.customPositionName || position?.name || null
        : (org.customPositionName ?? null),
      ballotReadyPositionId: positionId
        ? (position?.brPositionId ?? null)
        : null,
    }
  }

  async resolveServeContext(org: Organization): Promise<{
    state: string
    positionName: string
    districtId?: string
    l2DistrictType?: string
    l2DistrictName?: string
    isWinIcp?: boolean | null
    isServeIcp?: boolean | null
  } | null> {
    const { positionId, overrideDistrictId } = org
    const [positionLookup, districtLookup] = await Promise.all([
      positionId
        ? this.lookupElectionRow(
            org,
            () =>
              this.electionsService.getPositionById(positionId, {
                includeDistrict: true,
              }),
            { field: 'positionId', id: positionId },
          )
        : null,
      overrideDistrictId
        ? this.lookupElectionRow(
            org,
            () => this.electionsService.getDistrict(overrideDistrictId),
            { field: 'overrideDistrictId', id: overrideDistrictId },
          )
        : null,
    ])
    const position = positionLookup?.value ?? null
    const overrideDistrict = districtLookup?.value ?? null
    // Staff set an override because the position's district is the wrong scope
    // for this org, so falling back to it here would dispatch for a place the
    // org is not, with nothing but the warn logged.
    if (overrideDistrictId && !overrideDistrict) return null
    const state = position?.state ?? overrideDistrict?.state ?? ''
    const positionName = org.customPositionName ?? position?.name ?? ''
    if (!state || !positionName) return null
    const district = overrideDistrict ?? position?.district
    return {
      state,
      positionName,
      districtId: district?.id,
      l2DistrictType: district?.L2DistrictType,
      l2DistrictName: district?.L2DistrictName,
      isWinIcp: position?.isWinIcp,
      isServeIcp: position?.isServeIcp,
    }
  }

  // A stale reference must never cost a caller the work it can still do. One
  // dangling row 404'd the whole organization list, which the webapp reads as
  // "brand-new user" and answers with onboarding (ENG-11615), and then
  // dead-lettered every dispatch job for three organizations (ENG-11628).
  // ElectionsService throws NotFound when the row is gone. The line below is
  // what the organization-stale-election-row alert reads: the row does not come
  // back by itself, so nothing else would say this repair is owed.
  private async lookupElectionRow<T>(
    org: Organization,
    fetch: () => Promise<T | null>,
    stale: { field: 'positionId' | 'overrideDistrictId'; id: string },
    options?: { tolerateElectionDbFailure?: boolean },
  ): Promise<{ value: T | null; failed: boolean }> {
    try {
      return { value: await fetch(), failed: false }
    } catch (error) {
      if (error instanceof NotFoundException) {
        this.logger.warn(
          { err: error, slug: org.slug, [stale.field]: stale.id },
          'Organization references an election database row that no longer exists; returning organization without it',
        )
        return { value: null, failed: true }
      }
      if (
        options?.tolerateElectionDbFailure &&
        error instanceof BadGatewayException
      ) {
        this.logger.warn(
          { error, slug: org.slug },
          'Election API unavailable; returning organization without position/district',
        )
        return { value: null, failed: true }
      }
      throw error
    }
  }

  private async resolveDistrict(
    org: Organization,
  ): Promise<OrgDistrict | null> {
    const [position, overrideDistrict] = await Promise.all([
      org.positionId
        ? this.electionsService.getPositionById(org.positionId, {
            includeDistrict: true,
          })
        : Promise.resolve(null),
      org.overrideDistrictId
        ? this.electionsService.getDistrict(org.overrideDistrictId)
        : Promise.resolve(null),
    ])

    const district = overrideDistrict ?? position?.district
    if (!district) return null

    return {
      id: district.id,
      state: district.state,
      l2Type: district.L2DistrictType,
      l2Name: district.L2DistrictName,
    }
  }

  private async makeFriendly(
    org: Organization & {
      campaign: Campaign | null
      electedOffice: ElectedOffice | null
    },
    options?: { tolerateElectionDbFailure?: boolean },
  ): Promise<FriendlyOrganization> {
    const lookup = <T>(
      fetch: () => Promise<T | null>,
      stale: { field: 'positionId' | 'overrideDistrictId'; id: string },
    ) => this.lookupElectionRow(org, fetch, stale, options)
    const { positionId, overrideDistrictId } = org
    const [positionLookup, districtLookup] = await Promise.all([
      positionId
        ? lookup(
            () =>
              this.electionsService.getPositionById(positionId, {
                includeDistrict: true,
              }),
            { field: 'positionId', id: positionId },
          )
        : { value: null, failed: false },
      overrideDistrictId
        ? lookup(() => this.electionsService.getDistrict(overrideDistrictId), {
            field: 'overrideDistrictId',
            id: overrideDistrictId,
          })
        : { value: null, failed: false },
    ])
    if (positionId && !positionLookup.failed && !positionLookup.value) {
      throw new InternalServerErrorException(
        'Organization references a non-existent position',
      )
    }
    const position = positionLookup.value
    const overrideDistrict = districtLookup.value

    const rawDistrict = overrideDistrict ?? position?.district
    const district: OrgDistrict | null = rawDistrict
      ? {
          id: rawDistrict.id,
          state: rawDistrict.state,
          l2Type: rawDistrict.L2DistrictType,
          l2Name: rawDistrict.L2DistrictName,
        }
      : null

    return {
      slug: org.slug,
      hasDistrictOverride: !!org.overrideDistrictId,
      customPositionName: org.customPositionName,
      testModeCreatedAt: org.testModeCreatedAt,
      position: position
        ? {
            id: position.id,
            name: position.name,
            state: position.state,
            brPositionId: position.brPositionId,
          }
        : null,
      district,
      campaign: org.campaign,
      electedOffice: org.electedOffice,
    }
  }
}
