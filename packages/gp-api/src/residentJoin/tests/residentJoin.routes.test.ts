import { randomUUID } from 'crypto'
import jwt from 'jsonwebtoken'
import { useTestService } from '@/test-service'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  ManagedCivicPanelStatus,
  OrganizationRole,
} from '../../generated/prisma'
import { FeaturesService } from '@/features/services/features.service'
import { SERVE_CIVIC_PANEL_SIGN_UP_FLAG } from '@goodparty_org/contracts'

const service = useTestService()

const ORG_SLUG_HEADER = 'x-organization-slug'

// The flag is provisioned outside the repo, so every test pins it: on for the
// office under test unless the test is about it being off. It is read for the
// office's OWNER — the assertion checks the user id too, since a flag read for
// the visitor would re-bucket the rollout per resident.
const pinFlag = (enabled: boolean) => {
  const spy = vi
    .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
    .mockResolvedValue(enabled)
  onTestFinished(() => spy.mockRestore())
  return spy
}

let seq = 0
const nextSlug = (label: string) => `${label}-${++seq}-${Date.now()}`

type OfficeOptions = {
  panelStatus?: ManagedCivicPanelStatus | null
  withElectedOffice?: boolean
  ownerId?: number
}

// A Serve office as the resident sign-up page sees it: an `eo-` org with an elected office
// on it and a managed civic panel the official approved.
const seedOffice = async (options: OfficeOptions = {}) => {
  const slug = `eo-${nextSlug('resident-join')}`
  const ownerId =
    options.ownerId ??
    (
      await service.prisma.user.create({
        data: {
          clerkId: `user_${randomUUID()}`,
          email: `${slug}@example.com`,
          firstName: 'Dana',
          lastName: 'Okafor',
        },
      })
    ).id
  await service.prisma.organization.create({
    data: { slug, ownerId, customPositionName: 'City Council' },
  })
  if (options.withElectedOffice !== false) {
    await service.prisma.electedOffice.create({
      data: { userId: ownerId, organizationSlug: slug },
    })
  }
  let panelId: string | undefined
  if (options.panelStatus !== null) {
    const panel = await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: slug,
        status: options.panelStatus ?? ManagedCivicPanelStatus.building,
        inviteMessage: 'Reply JOIN to hear from me.',
        consentVersion: 'v1',
        approvedAt: new Date(),
        goalMembers: 100,
      },
    })
    panelId = panel.id
  }
  return { slug, ownerId, panelId }
}

const authHeaderFor = (clerkId: string) => ({
  Authorization: `Bearer ${jwt.sign(
    { sub: clerkId },
    process.env.AUTH_SECRET!,
    {
      expiresIn: '1h',
    },
  )}`,
})

// A resident's seat is a CivicPanelMembership on the office's panel row, never
// an OrganizationMembership on the office.
const addSeat = async (
  office: { slug: string; panelId?: string },
  userId: number,
) => {
  const panelId =
    office.panelId ??
    (
      await service.prisma.managedCivicPanel.findUniqueOrThrow({
        where: { organizationSlug: office.slug },
        select: { id: true },
      })
    ).id
  return service.prisma.civicPanelMembership.create({
    data: { civicPanelId: panelId, userId },
  })
}

const seatsFor = async (slug: string, userId = service.user.id) => {
  const panel = await service.prisma.managedCivicPanel.findUnique({
    where: { organizationSlug: slug },
    select: { id: true },
  })
  if (!panel) return []
  return service.prisma.civicPanelMembership.findMany({
    where: { civicPanelId: panel.id, userId },
  })
}

const seedWinOrg = async () => {
  const slug = nextSlug('campaign')
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  return slug
}

const lookup = (officeSlug: string, session = true) =>
  service.client.get('/v1/resident-join', {
    params: { officeSlug },
    headers: session ? {} : { Authorization: 'Bearer not-a-session' },
  })

