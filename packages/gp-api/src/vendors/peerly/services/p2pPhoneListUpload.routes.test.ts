import { useTestService } from '@/test-service'
import { FeaturesService } from '@/features/services/features.service'
import { ElectionsService } from '@/elections/services/elections.service'
import { ContactInteractionTextService } from '@/contactInteraction/services/contactInteractionText.service'
import type { PersonOutput } from '@/contacts/schemas/person.schema'
import { ContactsService } from '@/contacts/services/contacts.service'
import { VoterQueryService } from '@/peopleDb/services/voterQuery.service'
import { appEnvOverrides } from '@/shared/test-utils/appEnvOverrides'
import {
  BadGatewayException,
  GatewayTimeoutException,
  InternalServerErrorException,
} from '@nestjs/common'
import { AxiosError, AxiosHeaders } from 'axios'
import { subMinutes } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  OfficeLevel,
  OutreachStatus,
  OutreachType,
  P2pSmsSettleState,
} from '../../../generated/prisma'
import { calcTextAmountInCents } from '../../../shared/util/textPricing.util'
import { VOTER_QUERY_TIMEOUT_ERROR_CODE } from '@/shared/constants/voterData.consts'
import { P2pPhoneListUploadService } from './p2pPhoneListUpload.service'
import { PeerlyHttpService } from './peerlyHttp.service'
import { PeerlyPhoneListService } from './peerlyPhoneList.service'
import { PeerlyPhoneListCaptureService } from './peerlyPhoneListCapture.service'

// Workers on: the async build runs as the p2pPhoneListBuild job, and the
// stale and finish sweeps as their pg-boss schedules.
const service = useTestService({ jobs: true })

// Defaults the async-build managed flag (win_sms_hold_billing) OFF for every
// test in this file — the real FeaturesService defaults every flag ON when
// no Amplitude key is configured (the test env's placeholder key), which
// would silently flip every test below onto the async-build path. Individual
// describes override this where they exercise the async build.
beforeEach(() => {
  vi.spyOn(
    service.app.get(FeaturesService),
    'isFeatureEnabled',
  ).mockResolvedValue(false)
})

const WIN_SLUG = 'campaign-p2p-phone-list'
const ORG_SLUG_HEADER = 'X-Organization-Slug'
// districtId and the resolved activity-condition id set both now flow
// through the real people-db Zod DTOs (ListPeopleDTO etc.), which require
// GUID-shaped strings — unlike the legacy people-api HTTP path, which just
// serialized these into a JSON body with no format validation.
const DISTRICT_ID = '20000000-0000-0000-0000-000000000000'
const PERSON_NO_RESPONSE = '00000000-0000-0000-0000-000000000001'
const PERSON_RESPONDED = '00000000-0000-0000-0000-000000000002'

const stubDistrict = () =>
  vi.spyOn(service.app.get(ElectionsService), 'getDistrict').mockResolvedValue({
    id: DISTRICT_ID,
    state: 'CA',
    L2DistrictType: 'County',
    L2DistrictName: 'Test County',
    projectedTurnout: null,
  } as never)

const seedWinCampaign = async (isPro = true) => {
  await service.prisma.organization.create({
    data: {
      slug: WIN_SLUG,
      ownerId: service.user.id,
      overrideDistrictId: DISTRICT_ID,
    },
  })
  const campaign = await service.prisma.campaign.create({
    data: {
      userId: service.user.id,
      slug: `${WIN_SLUG}-campaign`,
      organizationSlug: WIN_SLUG,
      isPro,
    },
  })
  await service.prisma.tcrCompliance.create({
    data: {
      campaignId: campaign.id,
      ein: '12-3456789',
      postalAddress: '123 Main St',
      committeeName: 'Test Committee',
      websiteDomain: 'example.com',
      filingUrl: 'https://example.com/filing',
      phone: '5551234567',
      email: 'test@example.com',
      officeLevel: OfficeLevel.state,
      peerlyIdentityId: 'peerly-identity-1',
    },
  })
  return campaign
}

const seedCompletedOutreach = (
  campaignId: number,
  outreachType: OutreachType,
) =>
  service.prisma.outreach.create({
    data: {
      campaignId,
      organizationSlug: WIN_SLUG,
      outreachType,
      status: OutreachStatus.completed,
    },
  })

const personPayload = (overrides: Record<string, unknown> = {}) => ({
  id: PERSON_NO_RESPONSE,
  firstName: 'Jane',
  lastName: 'Doe',
  cellPhone: '5551234567',
  address: { city: 'Springfield', state: 'CA', zip: '90210' },
  ...overrides,
})

// People data resolves through the in-process VoterQueryService now instead
// of the legacy people-api HTTP client — this suite doesn't run a real
// people-db, so the local service call is stubbed directly.
const stubPeopleApi = (people: Record<string, unknown>[]) =>
  vi.spyOn(service.app.get(VoterQueryService), 'findPeople').mockResolvedValue({
    people,
    pagination: {
      totalResults: people.length,
      currentPage: 1,
      pageSize: people.length,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    },
  } as never)

// A fixed-list stub can't distinguish a real exclusion from an assertion
// that merely happens to pass — this one applies whatever `id` operator
// (`in` or `notIn`) the request actually carries against the full candidate
// pool, so CSV/recipient/count assertions only pass if gp-api genuinely
// composed and sent the right filter. The id operator is read off the
// people-db DTO's transformed FilterData (filterOperators.id).
const idOperatorOf = (dto: {
  filters?: {
    filterOperators?: { id?: { operator: string; values: string[] } }
  }
}) => dto.filters?.filterOperators?.id
const stubPeopleApiHonoringIdFilter = (candidates: Record<string, unknown>[]) =>
  vi
    .spyOn(service.app.get(VoterQueryService), 'findPeople')
    .mockImplementation(((dto: {
      filters?: {
        filterOperators?: { id?: { operator: string; values: string[] } }
      }
    }) => {
      const idFilter = idOperatorOf(dto)
      const people = candidates.filter((person) => {
        if (idFilter?.operator === 'in') {
          return idFilter.values.includes(person.id as string)
        }
        if (idFilter?.operator === 'notIn') {
          return !idFilter.values.includes(person.id as string)
        }
        return true
      })
      return Promise.resolve({
        people,
        pagination: { totalResults: people.length, hasNextPage: false },
      })
    }) as never)

const stubPeerlyUpload = (token = 'peerly-upload-token') =>
  vi
    .spyOn(service.app.get(PeerlyPhoneListService), 'uploadPhoneList')
    .mockResolvedValue(token)

// Splits candidates across successive pages by the DTO's `page` field, so a
// dedup Set that doesn't actually span the pagination loop would see each
// duplicate phone only once and pass by accident.
const stubPeopleApiPaginated = (pages: Record<string, unknown>[][]) =>
  vi
    .spyOn(service.app.get(VoterQueryService), 'findPeople')
    .mockImplementation(((dto: { page: number }) => {
      const people = pages[dto.page - 1] ?? []
      return Promise.resolve({
        people,
        pagination: {
          totalResults: pages.flat().length,
          hasNextPage: dto.page < pages.length,
        },
      })
    }) as never)

