import { randomUUID } from 'node:crypto'
import { HttpStatus } from '@nestjs/common'
import {
  addDays,
  format,
  isWeekend,
  nextMonday,
  nextSaturday,
  nextSunday,
  parseISO,
  previousFriday,
  subDays,
} from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  CIVIC_PANEL_JOIN_LINE,
  CIVIC_PANEL_LEAVE_LINE,
  MANAGED_PANEL_FIRST_SEND_MAX_DAYS,
  MANAGED_PANEL_PLAN_MAX_DAYS,
  SMS_COMPOSED_MAX_LENGTH,
  type ManagedCivicPanelPlanResponse,
  type ManagedCivicPanelResponse,
} from '@goodparty_org/contracts'
import { useTestService } from '@/test-service'
import { ManagedCivicPanelStatus } from '@/generated/prisma'
import { FeaturesService } from '@/features/services/features.service'

const service = useTestService()

const ORG_SLUG_HEADER = 'X-Organization-Slug'
const PANEL_PATH = '/v1/contacts/civic-panel/managed'
const PATH = `${PANEL_PATH}/plan`

const INVITE = `Hi, it's Mayor Lee. I want to hear from you before I decide.\n\n${CIVIC_PANEL_JOIN_LINE}\n\nReply STOP to opt out.`
const CONSENT = '2026-10-22'
const DAY = 'yyyy-MM-dd'

// Days counted from today in Pacific, the day gp-api schedules against.
const pacificDay = (days: number) =>
  addDays(
    parseISO(formatInTimeZone(new Date(), 'America/Los_Angeles', DAY)),
    days,
  )
const weekdayFrom = (days: number) => {
  const day = pacificDay(days)
  return format(isWeekend(day) ? nextMonday(day) : day, DAY)
}
const weekdayUpTo = (days: number) => {
  const day = pacificDay(days)
  return format(isWeekend(day) ? previousFriday(day) : day, DAY)
}
const LATER = weekdayFrom(MANAGED_PANEL_FIRST_SEND_MAX_DAYS + 15)

