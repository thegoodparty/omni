import { useTestService } from '@/test-service'
import { ContactsService } from '@/contacts/services/contacts.service'
import type { PersonOutput } from '@/contacts/schemas/person.schema'
import { ContactInteractionTextService } from '@/contactInteraction/services/contactInteractionText.service'
import { VoterQueryService } from '@/peopleDb/services/voterQuery.service'
import { subDays } from 'date-fns'
import { describe, expect, it, vi } from 'vitest'

const service = useTestService()

const ORG_SLUG_HEADER = 'X-Organization-Slug'
const SLUG = 'win-opt-out-list'
const headers = { [ORG_SLUG_HEADER]: SLUG }
const DISTRICT_ID = '20000000-0000-0000-0000-000000000000'

const OLDER = '00000000-0000-0000-0000-0000000000a1'
const NEWER = '00000000-0000-0000-0000-0000000000a2'
const GONE = '00000000-0000-0000-0000-0000000000a3'

const seedWinOrg = async (isPro = true) => {
  await service.prisma.organization.create({
    data: { slug: SLUG, ownerId: service.user.id },
  })
  await service.prisma.campaign.create({
    data: {
      userId: service.user.id,
      slug: `${SLUG}-campaign`,
      organizationSlug: SLUG,
      isPro,
    },
  })
}

const stubDistrict = () =>
  vi
    .spyOn(service.app.get(ContactsService), 'resolveEligibleDistrict')
    .mockResolvedValue({
      districtId: DISTRICT_ID,
      dataset: { base: 'voters' },
    } as never)

const stubPeople = (people: Record<string, unknown>[]) =>
  vi.spyOn(service.app.get(VoterQueryService), 'findPeople').mockResolvedValue({
    people,
    pagination: { totalResults: people.length, hasNextPage: false },
  } as never)

const optOut = (personId: string, optedOutAt: Date) =>
  service.app.get(ContactInteractionTextService).create({
    organizationSlug: SLUG,
    personId,
    occurredAt: optedOutAt,
    optedOutAt,
    manual: true,
  })

describe('GET /v1/contacts/opt-outs', () => {
  it('pages the opt-out list newest first with names and phones', async () => {
    await seedWinOrg()
    await optOut(OLDER, subDays(new Date(), 2))
    await optOut(NEWER, subDays(new Date(), 1))
    stubDistrict()
    const findPeople = stubPeople([
      { id: OLDER, firstName: 'Ada', lastName: 'Old', cellPhone: '5550001' },
      { id: NEWER, firstName: 'Bo', lastName: 'New', cellPhone: null },
    ])

    const first = await service.client.get('/v1/contacts/opt-outs', {
      headers,
      params: { resultsPerPage: 1 },
    })

    expect(first.status).toBe(200)
    expect(first.data.total).toBe(2)
    expect(first.data.people).toEqual([
      expect.objectContaining({
        personId: NEWER,
        firstName: 'Bo',
        lastName: 'New',
        cellPhone: null,
      }),
    ])
    expect(
      findPeople.mock.calls[0]?.[0].filters?.filterOperators?.id,
    ).toMatchObject({ operator: 'in', values: [NEWER] })

    const second = await service.client.get('/v1/contacts/opt-outs', {
      headers,
      params: { resultsPerPage: 1, page: 2 },
    })
    expect(
      second.data.people.map((p: { personId: string }) => p.personId),
    ).toEqual([OLDER])
  })

  it('lists a person once however many times they opted out', async () => {
    await seedWinOrg()
    await optOut(OLDER, subDays(new Date(), 3))
    await optOut(OLDER, subDays(new Date(), 1))
    stubDistrict()
    stubPeople([{ id: OLDER, firstName: 'Ada', lastName: 'Old' }])

    const result = await service.client.get('/v1/contacts/opt-outs', {
      headers,
    })

    expect(result.data.total).toBe(1)
    expect(result.data.people).toHaveLength(1)
  })

  it('keeps a person the voter data no longer has, unnamed', async () => {
    await seedWinOrg()
    await optOut(GONE, new Date())
    stubDistrict()
    stubPeople([])

    const result = await service.client.get('/v1/contacts/opt-outs', {
      headers,
    })

    expect(result.data.people).toEqual([
      expect.objectContaining({
        personId: GONE,
        firstName: null,
        lastName: null,
        cellPhone: null,
      }),
    ])
  })

  it('narrows to the given people, so a search can mark who is on it', async () => {
    await seedWinOrg()
    await optOut(OLDER, new Date())
    stubDistrict()
    stubPeople([{ id: OLDER, firstName: 'Ada', lastName: 'Old' }])

    const result = await service.client.get('/v1/contacts/opt-outs', {
      headers,
      params: { personIds: `${OLDER},${NEWER}` },
    })

    expect(result.data.total).toBe(1)
    expect(result.data.people[0].personId).toBe(OLDER)
  })

  it('returns an empty list without reading voter data', async () => {
    await seedWinOrg()
    const findPeople = stubPeople([])

    const result = await service.client.get('/v1/contacts/opt-outs', {
      headers,
    })

    expect(result.data).toEqual({ people: [], total: 0 })
    expect(findPeople).not.toHaveBeenCalled()
  })

  it('includes someone added through the interactions route', async () => {
    await seedWinOrg()
    vi.spyOn(service.app.get(ContactsService), 'findPerson').mockResolvedValue({
      id: NEWER,
    } as PersonOutput)
    const add = await service.client.post(
      `/v1/contacts/${NEWER}/interactions`,
      { channel: 'text', outcome: 'opted_out' },
      { headers },
    )
    expect(add.status).toBe(201)
    stubDistrict()
    stubPeople([{ id: NEWER, firstName: 'Bo', lastName: 'New' }])

    const result = await service.client.get('/v1/contacts/opt-outs', {
      headers,
    })

    expect(result.data.people[0]).toMatchObject({ personId: NEWER })
  })

  it('403s a campaign without Pro', async () => {
    await seedWinOrg(false)

    const result = await service.client.get('/v1/contacts/opt-outs', {
      headers,
    })

    expect(result.status).toBe(403)
  })

  it('400s a page size past the cap', async () => {
    await seedWinOrg()

    const result = await service.client.get('/v1/contacts/opt-outs', {
      headers,
      params: { resultsPerPage: 51 },
    })

    expect(result.status).toBe(400)
  })
})