describe('POST /v1/p2p/phone-list (ENG-10728 contacts-pipeline capture)', () => {
  beforeEach(() => {
    stubDistrict()
  })

  it('resolves activityConditions through the contacts pipeline and captures exactly the CSV rows', async () => {
    const campaign = await seedWinCampaign()
    const outreach = await seedCompletedOutreach(campaign.id, OutreachType.text)
    const texts = service.app.get(ContactInteractionTextService)
    await texts.create({
      organizationSlug: WIN_SLUG,
      personId: PERSON_RESPONDED,
      occurredAt: new Date(),
      outreachId: outreach.id,
      respondedAt: new Date(),
    })
    await texts.create({
      organizationSlug: WIN_SLUG,
      personId: PERSON_NO_RESPONSE,
      occurredAt: new Date(),
      outreachId: outreach.id,
    })

    const post = stubPeopleApi([
      personPayload(),
      // null zip: unusable for Peerly geo-targeting, must be skipped from
      // both the CSV and the capture rows
      personPayload({
        id: '00000000-0000-0000-0000-0000000000f1',
        cellPhone: '5559876543',
        address: { city: 'Springfield', state: 'CA', zip: null },
      }),
    ])
    const upload = stubPeerlyUpload()

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      {
        name: 'No response list',
        activityConditions: [
          {
            outreachType: 'text',
            outreachId: outreach.id,
            actions: ['no_response'],
          },
        ],
      },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data).toMatchObject({ token: 'peerly-upload-token' })
    expect(typeof result.data.buildId).toBe('string')

    // The activity condition genuinely reached the people-db query — only
    // the non-responder's id, intersected with hasCellPhone, is requested.
    // This is the exact defect the retired legacy export path had (it
    // ignored activityConditions entirely).
    const peopleCall = post.mock.calls[0]
    const sentFilterOperators = peopleCall?.[0].filters.filterOperators
    expect(sentFilterOperators).toMatchObject({
      hasCellPhone: { operator: 'is', value: 'not_null' },
      id: { operator: 'in', values: [PERSON_NO_RESPONSE] },
    })
    expect(Object.keys(sentFilterOperators ?? {})).toHaveLength(2)

    // The CSV Peerly received has only the header plus the one matching row.
    const uploadArgs = upload.mock.calls[0]?.[0] as { csvBuffer: Buffer }
    const csvLines = uploadArgs.csvBuffer.toString('utf-8').trim().split('\n')
    expect(csvLines).toEqual([
      'first_name,last_name,lead_phone,state,city,zip',
      'Jane,Doe,5551234567,CA,Springfield,90210',
    ])

    // Capture rows match the CSV exactly: one PeerlyPhoneList row keyed by
    // the upload token (and by buildId — the row recordUpload UPDATED, not
    // a second one), one recipient row for the one CSV line.
    const capturedList = await service.prisma.peerlyPhoneList.findUnique({
      where: { token: 'peerly-upload-token' },
    })
    expect(capturedList).toMatchObject({
      id: result.data.buildId,
      organizationSlug: WIN_SLUG,
      campaignId: campaign.id,
      peerlyListId: null,
      buildStatus: 'processing',
    })
    expect(await service.prisma.peerlyPhoneList.count()).toBe(1)
    const recipients = await service.prisma.peerlyPhoneListRecipient.findMany({
      where: { peerlyPhoneListId: capturedList?.id },
    })
    expect(recipients).toEqual([
      expect.objectContaining({
        personId: PERSON_NO_RESPONSE,
        phone: '5551234567',
      }),
    ])
  })

  it('marks the build row failed (not a capture row left in queued/building) when the Peerly upload fails', async () => {
    const campaign = await seedWinCampaign()
    stubPeopleApi([personPayload()])
    vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'uploadPhoneList',
    ).mockRejectedValue(new Error('Peerly API ERROR'))

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      { name: 'Will fail' },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBeGreaterThanOrEqual(400)
    expect(await service.prisma.peerlyPhoneList.count()).toBe(1)
    const build = await service.prisma.peerlyPhoneList.findFirst({
      where: { campaignId: campaign.id },
    })
    expect(build).toMatchObject({
      buildStatus: 'failed',
      token: null,
      // The same sanitized message the HTTP response carries — never the
      // raw vendor/internal error text ("Peerly API ERROR"), which this
      // endpoint has never put in a client-facing response.
      buildError: 'Failed to upload phone list to Peerly platform',
    })
    expect(await service.prisma.peerlyPhoneListRecipient.count()).toBe(0)
    // Sanity: the campaign row itself is unaffected by the failed upload.
    expect(
      await service.prisma.campaign.findUnique({ where: { id: campaign.id } }),
    ).not.toBeNull()
  })

  it('still blocks a non-pro Win campaign (access check inherited from the contacts pipeline)', async () => {
    const campaign = await seedWinCampaign(false)
    const post = stubPeopleApi([personPayload()])
    stubPeerlyUpload()

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      { name: 'Blocked list' },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBeGreaterThanOrEqual(400)
    expect(post).not.toHaveBeenCalled()
    // The Pro check throws from inside the build (ContactsService, via
    // resolveFilterAudience) — the row created on accept is marked failed
    // rather than left queued, same as any other build failure.
    expect(await service.prisma.peerlyPhoneList.count()).toBe(1)
    const build = await service.prisma.peerlyPhoneList.findFirst({
      where: { campaignId: campaign.id },
    })
    expect(build).toMatchObject({ buildStatus: 'failed', token: null })
  })

  it('resolves a voterFileFilterId through the saved segment criteria', async () => {
    await seedWinCampaign()
    const savedFilter = await service.prisma.voterFileFilter.create({
      data: {
        organizationSlug: WIN_SLUG,
        name: 'Democrats',
        partyDemocrat: true,
      },
    })
    const post = stubPeopleApi([personPayload()])
    stubPeerlyUpload()

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      { name: 'Segment list', voterFileFilterId: savedFilter.id },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(201)
    // The persisted segment's criteria drove resolution: the people-db
    // request carries the saved partyDemocrat filter, not just the (empty)
    // inline fields — plus the channel-forced hasCellPhone.
    const peopleCall = post.mock.calls[0]
    const sentFilterOperators = peopleCall?.[0].filters.filterOperators
    expect(sentFilterOperators).toMatchObject({
      politicalParty: { operator: 'eq', value: 'Democratic' },
      hasCellPhone: { operator: 'is', value: 'not_null' },
    })
    expect(Object.keys(sentFilterOperators ?? {})).toHaveLength(2)
    expect(
      await service.prisma.peerlyPhoneList.findUnique({
        where: { token: 'peerly-upload-token' },
      }),
    ).toMatchObject({ voterFileFilterId: savedFilter.id })
  })

  it('400s when no contact is uploadable instead of sending an empty CSV', async () => {
    await seedWinCampaign()
    stubPeopleApi([
      personPayload({
        id: '00000000-0000-0000-0000-0000000000f1',
        address: { city: 'Springfield', state: 'CA', zip: null },
      }),
    ])
    const upload = stubPeerlyUpload()

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      { name: 'Empty list' },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(400)
    expect(upload).not.toHaveBeenCalled()
    // The row created on accept is marked failed (empty audience is one of
    // the build-failure paths), not left behind at queued.
    expect(await service.prisma.peerlyPhoneList.count()).toBe(1)
    expect(await service.prisma.peerlyPhoneList.findFirst()).toMatchObject({
      buildStatus: 'failed',
      token: null,
    })
  })

  it('rejects a voterFileFilterId owned by another organization', async () => {
    await seedWinCampaign()
    await service.prisma.organization.create({
      data: { slug: 'other-org-p2p', ownerId: service.user.id },
    })
    const foreignFilter = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: 'other-org-p2p', name: 'Not yours' },
    })
    const post = stubPeopleApi([personPayload()])
    stubPeerlyUpload()

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      { name: 'Cross-org list', voterFileFilterId: foreignFilter.id },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(400)
    expect(post).not.toHaveBeenCalled()
    expect(await service.prisma.peerlyPhoneList.count()).toBe(0)
  })
})