const seedOrg = async (prefix: 'eo' | 'campaign' = 'eo') => {
  const slug = `${prefix}-managed-plan-${randomUUID()}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id, overrideDistrictId: randomUUID() },
  })
  return slug
}

const options = (slug: string) => ({
  headers: { [ORG_SLUG_HEADER]: slug },
  validateStatus: () => true,
})

const withDate = (firstSendDate: string) => ({
  inviteMessage: INVITE,
  consentVersion: CONSENT,
  firstSendDate,
})

const get = (slug: string) =>
  service.client.get<ManagedCivicPanelPlanResponse>(PATH, options(slug))

const save = (slug: string, body: Record<string, unknown> = withDate(LATER)) =>
  service.client.put<ManagedCivicPanelPlanResponse>(PATH, body, options(slug))

const remove = (slug: string) => service.client.delete(PATH, options(slug))

const approve = (slug: string, body: Record<string, unknown>) =>
  service.client.post<ManagedCivicPanelResponse>(
    PANEL_PATH,
    body,
    options(slug),
  )

const planCount = (slug: string) =>
  service.prisma.managedCivicPanelPlan.count({
    where: { organizationSlug: slug },
  })

const flagOff = () => {
  const flag = vi
    .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
    .mockResolvedValue(false)
  onTestFinished(() => flag.mockRestore())
}

describe('managed civic panel plan with the flag off', () => {
  it('404s every route', async () => {
    const slug = await seedOrg()
    flagOff()

    expect((await get(slug)).status).toBe(HttpStatus.NOT_FOUND)
    expect((await save(slug)).status).toBe(HttpStatus.NOT_FOUND)
    expect((await remove(slug)).status).toBe(HttpStatus.NOT_FOUND)
    expect(await planCount(slug)).toBe(0)
  })
})

describe('GET /v1/contacts/civic-panel/managed/plan', () => {
  it('reads null with no plan saved', async () => {
    const slug = await seedOrg()

    const res = await get(slug)

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toEqual({ plan: null })
  })

  it('400s for a campaign', async () => {
    const slug = await seedOrg('campaign')

    expect((await get(slug)).status).toBe(HttpStatus.BAD_REQUEST)
    expect((await save(slug)).status).toBe(HttpStatus.BAD_REQUEST)
    expect((await remove(slug)).status).toBe(HttpStatus.BAD_REQUEST)
  })
})

describe('PUT /v1/contacts/civic-panel/managed/plan', () => {
  it('saves a day past the 30-day cap and reads it back', async () => {
    const slug = await seedOrg()

    const res = await save(slug)

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.plan).toEqual({
      inviteMessage: INVITE,
      consentVersion: CONSENT,
      firstSendDate: LATER,
      createdAt: expect.any(String),
    })
    expect((await get(slug)).data).toEqual(res.data)
    const row = await service.prisma.managedCivicPanelPlan.findUniqueOrThrow({
      where: { organizationSlug: slug },
    })
    expect(row.createdByUserId).toBe(service.user.id)
    expect(row.createdAt.toISOString()).toBe(res.data.plan?.createdAt)
  })

  it('starts no civic panel', async () => {
    const slug = await seedOrg()

    await save(slug)

    expect(
      await service.prisma.managedCivicPanel.count({
        where: { organizationSlug: slug },
      }),
    ).toBe(0)
    const panel = await service.client.get<ManagedCivicPanelResponse>(
      PANEL_PATH,
      options(slug),
    )
    expect(panel.data).toEqual({ panel: null })
  })

  it('takes tomorrow, a day inside the cap, and the last day', async () => {
    const dates = [
      weekdayFrom(1),
      weekdayFrom(10),
      weekdayUpTo(MANAGED_PANEL_PLAN_MAX_DAYS),
    ]

    for (const firstSendDate of dates) {
      const slug = await seedOrg()
      const res = await save(slug, withDate(firstSendDate))

      expect(res.status).toBe(HttpStatus.OK)
      expect(res.data.plan?.firstSendDate).toBe(firstSendDate)
    }
  })

  it('replaces the plan on a second save', async () => {
    const slug = await seedOrg()
    await save(slug)
    const savedBefore = subDays(new Date(), 3)
    await service.prisma.managedCivicPanelPlan.update({
      where: { organizationSlug: slug },
      data: { createdAt: savedBefore },
    })
    const inviteMessage = `Another invite.\n\n${CIVIC_PANEL_JOIN_LINE}\n\nReply STOP to opt out.`
    const firstSendDate = weekdayFrom(MANAGED_PANEL_FIRST_SEND_MAX_DAYS + 40)

    const res = await save(slug, {
      inviteMessage,
      consentVersion: 'v2',
      firstSendDate,
    })

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.plan).toMatchObject({
      inviteMessage,
      consentVersion: 'v2',
      firstSendDate,
    })
    expect((await get(slug)).data).toEqual(res.data)
    expect(await planCount(slug)).toBe(1)
    expect(
      parseISO(String(res.data.plan?.createdAt)).getTime(),
    ).toBeGreaterThan(addDays(savedBefore, 2).getTime())
  })

  it('400s an invite the approval would refuse', async () => {
    const slug = await seedOrg()
    const invites = [
      'Hi, it’s Mayor Lee.\n\nReply STOP to opt out.',
      `Hi.\n\nReply JOIN to join my citizens' panel. My office will text you about once a month to ask what you think before I decide. Empowered by GoodParty.org.\n\nReply STOP to opt out.`,
      `Hi, it's Mayor Lee.\n\n${CIVIC_PANEL_JOIN_LINE}`,
      `${CIVIC_PANEL_JOIN_LINE}\n\n${CIVIC_PANEL_JOIN_LINE}\n\nReply STOP to opt out.`,
      `${CIVIC_PANEL_JOIN_LINE}\n\n${CIVIC_PANEL_LEAVE_LINE}\n\nReply STOP to opt out.`,
      `${'a'.repeat(SMS_COMPOSED_MAX_LENGTH)}\n\n${CIVIC_PANEL_JOIN_LINE}\n\nReply STOP to opt out.`,
    ]

    for (const inviteMessage of invites) {
      const body = { ...withDate(LATER), inviteMessage }
      expect((await save(slug, body)).status).toBe(HttpStatus.BAD_REQUEST)
      // The same words fail the approval, so a plan never holds an invite
      // that could not be approved.
      expect(
        (await approve(slug, { inviteMessage, consentVersion: CONSENT }))
          .status,
      ).toBe(HttpStatus.BAD_REQUEST)
    }
    expect(await planCount(slug)).toBe(0)
  })

  it('400s today and a day in the past', async () => {
    const slug = await seedOrg()

    for (const days of [0, -1, -30]) {
      const res = await save(slug, withDate(format(pacificDay(days), DAY)))

      expect(res.status).toBe(HttpStatus.BAD_REQUEST)
      expect(JSON.stringify(res.data)).toContain(
        'The first invites can start tomorrow',
      )
    }
    expect(await planCount(slug)).toBe(0)
  })

  it('400s a weekend day, near or far', async () => {
    const slug = await seedOrg()
    const weekends = [
      nextSaturday(pacificDay(0)),
      nextSaturday(pacificDay(40)),
      nextSunday(pacificDay(200)),
    ]

    for (const day of weekends) {
      const res = await save(slug, withDate(format(day, DAY)))

      expect(res.status).toBe(HttpStatus.BAD_REQUEST)
      expect(JSON.stringify(res.data)).toContain(
        'Cannot schedule on the weekend',
      )
    }
    expect(await planCount(slug)).toBe(0)
  })

  it('400s a weekday more than 365 days out', async () => {
    const slug = await seedOrg()

    const res = await save(
      slug,
      withDate(weekdayFrom(MANAGED_PANEL_PLAN_MAX_DAYS + 1)),
    )

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(JSON.stringify(res.data)).toContain(
      'Cannot schedule more than 365 days in advance',
    )
    expect(await planCount(slug)).toBe(0)
  })

  it('400s a day that does not exist, no day, or an unknown key', async () => {
    const slug = await seedOrg()
    const bodies = [
      withDate('2027-02-30'),
      withDate('next Tuesday'),
      { inviteMessage: INVITE, consentVersion: CONSENT },
      { inviteMessage: INVITE, firstSendDate: LATER },
      { ...withDate(LATER), goalMembers: 5 },
    ]

    for (const body of bodies) {
      expect((await save(slug, body)).status).toBe(HttpStatus.BAD_REQUEST)
    }
    expect(await planCount(slug)).toBe(0)
  })

  it('409s once the office has a civic panel building', async () => {
    const slug = await seedOrg()
    await approve(slug, { inviteMessage: INVITE, consentVersion: CONSENT })

    for (const status of [
      ManagedCivicPanelStatus.building,
      ManagedCivicPanelStatus.paused,
      ManagedCivicPanelStatus.ready,
      ManagedCivicPanelStatus.exhausted,
    ]) {
      await service.prisma.managedCivicPanel.update({
        where: { organizationSlug: slug },
        data: { status },
      })
      expect((await save(slug)).status).toBe(HttpStatus.CONFLICT)
    }
    expect(await planCount(slug)).toBe(0)
  })

  it('saves over a stopped civic panel', async () => {
    const slug = await seedOrg()
    await approve(slug, { inviteMessage: INVITE, consentVersion: CONSENT })
    await service.prisma.managedCivicPanel.update({
      where: { organizationSlug: slug },
      data: { status: ManagedCivicPanelStatus.stopped, stoppedAt: new Date() },
    })

    const res = await save(slug)

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.plan?.firstSendDate).toBe(LATER)
  })
})

