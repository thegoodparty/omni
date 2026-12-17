import { CampaignsService } from '@/campaigns/services/campaigns.service'
import { CrmCampaignsService } from '@/campaigns/services/crmCampaigns.service'
import { ElectedOfficeService } from '@/electedOffice/services/electedOffice.service'
import { ElectionsService } from '@/elections/services/elections.service'
import { RacesService } from '@/elections/services/races.service'
import { FeaturesService } from '@/features/services/features.service'
import { ManagedPanelFundingReconcileService } from '@/outreach/services/managedPanelFundingReconcile.service'
import { CensusTractNameService } from '@/contacts/services/censusTractName.service'
import { ContactsService } from '@/contacts/services/contacts.service'
import {
  ACS_COUNT_KEYS,
  type AcsCounts,
} from '@/peopleDb/databricks/districtCensusSql.util'
import {
  CENSUS_COMPOSITION_SOURCE,
  type CensusCompositionSource,
} from '@/priorities/services/censusComposition'
import { PriorityReadService } from '@/priorities/services/priorityRead.service'
import { MarketingRevalidationService } from '@/personProfiles/services/marketing-revalidation.service'
import {
  appEnvOverrides,
  useAppEnvOverrides,
} from '@/shared/test-utils/appEnvOverrides'
import { useTestService } from '@/test-service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import {
  answersNeeded,
  type CivicPanelSummary,
  CreateTestOrganizationRequest,
  type PriorityResults,
  panelGoalMembers,
  RaceListItem,
  TestModeAccess,
  TestModeState,
} from '@goodparty_org/contracts'
import { BadGatewayException, HttpStatus } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CivicPanelStatus,
  ContactStatusField,
  DomainStatus,
  ManagedCivicPanelStatus,
  OutreachStatus,
  OutreachType,
  PrioritySource,
  TcrComplianceStatus,
  WebsiteStatus,
} from '../../generated/prisma'
import {
  CIVIC_PANEL_FIXTURE_PRIORITY,
  CIVIC_PANEL_FIXTURE_THEMES,
} from '../fixtures/civicPanel.fixture'
import {
  DELETE_TEST_ORGANIZATION_TX_TIMEOUT_MS,
  TEST_ORGANIZATION_CAP,
} from '../services/testMode.service'

useAppEnvOverrides({ IS_NON_PROD_DEPLOY: true })

const service = useTestService()

const RACE: RaceListItem = {
  id: 'race_1',
  brPositionId: 'br_pos_1',
  position: {
    name: 'Cheyenne City Council - Ward 1',
    level: 'city',
    state: 'WY',
  },
  election: { electionDay: '2027-11-02' },
}

const campaignBundle = (
  overrides: Partial<
    Extract<CreateTestOrganizationRequest, { type: 'campaign' }>
  > = {},
): CreateTestOrganizationRequest => ({
  type: 'campaign',
  race: { zip: '82001', office: RACE.position.name },
  onboarding: 'complete',
  pro: 'off',
  election: 'in_8_weeks',
  tenDlc: 'none',
  ...overrides,
})

const officeBundle = (
  overrides: Partial<
    Extract<CreateTestOrganizationRequest, { type: 'elected_office' }>
  > = {},
): CreateTestOrganizationRequest => ({
  type: 'elected_office',
  race: { zip: '82001', office: RACE.position.name },
  onboarding: 'complete',
  term: 'active',
  ...overrides,
})

const campaignIdOf = (slug: string) =>
  parseInt(slug.replace('campaign-', ''), 10)

let scheduleCampaignTrack: ReturnType<typeof vi.fn>
let setIsPro: ReturnType<typeof vi.fn>
let electedOfficeCreate: ReturnType<typeof vi.fn>

const createOrg = async (body: CreateTestOrganizationRequest) => {
  const res = await service.client.post<TestModeState>(
    '/v1/test-mode/organizations',
    body,
  )
  expect(res.status).toBe(HttpStatus.CREATED)
  const active = res.data.active
  if (!active) {
    throw new Error('create returned no active organization')
  }
  return active
}

const apply = (slug: string, body: object) =>
  service.client.post<TestModeState>('/v1/test-mode/apply', body, {
    headers: { 'x-organization-slug': slug },
  })