describe('POST /v1/p2p/phone-list (ENG-10800 opt-out scrub)', () => {
  beforeEach(() => {
    stubDistrict()
  })

  it('excludes an org-opted-out contact from the CSV and capture rows', async () => {
    const campaign = await seedWinCampaign()
    const outreach = await seedCompletedOutreach(campaign.id, OutreachType.text)
    const texts = service.app.get(ContactInteractionTextService)
    await texts.create({
      organizationSlug: WIN_SLUG,
      personId: '00000000-0000-0000-0000-0000000000aa',
      occurredAt: new Date(),
      outreachId: outreach.id,
      optedOutAt: new Date(),
    })

    const post = stubPeopleApiHonoringIdFilter([
      personPayload({ id: '00000000-0000-0000-0000-0000000000d1' }),
      personPayload({
        id: '00000000-0000-0000-0000-0000000000d2',
        cellPhone: '5559990000',
      }),
      personPayload({
        id: '00000000-0000-0000-0000-0000000000aa',
        cellPhone: '5551230000',
      }),
    ])
    stubPeerlyUpload()

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      { name: 'Scrubbed list' },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(201)

    const sentFilterOperators = post.mock.calls[0]?.[0].filters.filterOperators
    expect(sentFilterOperators).toMatchObject({
      id: {
        operator: 'notIn',
        values: ['00000000-0000-0000-0000-0000000000aa'],
      },
      hasCellPhone: { operator: 'is', value: 'not_null' },
    })

    const capturedList = await service.prisma.peerlyPhoneList.findUnique({
      where: { token: 'peerly-upload-token' },
    })
    expect(capturedList?.excludedOptedOutCount).toBe(1)
    const recipients = await service.prisma.peerlyPhoneListRecipient.findMany({
      where: { peerlyPhoneListId: capturedList?.id },
    })
    expect(recipients).toHaveLength(2)
    expect(recipients.map((r) => r.personId)).not.toContain(
      '00000000-0000-0000-0000-0000000000aa',
    )
  })

  it('shrinks an activity-condition "in" set to the ids that are not opted out', async () => {
    const campaign = await seedWinCampaign()
    const outreach = await seedCompletedOutreach(campaign.id, OutreachType.text)
    const texts = service.app.get(ContactInteractionTextService)
    // All three match the "no_response" activity condition (respondedAt
    // null); '00000000-0000-0000-0000-0000000000aa' additionally opted out on the same row — a real
    // shape, since a "STOP" reply is itself a non-response.
    await texts.create({
      organizationSlug: WIN_SLUG,
      personId: '00000000-0000-0000-0000-0000000000e1',
      occurredAt: new Date(),
      outreachId: outreach.id,
    })
    await texts.create({
      organizationSlug: WIN_SLUG,
      personId: '00000000-0000-0000-0000-0000000000aa',
      occurredAt: new Date(),
      outreachId: outreach.id,
      optedOutAt: new Date(),
    })
    await texts.create({
      organizationSlug: WIN_SLUG,
      personId: '00000000-0000-0000-0000-0000000000e2',
      occurredAt: new Date(),
      outreachId: outreach.id,
    })

    const post = stubPeopleApiHonoringIdFilter([
      personPayload({ id: '00000000-0000-0000-0000-0000000000e1' }),
      personPayload({
        id: '00000000-0000-0000-0000-0000000000aa',
        cellPhone: '5551230000',
      }),
      personPayload({
        id: '00000000-0000-0000-0000-0000000000e2',
        cellPhone: '5559990000',
      }),
    ])
    stubPeerlyUpload()

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      {
        name: 'Activity condition + opt-out',
        activityConditions: [
          {
            outreachType: 'text',
            outreachId: outreach.id,
            actions: ['no_response'],
          },
        ],
      },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(201)

    // The resolved "in" set (3 ids matching the activity condition) shrank
    // to the 2 that aren't opted out, rather than the opt-out riding along
    // as a separate, illegal sibling `notIn` on the same `id` key.
    const sentFilterOperators = post.mock.calls[0]?.[0].filters.filterOperators
    expect(sentFilterOperators).toMatchObject({ id: { operator: 'in' } })
    expect(
      new Set((sentFilterOperators?.id?.values ?? []).map(String)),
    ).toEqual(
      new Set([
        '00000000-0000-0000-0000-0000000000e1',
        '00000000-0000-0000-0000-0000000000e2',
      ]),
    )

    const capturedList = await service.prisma.peerlyPhoneList.findUnique({
      where: { token: 'peerly-upload-token' },
    })
    expect(capturedList?.excludedOptedOutCount).toBe(1)
    const recipients = await service.prisma.peerlyPhoneListRecipient.findMany({
      where: { peerlyPhoneListId: capturedList?.id },
    })
    expect(recipients.map((r) => r.personId).sort()).toEqual([
      '00000000-0000-0000-0000-0000000000e1',
      '00000000-0000-0000-0000-0000000000e2',
    ])
  })

  it('sends no candidates (and no illegal empty "in") when every activity-condition match opted out', async () => {
    const campaign = await seedWinCampaign()
    const outreach = await seedCompletedOutreach(campaign.id, OutreachType.text)
    const texts = service.app.get(ContactInteractionTextService)
    await texts.create({
      organizationSlug: WIN_SLUG,
      personId: '00000000-0000-0000-0000-0000000000a1',
      occurredAt: new Date(),
      outreachId: outreach.id,
      optedOutAt: new Date(),
    })
    await texts.create({
      organizationSlug: WIN_SLUG,
      personId: '00000000-0000-0000-0000-0000000000a2',
      occurredAt: new Date(),
      outreachId: outreach.id,
      optedOutAt: new Date(),
    })

    const post = stubPeopleApiHonoringIdFilter([
      personPayload({ id: '00000000-0000-0000-0000-0000000000a1' }),
      personPayload({
        id: '00000000-0000-0000-0000-0000000000a2',
        cellPhone: '5559990000',
      }),
    ])
    stubPeerlyUpload()

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      {
        name: 'All matches opted out',
        activityConditions: [
          {
            outreachType: 'text',
            outreachId: outreach.id,
            actions: ['no_response'],
          },
        ],
      },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    // No contacts survive the scrub, so the build 400s rather than uploading
    // an empty list — and it does so via the 'empty' short-circuit, never by
    // querying people-db with an illegal zero-length `in`. The row created
    // on accept is marked failed rather than left behind queued.
    expect(result.status).toBe(400)
    expect(post).not.toHaveBeenCalled()
    expect(await service.prisma.peerlyPhoneList.count()).toBe(1)
    expect(await service.prisma.peerlyPhoneList.findFirst()).toMatchObject({
      buildStatus: 'failed',
      token: null,
    })
  })

  it('does not exclude an opt-out recorded in a different organization', async () => {
    await seedWinCampaign()
    await service.prisma.organization.create({
      data: { slug: 'other-org-optout-p2p', ownerId: service.user.id },
    })
    const otherCampaign = await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'other-org-optout-p2p-campaign',
        organizationSlug: 'other-org-optout-p2p',
      },
    })
    const otherOutreach = await service.prisma.outreach.create({
      data: {
        campaignId: otherCampaign.id,
        organizationSlug: 'other-org-optout-p2p',
        outreachType: OutreachType.text,
        status: OutreachStatus.completed,
      },
    })
    const texts = service.app.get(ContactInteractionTextService)
    await texts.create({
      organizationSlug: 'other-org-optout-p2p',
      personId: '00000000-0000-0000-0000-0000000000ab',
      occurredAt: new Date(),
      outreachId: otherOutreach.id,
      optedOutAt: new Date(),
    })

    const post = stubPeopleApi([
      personPayload({ id: '00000000-0000-0000-0000-0000000000ab' }),
    ])
    stubPeerlyUpload()

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      { name: 'Cross-org opt-out' },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(201)
    const sentFilterOperators = post.mock.calls[0]?.[0].filters.filterOperators
    expect(sentFilterOperators).not.toHaveProperty('id')

    const capturedList = await service.prisma.peerlyPhoneList.findUnique({
      where: { token: 'peerly-upload-token' },
    })
    expect(capturedList?.excludedOptedOutCount).toBe(0)
    expect(
      await service.prisma.peerlyPhoneListRecipient.count({
        where: { peerlyPhoneListId: capturedList?.id },
      }),
    ).toBe(1)
  })

  it('is a no-op when the org has no opt-out history', async () => {
    await seedWinCampaign()
    const post = stubPeopleApi([personPayload()])
    stubPeerlyUpload()

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      { name: 'No opt-outs' },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(201)
    const sentFilterOperators = post.mock.calls[0]?.[0].filters.filterOperators
    expect(sentFilterOperators).not.toHaveProperty('id')

    const capturedList = await service.prisma.peerlyPhoneList.findUnique({
      where: { token: 'peerly-upload-token' },
    })
    expect(capturedList?.excludedOptedOutCount).toBe(0)
  })

  it(
    'skips the scrub and still sends when the opt-out set exceeds the ' +
      'people-api id-filter cap',
    async () => {
      appEnvOverrides.MAX_RESOLVED_ID_SET_SIZE = 2
      await seedWinCampaign()
      await service.prisma.contactInteractionText.createMany({
        data: Array.from({ length: 3 }, (_, i) => ({
          organizationSlug: WIN_SLUG,
          personId: `cap-person-${i}`,
          occurredAt: new Date(),
          optedOutAt: new Date(),
        })),
      })

      const post = stubPeopleApi([personPayload()])
      stubPeerlyUpload()

      const result = await service.client.post(
        '/v1/p2p/phone-list',
        { name: 'Over the cap' },
        { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
      )

      expect(result.status).toBe(201)
      const sentFilterOperators =
        post.mock.calls[0]?.[0].filters.filterOperators
      expect(sentFilterOperators).not.toHaveProperty('id')

      const capturedList = await service.prisma.peerlyPhoneList.findUnique({
        where: { token: 'peerly-upload-token' },
      })
      expect(capturedList?.excludedOptedOutCount).toBe(0)
    },
  )

  it(
    'drops the opt-out merge (not the send) when it would combine with an ' +
      'existing notIn resolution past the people-api id-filter cap',
    async () => {
      appEnvOverrides.MAX_RESOLVED_ID_SET_SIZE = 5
      await seedWinCampaign()
      // supportStatus: ['unknown'] resolves to a notIn of every known
      // (non-unknown) support answer — seed enough door-knock rows that this
      // notIn alone is large, then seed an opt-out set that only pushes the
      // *combination* over the cap (each set stays under the cap on its
      // own, matching the two independent caps this scenario exercises).
      // person_id now flows through the people-db DTO's z.guid() validation,
      // so the two sets carry distinguishable GUID prefixes (10.. known,
      // 20.. opted-out) instead of the old free-form 'known-cap-N' strings.
      await service.prisma.$executeRaw`
        INSERT INTO contact_interaction_door_knock (id, organization_slug, person_id, occurred_at, outcome, support_answer)
        SELECT gen_random_uuid()::text, ${WIN_SLUG}, '10000000-0000-0000-0000-' || lpad(gen_series::text, 12, '0'), now(), 'answered', 'supporter'
        FROM generate_series(1, 3) AS gen_series
      `
      await service.prisma.$executeRaw`
        INSERT INTO contact_interaction_text (id, organization_slug, person_id, occurred_at, opted_out_at)
        SELECT gen_random_uuid()::text, ${WIN_SLUG}, '20000000-0000-0000-0000-' || lpad(gen_series::text, 12, '0'), now(), now()
        FROM generate_series(1, 3) AS gen_series
      `

      const post = stubPeopleApi([personPayload()])
      stubPeerlyUpload()

      const result = await service.client.post(
        '/v1/p2p/phone-list',
        { name: 'Combined cap', supportStatus: ['unknown'] },
        { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
      )

      expect(result.status).toBe(201)
      const sentNotIn = (
        post.mock.calls[0]?.[0].filters.filterOperators.id?.values ?? []
      ).map(String)
      // The support-status notIn resolution rode through unchanged (3);
      // the opt-out ids did NOT get unioned in — proof the merge was
      // dropped rather than sent past the cap or blocking the send.
      expect(sentNotIn).toHaveLength(3)
      expect(sentNotIn.some((id) => id.startsWith('20000000-'))).toBe(false)
    },
  )
})

describe('a person added to the texting opt-out list', () => {
  const ADDED = '00000000-0000-0000-0000-0000000000ab'
  const KEPT = '00000000-0000-0000-0000-0000000000ac'
  const SAME_CELL = '00000000-0000-0000-0000-0000000000ad'

  beforeEach(() => {
    stubDistrict()
  })

  const addToOptOutList = async (personId: string, cellPhone: string) => {
    vi.spyOn(service.app.get(ContactsService), 'findPerson').mockResolvedValue({
      id: personId,
      cellPhone,
    } as PersonOutput)
    const result = await service.client.post(
      `/v1/contacts/${personId}/interactions`,
      { channel: 'text', outcome: 'opted_out' },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )
    expect(result.status).toBe(201)
  }

  it('is left off the CSV uploaded to Peerly, with their number', async () => {
    await seedWinCampaign()
    await addToOptOutList(ADDED, '5550002222')
    stubPeopleApiHonoringIdFilter([
      personPayload({ id: KEPT, cellPhone: '5550001111' }),
      personPayload({ id: ADDED, cellPhone: '5550002222' }),
      personPayload({ id: SAME_CELL, cellPhone: '(555) 000-2222' }),
    ])
    const upload = stubPeerlyUpload()

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      { name: 'After an opt-out add' },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(201)
    const uploadArgs = upload.mock.calls[0]?.[0] as { csvBuffer: Buffer }
    const csv = uploadArgs.csvBuffer.toString('utf-8')
    expect(csv).toContain('5550001111')
    expect(csv).not.toContain('5550002222')
    expect(csv).not.toContain('(555) 000-2222')
  })

  it('opts their number out for every send', async () => {
    await seedWinCampaign()
    await addToOptOutList(ADDED, '5550002222')

    const phones = await service.app
      .get(ContactInteractionTextService)
      .findOptedOutPhones(WIN_SLUG)

    expect(phones).toEqual(['5550002222'])
  })

  it('is left out of the audience count, with their number', async () => {
    await seedWinCampaign()
    await addToOptOutList(ADDED, '(555) 000-2222')
    const savedFilter = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: WIN_SLUG, name: 'Everyone texted' },
    })
    const findPeople = stubPeopleApiHonoringIdFilter([
      personPayload({ id: KEPT }),
      personPayload({ id: ADDED }),
    ])

    const result = await service.client.post(
      '/v1/p2p/phone-list/count',
      { voterFileFilterId: savedFilter.id },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ count: 1 })
    const dto = findPeople.mock.calls[0]?.[0]
    expect(dto).toMatchObject({
      distinctGeoTargetableCellPhone: true,
      excludeCellPhoneKeys: ['5550002222'],
      resultsPerPage: 1,
    })
    expect(dto?.filters?.filterOperators).toMatchObject({
      id: { operator: 'notIn', values: [ADDED] },
      hasCellPhone: { operator: 'is', value: 'not_null' },
    })
  })
})