describe('DELETE /v1/contacts/civic-panel/managed/plan', () => {
  it('removes the plan', async () => {
    const slug = await seedOrg()
    await save(slug)

    const res = await remove(slug)

    expect(res.status).toBe(HttpStatus.NO_CONTENT)
    expect((await get(slug)).data).toEqual({ plan: null })
    expect(await planCount(slug)).toBe(0)
  })

  it('204s with no plan to remove', async () => {
    const slug = await seedOrg()

    expect((await remove(slug)).status).toBe(HttpStatus.NO_CONTENT)
  })
})

describe('approving with a plan saved', () => {
  const nearBody = () => withDate(weekdayFrom(5))

  it('removes the plan with the approval', async () => {
    const slug = await seedOrg()
    await save(slug)

    const res = await approve(slug, nearBody())

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.panel?.status).toBe('building')
    expect((await get(slug)).data).toEqual({ plan: null })
    expect(await planCount(slug)).toBe(0)
  })

  it('keeps the plan when the approval is refused', async () => {
    const slug = await seedOrg()
    await save(slug)

    const res = await approve(slug, withDate(LATER))

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect((await get(slug)).data.plan?.firstSendDate).toBe(LATER)
  })

  it('removes the plan when a stopped civic panel is approved again', async () => {
    const slug = await seedOrg()
    await approve(slug, nearBody())
    await service.prisma.managedCivicPanel.update({
      where: { organizationSlug: slug },
      data: { status: ManagedCivicPanelStatus.stopped, stoppedAt: new Date() },
    })
    await save(slug)

    const res = await approve(slug, nearBody())

    expect(res.data.panel?.status).toBe('building')
    expect(await planCount(slug)).toBe(0)
  })

  it('removes a plan left beside a civic panel already building', async () => {
    const slug = await seedOrg()
    await approve(slug, nearBody())
    await service.prisma.managedCivicPanelPlan.create({
      data: {
        organizationSlug: slug,
        inviteMessage: INVITE,
        consentVersion: CONSENT,
        firstSendDate: parseISO(`${LATER}T00:00:00.000Z`),
        createdByUserId: service.user.id,
      },
    })

    const res = await approve(slug, nearBody())

    expect(res.status).toBe(HttpStatus.OK)
    expect(await planCount(slug)).toBe(0)
  })
})

