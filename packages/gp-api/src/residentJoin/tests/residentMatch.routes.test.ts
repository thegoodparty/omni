import { randomUUID } from 'crypto'
import { v7 as uuidv7 } from 'uuid'
import { useTestService } from '@/test-service'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  ManagedCivicPanelStatus,
  OrganizationRole,
} from '../../generated/prisma'
import { FeaturesService } from '@/features/services/features.service'
import { ResidentMatchRateLimitGuard } from '../guards/residentMatchRateLimit.guard'
import { ResidentJoinService } from '../services/residentJoin.service'
import { VoterQueryService } from '@/peopleDb/services/voterQuery.service'
import type {
  ContactUploadMatchCandidateRow,
  FirstNameMatch,
} from '@/peopleDb/databricks/contactUploadMatchSql.util'

// The one path that reaches `record()`'s unique-constraint catch is a minted
// id another account already holds, and the mint is a uuid v7. `spy: true`
// keeps the real implementation for every other test in this file.
vi.mock('uuid', { spy: true })

const service = useTestService()

const PERSON_A = '0a0a0a0a-0000-4000-8000-00000000000a'
const PERSON_B = '0b0b0b0b-0000-4000-8000-00000000000b'

const pinFlag = (enabled: boolean) => {
  const spy = vi
    .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
    .mockResolvedValue(enabled)
  onTestFinished(() => spy.mockRestore())
  return spy
}

let seq = 0
const nextSlug = (label: string) => `${label}-${++seq}-${Date.now()}`

// A Serve office with an approved panel, plus the caller holding a `resident`
// row on it: the full gate the match step answers to.
const asResident = async () => {
  pinFlag(true)
  const slug = `eo-${nextSlug('resident-match')}`
  const owner = await service.prisma.user.create({
    data: {
      clerkId: `user_${randomUUID()}`,
      email: `${slug}@example.com`,
      firstName: 'Dana',
      lastName: 'Okafor',
    },
  })
  await service.prisma.organization.create({
    data: {
      slug,
      ownerId: owner.id,
      customPositionName: 'City Council',
      overrideDistrictId: '635757db-0000-4000-8000-000000000000',
    },
  })
  await service.prisma.electedOffice.create({
    data: { userId: owner.id, organizationSlug: slug },
  })
  await service.prisma.managedCivicPanel.create({
    data: {
      organizationSlug: slug,
      status: ManagedCivicPanelStatus.building,
      inviteMessage: 'Reply JOIN to hear from me.',
      consentVersion: 'v1',
      approvedAt: new Date(),
      goalMembers: 100,
    },
  })
  await service.prisma.organizationMembership.create({
    data: {
      organizationSlug: slug,
      userId: service.user.id,
      role: OrganizationRole.resident,
    },
  })
  return slug
}

const writeAddress = (officeSlug: string, patch = {}) =>
  service.client.put('/v1/resident-join/profile', {
    officeSlug,
    addressLine1: '123 Oak St',
    city: 'Grand Rapids',
    state: 'MI',
    zip: '49503',
    consentVersion: 'v1',
    ...patch,
  })

const match = (officeSlug: string, body = {}) =>
  service.client.post(
    '/v1/resident-join/match',
    { officeSlug, ...body },
    { validateStatus: () => true },
  )

const candidate = (
  personId: string,
  patch: Partial<ContactUploadMatchCandidateRow> = {},
): ContactUploadMatchCandidateRow => ({
  rowIndex: 0,
  personId,
  firstNameMatch: 'exact' as FirstNameMatch,
  phoneAgrees: false,
  addressAgrees: true,
  candidateCount: 1,
  ...patch,
})

// The match statement and the read-back of the person are both Databricks
// reads; neither runs in this suite. The read-back answers from the same id
// the mocked statement offered.
const mockCandidates = (rows: ContactUploadMatchCandidateRow[]) => {
  const spy = vi
    .spyOn(service.app.get(VoterQueryService), 'matchContactUploadRows')
    .mockResolvedValue(rows)
  onTestFinished(() => spy.mockRestore())
  return spy
}