describe('POST /v1/p2p/phone-list/count', () => {
  const voterTimeout = () =>
    new GatewayTimeoutException({
      message:
        'The voter query took too long to run. Narrow the audience and try again.',
      errorCode: VOTER_QUERY_TIMEOUT_ERROR_CODE,
    })

  const emptyPage = (totalResults: number) =>
    ({
      people: [],
      pagination: {
        totalResults,
        currentPage: 1,
        pageSize: 1,
        totalPages: totalResults,
        hasNextPage: totalResults > 1,
        hasPreviousPage: false,
      },
    }) as never

  beforeEach(() => {
    stubDistrict()
  })

  it('counts the whole district when no list is named', async () => {
    await seedWinCampaign()
    const findPeople = stubPeopleApiHonoringIdFilter([
      personPayload({ id: '00000000-0000-0000-0000-0000000000d1' }),
      personPayload({ id: '00000000-0000-0000-0000-0000000000d2' }),
    ])

    const result = await service.client.post(
      '/v1/p2p/phone-list/count',
      {},
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ count: 2 })
    expect(findPeople.mock.calls[0]?.[0]).toMatchObject({
      distinctGeoTargetableCellPhone: true,
    })
  })

  it('retries once on a voter-query timeout and returns the count', async () => {
    await seedWinCampaign()
    const findPeople = vi
      .spyOn(service.app.get(VoterQueryService), 'findPeople')
      .mockReset()
      .mockRejectedValueOnce(voterTimeout())
      .mockResolvedValueOnce(emptyPage(2))

    const result = await service.client.post(
      '/v1/p2p/phone-list/count',
      {},
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(201)
    expect(result.data).toEqual({ count: 2 })
    expect(findPeople).toHaveBeenCalledTimes(2)
  })

  it('returns the 504 with VOTER_QUERY_TIMEOUT when both attempts time out', async () => {
    await seedWinCampaign()
    const findPeople = vi
      .spyOn(service.app.get(VoterQueryService), 'findPeople')
      .mockReset()
      .mockRejectedValue(voterTimeout())

    const result = await service.client.post(
      '/v1/p2p/phone-list/count',
      {},
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(504)
    expect(result.data.errorCode).toBe(VOTER_QUERY_TIMEOUT_ERROR_CODE)
    expect(findPeople).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['a 502', () => new BadGatewayException('warehouse unreachable'), 502],
    ['a 500', () => new InternalServerErrorException('boom'), 500],
  ])(
    'fails immediately on %s without retrying',
    async (_label, makeError, status) => {
      await seedWinCampaign()
      const findPeople = vi
        .spyOn(service.app.get(VoterQueryService), 'findPeople')
        .mockReset()
        .mockRejectedValueOnce(makeError())

      const result = await service.client.post(
        '/v1/p2p/phone-list/count',
        {},
        { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
      )

      expect(result.status).toBe(status)
      expect(findPeople).toHaveBeenCalledTimes(1)
    },
  )

  it('400s a list another organization owns', async () => {
    await seedWinCampaign()
    await service.prisma.organization.create({
      data: { slug: 'someone-else', ownerId: service.user.id },
    })
    const otherFilter = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: 'someone-else', name: 'Theirs' },
    })

    const result = await service.client.post(
      '/v1/p2p/phone-list/count',
      { voterFileFilterId: otherFilter.id },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(400)
  })

  it('403s a campaign without Pro', async () => {
    await seedWinCampaign(false)
    const savedFilter = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: WIN_SLUG, name: 'Everyone' },
    })

    const result = await service.client.post(
      '/v1/p2p/phone-list/count',
      { voterFileFilterId: savedFilter.id },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(403)
  })
})

describe('POST /v1/p2p/phone-list (ENG-10801 phone dedup)', () => {
  beforeEach(() => {
    stubDistrict()
  })

  it('dedupes two people sharing a phone number within one page', async () => {
    await seedWinCampaign()
    stubPeopleApi([
      personPayload({
        id: '00000000-0000-0000-0000-0000000000c1',
        cellPhone: '5551112222',
      }),
      personPayload({
        id: '00000000-0000-0000-0000-0000000000c2',
        cellPhone: '5551112222',
      }),
    ])
    const upload = stubPeerlyUpload()

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      { name: 'Shared phone' },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(201)

    // Only the first-seen person per number reaches the CSV.
    const uploadArgs = upload.mock.calls[0]?.[0] as { csvBuffer: Buffer }
    const csvLines = uploadArgs.csvBuffer.toString('utf-8').trim().split('\n')
    expect(csvLines).toEqual([
      'first_name,last_name,lead_phone,state,city,zip',
      'Jane,Doe,5551112222,CA,Springfield,90210',
    ])

    const capturedList = await service.prisma.peerlyPhoneList.findUnique({
      where: { token: 'peerly-upload-token' },
    })
    expect(capturedList?.excludedDuplicatePhoneCount).toBe(1)
    const recipients = await service.prisma.peerlyPhoneListRecipient.findMany({
      where: { peerlyPhoneListId: capturedList?.id },
    })
    expect(recipients).toEqual([
      expect.objectContaining({
        personId: '00000000-0000-0000-0000-0000000000c1',
        phone: '5551112222',
      }),
    ])
  })

  it('dedupes a phone number shared by two people across pages', async () => {
    await seedWinCampaign()
    const SHARED_PHONE = '5553334444'
    const SHARED_PERSON_PAGE_1 = '00000000-0000-0000-0000-000000000011'
    const SHARED_PERSON_PAGE_2 = '00000000-0000-0000-0000-000000000012'
    // The loop now pages until a SHORT page (people.length < SEGMENT_PAGE_SIZE),
    // not on pagination.hasNextPage — so a full first page (1000 rows) is what
    // makes it fetch a second page at all. The shared phone appears once per
    // page, so the dedup Set must survive the page boundary.
    const firstPage = [
      personPayload({ id: SHARED_PERSON_PAGE_1, cellPhone: SHARED_PHONE }),
      ...Array.from({ length: 999 }, (_, i) =>
        personPayload({
          id: `00000000-0000-0000-0001-${String(i + 1).padStart(12, '0')}`,
          cellPhone: `55500${String(i + 1).padStart(5, '0')}`,
        }),
      ),
    ]
    const secondPage = [
      personPayload({ id: SHARED_PERSON_PAGE_2, cellPhone: SHARED_PHONE }),
    ]
    stubPeopleApiPaginated([firstPage, secondPage])
    stubPeerlyUpload()

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      { name: 'Cross-page duplicate' },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(201)

    const capturedList = await service.prisma.peerlyPhoneList.findUnique({
      where: { token: 'peerly-upload-token' },
    })
    // The page-2 occurrence of the shared phone is dropped; the first-seen
    // occurrence on page 1 is kept.
    expect(capturedList?.excludedDuplicatePhoneCount).toBe(1)
    const recipients = await service.prisma.peerlyPhoneListRecipient.findMany({
      where: { peerlyPhoneListId: capturedList?.id },
    })
    // Every unique phone on the full first page is captured; only the page-2
    // duplicate is excluded.
    expect(recipients).toHaveLength(firstPage.length)
    expect(recipients).toContainEqual(
      expect.objectContaining({
        personId: SHARED_PERSON_PAGE_1,
        phone: SHARED_PHONE,
      }),
    )
    expect(recipients.some((r) => r.personId === SHARED_PERSON_PAGE_2)).toBe(
      false,
    )
  })

  it('leaves distinct numbers unaffected and composes with the opt-out scrub', async () => {
    const campaign = await seedWinCampaign()
    const outreach = await seedCompletedOutreach(campaign.id, OutreachType.text)
    const texts = service.app.get(ContactInteractionTextService)
    await texts.create({
      organizationSlug: WIN_SLUG,
      personId: '00000000-0000-0000-0000-0000000000aa',
      occurredAt: new Date(),
      outreachId: outreach.id,
      optedOutAt: new Date(),
    })

    stubPeopleApiHonoringIdFilter([
      personPayload({
        id: '00000000-0000-0000-0000-000000000021',
        cellPhone: '5551110000',
      }),
      personPayload({
        id: '00000000-0000-0000-0000-000000000022',
        cellPhone: '5552220000',
      }),
      personPayload({
        id: '00000000-0000-0000-0000-0000000000b1',
        cellPhone: '5553330000',
      }),
      personPayload({
        id: '00000000-0000-0000-0000-0000000000b2',
        cellPhone: '5553330000',
      }),
      personPayload({
        id: '00000000-0000-0000-0000-0000000000aa',
        cellPhone: '5554440000',
      }),
    ])
    stubPeerlyUpload()

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      { name: 'Mixed dedup + opt-out' },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(201)

    const capturedList = await service.prisma.peerlyPhoneList.findUnique({
      where: { token: 'peerly-upload-token' },
    })
    expect(capturedList?.excludedOptedOutCount).toBe(1)
    expect(capturedList?.excludedDuplicatePhoneCount).toBe(1)
    const recipients = await service.prisma.peerlyPhoneListRecipient.findMany({
      where: { peerlyPhoneListId: capturedList?.id },
    })
    expect(recipients.map((r) => r.personId).sort()).toEqual([
      '00000000-0000-0000-0000-000000000021',
      '00000000-0000-0000-0000-000000000022',
      '00000000-0000-0000-0000-0000000000b1',
    ])
  })
})

describe('POST /v1/p2p/phone-list (INC-101 resolution deadline)', () => {
  beforeEach(() => {
    stubDistrict()
  })

  // Date.now is stubbed below and `clearMocks` only clears calls, so put the
  // real clock back before anything else in this file runs. Restoring this one
  // spy rather than all of them: `useTestService` stubs auth with spies of its
  // own, and vi.restoreAllMocks() takes those out too (401s for the rest of
  // the file).
  let restoreClock: (() => void) | undefined
  afterEach(() => {
    restoreClock?.()
    restoreClock = undefined
  })

  it('400s a filter it cannot resolve in time instead of uploading after the gateway has hung up', async () => {
    await seedWinCampaign()
    const upload = stubPeerlyUpload()

    // The production shape: 82,000 matched rows — UNDER the 100,000 cap, so
    // nothing here used to refuse it — at ~1.5s per page of 1000, which is
    // ~123s against a gateway that hangs up at ~120s. In prod that request
    // died with no status at 120,038ms and the handler went on to upload the
    // list to Peerly 45.9s later, so the official saw a failure for a list
    // that exists. The pages advance the clock; a real one would mean a
    // two-minute test.
    let now = 0
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    restoreClock = () => clock.mockRestore()
    let pageNumber = 0
    const findPeople = vi
      .spyOn(service.app.get(VoterQueryService), 'findPeople')
      .mockImplementation(((dto: { page: number }) => {
        pageNumber += 1
        now += pageNumber === 1 ? 3000 : 1500
        return Promise.resolve({
          people: Array.from({ length: 1000 }, (_, i) =>
            personPayload({
              id: `00000000-0000-0000-${String(dto.page).padStart(4, '0')}-${String(i).padStart(12, '0')}`,
              cellPhone: `555${String(dto.page).padStart(3, '0')}${String(i).padStart(4, '0')}`,
            }),
          ),
          pagination: { totalResults: 82_000, hasNextPage: true },
        })
      }) as never)

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      { name: 'Whole county' },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(400)
    expect(result.data.message).toMatch(/too many to build a phone list/)
    // Two pages, not 82: the official is told in about 4.5s.
    expect(findPeople).toHaveBeenCalledTimes(2)
    // The harm this closes. Nothing reached Peerly, so there is no list the
    // official was never handed a token for — the row created on accept is
    // marked failed instead of acquiring a token.
    expect(upload).not.toHaveBeenCalled()
    expect(await service.prisma.peerlyPhoneList.count()).toBe(1)
    expect(await service.prisma.peerlyPhoneList.findFirst()).toMatchObject({
      buildStatus: 'failed',
      token: null,
    })
  })
})