const residentJoin = (officeSlug: string) =>
  service.client.post('/v1/resident-join', { officeSlug })

describe('GET /v1/resident-join', () => {
  it('names an office whose approved panel is open, with no session', async () => {
    const flag = pinFlag(true)
    const { slug, ownerId } = await seedOffice()

    const res = await lookup(slug, false)

    expect(res.status).toBe(200)
    expect(res.data.office).toEqual({
      officeSlug: slug,
      officeName: 'City Council',
      officialName: 'Dana Okafor',
    })
    expect(flag).toHaveBeenCalledWith({
      user: ownerId,
      feature: SERVE_CIVIC_PANEL_SIGN_UP_FLAG,
    })
  })

  it.each(['paused', 'ready'] as const)(
    'keeps a %s panel open: pause holds texts, not the panel',
    async (status) => {
      pinFlag(true)
      const { slug } = await seedOffice({
        panelStatus: ManagedCivicPanelStatus[status],
      })

      const res = await lookup(slug)

      expect(res.status).toBe(200)
      expect(res.data.office).not.toBeNull()
    },
  )

  // The lookup is the unauthenticated one a shared link hits repeatedly, and
  // its open-office branch reads a metered Amplitude flag. A short per-slug
  // cache means a repeat view costs nothing; the trade is that a rollout change
  // takes up to a minute to show.
  it('caches the office lookup per slug', async () => {
    const flag = pinFlag(true)
    const { slug } = await seedOffice()

    const first = await lookup(slug)
    const second = await lookup(slug)

    expect(first.data.office).not.toBeNull()
    expect(second.data).toEqual(first.data)
    expect(flag).toHaveBeenCalledTimes(1)
  })

  it('does not cache one slug onto another', async () => {
    pinFlag(true)
    const open = await seedOffice()
    const otherOpen = await seedOffice()

    expect((await lookup(open.slug)).data.office?.officeSlug).toBe(open.slug)
    expect((await lookup(otherOpen.slug)).data.office?.officeSlug).toBe(
      otherOpen.slug,
    )
  })

  // A sign-up authorises a real row, so it must see a panel that just closed
  // rather than a cached open answer.
  it('does not use the cached lookup to authorise a sign-up', async () => {
    pinFlag(true)
    const { slug } = await seedOffice()
    expect((await lookup(slug)).data.office).not.toBeNull()

    await service.prisma.managedCivicPanel.update({
      where: { organizationSlug: slug },
      data: { status: ManagedCivicPanelStatus.stopped },
    })

    const res = await service.client.post('/v1/resident-join', {
      officeSlug: slug,
    })
    expect(res.status).toBe(404)
  })

  it('closes a stopped panel', async () => {
    pinFlag(true)
    const { slug } = await seedOffice({
      panelStatus: ManagedCivicPanelStatus.stopped,
    })

    const res = await lookup(slug)

    expect(res.status).toBe(200)
    expect(res.data.office).toBeNull()
  })

  it('closes an office with no approved panel', async () => {
    pinFlag(true)
    const { slug } = await seedOffice({ panelStatus: null })

    const res = await lookup(slug)

    expect(res.data.office).toBeNull()
  })

  it('closes an eo- org with no elected office', async () => {
    pinFlag(true)
    const { slug } = await seedOffice({ withElectedOffice: false })

    const res = await lookup(slug)

    expect(res.data.office).toBeNull()
  })

  it('closes a Win campaign org', async () => {
    pinFlag(true)
    const slug = await seedWinOrg()

    const res = await lookup(slug)

    expect(res.data.office).toBeNull()
  })

  it('closes an unknown slug', async () => {
    pinFlag(true)

    const res = await lookup('eo-does-not-exist')

    expect(res.status).toBe(200)
    expect(res.data.office).toBeNull()
  })

  it('closes every office when the flag is off, read for the owner', async () => {
    const flag = pinFlag(false)
    const { slug, ownerId } = await seedOffice()

    const res = await lookup(slug)

    expect(res.data.office).toBeNull()
    expect(flag).toHaveBeenCalledWith({
      user: ownerId,
      feature: SERVE_CIVIC_PANEL_SIGN_UP_FLAG,
    })
  })
})

