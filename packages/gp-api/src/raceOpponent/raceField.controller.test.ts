import { useTestService } from '@/test-service'
import { CandidaciesService } from '@/electionDb/candidacies/candidacies.service'
import { describe, expect, it, vi } from 'vitest'

const service = useTestService()

const SLUG = 'campaign-field'
const ORG_SLUG_HEADER = 'X-Organization-Slug'
const FIELD_PATH = '/v1/campaigns/mine/race-opponent/field'
const RACE_HASH = 'race-hash-field'
const RACE_UUID = 'a22a8f67-0573-d50c-3d7c-05656fd8e746'
const OWN_PERSON_ID = '11111111-1111-4111-8111-111111111111'

const seedCampaign = async (opts: { isPro: boolean; raceId?: string }) => {
  await service.prisma.organization.create({
    data: { slug: SLUG, ownerId: service.user.id },
  })
  return service.prisma.campaign.create({
    data: {
      userId: service.user.id,
      slug: `${SLUG}-campaign`,
      organizationSlug: SLUG,
      isPro: opts.isPro,
      ...(opts.raceId ? { details: { raceId: opts.raceId } } : {}),
    },
  })
}

const candidacy = (
  firstName: string,
  lastName: string,
  extra: Partial<{
    gpCandidateId: string | null
    personId: string | null
    party: string | null
    isIncumbent: boolean | null
  }> = {},
) => ({
  gpCandidateId: null,
  personId: null,
  party: null,
  isIncumbent: null,
  firstName,
  lastName,
  ...extra,
})

const stubField = (rows: ReturnType<typeof candidacy>[]) =>
  vi
    .spyOn(service.app.get(CandidaciesService), 'findFieldByRace')
    .mockResolvedValue(rows)

const getField = () =>
  service.client.get(FIELD_PATH, {
    headers: { [ORG_SLUG_HEADER]: SLUG },
  })

describe('GET /v1/campaigns/mine/race-opponent/field', () => {
  it('serves a free campaign the other filings, incumbent first', async () => {
    await seedCampaign({ isPro: false, raceId: RACE_HASH })
    const findField = stubField([
      candidacy('Priya', 'Shah', { party: 'Nonpartisan', isIncumbent: false }),
      candidacy('Marcus', 'Webb', { party: 'Nonpartisan', isIncumbent: true }),
    ])

    const result = await getField()

    expect(result.status).toBe(200)
    expect(findField).toHaveBeenCalledWith({ brHashId: RACE_HASH })
    expect(result.data).toEqual({
      candidates: [
        { name: 'Marcus Webb', party: 'Nonpartisan', isIncumbent: true },
        { name: 'Priya Shah', party: 'Nonpartisan', isIncumbent: false },
      ],
    })
  })

  it('looks the race up by its own id when the campaign stores one', async () => {
    await seedCampaign({ isPro: false, raceId: RACE_UUID })
    const findField = stubField([candidacy('Ray', 'Delgado')])

    const result = await getField()

    expect(findField).toHaveBeenCalledWith({ id: RACE_UUID })
    expect(result.data).toEqual({
      candidates: [{ name: 'Ray Delgado', party: null, isIncumbent: null }],
    })
  })

  it('leaves out the candidate by person id when the user has one', async () => {
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { personId: OWN_PERSON_ID },
    })
    await seedCampaign({ isPro: false, raceId: RACE_HASH })
    stubField([
      candidacy('Johnny', 'Goodparty', { gpCandidateId: OWN_PERSON_ID }),
      candidacy('Ray', 'Delgado'),
    ])

    const result = await getField()

    expect(result.data).toEqual({
      candidates: [{ name: 'Ray Delgado', party: null, isIncumbent: null }],
    })
  })

  it('leaves out the candidate by the candidacy person id too', async () => {
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { personId: OWN_PERSON_ID },
    })
    await seedCampaign({ isPro: false, raceId: RACE_HASH })
    stubField([
      candidacy('Johnny', 'Goodparty', { personId: OWN_PERSON_ID }),
      candidacy('Ray', 'Delgado'),
    ])

    const result = await getField()

    expect(result.data).toEqual({
      candidates: [{ name: 'Ray Delgado', party: null, isIncumbent: null }],
    })
  })

  it('keeps a namesake when the person id says it is someone else', async () => {
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { personId: OWN_PERSON_ID },
    })
    await seedCampaign({ isPro: false, raceId: RACE_HASH })
    stubField([
      candidacy('Johnny', 'Goodparty', {
        gpCandidateId: '22222222-2222-4222-8222-222222222222',
      }),
    ])

    const result = await getField()

    expect(result.data).toEqual({
      candidates: [
        { name: 'Johnny Goodparty', party: null, isIncumbent: null },
      ],
    })
  })

  it('falls back to the name while the user has no person id', async () => {
    await seedCampaign({ isPro: false, raceId: RACE_HASH })
    stubField([candidacy('JOHNNY', 'Goodparty'), candidacy('Ray', 'Delgado')])

    const result = await getField()

    expect(result.data).toEqual({
      candidates: [{ name: 'Ray Delgado', party: null, isIncumbent: null }],
    })
  })

  it('returns no candidates without reading the election db when the campaign has no race', async () => {
    await seedCampaign({ isPro: false })
    const findField = stubField([candidacy('Ray', 'Delgado')])

    const result = await getField()

    expect(result.status).toBe(200)
    expect(result.data).toEqual({ candidates: [] })
    expect(findField).not.toHaveBeenCalled()
  })

  it('answers a Pro campaign too', async () => {
    await seedCampaign({ isPro: true, raceId: RACE_HASH })
    stubField([candidacy('Ray', 'Delgado')])

    const result = await getField()

    expect(result.status).toBe(200)
    expect(result.data).toEqual({
      candidates: [{ name: 'Ray Delgado', party: null, isIncumbent: null }],
    })
  })
})