describe('GET /v1/p2p/phone-list/:token/status (ENG-10728 peerlyListId stamping)', () => {
  it('stamps peerlyListId once and does not clobber it on a repeat poll', async () => {
    const campaign = await seedWinCampaign()
    await service.prisma.peerlyPhoneList.create({
      data: {
        organizationSlug: WIN_SLUG,
        campaignId: campaign.id,
        token: 'poll-token',
      },
    })
    vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'checkPhoneListStatus',
    ).mockResolvedValue({
      Data: { list_state: 'ACTIVE', list_id: 555 },
    } as never)
    vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'getPhoneListDetails',
      // leads_supplied === leads_loaded: a fully-loaded (small) list, which
      // stabilizes on the very first ACTIVE read — the stable-leads_loaded
      // guard's fast path.
    ).mockResolvedValue({ leads_loaded: 10, leads_supplied: 10 } as never)

    const first = await service.client.get(
      '/v1/p2p/phone-list/poll-token/status',
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )
    expect(first.status).toBe(200)
    // ENG-10808: the two exclusion counts ride along from the capture row
    // (default 0 here since this row was created without them).
    expect(first.data).toEqual({
      phoneListId: 555,
      leadsLoaded: 10,
      excludedOptedOutCount: 0,
      excludedDuplicatePhoneCount: 0,
    })

    const afterFirstPoll = await service.prisma.peerlyPhoneList.findUnique({
      where: { token: 'poll-token' },
    })
    expect(afterFirstPoll?.peerlyListId).toBe(555)

    // A second poll (e.g. the client retrying) must not re-write or clobber
    // the already-stamped id.
    const second = await service.client.get(
      '/v1/p2p/phone-list/poll-token/status',
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )
    expect(second.status).toBe(200)

    const afterSecondPoll = await service.prisma.peerlyPhoneList.findUnique({
      where: { token: 'poll-token' },
    })
    expect(afterSecondPoll?.peerlyListId).toBe(555)
    expect(afterSecondPoll?.createdAt).toEqual(afterFirstPoll?.createdAt)
  })
})

describe('POST /v1/p2p/phone-list (build-status row lifecycle)', () => {
  beforeEach(() => {
    stubDistrict()
  })

  it('creates the row queued, then recordUpload advances THE SAME row to processing — never a second row', async () => {
    await seedWinCampaign()
    stubPeopleApi([personPayload()])
    stubPeerlyUpload()

    const result = await service.client.post(
      '/v1/p2p/phone-list',
      { name: 'Build status lifecycle' },
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(201)
    const { buildId } = result.data as { buildId: string }
    expect(typeof buildId).toBe('string')

    const row = await service.prisma.peerlyPhoneList.findUnique({
      where: { id: buildId },
    })
    expect(row).toMatchObject({
      token: 'peerly-upload-token',
      buildStatus: 'processing',
    })
    // One row total — recordUpload UPDATED the pre-created row rather than
    // inserting a second one.
    expect(await service.prisma.peerlyPhoneList.count()).toBe(1)
  })
})

describe('GET /v1/p2p/phone-list/build/:buildId/status (additive build-status route)', () => {
  it('returns 202 for a queued build with no token yet', async () => {
    const campaign = await seedWinCampaign()
    const checkStatus = vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'checkPhoneListStatus',
    )
    const build = await service.prisma.peerlyPhoneList.create({
      data: { organizationSlug: WIN_SLUG, campaignId: campaign.id },
    })

    const result = await service.client.get(
      `/v1/p2p/phone-list/build/${build.id}/status`,
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(202)
    expect(result.data).toEqual({
      message: 'Phone list build is still in progress. Please try again.',
    })
    expect(checkStatus).not.toHaveBeenCalled()
  })

  it('returns 202, not 502, when Peerly answers the status check with a gateway error', async () => {
    const campaign = await seedWinCampaign()
    const build = await service.prisma.peerlyPhoneList.create({
      data: {
        organizationSlug: WIN_SLUG,
        campaignId: campaign.id,
        token: 'gateway-error-token',
        buildStatus: 'processing',
      },
    })
    // Earlier tests leave checkPhoneListStatus stubbed; this one needs the
    // real method so the gateway error reaches its catch.
    vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'checkPhoneListStatus',
    ).mockRestore()
    const httpGet = vi.spyOn(service.app.get(PeerlyHttpService), 'get')
    httpGet.mockRejectedValue(
      new AxiosError(
        'Request failed with status code 502',
        AxiosError.ERR_BAD_RESPONSE,
        undefined,
        undefined,
        {
          data: { error: 'Bad gateway' },
          status: 502,
          statusText: 'Bad Gateway',
          headers: {},
          config: { headers: new AxiosHeaders() },
        },
      ),
    )

    const result = await service.client.get(
      `/v1/p2p/phone-list/build/${build.id}/status`,
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    httpGet.mockRestore()
    expect(result.status).toBe(202)
  })

  it('returns 200 ready with phoneListId/leadsLoaded and stamps peerlyListId once reachable through the stored token', async () => {
    const campaign = await seedWinCampaign()
    const build = await service.prisma.peerlyPhoneList.create({
      data: {
        organizationSlug: WIN_SLUG,
        campaignId: campaign.id,
        token: 'build-status-token',
        buildStatus: 'processing',
        excludedOptedOutCount: 3,
        excludedDuplicatePhoneCount: 2,
      },
    })
    vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'checkPhoneListStatus',
    ).mockResolvedValue({
      Data: { list_state: 'ACTIVE', list_id: 777 },
    } as never)
    vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'getPhoneListDetails',
      // Fully loaded (leads_supplied === leads_loaded) — stabilizes on the
      // first ACTIVE read, same fast path as the token-route test above.
    ).mockResolvedValue({ leads_loaded: 42, leads_supplied: 42 } as never)

    const result = await service.client.get(
      `/v1/p2p/phone-list/build/${build.id}/status`,
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(200)
    expect(result.data).toEqual({
      phoneListId: 777,
      leadsLoaded: 42,
      excludedOptedOutCount: 3,
      excludedDuplicatePhoneCount: 2,
    })

    const stamped = await service.prisma.peerlyPhoneList.findUnique({
      where: { id: build.id },
    })
    expect(stamped).toMatchObject({ peerlyListId: 777, buildStatus: 'ready' })
  })

  it('does not stamp ready while leads_loaded keeps climbing, and stamps once it reads the same value twice', async () => {
    const campaign = await seedWinCampaign()
    const build = await service.prisma.peerlyPhoneList.create({
      data: {
        organizationSlug: WIN_SLUG,
        campaignId: campaign.id,
        token: 'climbing-token',
        buildStatus: 'processing',
      },
    })
    vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'checkPhoneListStatus',
    ).mockResolvedValue({
      Data: { list_state: 'ACTIVE', list_id: 888 },
    } as never)
    const getDetails = vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'getPhoneListDetails',
    )

    const poll = () =>
      service.client.get(`/v1/p2p/phone-list/build/${build.id}/status`, {
        headers: { [ORG_SLUG_HEADER]: WIN_SLUG },
      })

    // Never equal to leads_supplied (500), so the only way to ready is two
    // consecutive equal reads — never the leads_supplied fast path.
    getDetails.mockResolvedValueOnce({
      leads_loaded: 100,
      leads_supplied: 500,
    } as never)
    const first = await poll()
    expect(first.status).toBe(202)
    expect(
      await service.prisma.peerlyPhoneList.findUnique({
        where: { id: build.id },
      }),
    ).toMatchObject({ peerlyListId: null, buildStatus: 'processing' })

    // Still climbing — the stored reading updates, but it's still not ready.
    getDetails.mockResolvedValueOnce({
      leads_loaded: 300,
      leads_supplied: 500,
    } as never)
    const second = await poll()
    expect(second.status).toBe(202)
    expect(
      await service.prisma.peerlyPhoneList.findUnique({
        where: { id: build.id },
      }),
    ).toMatchObject({ peerlyListId: null, buildStatus: 'processing' })

    // Same value as the previous read — stable, so this poll stamps ready.
    getDetails.mockResolvedValueOnce({
      leads_loaded: 300,
      leads_supplied: 500,
    } as never)
    const third = await poll()
    expect(third.status).toBe(200)
    expect(third.data).toMatchObject({ phoneListId: 888, leadsLoaded: 300 })
    expect(
      await service.prisma.peerlyPhoneList.findUnique({
        where: { id: build.id },
      }),
    ).toMatchObject({ peerlyListId: 888, buildStatus: 'ready' })
  })

  it('returns 200 failed with the stored buildError, without calling Peerly', async () => {
    const campaign = await seedWinCampaign()
    const checkStatus = vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'checkPhoneListStatus',
    )
    const build = await service.prisma.peerlyPhoneList.create({
      data: {
        organizationSlug: WIN_SLUG,
        campaignId: campaign.id,
        buildStatus: 'failed',
        buildError: 'No contacts matched the filter',
      },
    })

    const result = await service.client.get(
      `/v1/p2p/phone-list/build/${build.id}/status`,
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(200)
    expect(result.data).toEqual({
      buildStatus: 'failed',
      buildError: 'No contacts matched the filter',
    })
    expect(checkStatus).not.toHaveBeenCalled()
  })

  it('404s a build the campaign does not own', async () => {
    await seedWinCampaign()
    const checkStatus = vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'checkPhoneListStatus',
    )
    await service.prisma.organization.create({
      data: { slug: 'other-org-build-status', ownerId: service.user.id },
    })
    const otherCampaign = await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: 'other-org-build-status-campaign',
        organizationSlug: 'other-org-build-status',
      },
    })
    const foreignBuild = await service.prisma.peerlyPhoneList.create({
      data: {
        organizationSlug: 'other-org-build-status',
        campaignId: otherCampaign.id,
      },
    })

    const result = await service.client.get(
      `/v1/p2p/phone-list/build/${foreignBuild.id}/status`,
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(404)
    expect(checkStatus).not.toHaveBeenCalled()
  })

  it('still 404s the old token route for the same row at its pre-token (queued) state, unaffected by the new route', async () => {
    const campaign = await seedWinCampaign()
    await service.prisma.peerlyPhoneList.create({
      data: { organizationSlug: WIN_SLUG, campaignId: campaign.id },
    })

    // No token yet, so the token route (keyed on token, not id) can't find it
    // — this is the exact gap the new buildId route exists to close, and
    // confirms the old route's own lookup is untouched by this slice.
    const result = await service.client.get(
      '/v1/p2p/phone-list/no-such-token/status',
      { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
    )

    expect(result.status).toBe(404)
  })
})