describe('POST /v1/resident-join', () => {
  it('writes a civic panel membership once and is idempotent, with no organization membership row', async () => {
    pinFlag(true)
    const { slug, panelId } = await seedOffice()

    const first = await residentJoin(slug)
    const second = await residentJoin(slug)

    expect(first.status).toBe(200)
    expect(first.data.role).toBe('resident')
    expect(first.data.alreadyMember).toBe(false)
    expect(second.status).toBe(200)
    expect(second.data.role).toBe('resident')
    expect(second.data.alreadyMember).toBe(true)

    const seats = await seatsFor(slug)
    expect(seats).toHaveLength(1)
    expect(seats[0]?.civicPanelId).toBe(panelId)
    expect(
      await service.prisma.organizationMembership.count({
        where: { organizationSlug: slug, userId: service.user.id },
      }),
    ).toBe(0)
  })

  it.each([OrganizationRole.campaignAdmin, OrganizationRole.volunteer])(
    'never overwrites an existing %s membership',
    async (role) => {
      pinFlag(true)
      const { slug } = await seedOffice()
      await service.prisma.organizationMembership.create({
        data: { organizationSlug: slug, userId: service.user.id, role },
      })

      const res = await residentJoin(slug)

      expect(res.status).toBe(200)
      expect(res.data.role).toBe(role)
      expect(res.data.alreadyMember).toBe(true)
      expect(
        await service.prisma.organizationMembership.findUniqueOrThrow({
          where: {
            organizationSlug_userId: {
              organizationSlug: slug,
              userId: service.user.id,
            },
          },
        }),
      ).toMatchObject({ role })
      expect(await seatsFor(slug)).toHaveLength(0)
    },
  )

  // Transitional: an old task can write a legacy `resident` row during the
  // roll-out drain. Joining again heals it into a panel seat instead of
  // returning the legacy row as an org membership. Dropped with the enum value.
  it('heals a legacy resident row into a panel seat', async () => {
    pinFlag(true)
    const { slug, panelId } = await seedOffice()
    await service.prisma.organizationMembership.create({
      data: {
        organizationSlug: slug,
        userId: service.user.id,
        role: OrganizationRole.resident,
      },
    })

    const res = await residentJoin(slug)

    expect(res.status).toBe(200)
    expect(res.data.role).toBe('resident')
    expect(res.data.alreadyMember).toBe(false)
    expect(await seatsFor(slug)).toHaveLength(1)
    expect((await seatsFor(slug))[0]?.civicPanelId).toBe(panelId)
  })

  it('reports the owner as already a member and writes nothing', async () => {
    pinFlag(true)
    const { slug } = await seedOffice({ ownerId: service.user.id })

    const res = await residentJoin(slug)

    expect(res.status).toBe(200)
    expect(res.data.role).toBe(OrganizationRole.owner)
    expect(res.data.alreadyMember).toBe(true)
    expect(
      await service.prisma.organizationMembership.count({
        where: { organizationSlug: slug },
      }),
    ).toBe(0)
    expect(await seatsFor(slug)).toHaveLength(0)
  })

  it('404s an office the flag closes and writes nothing', async () => {
    pinFlag(false)
    const { slug } = await seedOffice()

    const res = await residentJoin(slug)

    expect(res.status).toBe(404)
    expect(
      await service.prisma.organizationMembership.count({
        where: { organizationSlug: slug },
      }),
    ).toBe(0)
    expect(await seatsFor(slug)).toHaveLength(0)
  })

  it('404s a stopped panel', async () => {
    pinFlag(true)
    const { slug } = await seedOffice({
      panelStatus: ManagedCivicPanelStatus.stopped,
    })

    const res = await residentJoin(slug)

    expect(res.status).toBe(404)
  })

  it('is authenticated: a bad session writes no membership', async () => {
    pinFlag(true)
    const { slug } = await seedOffice()

    const res = await service.client.post(
      '/v1/resident-join',
      { officeSlug: slug },
      { headers: { Authorization: 'Bearer not-a-session' } },
    )

    expect(res.status).toBe(401)
    expect(
      await service.prisma.organizationMembership.count({
        where: { organizationSlug: slug },
      }),
    ).toBe(0)
    expect(await seatsFor(slug)).toHaveLength(0)
  })
})

