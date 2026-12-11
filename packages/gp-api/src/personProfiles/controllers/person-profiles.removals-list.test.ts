import { useTestService } from '@/test-service'
import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import {
  AUTH_PROVIDER_TOKEN,
  AuthProvider,
} from '@/authentication/interfaces/auth-provider.interface'
import { PersonLookupService } from '../services/person-lookup.service'

const service = useTestService()

const ACTIVE_PERSON_ID = '33333333-3333-4333-8333-333333333333'
const CLEARED_PERSON_ID = '44444444-4444-4444-8444-444444444444'

const REMOVALS = '/v1/person-profiles/removals'

const OPERATOR = 'ops@goodparty.org'

// The removal routes are M2M-only now; this makes the client a machine.
const promoteToAdmin = () => {
  vi.spyOn(
    service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
    'verifyM2MToken',
  ).mockResolvedValue({ id: 'mt_test', subject: 'mch_gp_admin' })
  service.client.defaults.headers.Authorization = 'Bearer mt_test'
}

const dropMachineBearer = () => {
  delete service.client.defaults.headers.Authorization
}

const seedRemoval = (
  personId: string,
  overrides: { note?: string; clearedAt?: Date } = {},
) =>
  service.prisma.personProfileRemoval.create({
    data: {
      personId,
      appliedBy: OPERATOR,
      note: overrides.note ?? null,
      clearedAt: overrides.clearedAt ?? null,
      clearedBy: overrides.clearedAt ? OPERATOR : null,
    },
  })

const list = (params?: { includeCleared: boolean }) =>
  service.client.get(REMOVALS, { params })

describe('GET /v1/person-profiles/removals', () => {
  // election-api resolves the name/URL the log is read by; stub that seam so
  // every test either exercises the enrichment deliberately or leaves it empty,
  // never over the network.
  let identitiesSpy: MockInstance<PersonLookupService['resolveIdentities']>

  const stubIdentities = (
    identities: Map<
      string,
      { fullName: string | null; profileUrl: string | null }
    > = new Map(),
  ) => {
    identitiesSpy = vi
      .spyOn(service.app.get(PersonLookupService), 'resolveIdentities')
      .mockResolvedValue(identities)
    return identitiesSpy
  }

  // Restore only this spy: the harness installs its own mocks to authenticate
  // the test client, and a blanket restore logs every later request out.
  afterEach(() => {
    identitiesSpy?.mockRestore()
    dropMachineBearer()
  })

  it('refuses a non-admin caller', async () => {
    stubIdentities()
    // This is the only removal shape carrying the ops note, which is free text
    // an operator typed about a privacy request and can quote the subject.
    await seedRemoval(ACTIVE_PERSON_ID, { note: 'court order re: J. Rivera' })

    const res = await list()

    expect(res.status).toBe(403)
  })

  it('returns the actor and note for an active takedown', async () => {
    await promoteToAdmin()
    stubIdentities()
    await seedRemoval(ACTIVE_PERSON_ID, { note: 'CA privacy request' })

    const res = await list()

    expect(res.status).toBe(200)
    expect(res.data).toHaveLength(1)
    expect(res.data[0]).toMatchObject({
      personId: ACTIVE_PERSON_ID,
      note: 'CA privacy request',
      appliedBy: OPERATOR,
      clearedAt: null,
      clearedBy: null,
    })
  })

  it('hides reverted takedowns unless they are asked for', async () => {
    await promoteToAdmin()
    stubIdentities()
    await seedRemoval(ACTIVE_PERSON_ID)
    await seedRemoval(CLEARED_PERSON_ID, { clearedAt: new Date() })

    const active = await list()
    expect(active.status).toBe(200)
    expect(active.data).toHaveLength(1)
    expect(active.data[0].personId).toBe(ACTIVE_PERSON_ID)

    const all = await list({ includeCleared: true })
    expect(all.status).toBe(200)
    expect(all.data).toHaveLength(2)
  })

  it('sorts active takedowns ahead of reverted ones', async () => {
    await promoteToAdmin()
    stubIdentities()
    // Seed the cleared row first so recency alone would put the active one
    // last: Postgres sorts NULLs last on ASC, which would bury exactly the
    // rows an operator opens this screen to act on.
    await seedRemoval(CLEARED_PERSON_ID, { clearedAt: new Date() })
    await seedRemoval(ACTIVE_PERSON_ID)

    const res = await list({ includeCleared: true })

    expect(res.status).toBe(200)
    expect(res.data.map((row: { personId: string }) => row.personId)).toEqual([
      ACTIVE_PERSON_ID,
      CLEARED_PERSON_ID,
    ])
  })

  it('records who reverted a takedown', async () => {
    await promoteToAdmin()
    stubIdentities()
    await seedRemoval(ACTIVE_PERSON_ID)

    const cleared = await service.client.delete(REMOVALS, {
      data: { personId: ACTIVE_PERSON_ID, clearedBy: 'privacy@goodparty.org' },
    })
    expect(cleared.status).toBe(200)

    const res = await list({ includeCleared: true })

    expect(res.data).toHaveLength(1)
    expect(res.data[0].clearedBy).toBe('privacy@goodparty.org')
    expect(res.data[0].clearedAt).not.toBeNull()
    // The revert preserves who applied it — losing that would defeat the
    // paper trail this table exists to keep.
    expect(res.data[0].appliedBy).toBe(OPERATOR)
  })

  it('rejects a write that names no operator', async () => {
    await promoteToAdmin()
    stubIdentities()

    const res = await service.client.post(REMOVALS, {
      personId: ACTIVE_PERSON_ID,
    })

    expect(res.status).toBe(400)
    expect(
      await service.prisma.personProfileRemoval.count({
        where: { personId: ACTIVE_PERSON_ID },
      }),
    ).toBe(0)
  })

  it('is idempotent when a clear is double-submitted', async () => {
    await promoteToAdmin()
    stubIdentities()
    await seedRemoval(ACTIVE_PERSON_ID)

    const body = { personId: ACTIVE_PERSON_ID, clearedBy: OPERATOR }
    const first = await service.client.delete(REMOVALS, { data: body })
    const second = await service.client.delete(REMOVALS, { data: body })

    expect(first.status).toBe(200)
    expect(second.status).toBe(200)

    const res = await list({ includeCleared: true })
    expect(res.data).toHaveLength(1)
  })

  it('shows the name and public URL of the page that is down', async () => {
    await promoteToAdmin()
    // The stored row is a bare UUID. An operator reviewing the log has to be
    // able to tell whose page it is and open it, or they cannot check whether
    // the takedown did what the request asked.
    stubIdentities(
      new Map([
        [
          ACTIVE_PERSON_ID,
          {
            fullName: 'Jordan Reyes',
            profileUrl: 'https://goodparty.org/people/jordan-reyes-33333333',
          },
        ],
      ]),
    )
    await seedRemoval(ACTIVE_PERSON_ID)

    const res = await list()

    expect(res.status).toBe(200)
    expect(res.data[0]).toMatchObject({
      personId: ACTIVE_PERSON_ID,
      fullName: 'Jordan Reyes',
      profileUrl: 'https://goodparty.org/people/jordan-reyes-33333333',
    })
  })

  it('still lists a takedown whose identity cannot be resolved', async () => {
    await promoteToAdmin()
    // election-api is a separate service. Losing the nicety of a name must not
    // hide an active takedown from the only screen that shows them.
    stubIdentities(new Map())
    await seedRemoval(ACTIVE_PERSON_ID)

    const res = await list()

    expect(res.status).toBe(200)
    expect(res.data[0]).toMatchObject({
      personId: ACTIVE_PERSON_ID,
      fullName: null,
      profileUrl: null,
    })
  })
})