const mockPeople = (
  people: Array<{ id: string; firstName: string; lastName: string }>,
) => {
  const spy = vi
    .spyOn(service.app.get(VoterQueryService), 'findPeople')
    .mockResolvedValue({
      people: people.map((person) => ({
        ...person,
        age: 41,
        address: { line1: '123 Oak St', city: 'Grand Rapids', zip: '49503' },
      })),
      pagination: {
        totalResults: people.length,
        currentPage: 1,
        pageSize: people.length,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    } as unknown as Awaited<ReturnType<VoterQueryService['findPeople']>>)
  onTestFinished(() => spy.mockRestore())
  return spy
}

// The caller's own name is what the engine gates on, so a suite that cares
// about the gate sets it rather than inheriting the fixture's.
const nameCaller = async (firstName: string, lastName: string) => {
  await service.prisma.user.update({
    where: { id: service.user.id },
    data: { firstName, lastName },
  })
}

const residentPersonId = async () => {
  const row = await service.prisma.user.findUniqueOrThrow({
    where: { id: service.user.id },
    select: { residentPersonId: true },
  })
  return row.residentPersonId
}

// A resident who has answered the address and is looking at one candidate.
const matchWithCandidate = async (officeSlug: string) => {
  mockCandidates([candidate(PERSON_A)])
  mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])
  const { data } = await match(officeSlug)
  return data
}