describe('a resident is not an organization member and reaches no organization surface', () => {
  const asResident = async (office = {}) => {
    pinFlag(true)
    const seeded = await seedOffice(office)
    await addSeat(seeded, service.user.id)
    return seeded
  }

  it('appears in no organization list', async () => {
    await asResident()

    const res = await service.client.get('/v1/organizations')

    expect(res.status).toBe(200)
    expect(res.data.organizations).toEqual([])
  })

  it('holds no OrganizationMembership row anywhere', async () => {
    const { slug } = await asResident()

    expect(
      await service.prisma.organizationMembership.count({
        where: { userId: service.user.id },
      }),
    ).toBe(0)
    expect(await seatsFor(slug)).toHaveLength(1)
  })

  it('is denied an organization route', async () => {
    const { slug } = await asResident()

    const res = await service.client.get('/v1/contacts/civic-panel/managed', {
      headers: { [ORG_SLUG_HEADER]: slug },
    })

    expect(res.status).toBe(404)
  })

  it('is denied an @AllowVolunteer route', async () => {
    const { slug } = await asResident()

    const res = await service.client.get('/v1/outreach/assignments/mine', {
      headers: { [ORG_SLUG_HEADER]: slug },
    })

    expect(res.status).toBe(404)
  })

  it('is denied a campaign route', async () => {
    const { slug } = await asResident()

    const res = await service.client.get('/v1/campaigns/mine', {
      headers: { [ORG_SLUG_HEADER]: slug },
    })

    expect(res.status).toBe(404)
  })

  it('is denied the voter file', async () => {
    const { slug } = await asResident()

    const res = await service.client.get('/v1/voters/voter-file', {
      headers: { [ORG_SLUG_HEADER]: slug },
    })

    expect(res.status).toBe(403)
  })

  it('is denied the CRM engagement context', async () => {
    const { slug } = await asResident()

    const res = await service.client.get(
      '/v1/contact-engagement/person-1/activities',
      { headers: { [ORG_SLUG_HEADER]: slug } },
    )

    expect(res.status).toBe(404)
  })

  it('is denied the team list and its own stats row', async () => {
    const { slug } = await asResident()

    const [team, stats] = await Promise.all([
      service.client.get('/v1/organizations/team', {
        headers: { [ORG_SLUG_HEADER]: slug },
      }),
      service.client.get('/v1/organizations/team/stats', {
        headers: { [ORG_SLUG_HEADER]: slug },
      }),
    ])

    expect(team.status).toBe(404)
    expect(stats.status).toBe(404)
  })
})

describe('residents stay out of the team list', () => {
  it('is not listed as a member and has no stats row for the owner', async () => {
    pinFlag(true)
    const { slug, panelId } = await seedOffice({ ownerId: service.user.id })
    const resident = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: `${slug}-resident@example.com`,
      },
    })
    await service.prisma.civicPanelMembership.create({
      data: { civicPanelId: panelId!, userId: resident.id },
    })

    const [team, stats] = await Promise.all([
      service.client.get('/v1/organizations/team', {
        headers: { [ORG_SLUG_HEADER]: slug },
      }),
      service.client.get('/v1/organizations/team/stats', {
        headers: { [ORG_SLUG_HEADER]: slug },
      }),
    ])

    expect(team.status).toBe(200)
    expect(
      (team.data.members as { userId: number }[]).map((m) => m.userId),
    ).not.toContain(resident.id)
    expect(stats.status).toBe(200)
    expect(
      (stats.data.stats as { userId: number }[]).map((s) => s.userId),
    ).not.toContain(resident.id)
  })
})

