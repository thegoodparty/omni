import { Injectable, NotFoundException } from '@nestjs/common'
import { SERVE_IMPORT_CONTACTS_FLAG } from '@goodparty_org/contracts'
import { FeaturesService } from '@/features/services/features.service'
import { PositionsService } from '@/electionDb/positions/positions.service'
import { Organization, type Prisma } from '@/generated/prisma'
import { PrismaService } from '@/prisma/prisma.service'
import { isTestUser } from '@/users/util/users.util'
import {
  type PeopleDataScope,
  validPeopleDataScope,
} from '../query/peopleDataQuery'
import { ElectionDistrictService } from './electionDistrict.service'

export type PeopleDataset = {
  base: 'voters' | 'constituents'
  overlayOrgSlug?: string
  overlayDistrictId?: string
  // The org may read its own uploads through the join: `serve-import-contacts`
  // on, with at least one matched upload. Absent for an office whose only
  // reason to join is its residents, and that absence is load-bearing — the
  // join would otherwise hand it uploaded values and imported people the
  // flag says it may not read (`contactOverlayTable`).
  overlayUploads?: true
  // Whether the org's residents are in the overlay view yet: it sets
  // `contact_source`, the column that names a resident sign-up. Read only
  // when true, because a view without the column fails every joined read.
  residentLayer?: true
}

export const SERVE_CONSUMER_DATA_FLAG = 'serve-consumer-data'

type AgentDistrictTarget = {
  districtId: string | null
  positionId: string | null
  state: string
}

@Injectable()
export class PeopleDatasetService {
  constructor(
    private readonly features: FeaturesService,
    private readonly positions: PositionsService,
    private readonly prisma: PrismaService,
    private readonly districts: ElectionDistrictService,
  ) {}

  resolveAgentScope = async (
    organizationSlug: string,
    mode?: PeopleDataScope['mode'],
    expected?: AgentDistrictTarget,
  ): Promise<PeopleDataScope | null> => {
    const target = await this.resolveAgentDistrict(
      organizationSlug,
      mode,
      expected,
    )
    if (!target) return null
    const { organization, product, district, districtId } = target
    const [base, includeOverlay, residents] = await Promise.all([
      this.resolveBase(organization),
      product === 'serve' && this.shouldJoinOverlay(organization),
      product === 'serve' && this.hasResidentLayer(organization.slug),
    ])
    const scope = {
      mode: product,
      base,
      state: district.state,
      districtType: district.type,
      districtName: district.name,
      ...((includeOverlay || residents) && {
        overlay: {
          organizationSlug: organization.slug,
          districtId,
          ...(includeOverlay && { uploads: true }),
          ...(residents && { residents: true }),
        },
      }),
      // Eval output is published from this public repo, so a synthetic
      // owner's agent must never carry a real voter's identity into it.
      // The owner, not the caller, so nothing a request sends can change it.
      ...(isTestUser({ email: organization.owner.email }) && {
        fakeIdentities: true,
      }),
    } satisfies PeopleDataScope
    return validPeopleDataScope(scope) ? scope : null
  }

  assertAgentDistrict = async (
    organizationSlug: string,
    mode: PeopleDataScope['mode'],
    expected: AgentDistrictTarget,
    tx?: Prisma.TransactionClient,
  ): Promise<void> => {
    await this.resolveAgentDistrict(organizationSlug, mode, expected, tx)
  }

  private resolveAgentDistrict = async (
    organizationSlug: string,
    mode?: PeopleDataScope['mode'],
    expected?: AgentDistrictTarget,
    tx?: Prisma.TransactionClient,
  ) => {
    const noAuthorizedTarget = () => {
      if (expected) throw new Error('The run district is no longer authorized')
      return null
    }
    const organization = await (tx ?? this.prisma).organization.findUnique({
      where: { slug: organizationSlug },
      include: {
        campaign: { select: { isPro: true } },
        electedOffice: { select: { winSource: true } },
        owner: { select: { email: true } },
      },
    })
    if (!organization) return noAuthorizedTarget()
    const product = organization.slug.startsWith('eo-') ? 'serve' : 'win'
    if (mode && mode !== product) return noAuthorizedTarget()
    if (product === 'serve') {
      if (
        !organization.electedOffice ||
        organization.electedOffice.winSource === 'pending'
      )
        return noAuthorizedTarget()
    } else if (!organization.campaign?.isPro) {
      return noAuthorizedTarget()
    }
    const districtId =
      organization.overrideDistrictId ??
      (organization.positionId
        ? (
            await this.positions.getPositionById({
              id: organization.positionId,
              includeDistrict: true,
            })
          )?.district?.id
        : null)
    if (
      expected &&
      ((districtId ?? null) !== expected.districtId ||
        organization.positionId !== expected.positionId)
    )
      return noAuthorizedTarget()
    if (!districtId) return null
    const district = await this.districts
      .findDistrictById(districtId)
      .catch((error) => {
        if (error instanceof NotFoundException) return null
        throw error
      })
    if (!district || (expected && district.state !== expected.state))
      return noAuthorizedTarget()
    return { organization, product, district, districtId } as const
  }