describe('POST /v1/resident-join/match', () => {
  // The route is metered per account, and every test here authenticates as the
  // same seeded user, so each test starts by handing that account a fresh
  // budget. The limit itself is covered once, at the end of this block.
  beforeEach(() => {
    const guard = service.app.get(ResidentMatchRateLimitGuard)
    ;(guard as unknown as { buckets: Map<string, unknown> }).buckets.clear()
  })

  it('shows the one strong candidate and records nothing until the resident answers', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([candidate(PERSON_A)])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])

    const res = await match(slug)

    expect(res.status).toBe(200)
    expect(res.data).toMatchObject({
      outcome: 'verified',
      residentPersonId: null,
      // Shown, but not claimable until a second channel can corroborate it.
      confirmable: false,
      candidate: {
        personId: PERSON_A,
        firstName: 'Jane',
        lastName: 'Doe',
        age: 41,
      },
      match: {
        nameAgrees: true,
        addressAgrees: true,
        phoneAgrees: false,
        matchedOn: 'name_and_address',
      },
    })
    expect(await residentPersonId()).toBeNull()
  })

  it('asks about a weaker candidate rather than minting a second person', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([
      candidate(PERSON_A, { addressAgrees: false, firstNameMatch: 'prefix' }),
    ])
    mockPeople([{ id: PERSON_A, firstName: 'Janet', lastName: 'Doe' }])

    const res = await match(slug)

    expect(res.data).toMatchObject({
      outcome: 'needs_confirmation',
      residentPersonId: null,
      // Shown, but not claimable: the only agreement is on the name.
      confirmable: false,
      candidate: { personId: PERSON_A },
      match: { matchedOn: 'name_only', nameAgrees: true },
    })
    expect(await residentPersonId()).toBeNull()
  })

  it('never offers a typo with nothing else agreeing, and mints instead', async () => {
    const slug = await asResident()
    await nameCaller('Joan', 'Doe')
    await writeAddress(slug)
    mockCandidates([
      candidate(PERSON_A, {
        addressAgrees: false,
        firstNameMatch: 'typo' as FirstNameMatch,
      }),
    ])
    mockPeople([{ id: PERSON_A, firstName: 'John', lastName: 'Doe' }])

    const res = await match(slug)

    expect(res.data).toMatchObject({
      outcome: 'new',
      candidate: null,
      match: null,
    })
    expect(await residentPersonId()).toBe(res.data.residentPersonId)
  })

  it('mints a new person when the district has nobody with the name', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([])

    const res = await match(slug)

    expect(res.data).toMatchObject({
      outcome: 'new',
      candidate: null,
      match: null,
    })
    expect(res.data.residentPersonId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    expect(await residentPersonId()).toBe(res.data.residentPersonId)
  })

  // Confirming is OFF until a second channel can corroborate the answer: every
  // field the gate could check is typed by the resident themselves, so binding
  // a write-once `@unique` column on it would let anyone claim a stranger's
  // voter record permanently, and the real voter would be locked out with no
  // way back. The route refuses instead of binding, and says why.
  it('refuses a confirm, writes nothing, and still mints on a reject', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([candidate(PERSON_A)])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])
    const offered = await match(slug)
    // The offer itself is unchanged: the candidate is still shown with the
    // facts that agreed.
    expect(offered.data).toMatchObject({
      outcome: 'verified',
      candidate: { personId: PERSON_A },
      confirmable: false,
    })

    const res = await match(slug, { decision: 'confirm', personId: PERSON_A })

    expect(res.status).toBe(400)
    expect(res.data.message).toBe(
      'Confirming needs a second way to verify it is you, which we do not collect yet',
    )
    expect(await residentPersonId()).toBeNull()

    // "That's not me" still works, and still mints.
    const rejected = await match(slug, {
      decision: 'reject',
      personId: PERSON_A,
    })

    expect(rejected.data).toMatchObject({ outcome: 'new', candidate: null })
    expect(rejected.data.residentPersonId).not.toBe(PERSON_A)
    expect(await residentPersonId()).toBe(rejected.data.residentPersonId)
  })

  // Every candidate is unclaimable, not only the weak ones, because the gate
  // would only ever be checking the resident's own typed name and address.
  it('never reports a candidate as confirmable, however strong the match', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([candidate(PERSON_A, { phoneAgrees: true })])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])

    const res = await match(slug)

    expect(res.data).toMatchObject({
      outcome: 'verified',
      match: { matchedOn: 'name_and_phone' },
      confirmable: false,
    })
  })

  // Two voters in one district can score the same (a Sr/Jr pair at one house,
  // same first-name tier, same address). Binding the wrong half to a write-once
  // `@unique` column locks the right one out, so a tie is shown but never
  // called verified.
  it('shows a tied candidate as needing confirmation rather than verified', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([
      candidate(PERSON_A, { candidateCount: 2 }),
      candidate(PERSON_B, { candidateCount: 2 }),
    ])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])

    const res = await match(slug)

    expect(res.data).toMatchObject({
      outcome: 'needs_confirmation',
      confirmable: false,
      candidate: { personId: PERSON_A },
    })
  })

  // A name-only candidate is shown so the resident can recognise the name, and
  // it is not confirmable for the same reason every candidate is not: the only
  // fields to check are the resident's own. "That's not me" is the answer a
  // name-only card takes.
  it('shows a name-only candidate without a confirm', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([
      candidate(PERSON_A, {
        addressAgrees: false,
        firstNameMatch: 'prefix' as FirstNameMatch,
      }),
    ])
    mockPeople([{ id: PERSON_A, firstName: 'Janet', lastName: 'Doe' }])

    const res = await match(slug)

    expect(res.data).toMatchObject({
      outcome: 'needs_confirmation',
      candidate: { personId: PERSON_A },
      confirmable: false,
    })
  })

  // A confirm is refused before anything is read, so it cannot be used to probe
  // which ids are taken: the answer is the same whether or not the id exists.
  it('refuses a confirm even for a person it never offered', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([candidate(PERSON_A)])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])

    const res = await match(slug, {
      decision: 'confirm',
      personId: PERSON_B,
    })

    expect(res.status).toBe(400)
    expect(await residentPersonId()).toBeNull()
  })

  // A name-only match must not hand back a stranger's street and age: the
  // caller chose their own name and address, so a name-only agreement is
  // reproducible against any district.
  it('hides the street and age of a name-only candidate', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([
      candidate(PERSON_A, {
        addressAgrees: false,
        firstNameMatch: 'prefix' as FirstNameMatch,
      }),
    ])
    mockPeople([{ id: PERSON_A, firstName: 'Janet', lastName: 'Doe' }])

    const res = await match(slug)

    expect(res.data).toMatchObject({
      outcome: 'needs_confirmation',
      match: { matchedOn: 'name_only' },
      candidate: { personId: PERSON_A, age: null, addressLine: null },
    })
  })

  it('shows the street and age when the address agrees', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([candidate(PERSON_A)])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])

    const res = await match(slug)

    expect(res.data.candidate).toMatchObject({
      personId: PERSON_A,
      age: 41,
      addressLine: '123 Oak St',
    })
  })

  it('mints a new person when the resident says the candidate is not them', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    const first = await matchWithCandidate(slug)

    const res = await match(slug, {
      decision: 'reject',
      personId: first.candidate.personId,
    })

    expect(res.data).toMatchObject({ outcome: 'new', candidate: null })
    expect(res.data.residentPersonId).not.toBe(PERSON_A)
    expect(await residentPersonId()).toBe(res.data.residentPersonId)
  })

  // An answered resident is not asked again, whichever answer they gave. A
  // reject mints, so it is the only answer that ends the step, and a later
  // visit reads back what was recorded rather than re-running the match.
  it('answers with what it recorded on a later visit instead of matching again', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([candidate(PERSON_A)])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])
    await match(slug)
    const rejected = await match(slug, {
      decision: 'reject',
      personId: PERSON_A,
    })
    // An answered resident short-circuits before any warehouse read, so a
    // clear spy still sees nothing after this call.
    const read = vi
      .spyOn(service.app.get(VoterQueryService), 'matchContactUploadRows')
      .mockClear()

    const res = await match(slug)

    expect(res.data).toEqual({
      outcome: 'settled',
      residentPersonId: rejected.data.residentPersonId,
      candidate: null,
      match: null,
      confirmable: false,
    })
    expect(read).not.toHaveBeenCalled()
  })

  // Consent is an agreement with ONE office, and the match writes one global
  // column. A resident of two offices who agreed to the first owes the second
  // its own consent, and the UI asks for it before this step; the API has to
  // refuse the same call, or the route is reachable straight from a client.
  it('refuses any answer for an office with no consent, and takes one once given', async () => {
    const consented = await asResident()
    const other = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(consented)
    const read = mockCandidates([candidate(PERSON_A)])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])

    const refused = await match(other)
    const rejected = await match(other, { decision: 'reject' })

    expect(refused.status).toBe(400)
    expect(refused.data.message).toBe(
      'Agree to share your address with this office first',
    )
    expect(rejected.status).toBe(400)
    // Refused before the warehouse is read at all, and nothing recorded.
    expect(read).not.toHaveBeenCalled()
    expect(await residentPersonId()).toBeNull()

    // Agreeing to THIS office is what unlocks it, and it is this office's
    // stamp that the gate reads.
    await writeAddress(other)

    const allowed = await match(other)

    expect(allowed.status).toBe(200)
    expect(allowed.data).toMatchObject({
      outcome: 'verified',
      candidate: { personId: PERSON_A },
    })
  })

  // The statement found somebody worth showing and the read-back of that
  // person came back empty. That is a half-finished read, not "nobody":
  // minting would stamp a permanent identity on a screen the resident never
  // saw, so it stays retryable and writes nothing.
  it('writes nothing when the candidate it found cannot be read back', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([candidate(PERSON_A)])
    mockPeople([])

    const res = await match(slug)

    expect(res.status).toBe(200)
    expect(res.data).toEqual({
      outcome: 'unavailable',
      residentPersonId: null,
      candidate: null,
      match: null,
      confirmable: false,
    })
    expect(await residentPersonId()).toBeNull()
  })

  // A stronger candidate the resident flow will not ask about must not veto
  // the one it would: an exact name-only namesake (30) outranks the resident's
  // own address match (25), and the namesake is not offerable when several
  // people share the name. Taking the top row alone minted and threw that
  // address match away.
  it('asks about a corroborated candidate a stronger name-only one outranked', async () => {
    const slug = await asResident()
    await nameCaller('Joan', 'Doe')
    await writeAddress(slug)
    mockCandidates([
      candidate(PERSON_A, { addressAgrees: false, candidateCount: 2 }),
      candidate(PERSON_B, {
        firstNameMatch: 'typo' as FirstNameMatch,
        candidateCount: 2,
      }),
    ])
    mockPeople([{ id: PERSON_B, firstName: 'John', lastName: 'Doe' }])

    const res = await match(slug)

    expect(res.data).toMatchObject({
      outcome: 'needs_confirmation',
      candidate: { personId: PERSON_B },
      match: { matchedOn: 'name_and_address' },
      // The name is one edit away, so a yes is not taken: the card offers
      // only "That's not me".
      confirmable: false,
    })
    expect(await residentPersonId()).toBeNull()
  })

  // The resident is watching this screen, so a warehouse that cannot answer
  // must not be the thing that ends onboarding.
  it('answers unavailable and writes nothing when the warehouse is unreachable', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    const spy = vi
      .spyOn(service.app.get(VoterQueryService), 'matchContactUploadRows')
      .mockRejectedValue(new Error('warehouse down'))
    onTestFinished(() => spy.mockRestore())

    const res = await match(slug)

    expect(res.status).toBe(200)
    expect(res.data).toEqual({
      outcome: 'unavailable',
      residentPersonId: null,
      candidate: null,
      match: null,
      confirmable: false,
    })
    expect(await residentPersonId()).toBeNull()
  })

  it('answers unavailable rather than 500 when the read runs past its budget', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    vi.stubEnv('RESIDENT_MATCH_TIMEOUT_MS', '20')
    const spy = vi
      .spyOn(service.app.get(VoterQueryService), 'matchContactUploadRows')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve([]), 5_000)
          }),
      )
    onTestFinished(() => spy.mockRestore())

    const res = await match(slug)

    expect(res.status).toBe(200)
    expect(res.data.outcome).toBe('unavailable')
    expect(await residentPersonId()).toBeNull()
  })

  // An office that has not resolved a district yet is a state the resident
  // cannot fix, so it is "nobody to show", not the 400 the contacts routes
  // answer with.
  // A district that cannot be resolved writes NOTHING. Minting here would
  // stamp a made-up identity on the account, and because `residentPersonId` is
  // write-once and global, that resident would never be matched against any
  // office's voter file again. `unavailable` keeps the step retryable.
  it('writes nothing when the office has no district', async () => {
    const slug = await asResident()
    await service.prisma.organization.update({
      where: { slug },
      data: { overrideDistrictId: null },
    })
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)

    const res = await match(slug)

    expect(res.status).toBe(200)
    expect(res.data).toEqual({
      outcome: 'unavailable',
      residentPersonId: null,
      candidate: null,
      match: null,
      confirmable: false,
    })
    expect(await residentPersonId()).toBeNull()
  })

  it('rejects a confirm with no person to confirm', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)

    const res = await match(slug, { decision: 'confirm' })

    expect(res.status).toBe(400)
  })

  it('404s an office the caller holds no resident row on', async () => {
    pinFlag(true)
    const slug = `eo-${nextSlug('resident-match')}`
    const owner = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: `${slug}@example.com`,
      },
    })
    await service.prisma.organization.create({
      data: { slug, ownerId: owner.id, customPositionName: 'City Council' },
    })
    await service.prisma.electedOffice.create({
      data: { userId: owner.id, organizationSlug: slug },
    })
    await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: slug,
        status: ManagedCivicPanelStatus.building,
        inviteMessage: 'Reply JOIN to hear from me.',
        consentVersion: 'v1',
        approvedAt: new Date(),
        goalMembers: 100,
      },
    })

    const res = await match(slug)

    expect(res.status).toBe(404)
  })

  it('is authenticated', async () => {
    const slug = await asResident()

    const res = await service.client.post(
      '/v1/resident-join/match',
      { officeSlug: slug },
      { headers: { Authorization: 'Bearer not-a-session' } },
    )

    expect(res.status).toBe(401)
  })

  // Consent is stamped by the same write that stores the address, so this test
  // stamps it directly: it is about the profile gate, and without the consent
  // the request would be refused one gate earlier for the other reason.
  it('refuses to match before the address step is answered', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await service.prisma.organizationMembership.update({
      where: {
        organizationSlug_userId: {
          organizationSlug: slug,
          userId: service.user.id,
        },
      },
      data: { consentVersion: 'v1', consentAcceptedAt: new Date() },
    })

    const res = await match(slug)

    expect(res.status).toBe(400)
    expect(await residentPersonId()).toBeNull()
  })

  // The name gate is the import engine's, kept rather than relaxed: a
  // candidate whose surname differs is not this resident, even with the
  // address agreeing.
  // A provider-created account can reach this step with no name (`firstName ??
  // ''`), and this flow has no name field. A missing name means the engine
  // cannot score the resident, which is an incomplete input, not "nobody
  // matches": minting would stamp a random id on a write-once, global column
  // and end this account's matching for every office forever.
  it('writes nothing when the resident has no name to match on', async () => {
    const slug = await asResident()
    await nameCaller('', '')
    await writeAddress(slug)
    const read = mockCandidates([candidate(PERSON_A)])
    mockPeople([])

    const res = await match(slug)

    expect(res.status).toBe(200)
    expect(res.data).toEqual({
      outcome: 'unavailable',
      residentPersonId: null,
      candidate: null,
      match: null,
      confirmable: false,
    })
    expect(await residentPersonId()).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it('asks nobody about an address that agrees under a different surname', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    // The statement joins on the last name, so a different surname never comes
    // back at all; the test pins that the service trusts the statement.
    mockCandidates([])

    const res = await match(slug)

    expect(res.data.outcome).toBe('new')
  })

  it('takes the address keys from the stored components, not a formatted line', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug, { addressLine1: '123A N Oak Hill St Apt 4' })
    const read = mockCandidates([])
    mockPeople([])

    await match(slug)

    expect(read).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      [
        expect.objectContaining({
          firstKey: 'jane',
          lastKey: 'doe',
          house: '123',
          houseKey: '123a',
          streetKey: 'oak',
          streetNameKey: 'oakhill',
          zip: '49503',
          cell: null,
          landline: null,
        }),
      ],
      expect.objectContaining({ strictAddress: true }),
    )
  })

  // The null guard in `record()` is what stops a second answer overwriting the
  // first. The competing write has to land AFTER this request loaded the user
  // or the request short-circuits and the guard never runs, so the overlap is
  // forced: the consent gate writes the column while this request is between
  // its own read and its write.
  it('answers with the recorded answer when a second write wins the race', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    const other = '0c0c0c0c-0000-4000-8000-00000000000c'
    const join = service.app.get(ResidentJoinService)
    const real = join.assertConsented.bind(join)
    const gate = vi
      .spyOn(join, 'assertConsented')
      .mockImplementation(async (officeSlug, user) => {
        await service.prisma.user.update({
          where: { id: user.id },
          data: { residentPersonId: other },
        })
        return real(officeSlug, user)
      })
    onTestFinished(() => gate.mockRestore())

    const res = await match(slug, { decision: 'reject' })

    expect(res.data).toEqual({
      outcome: 'settled',
      residentPersonId: other,
      candidate: null,
      match: null,
      confirmable: false,
    })
    expect(await residentPersonId()).toBe(other)
  })

  // A `reject` mints, so a minted id that another account already holds is the
  // one path that reaches the unique-constraint branch. It has to read back as
  // nothing recorded rather than 500.
  it('records nothing when the person it minted is already another account’s', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: `taken-${slug}@example.com`,
        residentPersonId: PERSON_A,
      },
    })
    // The mint is a uuid v7, so making it collide is the only way to reach the
    // catch without a second live request.
    const mint = vi.mocked(uuidv7).mockReturnValue(PERSON_A as never)
    onTestFinished(() => mint.mockRestore())

    const res = await match(slug, { decision: 'reject' })

    expect(res.data).toEqual({
      outcome: 'unavailable',
      residentPersonId: null,
      candidate: null,
      match: null,
      confirmable: false,
    })
    expect(await residentPersonId()).toBeNull()
  })

  // Each call is up to two warehouse statements, only `reject` records an
  // answer, and the inputs can be changed between calls with `PUT profile`. So
  // an unmetered route is unbounded warehouse load and a scripted voter-file
  // lookup. The budget is per account, not per IP.
  it('refuses a read past the account’s budget, before touching the warehouse', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    // Every read fails, so the step stays retryable and records nothing: this
    // is the loop the guard exists to bound.
    const read = vi
      .spyOn(service.app.get(VoterQueryService), 'matchContactUploadRows')
      .mockRejectedValue(new Error('warehouse down'))
    onTestFinished(() => read.mockRestore())

    for (let i = 0; i < 10; i++) {
      expect((await match(slug)).status).toBe(200)
    }
    expect(read).toHaveBeenCalledTimes(10)

    const refused = await match(slug)

    expect(refused.status).toBe(429)
    expect(read).toHaveBeenCalledTimes(10)
  })
})