describe('GET /v1/resident-join/panels', () => {
  it('lists the panels the caller holds a seat on, and nothing for a non-resident', async () => {
    pinFlag(true)
    const office = await seedOffice()
    await residentJoin(office.slug)
    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: 'non-resident-panels@example.com',
      },
    })

    const asResident = await service.client.get('/v1/resident-join/panels')
    const asOther = await service.client.get('/v1/resident-join/panels', {
      headers: authHeaderFor(otherUser.clerkId),
    })

    expect(asResident.status).toBe(200)
    expect(asResident.data.panels).toEqual([
      {
        officeSlug: office.slug,
        officeName: 'City Council',
        officialName: 'Dana Okafor',
      },
    ])
    expect(asOther.status).toBe(200)
    expect(asOther.data.panels).toEqual([])
  })

  it('lists every panel a resident holds, oldest seat first', async () => {
    pinFlag(true)
    const first = await seedOffice()
    const second = await seedOffice()
    await residentJoin(first.slug)
    await residentJoin(second.slug)

    const res = await service.client.get('/v1/resident-join/panels')

    expect(res.status).toBe(200)
    expect(
      (res.data.panels as { officeSlug: string }[]).map((p) => p.officeSlug),
    ).toEqual([first.slug, second.slug])
  })

  it('is authenticated', async () => {
    const res = await service.client.get('/v1/resident-join/panels', {
      headers: { Authorization: 'Bearer not-a-session' },
    })

    expect(res.status).toBe(401)
  })
})

describe('GET /v1/resident-join/profile', () => {
  const readProfile = (officeSlug: string, session = true) =>
    service.client.get('/v1/resident-join/profile', {
      params: { officeSlug },
      headers: session ? {} : { Authorization: 'Bearer not-a-session' },
    })

  const asResident = async () => {
    pinFlag(true)
    const seeded = await seedOffice()
    await addSeat(seeded, service.user.id)
    return seeded
  }

  it('reads back null until the onboarding step is saved', async () => {
    const { slug } = await asResident()

    const res = await readProfile(slug)

    expect(res.status).toBe(200)
    expect(res.data.profile).toBeNull()
  })

  it('reads back exactly what the write stored', async () => {
    const { slug } = await asResident()
    await service.client.put('/v1/resident-join/profile', {
      officeSlug: slug,
      addressLine1: '12 Elm St',
      addressLine2: 'Apt 3',
      city: 'Asheville',
      state: 'NC',
      zip: '28801',
      googlePlaceId: 'place-1',
      consentVersion: 'v1',
    })

    const res = await readProfile(slug)

    expect(res.status).toBe(200)
    expect(res.data.profile).toEqual({
      addressLine1: '12 Elm St',
      addressLine2: 'Apt 3',
      city: 'Asheville',
      state: 'NC',
      zip: '28801',
      googlePlaceId: 'place-1',
      consentVersion: 'v1',
      consentAcceptedAt: expect.any(String),
    })
  })

  // The address is a fact about the person, stored once. Consent is an
  // agreement with one office. A resident who joins a second office reads back
  // the address they already gave, with null consent, which is what sends them
  // through that office's setup step without being asked for the address again.
  it('reads back the address with null consent for a second office that has none', async () => {
    pinFlag(true)
    const first = await seedOffice()
    const second = await seedOffice()
    await addSeat(first, service.user.id)
    await addSeat(second, service.user.id)
    await service.client.put('/v1/resident-join/profile', {
      officeSlug: first.slug,
      addressLine1: '12 Elm St',
      city: 'Asheville',
      state: 'NC',
      zip: '28801',
      consentVersion: 'v1',
    })

    const res = await readProfile(second.slug)

    expect(res.status).toBe(200)
    expect(res.data.profile).toEqual({
      addressLine1: '12 Elm St',
      addressLine2: null,
      city: 'Asheville',
      state: 'NC',
      zip: '28801',
      googlePlaceId: null,
      consentVersion: null,
      consentAcceptedAt: null,
    })
  })

  // The gate is the panel seat plus the office still being open, so an office
  // that closes after the join takes the profile route with it.
  it('404s once the panel is stopped', async () => {
    const { slug } = await asResident()
    await service.prisma.managedCivicPanel.update({
      where: { organizationSlug: slug },
      data: { status: ManagedCivicPanelStatus.stopped },
    })

    const res = await readProfile(slug)

    expect(res.status).toBe(404)
  })

  it.each([OrganizationRole.campaignAdmin, OrganizationRole.volunteer])(
    '404s a %s member of the same office: only a resident has answers here',
    async (role) => {
      pinFlag(true)
      const { slug } = await seedOffice()
      await service.prisma.organizationMembership.create({
        data: { organizationSlug: slug, userId: service.user.id, role },
      })

      const res = await readProfile(slug)

      expect(res.status).toBe(404)
    },
  )

  it('404s the office owner', async () => {
    pinFlag(true)
    const { slug } = await seedOffice({ ownerId: service.user.id })

    const res = await readProfile(slug)

    expect(res.status).toBe(404)
  })

  it('is authenticated', async () => {
    pinFlag(true)
    const { slug } = await seedOffice()

    const res = await readProfile(slug, false)

    expect(res.status).toBe(401)
  })
})

