import { randomUUID } from 'crypto'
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
  if (options.panelStatus !== null) {
    await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: slug,
        status: options.panelStatus ?? ManagedCivicPanelStatus.building,
        inviteMessage: 'Reply JOIN to hear from me.',
        consentVersion: 'v1',
        approvedAt: new Date(),
        goalMembers: 100,
      },
    })
  }
  return { slug, ownerId }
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

const residentMemberships = (slug: string) =>
  service.prisma.organizationMembership.findMany({
    where: { organizationSlug: slug, userId: service.user.id },
  })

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
  it('writes a resident membership once and is idempotent', async () => {
    pinFlag(true)
    const { slug } = await seedOffice()

    const first = await residentJoin(slug)
    const second = await residentJoin(slug)

    expect(first.status).toBe(200)
    expect(first.data.role).toBe(OrganizationRole.resident)
    expect(first.data.alreadyMember).toBe(false)
    expect(second.status).toBe(200)
    expect(second.data.role).toBe(OrganizationRole.resident)
    expect(second.data.alreadyMember).toBe(true)

    const rows = await residentMemberships(slug)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.role).toBe(OrganizationRole.resident)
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
      expect((await residentMemberships(slug))[0]?.role).toBe(role)
    },
  )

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
  })
})

describe('a resident is denied every staff and volunteer surface', () => {
  const asResident = async (office = {}) => {
    pinFlag(true)
    const seeded = await seedOffice(office)
    await service.prisma.organizationMembership.create({
      data: {
        organizationSlug: seeded.slug,
        userId: service.user.id,
        role: OrganizationRole.resident,
      },
    })
    return seeded
  }

  it('is denied the default manager posture on an org route', async () => {
    const { slug } = await asResident()

    const res = await service.client.get('/v1/contacts/civic-panel/managed', {
      headers: { [ORG_SLUG_HEADER]: slug },
    })

    expect(res.status).toBe(403)
  })

  it('is denied an @AllowVolunteer route', async () => {
    const { slug } = await asResident()

    const res = await service.client.get('/v1/outreach/assignments/mine', {
      headers: { [ORG_SLUG_HEADER]: slug },
    })

    expect(res.status).toBe(403)
  })

  it('is denied the voter file', async () => {
    const { slug } = await asResident()

    const res = await service.client.get('/v1/voters/voter-file', {
      headers: { [ORG_SLUG_HEADER]: slug },
    })

    expect(res.status).toBe(403)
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

    expect(team.status).toBe(403)
    expect(stats.status).toBe(403)
  })
})

describe('residents stay out of the team list', () => {
  it('is not listed as a member and has no stats row for the owner', async () => {
    pinFlag(true)
    const { slug } = await seedOffice({ ownerId: service.user.id })
    const resident = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: `${slug}-resident@example.com`,
      },
    })
    await service.prisma.organizationMembership.create({
      data: {
        organizationSlug: slug,
        userId: resident.id,
        role: OrganizationRole.resident,
      },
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
