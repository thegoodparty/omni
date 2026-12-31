import { randomUUID } from 'crypto'
import { ElectionsService } from '@/elections/services/elections.service'
import { useTestService } from '@/test-service'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { ManagedCivicPanelStatus } from '../../generated/prisma'
import { FeaturesService } from '@/features/services/features.service'
import { ResidentMatchRateLimitGuard } from '../guards/residentMatchRateLimit.guard'
import { VoterQueryService } from '@/peopleDb/services/voterQuery.service'
import type {
  ContactUploadMatchCandidateRow,
  FirstNameMatch,
} from '@/peopleDb/databricks/contactUploadMatchSql.util'

const service = useTestService()

// The test service's district stub is in Illinois; these residents live in
// Michigan, so the address step's state check must see the office there too.
beforeEach(() => {
  vi.spyOn(service.app.get(ElectionsService), 'getDistrict').mockImplementation(
    (id: string) =>
      Promise.resolve({
        id,
        state: 'MI',
        L2DistrictType: 'City Council',
        L2DistrictName: 'District 1',
      }),
  )
})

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

// A Serve office with an approved panel, plus the caller holding a
// CivicPanelMembership on it: the full gate the match step answers to.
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
  const panel = await service.prisma.managedCivicPanel.create({
    data: {
      organizationSlug: slug,
      status: ManagedCivicPanelStatus.building,
      inviteMessage: 'Reply JOIN to hear from me.',
      consentVersion: 'v1',
      approvedAt: new Date(),
      goalMembers: 100,
    },
  })
  await service.prisma.civicPanelMembership.create({
    data: { civicPanelId: panel.id, userId: service.user.id },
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

// The stored phone a verified Clerk primary leaves behind: E.164, and a
// non-null stamp. The match normalizes it into the L2 shape before sending it.
const verifyPhone = async (number: string) => {
  await service.prisma.user.update({
    where: { id: service.user.id },
    data: { phone: number, phoneVerifiedAt: new Date() },
  })
}

// A candidate whose only agreement is the verified phone: enough for the offer
// to be verified, and enough for the confirm gate to hold.
const phoneCandidate = (
  personId: string,
  patch: Partial<ContactUploadMatchCandidateRow> = {},
) => candidate(personId, { phoneAgrees: true, addressAgrees: false, ...patch })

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
      // Shown, but not claimable: the caller has no verified phone to confirm
      // it against.
      confirmable: false,
      candidate: {
        firstName: 'Jane',
        lastName: 'Doe',
        age: null,
        addressLine: null,
      },
      // Withheld: the fact flags would say which typed fields agreed.
      match: null,
    })
    expect(await residentPersonId()).toBeNull()
  })

  it('asks about a weaker candidate rather than deciding nobody', async () => {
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
      // The caller typed 'Jane'; the voter's 'Janet' is a prefix match, so the
      // card gets back the name the caller brought and not the file's.
      candidate: { firstName: 'Jane' },
      match: null,
    })
    expect(await residentPersonId()).toBeNull()
  })

  it('never offers a typo with nothing else agreeing, and answers new', async () => {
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

    // A candidate nobody should be shown is the same ending as nobody at all:
    // the resident answered their name and address, and we mint them their own
    // id rather than leaving them with none.
    expect(res.data).toMatchObject({
      outcome: 'new',
      candidate: null,
      match: null,
      confirmable: false,
    })
    expect(res.data.residentPersonId).toEqual(expect.any(String))
    expect(await residentPersonId()).toBe(res.data.residentPersonId)
  })

  // Nobody to show mints the resident their own id, exactly as an explicit
  // reject does. Write-once and global, but the alternative — leave the column
  // null and ask again on a later visit — leaves a resident who gave their
  // name and address with no person at all: nothing in the product can record
  // who they are, and the office cannot reach them.
  it('mints a person when the district has nobody with the name', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([])

    const res = await match(slug)

    expect(res.data.outcome).toBe('new')
    expect(res.data.candidate).toBeNull()
    expect(res.data.residentPersonId).toEqual(expect.any(String))
    expect(await residentPersonId()).toBe(res.data.residentPersonId)

    // And the minted resident is on the office's civic panel in the layered
    // contact status the official's CRM reads — seeded on the server in the
    // same request, not left to a follow-up call that can be dropped.
    expect(
      await service.prisma.contactCurrentStatus.findUnique({
        where: {
          organizationSlug_personId_field: {
            organizationSlug: slug,
            personId: res.data.residentPersonId!,
            field: 'civic_panel',
          },
        },
      }),
    ).toMatchObject({ value: 'member' })
  })

  // The seed is once-only: a resident who has since left the panel is not put
  // back on it by a later visit (which settles, and re-runs the seed).
  it('does not put a resident back on the panel after they left', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([])
    const first = await match(slug)
    const minted = first.data.residentPersonId!

    await service.prisma.contactCurrentStatus.update({
      where: {
        organizationSlug_personId_field: {
          organizationSlug: slug,
          personId: minted,
          field: 'civic_panel',
        },
      },
      data: { value: 'left' },
    })

    const second = await match(slug)

    expect(second.data.outcome).toBe('settled')
    expect(
      await service.prisma.contactCurrentStatus.findUnique({
        where: {
          organizationSlug_personId_field: {
            organizationSlug: slug,
            personId: minted,
            field: 'civic_panel',
          },
        },
      }),
    ).toMatchObject({ value: 'left' })
  })

  // The minted row is settled: a second visit does not re-run the match, it
  // answers with the same id.
  it('settles after a nobody once the id is minted', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([])
    const first = await match(slug)
    expect(first.data.outcome).toBe('new')
    const minted = first.data.residentPersonId

    const read = mockCandidates([candidate(PERSON_A)])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])
    read.mockClear()

    const second = await match(slug)

    expect(second.data).toEqual({
      outcome: 'settled',
      residentPersonId: minted,
      candidate: null,
      match: null,
      confirmable: false,
    })
    expect(read).not.toHaveBeenCalled()
  })

  // Confirming binds when the candidate is the unique name match and the
  // Clerk-verified phone agrees with the voter file's number for them. The
  // phone reaches the statement normalized into the L2 shape it compares
  // against (`(xxx) xxx-xxxx`); an E.164 value would never agree.
  it('sends the verified phone into the statement in the L2 shape', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await verifyPhone('+17185550190')
    await writeAddress(slug)
    const read = mockCandidates([])

    await match(slug)

    expect(read).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      [
        expect.objectContaining({
          cell: '(718) 555-0190',
          landline: null,
        }),
      ],
      expect.anything(),
    )
  })

  // A stored number that is not a NANP number (an extension, or a foreign
  // value) cannot be compared against the file's numbers, so it is sent as
  // null rather than as a string that could never equal them.
  it('sends no phone when the verified number is not a NANP number', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await verifyPhone('+442079460958')
    await writeAddress(slug)
    const read = mockCandidates([])

    await match(slug)

    expect(read).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      [expect.objectContaining({ cell: null, landline: null })],
      expect.anything(),
    )
  })

  // A number that was merely typed at sign-up has no verification stamp, so it
  // never enters the statement, nothing agrees on phone, and the card offers
  // only "that's not me".
  it('sends no phone and refuses a confirm without a verified number', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { phone: '+17185550190' },
    })
    await writeAddress(slug)
    const read = mockCandidates([phoneCandidate(PERSON_A)])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])

    const offered = await match(slug)

    expect(read).toHaveBeenCalledWith(
      expect.any(String),
      expect.anything(),
      [expect.objectContaining({ cell: null, landline: null })],
      expect.anything(),
    )
    expect(offered.data).toMatchObject({ confirmable: false })

    const res = await match(slug, { decision: 'confirm' })

    expect(res.status).toBe(400)
    expect(await residentPersonId()).toBeNull()
  })

  // The gate the whole change is: unique name match, first name not a typo,
  // and the verified phone agreeing. A confirm binds that candidate's real
  // person id, seeds the panel status, and is idempotent on a replay.
  it('confirms the candidate whose verified phone agrees', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await verifyPhone('+17185550190')
    await writeAddress(slug)
    mockCandidates([phoneCandidate(PERSON_A)])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])

    const offered = await match(slug)

    expect(offered.data).toMatchObject({
      outcome: 'verified',
      confirmable: true,
      residentPersonId: null,
    })

    const res = await match(slug, { decision: 'confirm' })

    expect(res.status).toBe(200)
    expect(res.data).toEqual({
      outcome: 'settled',
      residentPersonId: PERSON_A,
      candidate: null,
      match: null,
      confirmable: false,
    })
    expect(await residentPersonId()).toBe(PERSON_A)
    expect(
      await service.prisma.contactCurrentStatus.findUnique({
        where: {
          organizationSlug_personId_field: {
            organizationSlug: slug,
            personId: PERSON_A,
            field: 'civic_panel',
          },
        },
      }),
    ).toMatchObject({ value: 'member' })

    const replay = await match(slug, { decision: 'confirm' })

    expect(replay.data).toEqual({
      outcome: 'settled',
      residentPersonId: PERSON_A,
      candidate: null,
      match: null,
      confirmable: false,
    })
    expect(await residentPersonId()).toBe(PERSON_A)
  })

  // The address is typed on the form, so it is not a second channel: a
  // candidate whose only agreement is the address stays unconfirmable even on an
  // account with a verified phone.
  it('refuses a confirm for a candidate whose only agreement is the address', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await verifyPhone('+17185550190')
    await writeAddress(slug)
    mockCandidates([candidate(PERSON_A, { addressAgrees: true })])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])

    const offered = await match(slug)

    expect(offered.data).toMatchObject({
      outcome: 'verified',
      confirmable: false,
    })

    const res = await match(slug, { decision: 'confirm' })

    expect(res.status).toBe(400)
    expect(res.data.message).toBe(
      'We can only confirm this match against the phone number you verified',
    )
    expect(await residentPersonId()).toBeNull()
  })

  // A first name one edit away is still offered when the phone agrees
  // (`isWorthShowing` passes it through), so the typo clause is the only thing
  // standing between a near-miss name and a permanent bind to the wrong voter.
  it('refuses a confirm when the first name is only a typo match, however the phone reads', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await verifyPhone('+17185550190')
    await writeAddress(slug)
    mockCandidates([
      phoneCandidate(PERSON_A, {
        firstNameMatch: 'typo' as FirstNameMatch,
      }),
    ])
    mockPeople([{ id: PERSON_A, firstName: 'John', lastName: 'Doe' }])

    const offered = await match(slug)

    expect(offered.data).toMatchObject({
      outcome: 'needs_confirmation',
      confirmable: false,
    })

    const res = await match(slug, { decision: 'confirm' })

    expect(res.status).toBe(400)
    expect(res.data.message).toBe(
      'We can only confirm this match against the phone number you verified',
    )
    expect(await residentPersonId()).toBeNull()
  })

  // A tie is not a match however the phone reads: binding the wrong half of a
  // Sr/Jr pair to a write-once `@unique` column locks the right one out.
  it('refuses a confirm on a tied candidate even when the phone agrees', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await verifyPhone('+17185550190')
    await writeAddress(slug)
    mockCandidates([
      phoneCandidate(PERSON_A, { candidateCount: 2 }),
      phoneCandidate(PERSON_B, { candidateCount: 2 }),
    ])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])

    const offered = await match(slug)

    expect(offered.data).toMatchObject({
      outcome: 'needs_confirmation',
      confirmable: false,
    })

    const res = await match(slug, { decision: 'confirm' })

    expect(res.status).toBe(400)
    expect(await residentPersonId()).toBeNull()
  })

  // A confirm re-runs the match from the caller's own data, so a candidate the
  // current read no longer corroborates is refused rather than bound on the
  // card the resident saw earlier.
  it('re-runs the match on a confirm, so a gate that no longer holds refuses', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await verifyPhone('+17185550190')
    await writeAddress(slug)
    mockCandidates([phoneCandidate(PERSON_A)])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])
    const offered = await match(slug)
    expect(offered.data.confirmable).toBe(true)

    mockCandidates([candidate(PERSON_A, { addressAgrees: true })])

    const res = await match(slug, { decision: 'confirm' })

    expect(res.status).toBe(400)
    expect(await residentPersonId()).toBeNull()
  })

  // The request carries no candidate id and no phone; the Zod schema strips
  // anything extra, and the server binds only the candidate the caller's own
  // data names.
  it('ignores a person id or phone smuggled in the request body', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await verifyPhone('+17185550190')
    await writeAddress(slug)
    mockCandidates([phoneCandidate(PERSON_A)])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])

    const res = await match(slug, {
      decision: 'confirm',
      personId: PERSON_B,
      residentPersonId: PERSON_B,
      phone: '+17185550000',
      phoneAgrees: true,
    })

    expect(res.status).toBe(200)
    expect(res.data.residentPersonId).toBe(PERSON_A)
    expect(await residentPersonId()).toBe(PERSON_A)
  })

  // A body that smuggles an id cannot bind it when the real gate fails either.
  it('never binds a smuggled id when the gate does not hold', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await verifyPhone('+17185550190')
    await writeAddress(slug)
    mockCandidates([candidate(PERSON_A, { addressAgrees: true })])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])

    const res = await match(slug, {
      decision: 'confirm',
      personId: PERSON_A,
      paid: true,
    })

    expect(res.status).toBe(400)
    expect(await residentPersonId()).toBeNull()
  })

  // A read we could not finish wrote nothing, so a confirm stays retryable
  // rather than binding a guess.
  it('answers unavailable on a confirm when the read is unreachable', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await verifyPhone('+17185550190')
    await writeAddress(slug)
    const spy = vi
      .spyOn(service.app.get(VoterQueryService), 'matchContactUploadRows')
      .mockRejectedValue(new Error('warehouse down'))
    onTestFinished(() => spy.mockRestore())

    const res = await match(slug, { decision: 'confirm' })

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

  // A confirm on an account with no verified phone has no second channel to
  // check, so the route refuses and says why.
  it('refuses a confirm with no verified phone', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([phoneCandidate(PERSON_A)])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])
    const offered = await match(slug)
    expect(offered.data.confirmable).toBe(false)

    const res = await match(slug, { decision: 'confirm' })

    expect(res.status).toBe(400)
    expect(res.data.message).toBe(
      'We can only confirm this match against the phone number you verified',
    )
    expect(await residentPersonId()).toBeNull()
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
      candidate: { firstName: 'Jane' },
    })
  })

  // A name-only candidate is shown so the resident can recognise the name, and
  // it is not confirmable: nothing about the phone agreed, so "That's not me"
  // is the only answer the card takes.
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
      candidate: { firstName: 'Jane' },
      confirmable: false,
    })
  })

  // A name-only match must not hand back a stranger's street, age, or first
  // name: the caller chose their own name and address, so a name-only agreement
  // is reproducible against any district.
  it('hides the street, age and first name of a name-only candidate', async () => {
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
      match: null,
      candidate: { firstName: 'Jane', age: null, addressLine: null },
    })
  })

  // The street is never returned, even when the address agreed: the API would
  // be echoing the voter file's own line, and the resident already has theirs.
  it('never returns the voter file street or the age, even when the address agrees', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([candidate(PERSON_A)])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])

    const res = await match(slug)

    expect(res.data.candidate).toEqual({
      firstName: 'Jane',
      lastName: 'Doe',
      age: null,
      addressLine: null,
    })
  })

  // The first name is the one field a name-only candidate would otherwise
  // answer: 'Mic' plus a surname finds Michael when nobody else shares the
  // surname, so echoing the file's name would make the route a name lookup by
  // prefix. The card gets the name the caller brought instead.
  it("answers a prefix match with the caller's own first name, not the full name", async () => {
    const slug = await asResident()
    await nameCaller('Mic', 'Doe')
    await writeAddress(slug)
    mockCandidates([
      candidate(PERSON_A, {
        addressAgrees: false,
        firstNameMatch: 'prefix' as FirstNameMatch,
      }),
    ])
    mockPeople([{ id: PERSON_A, firstName: 'Michael', lastName: 'Doe' }])

    const res = await match(slug)

    expect(res.data.candidate).toEqual({
      firstName: 'Mic',
      lastName: 'Doe',
      age: null,
      addressLine: null,
    })
    expect(JSON.stringify(res.data)).not.toContain('Michael')
  })

  // A typo plus an agreeing address is still offered, so the first name has to
  // stay masked there too: a known address and 'Joan' must not come back as
  // 'John lives here'.
  it("answers a typo-with-address match with the caller's own first name", async () => {
    const slug = await asResident()
    await nameCaller('Joan', 'Doe')
    await writeAddress(slug)
    mockCandidates([
      candidate(PERSON_A, { firstNameMatch: 'typo' as FirstNameMatch }),
    ])
    mockPeople([{ id: PERSON_A, firstName: 'John', lastName: 'Doe' }])

    const res = await match(slug)

    expect(res.data.candidate).toMatchObject({
      firstName: 'Joan',
      lastName: 'Doe',
      age: null,
      addressLine: null,
    })
    expect(JSON.stringify(res.data)).not.toContain('John')
  })

  // An exact first name is the one case where echoing the voter's spelling is
  // not new information: the caller supplied that exact name.
  it("answers an exact match with the voter's own first name", async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([candidate(PERSON_A, { firstNameMatch: 'exact' })])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])

    const res = await match(slug)

    expect(res.data.candidate).toMatchObject({ firstName: 'Jane' })
  })

  // The whole point of withholding: someone who typed a target's name and
  // address learns that the name is registered at a street they already knew,
  // and nothing else. No age to re-identify them with, no street beyond what
  // was typed, and no internal id to carry into another endpoint.
  it('discloses nothing beyond what the caller typed, on an exact hit', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    mockCandidates([candidate(PERSON_A)])
    mockPeople([{ id: PERSON_A, firstName: 'Jane', lastName: 'Doe' }])

    const res = await match(slug)

    expect(res.status).toBe(200)
    expect(res.data.candidate).toEqual({
      firstName: 'Jane',
      lastName: 'Doe',
      age: null,
      addressLine: null,
    })
    expect(JSON.stringify(res.data)).not.toContain(PERSON_A)
  })

  // A reject is the resident answering a question we asked: shown somebody,
  // they said "that's not me". That is an affirmative answer about themselves
  // even though it names nobody, so the route mints them their own id and the
  // step is settled.
  it('mints one person on a reject, and reads back settled on a replay', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    const first = await matchWithCandidate(slug)
    expect(first.candidate?.firstName).toBe('Jane')

    const res = await match(slug, { decision: 'reject' })

    expect(res.data).toMatchObject({
      outcome: 'new',
      candidate: null,
      match: null,
      confirmable: false,
    })
    const minted = res.data.residentPersonId
    expect(minted).toEqual(expect.any(String))
    expect(await residentPersonId()).toBe(minted)

    // The column is non-null now, so a second call short-circuits to `settled`
    // and never mints a second id.
    const replay = await match(slug, { decision: 'reject' })

    expect(replay.data).toEqual({
      outcome: 'settled',
      residentPersonId: minted,
      candidate: null,
      match: null,
      confirmable: false,
    })
    expect(await residentPersonId()).toBe(minted)
  })

  // An id somebody else recorded still ends the step, whichever route wrote it
  // (the confirm path will, once a second channel can corroborate it): a later
  // visit reads back what was recorded rather than re-running the match.
  it('answers with a recorded id on a later visit instead of matching again', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    const recorded = '0c0c0c0c-0000-4000-8000-00000000000c'
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { residentPersonId: recorded },
    })
    // A resident with an id short-circuits before any warehouse read, so a spy
    // that is never armed stays uncalled.
    const read = vi.spyOn(
      service.app.get(VoterQueryService),
      'matchContactUploadRows',
    )
    onTestFinished(() => read.mockRestore())

    const res = await match(slug)

    expect(res.data).toEqual({
      outcome: 'settled',
      residentPersonId: recorded,
      candidate: null,
      match: null,
      confirmable: false,
    })
    expect(read).not.toHaveBeenCalled()
  })

  // The settled path backfills the panel status: a resident who already has a
  // person id but no civic_panel row (minted before the seed existed) is
  // seeded `member` on their next visit, not left reading as `left`.
  it('seeds the panel status for an id recorded before the seed existed', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    const recorded = '0c0c0c0c-0000-4000-8000-00000000000d'
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { residentPersonId: recorded },
    })

    const res = await match(slug)

    expect(res.data.outcome).toBe('settled')
    expect(
      await service.prisma.contactCurrentStatus.findUnique({
        where: {
          organizationSlug_personId_field: {
            organizationSlug: slug,
            personId: recorded,
            field: 'civic_panel',
          },
        },
      }),
    ).toMatchObject({ value: 'member' })
    expect(
      await service.prisma.contactStatusEvent.findFirst({
        where: {
          organizationSlug: slug,
          personId: recorded,
          field: 'civic_panel',
        },
      }),
    ).toMatchObject({ source: 'resident_signup', toValue: 'member' })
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
      candidate: { firstName: 'Jane' },
    })
  })

  // The statement found somebody worth showing and the read-back of that
  // person came back empty. That is a half-finished read, not "nobody": the
  // resident never saw an answer, so it stays retryable and writes nothing.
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
  // people share the name. Taking the top row alone answered `new` and threw
  // that address match away.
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
      // Typed 'Joan', the voter is 'John': a typo, so the card keeps the
      // caller's own first name rather than confirming the file's.
      candidate: { firstName: 'Joan' },
      match: null,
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
  // cannot fix, so it is `unavailable`, not the 400 the contacts routes answer
  // with. A district that cannot be resolved writes NOTHING: it is a read we
  // could not finish, so the step stays retryable.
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

  it('rejects a confirm with nobody to confirm', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await verifyPhone('+17185550190')
    await writeAddress(slug)
    mockCandidates([])

    const res = await match(slug, { decision: 'confirm' })

    expect(res.status).toBe(400)
    expect(await residentPersonId()).toBeNull()
  })

  it('404s an office the caller holds no panel seat on', async () => {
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
    const panel = await service.prisma.managedCivicPanel.findUniqueOrThrow({
      where: { organizationSlug: slug },
      select: { id: true },
    })
    await service.prisma.civicPanelMembership.update({
      where: {
        civicPanelId_userId: {
          civicPanelId: panel.id,
          userId: service.user.id,
        },
      },
      data: { consentVersion: 'v1', consentAcceptedAt: new Date() },
    })

    const res = await match(slug)

    expect(res.status).toBe(400)
    expect(await residentPersonId()).toBeNull()
  })

  // A confirm carries no address either, so the same out-of-order gate applies
  // to it as to the offer.
  it('refuses a confirm before the address step is answered', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    const panel = await service.prisma.managedCivicPanel.findUniqueOrThrow({
      where: { organizationSlug: slug },
      select: { id: true },
    })
    await service.prisma.civicPanelMembership.update({
      where: {
        civicPanelId_userId: {
          civicPanelId: panel.id,
          userId: service.user.id,
        },
      },
      data: { consentVersion: 'v1', consentAcceptedAt: new Date() },
    })

    const res = await match(slug, { decision: 'confirm' })

    expect(res.status).toBe(400)
    expect(res.data.message).toBe('Answer the address step first')
    expect(await residentPersonId()).toBeNull()
  })

  // A provider-created account can reach this step with an empty name
  // (`firstName ?? ''`), and this flow has no name field. A missing name means
  // the engine cannot score the resident, which is an incomplete input, not
  // "nobody matches": it is `unavailable`, which writes nothing and stays
  // retryable.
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

  // Each call is up to two warehouse statements, only `reject` records an
  // answer, and the inputs can be changed between calls with `PUT profile`. So
  // an unmetered route is unbounded warehouse load and a scripted voter-file
  // lookup. The budget is per account, not per IP.
  it('refuses a read past the account’s budget, before touching the warehouse', async () => {
    const slug = await asResident()
    await nameCaller('Jane', 'Doe')
    await writeAddress(slug)
    // The address save shares this budget; start the count from full.
    const guard = service.app.get(ResidentMatchRateLimitGuard)
    ;(guard as unknown as { buckets: Map<string, unknown> }).buckets.clear()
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