describe('PUT /v1/resident-join/profile', () => {
  const writeProfile = (officeSlug: string, patch = {}) =>
    service.client.put('/v1/resident-join/profile', {
      officeSlug,
      addressLine1: '12 Elm St',
      city: 'Asheville',
      state: 'NC',
      zip: '28801',
      consentVersion: 'v1',
      ...patch,
    })

  const asResident = async () => {
    pinFlag(true)
    const seeded = await seedOffice()
    await addSeat(seeded, service.user.id)
    return seeded
  }

  it('writes the address and stamps consent on this panel', async () => {
    const { slug, panelId } = await asResident()

    const res = await writeProfile(slug)

    expect(res.status).toBe(200)
    expect(res.data.profile.addressLine1).toBe('12 Elm St')
    expect(res.data.profile.consentVersion).toBe('v1')
    const seat = await service.prisma.civicPanelMembership.findUniqueOrThrow({
      where: {
        civicPanelId_userId: {
          civicPanelId: panelId!,
          userId: service.user.id,
        },
      },
    })
    expect(seat.consentVersion).toBe('v1')
    expect(seat.consentAcceptedAt).toBeInstanceOf(Date)
  })

  // The whole reason consent moved off the profile: a second office must be
  // able to collect its own agreement, and doing so must not disturb the first
  // office's record of when the resident agreed to it. The address is not
  // re-asked, but it is re-written by the same upsert, which leaves it intact.
  it('records consent on a second office without touching the first', async () => {
    pinFlag(true)
    const first = await seedOffice()
    const second = await seedOffice()
    await addSeat(first, service.user.id)
    await addSeat(second, service.user.id)
    await writeProfile(first.slug, { consentVersion: 'v1' })
    const firstBefore =
      await service.prisma.civicPanelMembership.findUniqueOrThrow({
        where: {
          civicPanelId_userId: {
            civicPanelId: first.panelId!,
            userId: service.user.id,
          },
        },
        select: { consentVersion: true, consentAcceptedAt: true },
      })

    const res = await writeProfile(second.slug, { consentVersion: 'v2' })

    expect(res.status).toBe(200)
    expect(res.data.profile.consentVersion).toBe('v2')
    const firstAfter =
      await service.prisma.civicPanelMembership.findUniqueOrThrow({
        where: {
          civicPanelId_userId: {
            civicPanelId: first.panelId!,
            userId: service.user.id,
          },
        },
        select: { consentVersion: true, consentAcceptedAt: true },
      })
    const secondAfter =
      await service.prisma.civicPanelMembership.findUniqueOrThrow({
        where: {
          civicPanelId_userId: {
            civicPanelId: second.panelId!,
            userId: service.user.id,
          },
        },
        select: { consentVersion: true, consentAcceptedAt: true },
      })
    expect(firstAfter).toEqual(firstBefore)
    expect(secondAfter.consentVersion).toBe('v2')
    expect(secondAfter.consentAcceptedAt).toBeInstanceOf(Date)
    expect(
      await service.prisma.residentProfile.count({
        where: { userId: service.user.id },
      }),
    ).toBe(1)
  })

  it('upserts: a revisit replaces the one row', async () => {
    const { slug } = await asResident()
    await writeProfile(slug)

    await writeProfile(slug, { addressLine1: '14 Elm St' })

    const rows = await service.prisma.residentProfile.findMany({
      where: { userId: service.user.id },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.addressLine1).toBe('14 Elm St')
  })

  it('accepts a hand-typed address with no place id and no unit line', async () => {
    const { slug } = await asResident()

    const res = await writeProfile(slug, { addressLine2: '' })

    expect(res.status).toBe(200)
    expect(res.data.profile.googlePlaceId).toBeNull()
    expect(res.data.profile.addressLine2).toBeNull()
  })

  it('404s a non-resident and writes nothing', async () => {
    pinFlag(true)
    const { slug } = await seedOffice()
    await service.prisma.organizationMembership.create({
      data: {
        organizationSlug: slug,
        userId: service.user.id,
        role: OrganizationRole.volunteer,
      },
    })

    const res = await writeProfile(slug)

    expect(res.status).toBe(404)
    expect(
      await service.prisma.residentProfile.count({
        where: { userId: service.user.id },
      }),
    ).toBe(0)
  })

  it('404s an office the flag closes and writes nothing', async () => {
    const { slug } = await asResident()
    pinFlag(false)

    const res = await writeProfile(slug)

    expect(res.status).toBe(404)
    expect(
      await service.prisma.residentProfile.count({
        where: { userId: service.user.id },
      }),
    ).toBe(0)
  })

  it('is authenticated', async () => {
    pinFlag(true)
    const { slug } = await seedOffice()

    const res = await service.client.put(
      '/v1/resident-join/profile',
      { officeSlug: slug, addressLine1: '12 Elm St' },
      { headers: { Authorization: 'Bearer not-a-session' } },
    )

    expect(res.status).toBe(401)
  })

  it('rejects a state that is not a 2-letter code', async () => {
    const { slug } = await asResident()

    const res = await writeProfile(slug, { state: 'North Carolina' })

    expect(res.status).toBe(400)
  })

  it('rejects a missing consent version', async () => {
    const { slug } = await asResident()

    const res = await writeProfile(slug, { consentVersion: '' })

    expect(res.status).toBe(400)
  })

  // The timestamp is gp-api's evidence, not the client's claim, so there is no
  // field for it: a body that carries one has it stripped, and the stored time
  // is the server's.
  it('ignores a client-supplied consent timestamp', async () => {
    const { slug, panelId } = await asResident()

    await writeProfile(slug, { consentAcceptedAt: '2020-01-01T00:00:00.000Z' })

    const seat = await service.prisma.civicPanelMembership.findUniqueOrThrow({
      where: {
        civicPanelId_userId: {
          civicPanelId: panelId!,
          userId: service.user.id,
        },
      },
    })
    expect(seat.consentAcceptedAt?.getUTCFullYear()).toBe(
      new Date().getUTCFullYear(),
    )
  })
})

describe('POST /v1/resident-join/panel', () => {
  const joinPanel = (officeSlug: string) =>
    service.client.post('/v1/resident-join/panel', { officeSlug })

  const asResident = async () => {
    pinFlag(true)
    const seeded = await seedOffice()
    await addSeat(seeded, service.user.id)
    return seeded
  }

  const consentTo = (officeSlug: string) =>
    service.client.put('/v1/resident-join/profile', {
      officeSlug,
      addressLine1: '12 Elm St',
      city: 'Asheville',
      state: 'NC',
      zip: '28801',
      consentVersion: 'v1',
    })

  const civicPanelStatus = (organizationSlug: string, personId: string) =>
    service.prisma.contactCurrentStatus.findUnique({
      where: {
        organizationSlug_personId_field: {
          organizationSlug,
          personId,
          field: 'civic_panel',
        },
      },
    })

  // The sign-up holds a CivicPanelMembership seat and consent; the contact
  // record's civic_panel field reads the layered status, which nothing on that
  // path wrote — so a freshly signed-up resident read as `left`.
  it('marks a consented resident on the panel once the match recorded a person id', async () => {
    const { slug } = await asResident()
    await consentTo(slug)
    const personId = '0198a0b0-0000-7000-8000-000000000001'
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { residentPersonId: personId },
    })

    const res = await joinPanel(slug)

    expect(res.status).toBe(200)
    expect(res.data).toEqual({ civicPanel: 'member' })
    expect((await civicPanelStatus(slug, personId))?.value).toBe('member')
  })

  it('writes nothing while the resident has no person id yet', async () => {
    const { slug } = await asResident()
    await consentTo(slug)

    const res = await joinPanel(slug)

    expect(res.status).toBe(200)
    expect(
      await service.prisma.contactCurrentStatus.findFirst({
        where: { organizationSlug: slug, field: 'civic_panel' },
      }),
    ).toBeNull()
  })

  // Consent is per panel; a resident who agreed to another office holds a seat
  // here without one, and must not be marked on this panel until they agree.
  it('refuses a seat without this office’s consent', async () => {
    const { slug } = await asResident()

    const res = await joinPanel(slug)

    expect(res.status).toBe(400)
  })

  it('is idempotent: a repeat call keeps one member row', async () => {
    const { slug } = await asResident()
    await consentTo(slug)
    const personId = '0198a0b0-0000-7000-8000-000000000002'
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { residentPersonId: personId },
    })

    await joinPanel(slug)
    const second = await joinPanel(slug)

    expect(second.status).toBe(200)
    expect(second.data).toEqual({ civicPanel: 'member' })
    expect(
      await service.prisma.contactStatusEvent.count({
        where: { organizationSlug: slug, personId, field: 'civic_panel' },
      }),
    ).toBe(1)
  })

  // The client calls this on every visit to the setup step, so a resident who
  // has since left the panel must not be put back on it — that would text
  // somebody who opted out. Only an absent row is seeded.
  it('does not put a resident back on the panel after they left', async () => {
    const { slug } = await asResident()
    await consentTo(slug)
    const personId = '0198a0b0-0000-7000-8000-000000000003'
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { residentPersonId: personId },
    })
    await service.prisma.contactCurrentStatus.create({
      data: {
        organizationSlug: slug,
        personId,
        field: 'civic_panel',
        value: 'left',
      },
    })

    const res = await joinPanel(slug)

    expect(res.status).toBe(200)
    expect(res.data).toEqual({ civicPanel: 'left' })
    expect((await civicPanelStatus(slug, personId))?.value).toBe('left')
    expect(
      await service.prisma.contactStatusEvent.count({
        where: { organizationSlug: slug, personId, field: 'civic_panel' },
      }),
    ).toBe(0)
  })
})
