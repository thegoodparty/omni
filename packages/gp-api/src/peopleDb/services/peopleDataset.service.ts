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
    const [base, includeOverlay] = await Promise.all([
      this.resolveBase(organization),
      product === 'serve' && this.shouldJoinOverlay(organization),
    ])
    const scope = {
      mode: product,
      base,
      state: district.state,
      districtType: district.type,
      districtName: district.name,
      ...(includeOverlay && {
        overlay: { organizationSlug: organization.slug, districtId },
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
    const [base, includeOverlay] = await Promise.all([
      this.resolveBase(organization),
      this.shouldJoinOverlay(organization),
    ])
    if (!includeOverlay) return { base }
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
}