const createRealOrg = async () => {
  const slug = `real-${Date.now()}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  await service.prisma.campaign.create({
    data: { slug, organizationSlug: slug, userId: service.user.id },
  })
  return slug
}

beforeEach(() => {
  vi.spyOn(
    service.app.get(FeaturesService),
    'isFeatureEnabled',
  ).mockResolvedValue(true)
  vi.spyOn(service.app.get(RacesService), 'getRacesByZip').mockResolvedValue([
    RACE,
  ])
  vi.spyOn(
    service.app.get(ElectionsService),
    'getPositionByBallotReadyId',
  ).mockResolvedValue({
    id: 'pos_internal_1',
  } as unknown as Awaited<
    ReturnType<ElectionsService['getPositionByBallotReadyId']>
  >)
  scheduleCampaignTrack = vi
    .spyOn(service.app.get(CrmCampaignsService), 'scheduleCampaignTrack')
    .mockResolvedValue(undefined) as unknown as ReturnType<typeof vi.fn>
  setIsPro = vi.spyOn(
    service.app.get(CampaignsService),
    'setIsPro',
  ) as unknown as ReturnType<typeof vi.fn>
  electedOfficeCreate = vi.spyOn(
    service.app.get(ElectedOfficeService),
    'create',
  ) as unknown as ReturnType<typeof vi.fn>
})

describe('GET /v1/test-mode/access', () => {
  it('allows a staff session', async () => {
    const res = await service.client.get<TestModeAccess>('/v1/test-mode/access')

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toEqual({ allowed: true })
  })

  it('answers false, instead of 403, for a session TestModeGuard refuses', async () => {
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { email: 'candidate@example.com' },
    })

    const access = await service.client.get<TestModeAccess>(
      '/v1/test-mode/access',
    )
    const state = await service.client.get('/v1/test-mode')

    expect(access.status).toBe(HttpStatus.OK)
    expect(access.data).toEqual({ allowed: false })
    expect(state.status).toBe(HttpStatus.FORBIDDEN)
  })

  it('refuses a staff session on a prod deploy', async () => {
    appEnvOverrides.IS_NON_PROD_DEPLOY = false

    const access = await service.client.get<TestModeAccess>(
      '/v1/test-mode/access',
    )
    const create = await service.client.post('/v1/test-mode/organizations', {})

    expect(access.data).toEqual({ allowed: false })
    expect(create.status).toBe(HttpStatus.FORBIDDEN)
  })
})

describe('GET /v1/test-mode', () => {
  it('returns an empty state for a staff user with no test orgs', async () => {
    const res = await service.client.get<TestModeState>('/v1/test-mode')

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toEqual({ organizations: [], active: null })
  })

  it('reports the active org families when the header names a test org', async () => {
    const created = await createOrg(campaignBundle({ pro: 'on' }))

    const res = await service.client.get<TestModeState>('/v1/test-mode', {
      headers: { 'x-organization-slug': created.slug },
    })

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.organizations).toHaveLength(1)
    expect(res.data.active?.families.pro?.current).toBe('on')
    expect(res.data.active?.families.onboarding?.current).toBe('complete')
    expect(res.data.active?.families.election?.current).toBe('in_8_weeks')
    expect(res.data.active?.families.tenDlc?.current).toBe('none')
  })
})

describe('POST /v1/test-mode/organizations', () => {
  it('creates a marked campaign org on the chosen race without CRM tracking', async () => {
    const created = await createOrg(campaignBundle())

    const org = await service.prisma.organization.findUniqueOrThrow({
      where: { slug: created.slug },
      include: { campaign: true },
    })
    expect(org.testModeCreatedAt).not.toBeNull()
    expect(org.ownerId).toBe(service.user.id)
    expect(org.positionId).toBe('pos_internal_1')
    expect(org.campaign?.isActive).toBe(true)
    expect(org.campaign?.details.raceId).toBe(RACE.id)
    expect(org.campaign?.details.pledged).toBe(true)
    expect(org.campaign?.details.wonGeneral).toBeUndefined()
    expect(scheduleCampaignTrack).not.toHaveBeenCalled()
  })

  // The default office's real election passes on 2026-11-03. Test mode runs
  // in prod, so creating on that office must keep working after it.
  it('creates on an office whose election has passed, dated by the preset', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-10T15:00:00Z'))
    vi.spyOn(service.app.get(RacesService), 'getRacesByZip').mockImplementation(
      ({ timeframe }) =>
        Promise.resolve(
          timeframe === 'past'
            ? [
                {
                  ...RACE,
                  id: 'race_2022',
                  election: { electionDay: '2022-11-08' },
                },
                {
                  ...RACE,
                  id: 'race_2026',
                  election: { electionDay: '2026-11-03' },
                },
              ]
            : [],
        ),
    )

    try {
      const campaign = await createOrg(campaignBundle())
      const office = await createOrg(officeBundle())

      const org = await service.prisma.organization.findUniqueOrThrow({
        where: { slug: campaign.slug },
        include: { campaign: true },
      })
      expect(org.campaign?.details.raceId).toBe('race_2026')
      expect(org.campaign?.details.electionDate).toBe('2027-01-05')
      expect(campaign.families.election?.current).toBe('in_8_weeks')
      const officeOrg = await service.prisma.organization.findUniqueOrThrow({
        where: { slug: office.slug },
      })
      expect(officeOrg.positionId).toBe('pos_internal_1')
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves a not-started campaign in onboarding step one', async () => {
    const created = await createOrg(
      campaignBundle({ onboarding: 'not_started' }),
    )

    const org = await service.prisma.organization.findUniqueOrThrow({
      where: { slug: created.slug },
      include: { campaign: true },
    })
    expect(org.positionId).toBeNull()
    expect(org.campaign?.isActive).toBe(false)
    expect(org.campaign?.details.pledged).toBeUndefined()
    expect(org.campaign?.data.launchStatus).toBeUndefined()
    expect(created.families.onboarding?.current).toBe('not_started')
  })

  it('creates an elected office org directly, never through the office service', async () => {
    const created = await createOrg(officeBundle({ term: 'ending_soon' }))

    const org = await service.prisma.organization.findUniqueOrThrow({
      where: { slug: created.slug },
      include: { electedOffice: true },
    })
    expect(org.testModeCreatedAt).not.toBeNull()
    expect(org.positionId).toBe('pos_internal_1')
    expect(org.customPositionName).toBe(RACE.position.name)
    expect(org.electedOffice?.onboardingCompletedAt).not.toBeNull()
    expect(org.electedOffice?.termEndDate).not.toBeNull()
    expect(created.type).toBe('elected_office')
    expect(created.families.term?.current).toBe('ending_soon')
    expect(electedOfficeCreate).not.toHaveBeenCalled()
  })

  it('refuses an elected office whose position election-api cannot find', async () => {
    vi.spyOn(
      service.app.get(ElectionsService),
      'getPositionByBallotReadyId',
    ).mockResolvedValue(null)

    const res = await service.client.post(
      '/v1/test-mode/organizations',
      officeBundle(),
    )

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(
      await service.prisma.organization.count({
        where: { testModeCreatedAt: { not: null } },
      }),
    ).toBe(0)
  })

  it('creates the linked campaign and office pair for a won race', async () => {
    const created = await createOrg(campaignBundle({ election: 'passed_won' }))

    const campaignId = campaignIdOf(created.slug)
    const office = await service.prisma.electedOffice.findFirstOrThrow({
      where: { campaignId },
      include: { organization: true },
    })
    expect(office.organization.testModeCreatedAt).not.toBeNull()
    expect(office.selfReported).toBe(false)
    const campaign = await service.prisma.campaign.findUniqueOrThrow({
      where: { id: campaignId },
    })
    expect(campaign.details.wonGeneral).toBe(true)
    expect(created.families.election?.current).toBe('passed_won')

    const state = await service.client.get<TestModeState>('/v1/test-mode')
    expect(state.data.organizations.map((o) => o.type)).toEqual([
      'campaign',
      'elected_office',
    ])
  })

  it('refuses a won-race bundle that would land one org over the cap', async () => {
    await Promise.all(
      Array.from({ length: TEST_ORGANIZATION_CAP - 1 }, (_, i) =>
        service.prisma.organization.create({
          data: {
            slug: `eo-cap-${i}`,
            ownerId: service.user.id,
            testModeCreatedAt: new Date(),
          },
        }),
      ),
    )

    const res = await service.client.post(
      '/v1/test-mode/organizations',
      campaignBundle({ election: 'passed_won' }),
    )

    expect(res.status).toBe(HttpStatus.CONFLICT)
    expect(
      await service.prisma.campaign.count({
        where: { userId: service.user.id },
      }),
    ).toBe(0)
  })

  it('refuses the sixteenth test org', async () => {
    await Promise.all(
      Array.from({ length: TEST_ORGANIZATION_CAP }, (_, i) =>
        service.prisma.organization.create({
          data: {
            slug: `eo-cap-${i}`,
            ownerId: service.user.id,
            testModeCreatedAt: new Date(),
          },
        }),
      ),
    )

    const res = await service.client.post(
      '/v1/test-mode/organizations',
      officeBundle(),
    )

    expect(res.status).toBe(HttpStatus.CONFLICT)
  })
})

describe('POST /v1/test-mode/apply', () => {
  it('refuses a real organization', async () => {
    const slug = await createRealOrg()

    const res = await apply(slug, { family: 'pro', preset: 'on' })

    expect(res.status).toBe(HttpStatus.CONFLICT)
  })

  it('writes isPro directly, never through setIsPro', async () => {
    const created = await createOrg(campaignBundle())

    const res = await apply(created.slug, { family: 'pro', preset: 'on' })

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.active?.families.pro?.current).toBe('on')
    const campaign = await service.prisma.campaign.findUniqueOrThrow({
      where: { id: campaignIdOf(created.slug) },
    })
    expect(campaign.isPro).toBe(true)
    expect(setIsPro).not.toHaveBeenCalled()
  })

  it('deletes wonGeneral when an upcoming election replaces a won one', async () => {
    const created = await createOrg(campaignBundle({ election: 'passed_won' }))

    const res = await apply(created.slug, {
      family: 'election',
      preset: 'in_8_weeks',
    })

    expect(res.status).toBe(HttpStatus.OK)
    const campaign = await service.prisma.campaign.findUniqueOrThrow({
      where: { id: campaignIdOf(created.slug) },
    })
    expect('wonGeneral' in campaign.details).toBe(false)
    expect(campaign.didWin).toBeNull()
    expect(res.data.active?.families.election?.current).toBe('in_8_weeks')
  })

  it('counts the won-race office against the cap', async () => {
    const created = await createOrg(campaignBundle())
    await Promise.all(
      Array.from({ length: TEST_ORGANIZATION_CAP - 1 }, (_, i) =>
        service.prisma.organization.create({
          data: {
            slug: `eo-cap-${i}`,
            ownerId: service.user.id,
            testModeCreatedAt: new Date(),
          },
        }),
      ),
    )

    const res = await apply(created.slug, {
      family: 'election',
      preset: 'passed_won',
    })

    expect(res.status).toBe(HttpStatus.CONFLICT)
    expect(
      await service.prisma.electedOffice.findFirst({
        where: { campaignId: campaignIdOf(created.slug) },
      }),
    ).toBeNull()
  })

  it('writes a synthetic awaiting-PIN compliance row', async () => {
    const created = await createOrg(campaignBundle())
    const campaignId = campaignIdOf(created.slug)

    const res = await apply(created.slug, {
      family: 'tenDlc',
      preset: 'awaiting_pin',
    })

    expect(res.status).toBe(HttpStatus.OK)
    const row = await service.prisma.tcrCompliance.findUniqueOrThrow({
      where: { campaignId },
    })
    expect(row.internalTestingAt).not.toBeNull()
    expect(row.peerlyIdentityId).toBe(`test-mode-${campaignId}`)
    expect(row.status).toBe(TcrComplianceStatus.submitted)
    expect(res.data.active?.families.tenDlc?.current).toBe('awaiting_pin')

    const cleared = await apply(created.slug, {
      family: 'tenDlc',
      preset: 'none',
    })
    expect(cleared.data.active?.families.tenDlc?.current).toBe('none')
    expect(
      await service.prisma.tcrCompliance.findUnique({ where: { campaignId } }),
    ).toBeNull()
  })

  it('refuses to overwrite a real compliance registration on a test org', async () => {
    const created = await createOrg(campaignBundle())
    await service.prisma.tcrCompliance.create({
      data: {
        campaignId: campaignIdOf(created.slug),
        ein: '12-3456789',
        postalAddress: '123 Main St',
        committeeName: 'Friends of Test',
        websiteDomain: 'example.org',
        filingUrl: 'https://sos.example.gov/filing',
        phone: '555-000-1234',
        email: 'real@example.com',
        officeLevel: 'local',
      },
    })

    const res = await apply(created.slug, {
      family: 'tenDlc',
      preset: 'approved',
    })

    expect(res.status).toBe(HttpStatus.CONFLICT)
  })

  it('refuses a family that does not fit the org type', async () => {
    const created = await createOrg(officeBundle())

    const res = await apply(created.slug, { family: 'pro', preset: 'on' })

    expect(res.status).toBe(HttpStatus.CONFLICT)
  })
})

describe('POST /v1/test-mode/apply civicPanel', () => {
  const goal = panelGoalMembers(answersNeeded())

  const members = (slug: string) =>
    service.prisma.contactCurrentStatus.count({
      where: {
        organizationSlug: slug,
        field: ContactStatusField.civic_panel,
        value: CivicPanelStatus.member,
      },
    })

  const fixturePriority = (slug: string) =>
    service.prisma.priority.findFirst({
      where: {
        electedOffice: { organizationSlug: slug },
        title: CIVIC_PANEL_FIXTURE_PRIORITY.title,
      },
    })

  const replies = (priorityId: string) =>
    service.prisma.pollIndividualMessage.count({
      where: { outreach: { priorityId } },
    })

  it('walks the panel through each milestone with made-up members', async () => {
    const created = await createOrg(officeBundle())

    const building = await apply(created.slug, {
      family: 'civicPanel',
      preset: 'building',
    })
    expect(building.status).toBe(HttpStatus.OK)
    expect(building.data.active?.families.civicPanel?.current).toBe('building')
    expect(await members(created.slug)).toBe(0)

    const halfway = await apply(created.slug, {
      family: 'civicPanel',
      preset: 'halfway',
    })
    expect(halfway.data.active?.families.civicPanel?.current).toBe('halfway')
    expect(await members(created.slug)).toBe(Math.ceil(goal / 2))
    const panel = await service.prisma.managedCivicPanel.findUniqueOrThrow({
      where: { organizationSlug: created.slug },
    })
    expect(panel.status).toBe(ManagedCivicPanelStatus.building)
    expect(panel.goalMembers).toBe(goal)

    const full = await apply(created.slug, {
      family: 'civicPanel',
      preset: 'full',
    })
    expect(full.data.active?.families.civicPanel?.current).toBe('full')
    expect(await members(created.slug)).toBe(goal)
    const ready = await service.prisma.managedCivicPanel.findUniqueOrThrow({
      where: { organizationSlug: created.slug },
    })
    expect(ready.status).toBe(ManagedCivicPanelStatus.ready)
    expect(ready.readyAt).not.toBeNull()
  })

  it('asks one priority and lets its answers come in on the same page', async () => {
    const created = await createOrg(officeBundle())

    await apply(created.slug, { family: 'civicPanel', preset: 'full' })
    const unasked = await fixturePriority(created.slug)
    expect(unasked).not.toBeNull()

    const coming = await apply(created.slug, {
      family: 'civicPanel',
      preset: 'answers_coming',
    })
    expect(coming.data.active?.families.civicPanel?.current).toBe(
      'answers_coming',
    )
    const priority = await fixturePriority(created.slug)
    expect(priority?.id).toBe(unasked?.id)
    const someAnswers = await replies(priority!.id)
    expect(someAnswers).toBeGreaterThan(0)
    expect(someAnswers).toBeLessThan(answersNeeded())
    expect(
      await service.prisma.feedbackSynthesisRun.count({
        where: { priorityId: priority!.id },
      }),
    ).toBe(0)

    const answered = await apply(created.slug, {
      family: 'civicPanel',
      preset: 'answers_in',
    })
    expect(answered.data.active?.families.civicPanel?.current).toBe(
      'answers_in',
    )
    expect(await replies(priority!.id)).toBe(answersNeeded())
    expect(
      await service.prisma.priorityAnswer.count({
        where: { outreach: { priorityId: priority!.id } },
      }),
    ).toBe(answersNeeded())
    const run = await service.prisma.feedbackSynthesisRun.findFirstOrThrow({
      where: { priorityId: priority!.id },
      include: { themes: { include: { members: true } } },
    })
    expect(run.themes).toHaveLength(CIVIC_PANEL_FIXTURE_THEMES.length)
    expect(run.themes.every((theme) => theme.members.length > 0)).toBe(true)
  })

  it('clears only its own members and keeps one added by hand', async () => {
    const created = await createOrg(officeBundle())
    await service.prisma.contactCurrentStatus.create({
      data: {
        organizationSlug: created.slug,
        personId: 'real-person',
        field: ContactStatusField.civic_panel,
        value: CivicPanelStatus.member,
      },
    })

    await apply(created.slug, { family: 'civicPanel', preset: 'asked' })
    const res = await apply(created.slug, {
      family: 'civicPanel',
      preset: 'none',
    })

    expect(res.data.active?.families.civicPanel?.current).toBe('none')
    expect(await members(created.slug)).toBe(1)
    expect(await fixturePriority(created.slug)).toBeNull()
    expect(
      await service.prisma.outreach.count({
        where: { organizationSlug: created.slug },
      }),
    ).toBe(0)
    expect(
      await service.prisma.managedCivicPanel.count({
        where: { organizationSlug: created.slug },
      }),
    ).toBe(0)
  })

  it('creates an office already in the chosen panel state', async () => {
    const created = await createOrg(officeBundle({ civicPanel: 'halfway' }))

    expect(created.families.civicPanel?.current).toBe('halfway')
    expect(await members(created.slug)).toBe(Math.ceil(goal / 2))
  })

  it('refuses a test campaign', async () => {
    const created = await createOrg(campaignBundle())

    const res = await apply(created.slug, {
      family: 'civicPanel',
      preset: 'full',
    })

    expect(res.status).toBe(HttpStatus.CONFLICT)
  })

  const stubDistrict = () =>
    vi
      .spyOn(service.app.get(ContactsService), 'resolveEligibleDistrict')
      .mockResolvedValue({ districtId: 'district_1' } as Awaited<
        ReturnType<ContactsService['resolveEligibleDistrict']>
      >)

  it('reads its answers against the real frame, never sending made-up people', async () => {
    const created = await createOrg(officeBundle())
    await apply(created.slug, { family: 'civicPanel', preset: 'answers_in' })
    const priority = await fixturePriority(created.slug)
    stubDistrict()
    const readInputs = vi
      .spyOn(
        service.app.get<CensusCompositionSource>(CENSUS_COMPOSITION_SOURCE),
        'readInputs',
      )
      .mockResolvedValue({
        frame: [
          { count: 600, values: { age: '35to44', gender: 'female' } },
          { count: 400, values: { age: '65plus', gender: 'male' } },
        ],
        answers: [],
        raceNameable: false,
      })

    const read = await service.app
      .get(PriorityReadService)
      .currentRead(priority!.id)

    expect(readInputs).toHaveBeenCalledWith(
      expect.objectContaining({ answers: [] }),
    )
    const answers = Object.fromEntries(
      (read?.result.groups ?? []).map((group) => [
        `${group.dimension}:${group.value}`,
        group.answers,
      ]),
    )
    expect(answers).toEqual({
      'age:35to44': 60,
      'age:65plus': 40,
      'gender:female': 60,
      'gender:male': 40,
    })
  })

  it('seats its made-up members across the real tracts', async () => {
    const created = await createOrg(officeBundle())
    await apply(created.slug, { family: 'civicPanel', preset: 'full' })
    stubDistrict()
    vi.spyOn(
      service.app.get(CensusTractNameService),
      'fillMissing',
    ).mockResolvedValue()
    const weightingInputs = vi
      .spyOn(
        service.app.get<CensusCompositionSource>(CENSUS_COMPOSITION_SOURCE),
        'weightingInputs',
      )
      .mockResolvedValue({
        cells: [],
        census: {
          district: Object.fromEntries(
            ACS_COUNT_KEYS.map((key) => [key, 0]),
          ) as AcsCounts,
          tractAdults: new Map([
            ['37021002503', 600],
            ['37021002504', 400],
          ]),
        },
      })

    const res = await service.client.get<CivicPanelSummary>(
      '/v1/contacts/civic-panel',
      { headers: { 'x-organization-slug': created.slug } },
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(weightingInputs).toHaveBeenCalledWith(
      expect.objectContaining({ personIds: [] }),
    )
    const members = Object.fromEntries(
      (res.data.composition?.places ?? []).map((place) => [
        place.key,
        place.members,
      ]),
    )
    expect(members).toEqual({ '37021002503': 150, '37021002504': 100 })
  })

  it('maps and groups its made-up answers on the results page', async () => {
    const created = await createOrg(officeBundle())
    await apply(created.slug, { family: 'civicPanel', preset: 'answers_in' })
    const priority = await fixturePriority(created.slug)
    stubDistrict()
    vi.spyOn(
      service.app.get<CensusCompositionSource>(CENSUS_COMPOSITION_SOURCE),
      'readInputs',
    ).mockResolvedValue({
      frame: [
        { count: 600, values: { age: '35to44', gender: 'female' } },
        { count: 400, values: { age: '65plus', gender: 'male' } },
      ],
      answers: [],
      raceNameable: false,
    })
    const themeCells = vi.spyOn(
      service.app.get<CensusCompositionSource>(CENSUS_COMPOSITION_SOURCE),
      'themeCells',
    )
    await service.app.get(PriorityReadService).currentRead(priority!.id)

    const res = await service.client.get<PriorityResults>(
      `/v1/priorities/${priority!.id}/results`,
      { headers: { 'x-organization-slug': created.slug } },
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.groups.length).toBeGreaterThan(0)
    expect(res.data.themes.every((theme) => theme.voices)).toBe(true)
    expect(themeCells).not.toHaveBeenCalled()
  })

  it('reads back the preset it wrote when milestones coincide', async () => {
    const created = await createOrg(officeBundle())
    await apply(created.slug, { family: 'civicPanel', preset: 'building' })
    await service.prisma.managedCivicPanel.update({
      where: { organizationSlug: created.slug },
      data: { goalMembers: 38 },
    })

    const res = await apply(created.slug, {
      family: 'civicPanel',
      preset: 'can_compare',
    })

    expect(res.data.active?.families.civicPanel?.current).toBe('can_compare')
  })

  it('never reports its unpaid question as an unfunded send', async () => {
    const created = await createOrg(officeBundle())
    await apply(created.slug, { family: 'civicPanel', preset: 'answers_in' })

    const mismatches = await service.app
      .get(ManagedPanelFundingReconcileService)
      .reconcile()

    expect(mismatches).toEqual([])
  })

  it('fills a panel approved with a small goal enough to be answered', async () => {
    const created = await createOrg(officeBundle())
    await apply(created.slug, { family: 'civicPanel', preset: 'building' })
    await service.prisma.managedCivicPanel.update({
      where: { organizationSlug: created.slug },
      data: { goalMembers: 75 },
    })

    const res = await apply(created.slug, {
      family: 'civicPanel',
      preset: 'answers_in',
    })

    expect(res.data.active?.families.civicPanel?.current).toBe('answers_in')
    const priority = await fixturePriority(created.slug)
    expect(await replies(priority!.id)).toBe(answersNeeded())
  })
})

describe('DELETE /v1/test-mode/organizations/:slug', () => {
  it('runs the cascade delete under a raised transaction timeout', async () => {
    const created = await createOrg(campaignBundle())
    const spy = vi.spyOn(service.prisma, '$transaction')

    const res = await service.client.delete(
      `/v1/test-mode/organizations/${created.slug}`,
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(spy).toHaveBeenCalledWith(expect.any(Function), {
      timeout: DELETE_TEST_ORGANIZATION_TX_TIMEOUT_MS,
    })
    spy.mockRestore()
  })

  it('refuses a real organization', async () => {
    const slug = await createRealOrg()

    const res = await service.client.delete(
      `/v1/test-mode/organizations/${slug}`,
    )

    expect(res.status).toBe(HttpStatus.CONFLICT)
  })

  it('refuses while a real subscription, live domain or outreach exists', async () => {
    const created = await createOrg(campaignBundle())
    const campaignId = campaignIdOf(created.slug)
    const url = `/v1/test-mode/organizations/${created.slug}`

    await service.prisma.campaign.update({
      where: { id: campaignId },
      data: { details: { subscriptionId: 'sub_123' } },
    })
    expect((await service.client.delete(url)).status).toBe(HttpStatus.CONFLICT)
    await service.prisma.campaign.update({
      where: { id: campaignId },
      data: { details: {} },
    })

    const website = await service.prisma.website.create({
      data: {
        campaignId,
        vanityPath: `test-mode-${campaignId}`,
        status: WebsiteStatus.unpublished,
      },
    })
    const domain = await service.prisma.domain.create({
      data: {
        websiteId: website.id,
        name: `test-mode-${campaignId}.org`,
        status: DomainStatus.registered,
      },
    })
    expect((await service.client.delete(url)).status).toBe(HttpStatus.CONFLICT)
    await service.prisma.domain.delete({ where: { id: domain.id } })

    const outreach = await service.prisma.outreach.create({
      data: {
        campaignId,
        outreachType: OutreachType.text,
        status: OutreachStatus.pending,
      },
    })
    expect((await service.client.delete(url)).status).toBe(HttpStatus.CONFLICT)
    await service.prisma.outreach.update({
      where: { id: outreach.id },
      data: { status: OutreachStatus.completed },
    })

    expect((await service.client.delete(url)).status).toBe(HttpStatus.OK)
  })

  it('refuses an elected office org with Serve outreach in flight', async () => {
    const created = await createOrg(officeBundle())
    const url = `/v1/test-mode/organizations/${created.slug}`
    const outreach = await service.prisma.outreach.create({
      data: {
        organizationSlug: created.slug,
        outreachType: OutreachType.text,
        status: OutreachStatus.paid,
      },
    })

    expect((await service.client.delete(url)).status).toBe(HttpStatus.CONFLICT)

    await service.prisma.outreach.update({
      where: { id: outreach.id },
      data: { status: OutreachStatus.completed },
    })
    expect((await service.client.delete(url)).status).toBe(HttpStatus.OK)
  })

  it("deletes an office whose civic panel's history row stays pending", async () => {
    const created = await createOrg(officeBundle())
    const panel = await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: created.slug,
        inviteMessage: 'Reply JOIN to hear from me.',
        consentVersion: 'v1',
        approvedAt: new Date(),
        goalMembers: 100,
      },
    })
    await service.prisma.outreach.create({
      data: {
        organizationSlug: created.slug,
        outreachType: OutreachType.text,
        status: OutreachStatus.pending,
        managedCivicPanelId: panel.id,
      },
    })

    const res = await service.client.delete(
      `/v1/test-mode/organizations/${created.slug}`,
    )

    expect(res.status).toBe(HttpStatus.OK)
  })

  // The office's priorities go with the org, and a published issue would
  // otherwise stay on the owner's public /people page.
  it('refreshes the public profile that published one of its priorities', async () => {
    const created = await createOrg(officeBundle())
    const office = await service.prisma.electedOffice.findFirstOrThrow({
      where: { organizationSlug: created.slug },
    })
    const priority = await service.prisma.priority.create({
      data: {
        electedOfficeId: office.id,
        title: 'Roads',
        description: 'Fix them',
        source: PrioritySource.user_stated,
      },
    })
    const personId = '55555555-5555-4555-8555-555555555555'
    const profile = await service.prisma.personProfile.create({
      data: { personId, userId: service.user.id, publishedAt: new Date() },
    })
    await service.prisma.personProfileIssue.create({
      data: { personProfileId: profile.id, issueId: priority.id },
    })
    const revalidate = vi
      .spyOn(service.app.get(MarketingRevalidationService), 'revalidatePerson')
      .mockResolvedValue(undefined)

    const res = await service.client.delete(
      `/v1/test-mode/organizations/${created.slug}`,
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(revalidate).toHaveBeenCalledExactlyOnceWith(personId, [])
  })

  const seedUpload = async (organizationSlug: string) => {
    const fileKey = `${organizationSlug}/${randomUUID()}.csv`
    await service.prisma.contactUpload.create({
      data: {
        organizationSlug,
        name: 'Newsletter',
        fileName: 'people.csv',
        fileKey,
        firstNameColumn: 'First',
        lastNameColumn: 'Last',
        consentAffirmedAt: new Date(),
      },
    })
    return fileKey
  }

  it("deletes every version of the org's contact upload files", async () => {
    const created = await createOrg(officeBundle())
    const fileKey = await seedUpload(created.slug)
    const purge = vi
      .spyOn(service.app.get(S3Service), 'deleteAllObjectVersions')
      .mockResolvedValue(1)

    const res = await service.client.delete(
      `/v1/test-mode/organizations/${created.slug}`,
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(purge).toHaveBeenCalledWith(process.env.CONTACT_UPLOADS_BUCKET, [
      fileKey,
    ])
    expect(
      await service.prisma.organization.findUnique({
        where: { slug: created.slug },
      }),
    ).toBeNull()
  })

  it('keeps the org when its files fail to delete', async () => {
    const created = await createOrg(officeBundle())
    await seedUpload(created.slug)
    vi.spyOn(
      service.app.get(S3Service),
      'deleteAllObjectVersions',
    ).mockRejectedValue(new BadGatewayException('Error communicating with AWS'))

    const res = await service.client.delete(
      `/v1/test-mode/organizations/${created.slug}`,
    )

    expect(res.status).toBe(HttpStatus.BAD_GATEWAY)
    expect(
      await service.prisma.organization.findUnique({
        where: { slug: created.slug },
      }),
    ).not.toBeNull()
  })

  it('unlinks the won-race office before the campaign org cascades away', async () => {
    const created = await createOrg(campaignBundle({ election: 'passed_won' }))
    const campaignId = campaignIdOf(created.slug)
    const office = await service.prisma.electedOffice.findFirstOrThrow({
      where: { campaignId },
    })

    const res = await service.client.delete<TestModeState>(
      `/v1/test-mode/organizations/${created.slug}`,
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(
      await service.prisma.organization.findUnique({
        where: { slug: created.slug },
      }),
    ).toBeNull()
    expect(
      await service.prisma.campaign.findUnique({ where: { id: campaignId } }),
    ).toBeNull()
    const survivor = await service.prisma.electedOffice.findUniqueOrThrow({
      where: { id: office.id },
    })
    expect(survivor.campaignId).toBeNull()
    expect(res.data.organizations.map((o) => o.type)).toEqual([
      'elected_office',
    ])
  })
})