  // Checked against the org owner, not the acting user, so team members,
  // queue jobs and chats acting for one org always land on the same people.
  resolve = async (
    organization: Pick<
      Organization,
      'slug' | 'ownerId' | 'overrideDistrictId' | 'positionId'
    >,
  ): Promise<PeopleDataset> => {
    const [base, includeOverlay, residentLayer] = await Promise.all([
      this.resolveBase(organization),
      this.shouldJoinOverlay(organization),
      this.hasResidentLayer(organization.slug),
    ])
    if (!includeOverlay && !residentLayer) return { base }
    // The same district ContactsService.resolveDistrictInfoFromOrg resolves,
    // read here because ContactsService depends on this service.
    const position =
      !organization.overrideDistrictId && organization.positionId
        ? await this.positions.getPositionById({
            id: organization.positionId,
            includeDistrict: true,
          })
        : null
    return {
      base,
      overlayOrgSlug: organization.slug,
      overlayDistrictId:
        organization.overrideDistrictId ?? position?.district?.id,
      ...(includeOverlay && { overlayUploads: true }),
      ...(residentLayer && { residentLayer: true }),
    }
  }

  private resolveBase = async (
    organization: Pick<Organization, 'slug' | 'ownerId'>,
  ): Promise<PeopleDataset['base']> =>
    organization.slug.startsWith('eo-') &&
    (await this.features.isFeatureEnabled({
      user: organization.ownerId,
      feature: SERVE_CONSUMER_DATA_FLAG,
    }))
      ? 'constituents'
      : 'voters'

  // The overlay view reads Postgres through federation, and Databricks
  // caches no federated read, so the join makes every read run in full
  // even when it adds nobody. Join only an org the view has a row for: the
  // view's own condition, read live so an upload shows on the next read,
  // and answered by the (organizationSlug, personId) index.
  private shouldJoinOverlay = async (
    organization: Pick<Organization, 'slug' | 'ownerId'>,
  ): Promise<boolean> =>
    (await this.features.isFeatureEnabled({
      user: organization.ownerId,
      feature: SERVE_IMPORT_CONTACTS_FLAG,
    })) && (await this.hasImportedContacts(organization.slug))

  private hasImportedContacts = async (slug: string): Promise<boolean> =>
    (await this.prisma.contactUploadMatch.findFirst({
      where: { organizationSlug: slug, personId: { not: null } },
      select: { id: true },
    })) !== null

  // The same live check for residents, and for the same reason: an office with
  // none joins the view for nobody, and every such read runs in full. This is
  // the gate ENG-11574 bought for imports, applied to the resident layer
  // before it ships rather than after.
  //
  // Also behind `PEOPLE_DBX_RESIDENT_LAYER`, off until the dbt view carries
  // the resident columns: the reference alone fails every joined read, and a
  // resident with no L2 row would join the view for nobody meanwhile. Turn it
  // on per environment with the dbt change, and off again as the kill switch.
  //
  // A resident's seat is a `CivicPanelMembership` on the office's
  // `ManagedCivicPanel` (its key is the panel, not the organization), so the
  // walk goes panel -> organizationSlug, never an `OrganizationMembership`
  // with a `resident` role. The view keys a resident row by
  // `User.residentPersonId`, so a member without one cannot appear in it:
  // only a member WITH one is a row the view will carry, which is what this
  // asks so a panel full of unmatched seats opens no join.
  //
  // Public because `ContactUploadMatchService` asks the same question before
  // it claims a field came from a sign-up: a claim the read cannot honour is
  // worse than no claim.
  //
  // `consentAcceptedAt` is required here for the same reason the join requires
  // it: consent is per panel while `residentPersonId` is global, so a seat on
  // this office without consent is not a resident row the read can return.
  hasResidentLayer = async (slug: string): Promise<boolean> =>
    process.env.PEOPLE_DBX_RESIDENT_LAYER === 'true' &&
    (await this.prisma.civicPanelMembership.findFirst({
      where: {
        civicPanel: { organizationSlug: slug },
        consentAcceptedAt: { not: null },
        user: { residentPersonId: { not: null } },
      },
      select: { userId: true },
    })) !== null
}