describe('P2P phone-list async build (Voter Outreach 2.0 S3b, managed flag gated)', () => {
  beforeEach(() => {
    stubDistrict()
  })

  const ageBuildRow = (buildId: string, minutes: number) =>
    // @updatedAt is client-managed (Prisma always overwrites an explicit
    // value with now()), so a stale claim can only be simulated with a raw
    // write to the underlying column — same trick as
    // outreachRobocallStaging.test.ts's ageStagingRow.
    service.prisma.$executeRaw`
      UPDATE peerly_phone_list
      SET updated_at = ${subMinutes(new Date(), minutes)}
      WHERE id = ${buildId}
    `

  describe('kill switch', () => {
    it('OFF (default/unset): unchanged synchronous S2 behavior — builds and uploads in-request', async () => {
      await seedWinCampaign()
      stubPeopleApi([personPayload()])
      const upload = stubPeerlyUpload()

      const result = await service.client.post(
        '/v1/p2p/phone-list',
        { name: 'Sync default' },
        { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
      )

      expect(result.status).toBe(201)
      expect(result.data).toMatchObject({ token: 'peerly-upload-token' })
      expect(upload).toHaveBeenCalledTimes(1)
      await service.jobs.settle()
      expect(upload).toHaveBeenCalledTimes(1)
      expect(
        await service.prisma.peerlyPhoneList.findFirst({
          where: { token: 'peerly-upload-token' },
        }),
      ).toMatchObject({ buildStatus: 'processing' })
    })

    it('ON: creates the queued row, returns {buildId, token: null} without building in-request, and the p2pPhoneListBuild job builds it', async () => {
      vi.spyOn(
        service.app.get(FeaturesService),
        'isFeatureEnabled',
      ).mockResolvedValue(true)
      await seedWinCampaign()
      stubPeopleApi([personPayload()])
      const upload = stubPeerlyUpload()

      const result = await service.client.post(
        '/v1/p2p/phone-list',
        { name: 'Async accept' },
        { headers: { [ORG_SLUG_HEADER]: WIN_SLUG } },
      )

      expect(result.status).toBe(201)
      expect(result.data).toEqual({
        token: null,
        buildId: expect.any(String),
      })

      const { buildId } = result.data as { buildId: string }
      const row = await service.prisma.peerlyPhoneList.findUnique({
        where: { id: buildId },
      })
      expect(row?.requestSnapshot).toMatchObject({ name: 'Async accept' })

      await service.jobs.settle()

      expect(upload).toHaveBeenCalledTimes(1)
      expect(
        await service.prisma.peerlyPhoneList.findUnique({
          where: { id: buildId },
        }),
      ).toMatchObject({
        buildStatus: 'processing',
        token: 'peerly-upload-token',
        buildAttempts: 1,
      })
    })
  })

  describe('the p2pPhoneListBuild job', () => {
    // Sends the job the way the upload route does, then lets it run.
    const runQueuedBuild = async (buildId: string) => {
      await service.app.get(P2pPhoneListUploadService).enqueueBuild(buildId, 0)
      await service.jobs.settle()
    }

    const createQueuedRow = async (
      campaignId: number,
      snapshot: Record<string, unknown> = { name: 'Queued build' },
      organizationSlug = WIN_SLUG,
    ) =>
      service.prisma.peerlyPhoneList.create({
        data: {
          organizationSlug,
          campaignId,
          requestSnapshot: snapshot,
        },
      })

    it('happy path: queued -> processing, with a token, via the real build+upload', async () => {
      const campaign = await seedWinCampaign()
      stubPeopleApi([personPayload()])
      const upload = stubPeerlyUpload()
      const build = await createQueuedRow(campaign.id)

      await runQueuedBuild(build.id)

      expect(upload).toHaveBeenCalledTimes(1)
      const row = await service.prisma.peerlyPhoneList.findUnique({
        where: { id: build.id },
      })
      expect(row).toMatchObject({
        buildStatus: 'processing',
        token: 'peerly-upload-token',
      })
      expect(
        await service.prisma.peerlyPhoneListRecipient.count({
          where: { peerlyPhoneListId: build.id },
        }),
      ).toBe(1)
    })

    it('checks in while it resolves, so a long build is never reaped', async () => {
      const campaign = await seedWinCampaign()
      const people = Array.from({ length: 10_000 }, (_, i) =>
        personPayload({
          id: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
          cellPhone: `555${String(i).padStart(7, '0')}`,
        }),
      )
      stubPeopleApiPaginated(
        Array.from({ length: 10 }, (_, page) =>
          people.slice(page * 1000, (page + 1) * 1000),
        ),
      )
      stubPeerlyUpload()
      const touch = vi.spyOn(
        service.app.get(PeerlyPhoneListCaptureService),
        'touchBuilding',
      )
      const build = await createQueuedRow(campaign.id)

      await runQueuedBuild(build.id)

      expect(touch).toHaveBeenCalledTimes(1)
      expect(touch).toHaveBeenCalledWith(build.id)
    })

    it('Win SMS hold: caps the uploaded list at the PAID count when the resolved audience grew past the hold', async () => {
      vi.spyOn(
        service.app.get(FeaturesService),
        'isFeatureEnabled',
      ).mockResolvedValue(true)
      const campaign = await seedWinCampaign()
      const build = await createQueuedRow(campaign.id)

      // A paid pre-build send authorized for 2 texts, linked to THIS build.
      const PAID_TEXTS = 2
      const outreach = await service.prisma.outreach.create({
        data: {
          campaignId: campaign.id,
          organizationSlug: WIN_SLUG,
          outreachType: OutreachType.p2p,
          status: OutreachStatus.pending_payment,
        },
      })
      await service.prisma.outreachP2pSms.create({
        data: {
          outreachId: outreach.id,
          peerlyPhoneListId: build.id,
          settleState: P2pSmsSettleState.authorized,
          authorizationIntentId: 'pi_cap_test',
          authorizedAmountInCents: calcTextAmountInCents(PAID_TEXTS),
        },
      })

      // The build now re-resolves the filter and finds FIVE reachable people —
      // more than the hold paid for.
      const people = Array.from({ length: 5 }, (_, i) =>
        personPayload({
          id: `00000000-0000-0000-0000-00000000c0${i}0`,
          cellPhone: `55500000${i}0`,
        }),
      )
      stubPeopleApi(people)
      const upload = stubPeerlyUpload()

      await runQueuedBuild(build.id)

      // The CSV Peerly received carries the header plus EXACTLY the paid count —
      // never the full grown audience. Never oversend.
      const uploadArgs = upload.mock.calls[0]?.[0] as { csvBuffer: Buffer }
      const csvLines = uploadArgs.csvBuffer.toString('utf-8').trim().split('\n')
      expect(csvLines).toHaveLength(1 + PAID_TEXTS)
      // And the captured recipient rows (which materialization reads) match.
      expect(
        await service.prisma.peerlyPhoneListRecipient.count({
          where: { peerlyPhoneListId: build.id },
        }),
      ).toBe(PAID_TEXTS)
    })

    it('Win SMS hold: persistSendCap RATCHETS DOWN — a later higher-priced session never raises the cap above the paid hold', async () => {
      const campaign = await seedWinCampaign()
      const build = await createQueuedRow(campaign.id)
      const capture = service.app.get(PeerlyPhoneListCaptureService)

      // First (paid) session prices 100 texts.
      await capture.persistSendCap(build.id, 100)
      // A later, never-paid session re-prices higher (voter file grew) — must
      // NOT raise the cap above the authorized hold.
      await capture.persistSendCap(build.id, 500)
      let row = await service.prisma.peerlyPhoneList.findUnique({
        where: { id: build.id },
      })
      expect(row?.sendCapTexts).toBe(100)

      // A lower re-price DOES lower it (conservative: never above any session).
      await capture.persistSendCap(build.id, 60)
      row = await service.prisma.peerlyPhoneList.findUnique({
        where: { id: build.id },
      })
      expect(row?.sendCapTexts).toBe(60)
    })

    it('Win SMS hold: the PERSISTED cap binds with the hold linked AFTER the resolve (order-independent)', async () => {
      vi.spyOn(
        service.app.get(FeaturesService),
        'isFeatureEnabled',
      ).mockResolvedValue(true)
      const campaign = await seedWinCampaign()
      const build = await createQueuedRow(campaign.id)

      // The oversend race: NO satellite hold is linked to this build yet (the
      // payment webhook has not landed), but the cap was persisted onto the
      // build at checkout-session creation — 2 paid texts.
      const PAID_TEXTS = 2
      await service.prisma.peerlyPhoneList.update({
        where: { id: build.id },
        data: { sendCapTexts: PAID_TEXTS },
      })

      // The build resolves FIVE reachable people — more than the paid count —
      // while the hold is still unlinked.
      const people = Array.from({ length: 5 }, (_, i) =>
        personPayload({
          id: `00000000-0000-0000-0000-00000000e0${i}0`,
          cellPhone: `55522222${i}0`,
        }),
      )
      stubPeopleApi(people)
      const upload = stubPeerlyUpload()

      await runQueuedBuild(build.id)

      // Capped to the PERSISTED paid count though no satellite hold existed at
      // resolve time — the link can land afterward and nothing oversends.
      const uploadArgs = upload.mock.calls[0]?.[0] as { csvBuffer: Buffer }
      const csvLines = uploadArgs.csvBuffer.toString('utf-8').trim().split('\n')
      expect(csvLines).toHaveLength(1 + PAID_TEXTS)
      expect(
        await service.prisma.peerlyPhoneListRecipient.count({
          where: { peerlyPhoneListId: build.id },
        }),
      ).toBe(PAID_TEXTS)

      // The hold links only NOW (webhook lands after the resolve) — the upload
      // was already capped, so the ordering never mattered.
      const outreach = await service.prisma.outreach.create({
        data: {
          campaignId: campaign.id,
          organizationSlug: WIN_SLUG,
          outreachType: OutreachType.p2p,
          status: OutreachStatus.pending_payment,
        },
      })
      await service.prisma.outreachP2pSms.create({
        data: {
          outreachId: outreach.id,
          peerlyPhoneListId: build.id,
          settleState: P2pSmsSettleState.authorized,
          authorizationIntentId: 'pi_order_indep',
          authorizedAmountInCents: calcTextAmountInCents(PAID_TEXTS),
        },
      })
      expect(upload).toHaveBeenCalledTimes(1)
    })

    it('Win SMS hold: no cap is applied when no hold is authorized for the build (uploads the full audience)', async () => {
      vi.spyOn(
        service.app.get(FeaturesService),
        'isFeatureEnabled',
      ).mockResolvedValue(true)
      const campaign = await seedWinCampaign()
      const build = await createQueuedRow(campaign.id)

      const people = Array.from({ length: 3 }, (_, i) =>
        personPayload({
          id: `00000000-0000-0000-0000-00000000d0${i}0`,
          cellPhone: `55511111${i}0`,
        }),
      )
      stubPeopleApi(people)
      const upload = stubPeerlyUpload()

      await runQueuedBuild(build.id)

      const uploadArgs = upload.mock.calls[0]?.[0] as { csvBuffer: Buffer }
      const csvLines = uploadArgs.csvBuffer.toString('utf-8').trim().split('\n')
      expect(csvLines).toHaveLength(1 + people.length)
      expect(
        await service.prisma.peerlyPhoneListRecipient.count({
          where: { peerlyPhoneListId: build.id },
        }),
      ).toBe(people.length)
    })

    it('two jobs for one build build and upload to Peerly exactly once (claim CAS)', async () => {
      const campaign = await seedWinCampaign()
      stubPeopleApi([personPayload()])
      const upload = stubPeerlyUpload()
      const build = await createQueuedRow(campaign.id)

      // Two keys, so two jobs: the attempt key alone would collapse them.
      const builds = service.app.get(P2pPhoneListUploadService)
      await builds.enqueueBuild(build.id, 0)
      await builds.enqueueBuild(build.id, 1)
      await service.jobs.settle()

      // Both jobs complete — the second's claim misses (count 0) rather than
      // erroring, which is the idempotent-no-op contract.
      expect(upload).toHaveBeenCalledTimes(1)
      expect(
        await service.prisma.peerlyPhoneListRecipient.count({
          where: { peerlyPhoneListId: build.id },
        }),
      ).toBe(1)
    })

    it('a retry that finds a token already stamped skips the Peerly upload entirely', async () => {
      const campaign = await seedWinCampaign()
      stubPeopleApi([personPayload()])
      const upload = stubPeerlyUpload('already-stamped-token')
      // Simulates the crash window: a prior attempt's Peerly upload
      // succeeded and stampBuildToken wrote the token, but the process died
      // before recordUpload wrote the recipients — the reaper reset this row
      // back to `queued` without touching the token.
      const build = await service.prisma.peerlyPhoneList.create({
        data: {
          organizationSlug: WIN_SLUG,
          campaignId: campaign.id,
          token: 'already-stamped-token',
          requestSnapshot: { name: 'Resumed build' },
        },
      })

      await runQueuedBuild(build.id)

      expect(upload).not.toHaveBeenCalled()
      const row = await service.prisma.peerlyPhoneList.findUnique({
        where: { id: build.id },
      })
      expect(row).toMatchObject({
        buildStatus: 'processing',
        token: 'already-stamped-token',
      })
      expect(
        await service.prisma.peerlyPhoneListRecipient.count({
          where: { peerlyPhoneListId: build.id },
        }),
      ).toBe(1)
    })

    it('a permanent failure (no TCR identity) marks the row failed and completes', async () => {
      const campaign = await service.prisma.organization
        .create({
          data: { slug: 'no-tcr-async', ownerId: service.user.id },
        })
        .then(() =>
          service.prisma.campaign.create({
            data: {
              userId: service.user.id,
              slug: 'no-tcr-async-campaign',
              organizationSlug: 'no-tcr-async',
            },
          }),
        )
      const build = await createQueuedRow(
        campaign.id,
        { name: 'Queued build' },
        'no-tcr-async',
      )

      await runQueuedBuild(build.id)

      expect(
        await service.prisma.peerlyPhoneList.findUnique({
          where: { id: build.id },
        }),
      ).toMatchObject({
        buildStatus: 'failed',
        buildError: 'TCR compliance record does not have a Peerly identity ID',
      })
    })

    it('a transient failure (people-db) fails the attempt, leaving the row building for the reaper', async () => {
      const campaign = await seedWinCampaign()
      const findPeople = vi
        .spyOn(service.app.get(VoterQueryService), 'findPeople')
        .mockRejectedValue(new Error('people-db unavailable'))
      const build = await createQueuedRow(campaign.id)

      // The retry's claim misses the `building` row and completes, so
      // nothing dead-letters.
      await runQueuedBuild(build.id)

      const row = await service.prisma.peerlyPhoneList.findUnique({
        where: { id: build.id },
      })
      // Left `building`, not `failed` — a transient fault parks nothing;
      // the stale-building reaper is what retries it.
      expect(row).toMatchObject({ buildStatus: 'building', buildAttempts: 1 })
      expect(findPeople).toHaveBeenCalledTimes(1)
    })

    // pg-boss aborts the job's signal when an attempt passes its 30-minute
    // timeout too, with a reason other than JobShutdownError. A test cannot
    // reach that timeout, so the worker is handed such a signal directly.
    it('a timed-out attempt leaves the row building for the reaper, not queued with no job', async () => {
      const campaign = await seedWinCampaign()
      stubPeopleApi([personPayload()])
      const build = await createQueuedRow(campaign.id)

      await expect(
        service.app.get(P2pPhoneListUploadService).handleQueuedBuild({
          id: 'timed-out-attempt',
          data: { buildId: build.id },
          retryCount: 2,
          retryLimit: 2,
          signal: AbortSignal.abort(new Error('job timed out')),
        }),
      ).rejects.toThrow('job timed out')

      expect(
        await service.prisma.peerlyPhoneList.findUnique({
          where: { id: build.id },
        }),
      ).toMatchObject({ buildStatus: 'building', buildAttempts: 1 })
    })

    it('a Peerly upload failure wrapped as a 502 rebuilds at once instead of waiting for the reaper', async () => {
      const campaign = await seedWinCampaign()
      stubPeopleApi([personPayload()])
      const upload = vi
        .spyOn(service.app.get(PeerlyPhoneListService), 'uploadPhoneList')
        .mockRejectedValueOnce(
          new BadGatewayException(
            'Peerly API error: Failed to upload the file: Request failed with status code 400',
          ),
        )
        .mockResolvedValue('second-attempt-token')
      const build = await createQueuedRow(campaign.id)

      await runQueuedBuild(build.id)

      expect(upload).toHaveBeenCalledTimes(2)
      expect(
        await service.prisma.peerlyPhoneList.findUnique({
          where: { id: build.id },
        }),
      ).toMatchObject({
        buildStatus: 'processing',
        token: 'second-attempt-token',
        buildAttempts: 2,
      })
    })

    // The hand-back sends the next attempt's job while the failing job is
    // still running. Its key names the attempt the claim just counted, so it
    // never matches the running job's key and is never dropped as a
    // duplicate: the build reaches the reaper's job and the stale sweep's
    // as well. A second 502 waits for the reaper, so a short outage does
    // not use up every attempt at once.
    it('rebuilds at once after a 502 from a reaped build, and after the reaper once a second 502 lands', async () => {
      const campaign = await seedWinCampaign()
      stubPeopleApi([personPayload()])
      const gatewayError = () =>
        new BadGatewayException('Peerly API error: upload failed')
      const upload = vi
        .spyOn(service.app.get(PeerlyPhoneListService), 'uploadPhoneList')
        .mockRejectedValueOnce(gatewayError())
        .mockRejectedValueOnce(gatewayError())
        .mockResolvedValue('third-attempt-token')
      // As the stale sweep leaves one: reclaimed after an attempt that died.
      const build = await service.prisma.peerlyPhoneList.create({
        data: {
          organizationSlug: WIN_SLUG,
          campaignId: campaign.id,
          buildStatus: 'building',
          buildAttempts: 0,
          requestSnapshot: { name: 'Reaped build' },
        },
      })
      await ageBuildRow(build.id, 30)

      await service.jobs.runSchedule('p2pPhoneListBuildStaleSweep')

      expect(upload).toHaveBeenCalledTimes(2)
      expect(
        await service.prisma.peerlyPhoneList.findUnique({
          where: { id: build.id },
        }),
      ).toMatchObject({ buildStatus: 'building', buildAttempts: 2 })

      await ageBuildRow(build.id, 30)
      await service.jobs.runSchedule('p2pPhoneListBuildStaleSweep')

      expect(upload).toHaveBeenCalledTimes(3)
      expect(
        await service.prisma.peerlyPhoneList.findUnique({
          where: { id: build.id },
        }),
      ).toMatchObject({
        buildStatus: 'processing',
        token: 'third-attempt-token',
        buildAttempts: 3,
      })
    })

    it('a Peerly upload failure on the last attempt parks the build failed', async () => {
      const campaign = await seedWinCampaign()
      stubPeopleApi([personPayload()])
      vi.spyOn(
        service.app.get(PeerlyPhoneListService),
        'uploadPhoneList',
      ).mockRejectedValue(new BadGatewayException('Peerly API error'))
      const build = await service.prisma.peerlyPhoneList.create({
        data: {
          organizationSlug: WIN_SLUG,
          campaignId: campaign.id,
          buildAttempts: 2,
          requestSnapshot: { name: 'Last attempt' },
        },
      })

      await runQueuedBuild(build.id)

      expect(
        await service.prisma.peerlyPhoneList.findUnique({
          where: { id: build.id },
        }),
      ).toMatchObject({
        buildStatus: 'failed',
        buildError: 'Phone list build exceeded its retry limit',
      })
    })
  })

  describe('stale-building reclaim', () => {
    it('reclaims a stale `building` row and its new job builds it', async () => {
      const campaign = await seedWinCampaign()
      stubPeopleApi([personPayload()])
      const upload = stubPeerlyUpload()
      const build = await service.prisma.peerlyPhoneList.create({
        data: {
          organizationSlug: WIN_SLUG,
          campaignId: campaign.id,
          buildStatus: 'building',
          buildAttempts: 1,
          requestSnapshot: { name: 'Stuck build' },
        },
      })
      await ageBuildRow(build.id, 30)

      await service.jobs.runSchedule('p2pPhoneListBuildStaleSweep')

      expect(upload).toHaveBeenCalledTimes(1)
      expect(
        await service.prisma.peerlyPhoneList.findUnique({
          where: { id: build.id },
        }),
      ).toMatchObject({
        buildStatus: 'processing',
        token: 'peerly-upload-token',
        buildAttempts: 2,
      })
    })

    it('does not touch a `building` row that is still within the stale window', async () => {
      const campaign = await seedWinCampaign()
      const build = await service.prisma.peerlyPhoneList.create({
        data: {
          organizationSlug: WIN_SLUG,
          campaignId: campaign.id,
          buildStatus: 'building',
          requestSnapshot: { name: 'Healthy in-flight build' },
        },
      })
      const upload = stubPeerlyUpload()

      await service.jobs.runSchedule('p2pPhoneListBuildStaleSweep')

      expect(
        await service.prisma.peerlyPhoneList.findUnique({
          where: { id: build.id },
        }),
      ).toMatchObject({ buildStatus: 'building' })
      expect(upload).not.toHaveBeenCalled()
    })

    it('does not reap a long build that has checked in', async () => {
      const campaign = await seedWinCampaign()
      const build = await service.prisma.peerlyPhoneList.create({
        data: {
          organizationSlug: WIN_SLUG,
          campaignId: campaign.id,
          buildStatus: 'building',
          buildAttempts: 1,
          requestSnapshot: { name: 'Long healthy build' },
        },
      })
      await ageBuildRow(build.id, 30)
      await service.app
        .get(PeerlyPhoneListCaptureService)
        .touchBuilding(build.id)
      const upload = stubPeerlyUpload()

      await service.jobs.runSchedule('p2pPhoneListBuildStaleSweep')

      expect(
        await service.prisma.peerlyPhoneList.findUnique({
          where: { id: build.id },
        }),
      ).toMatchObject({ buildStatus: 'building' })
      expect(upload).not.toHaveBeenCalled()
    })

    it('fails a stale row permanently once it has exceeded its retry budget', async () => {
      const campaign = await seedWinCampaign()
      const build = await service.prisma.peerlyPhoneList.create({
        data: {
          organizationSlug: WIN_SLUG,
          campaignId: campaign.id,
          buildStatus: 'building',
          buildAttempts: 3,
          requestSnapshot: { name: 'Exhausted build' },
        },
      })
      await ageBuildRow(build.id, 30)
      const upload = stubPeerlyUpload()

      await service.jobs.runSchedule('p2pPhoneListBuildStaleSweep')

      expect(
        await service.prisma.peerlyPhoneList.findUnique({
          where: { id: build.id },
        }),
      ).toMatchObject({ buildStatus: 'failed' })
      expect(upload).not.toHaveBeenCalled()
    })
  })
})

describe('P2P phone-list server-side build finisher (p2pPhoneListFinishSweep)', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  // @updatedAt is client-managed, so a stranded (idle past the stale floor)
  // row can only be simulated with a raw write to the underlying column —
  // same trick as the async-build suite's ageBuildRow above.
  const ageProcessingRow = (buildId: string, minutes: number) =>
    service.prisma.$executeRaw`
      UPDATE peerly_phone_list
      SET updated_at = ${subMinutes(new Date(), minutes)}
      WHERE id = ${buildId}
    `

  const createStrandedBuild = async (
    campaignId: number,
    token: string,
    overrides: Record<string, unknown> = {},
  ) => {
    const build = await service.prisma.peerlyPhoneList.create({
      data: {
        organizationSlug: WIN_SLUG,
        campaignId,
        token,
        buildStatus: 'processing',
        ...overrides,
      },
    })
    // Older than the 10-minute finish-stale floor: the browser poll has
    // stopped (tab closed), which is the stranded case the finisher exists for.
    await ageProcessingRow(build.id, 20)
    return build
  }

  it('advances a processing build to ready — stamping the stable leads_loaded list id — with no browser poll', async () => {
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'prod')
    const campaign = await seedWinCampaign()
    const build = await createStrandedBuild(campaign.id, 'finish-token')
    vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'checkPhoneListStatus',
    ).mockResolvedValue({
      Data: { list_state: 'ACTIVE', list_id: 999 },
    } as never)
    // leads_supplied === leads_loaded: fully loaded, so it stabilizes on the
    // first ACTIVE read exactly like the browser route's fast path.
    vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'getPhoneListDetails',
    ).mockResolvedValue({ leads_loaded: 25, leads_supplied: 25 } as never)

    await service.jobs.runSchedule('p2pPhoneListFinishSweep')

    expect(
      await service.prisma.peerlyPhoneList.findUnique({
        where: { id: build.id },
      }),
    ).toMatchObject({
      peerlyListId: 999,
      buildStatus: 'ready',
      leadsLoaded: 25,
    })
  })

  it('leaves a still-loading list processing, then stamps ready once it reads the same leads_loaded twice', async () => {
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'prod')
    const campaign = await seedWinCampaign()
    const build = await createStrandedBuild(campaign.id, 'climbing-token')
    vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'checkPhoneListStatus',
    ).mockResolvedValue({
      Data: { list_state: 'ACTIVE', list_id: 888 },
    } as never)
    // Never equal to leads_supplied (500), so the only route to ready is two
    // consecutive equal reads across sweeps — never the fast path.
    const getDetails = vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'getPhoneListDetails',
    )

    getDetails.mockResolvedValueOnce({
      leads_loaded: 300,
      leads_supplied: 500,
    } as never)
    await service.jobs.runSchedule('p2pPhoneListFinishSweep')
    expect(
      await service.prisma.peerlyPhoneList.findUnique({
        where: { id: build.id },
      }),
    ).toMatchObject({ peerlyListId: null, buildStatus: 'processing' })

    // The unstable read wrote lastSeenLeadsLoaded, bumping updatedAt — which
    // self-throttles the finisher: the row drops back out of the stale window
    // until it ages again. Re-age it to model the next window elapsing.
    await ageProcessingRow(build.id, 20)

    // Same value as the previous sweep's reading — stable now, so it stamps.
    getDetails.mockResolvedValueOnce({
      leads_loaded: 300,
      leads_supplied: 500,
    } as never)
    await service.jobs.runSchedule('p2pPhoneListFinishSweep')
    expect(
      await service.prisma.peerlyPhoneList.findUnique({
        where: { id: build.id },
      }),
    ).toMatchObject({ peerlyListId: 888, buildStatus: 'ready' })
  })

  it('leaves a not-yet-ACTIVE list processing without reading details', async () => {
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'prod')
    const campaign = await seedWinCampaign()
    const build = await createStrandedBuild(campaign.id, 'pending-token')
    vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'checkPhoneListStatus',
    ).mockResolvedValue({
      Data: { list_state: 'PROCESSING' },
    } as never)
    const getDetails = vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'getPhoneListDetails',
    )

    await service.jobs.runSchedule('p2pPhoneListFinishSweep')

    expect(getDetails).not.toHaveBeenCalled()
    expect(
      await service.prisma.peerlyPhoneList.findUnique({
        where: { id: build.id },
      }),
    ).toMatchObject({ peerlyListId: null, buildStatus: 'processing' })
  })

  it('leaves a fresh processing row alone — never races a browser poll inside the stale window', async () => {
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'prod')
    const campaign = await seedWinCampaign()
    // A brand-new processing row (updatedAt = now) is inside the stale floor:
    // the candidate's browser could still be polling it, so the finisher must
    // skip it rather than issue a competing Peerly read.
    const build = await service.prisma.peerlyPhoneList.create({
      data: {
        organizationSlug: WIN_SLUG,
        campaignId: campaign.id,
        token: 'fresh-token',
        buildStatus: 'processing',
      },
    })
    const checkStatus = vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'checkPhoneListStatus',
    )

    await service.jobs.runSchedule('p2pPhoneListFinishSweep')

    expect(checkStatus).not.toHaveBeenCalled()
    expect(
      await service.prisma.peerlyPhoneList.findUnique({
        where: { id: build.id },
      }),
    ).toMatchObject({ peerlyListId: null, buildStatus: 'processing' })
  })

  it('runs on dev — advances a stranded build to ready (sendless dev validation needs it)', async () => {
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'dev')
    const campaign = await seedWinCampaign()
    const build = await createStrandedBuild(campaign.id, 'dev-token')
    vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'checkPhoneListStatus',
    ).mockResolvedValue({
      Data: { list_state: 'ACTIVE', list_id: 123 },
    } as never)
    vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'getPhoneListDetails',
    ).mockResolvedValue({ leads_loaded: 7, leads_supplied: 7 } as never)

    await service.jobs.runSchedule('p2pPhoneListFinishSweep')

    expect(
      await service.prisma.peerlyPhoneList.findUnique({
        where: { id: build.id },
      }),
    ).toMatchObject({ peerlyListId: 123, buildStatus: 'ready' })
  })

  it('is a no-op on a preview stack — never touches Peerly off the dev/prod allowlist', async () => {
    // Every PR-preview stack reports `preview` at once; an ungated vendor
    // sweep would fire ~25 identical passes against one shared Peerly budget.
    vi.stubEnv('OTEL_SERVICE_ENVIRONMENT', 'preview')
    const campaign = await seedWinCampaign()
    const build = await createStrandedBuild(campaign.id, 'preview-token')
    const checkStatus = vi.spyOn(
      service.app.get(PeerlyPhoneListService),
      'checkPhoneListStatus',
    )

    await service.jobs.runSchedule('p2pPhoneListFinishSweep')

    expect(checkStatus).not.toHaveBeenCalled()
    expect(
      await service.prisma.peerlyPhoneList.findUnique({
        where: { id: build.id },
      }),
    ).toMatchObject({ peerlyListId: null, buildStatus: 'processing' })
  })
})