describe('managed civic panel plan org scoping', () => {
  it('never reads, replaces or removes another office’s plan', async () => {
    const mine = await seedOrg()
    const sibling = await seedOrg()
    await save(sibling)

    expect((await get(mine)).data).toEqual({ plan: null })
    await remove(mine)
    await approve(mine, withDate(weekdayFrom(5)))

    expect((await get(sibling)).data.plan?.firstSendDate).toBe(LATER)
  })

  it('refuses an office the user is not a member of', async () => {
    const otherUser = await service.prisma.user.create({
      data: {
        clerkId: `user_${randomUUID()}`,
        email: `managed-plan-${randomUUID()}@example.com`,
      },
    })
    const theirs = `eo-managed-plan-${randomUUID()}`
    await service.prisma.organization.create({
      data: { slug: theirs, ownerId: otherUser.id },
    })
    await service.prisma.managedCivicPanelPlan.create({
      data: {
        organizationSlug: theirs,
        inviteMessage: INVITE,
        consentVersion: CONSENT,
        firstSendDate: parseISO(`${LATER}T00:00:00.000Z`),
        createdByUserId: otherUser.id,
      },
    })

    expect((await get(theirs)).status).toBe(HttpStatus.NOT_FOUND)
    expect((await save(theirs, withDate(weekdayFrom(60)))).status).toBe(
      HttpStatus.NOT_FOUND,
    )
    expect((await remove(theirs)).status).toBe(HttpStatus.NOT_FOUND)
    const row = await service.prisma.managedCivicPanelPlan.findUniqueOrThrow({
      where: { organizationSlug: theirs },
    })
    expect(row.firstSendDate.toISOString().slice(0, 10)).toBe(LATER)
    expect(row.createdByUserId).toBe(otherUser.id)
  })
})