describe('GET /v1/person-profiles/removals/lookup', () => {
  const LOOKUP = `${REMOVALS}/lookup`
  const SLUG = 'jordan-reyes-a1b2c3d4'

  const subject = {
    personId: ACTIVE_PERSON_ID,
    fullName: 'Jordan Reyes',
    state: 'CA',
    office: 'City Council Member',
  }

  // election-api is a separate service, so the outbound call is stubbed at the
  // seam and everything this side of it — guard, query parsing, 404 mapping,
  // response schema — runs for real.
  let lookupSpy: MockInstance<PersonLookupService['lookup']>

  const stubLookup = () => {
    lookupSpy = vi.spyOn(service.app.get(PersonLookupService), 'lookup')
    return lookupSpy
  }

  // Restore only this spy: the harness installs its own mocks to authenticate
  // the test client, and a blanket restore logs every later request out.
  afterEach(() => {
    lookupSpy?.mockRestore()
  })

  it('refuses a non-admin caller', async () => {
    const lookup = stubLookup().mockResolvedValue(subject)

    const res = await service.client.get(LOOKUP, { params: { q: SLUG } })

    expect(res.status).toBe(403)
    // A guard that ran too late would still have resolved the identity.
    expect(lookup).not.toHaveBeenCalled()
  })

  it('resolves the pasted slug to the identity the operator confirms', async () => {
    await promoteToAdmin()
    const lookup = stubLookup().mockResolvedValue(subject)

    const res = await service.client.get(LOOKUP, { params: { q: SLUG } })

    expect(res.status).toBe(200)
    expect(lookup).toHaveBeenCalledWith(SLUG)
    expect(res.data).toEqual(subject)
  })

  it('404s when the slug matches nobody', async () => {
    await promoteToAdmin()
    // A typo must not read as an outage, and it must never fall through to a
    // takedown against an empty confirmation.
    stubLookup().mockResolvedValue(null)

    const res = await service.client.get(LOOKUP, { params: { q: SLUG } })

    expect(res.status).toBe(404)
  })

  it('rejects a lookup with no query', async () => {
    await promoteToAdmin()
    const lookup = stubLookup().mockResolvedValue(subject)

    const res = await service.client.get(LOOKUP)

    expect(res.status).toBe(400)
    expect(lookup).not.toHaveBeenCalled()
  })
})
