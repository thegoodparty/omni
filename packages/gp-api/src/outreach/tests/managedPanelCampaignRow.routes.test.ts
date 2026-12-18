import { randomUUID } from 'node:crypto'
import { HttpStatus } from '@nestjs/common'
import { addDays, format, parseISO } from 'date-fns'
import { formatInTimeZone } from 'date-fns-tz'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  CIVIC_PANEL_JOIN_LINE,
  type OutreachDetail,
  type SmsOutreachReplies,
  type SmsOutreachResults,
} from '@goodparty_org/contracts'
import { useTestService } from '@/test-service'
import {
  OutreachFunding,
  OutreachStatus,
  OutreachType,
  PollIndividualMessageSender,
} from '@/generated/prisma'
import { FeaturesService } from '@/features/services/features.service'
import {
  CENSUS_COMPOSITION_SOURCE,
  type CensusCompositionSource,
} from '@/priorities/services/censusComposition'
import { ManagedPanelFundingReconcileService } from '../services/managedPanelFundingReconcile.service'

const service = useTestService()

const ORG_SLUG_HEADER = 'X-Organization-Slug'
const INVITE = `Hi {{first_name}}, it's Mayor Lee. I want to hear from you.\n\n${CIVIC_PANEL_JOIN_LINE}\n\nReply STOP to opt out.`
const EDITED = `Hi {{first_name}}, it's Mayor Lee. Tell me what you think.\n\n${CIVIC_PANEL_JOIN_LINE}\n\nReply STOP to opt out.`
const DAY = 'yyyy-MM-dd'

// Days counted from today in Pacific, the day gp-api schedules against.
const pacificDay = (days: number) =>
  addDays(
    parseISO(formatInTimeZone(new Date(), 'America/Los_Angeles', DAY)),
    days,
  )

type HistoryRow = OutreachDetail & { id: number }

const headers = (slug: string) => ({ [ORG_SLUG_HEADER]: slug })

const stubAnswersNeeded = () => {
  const spy = vi
    .spyOn(
      service.app.get<CensusCompositionSource>(CENSUS_COMPOSITION_SOURCE),
      'districtAnswersNeeded',
    )
    .mockResolvedValue(400)
  onTestFinished(() => spy.mockRestore())
}

const approvedPanel = async () => {
  stubAnswersNeeded()
  const slug = `eo-panel-row-${randomUUID()}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id, overrideDistrictId: randomUUID() },
  })
  await service.prisma.electedOffice.create({
    data: { userId: service.user.id, organizationSlug: slug },
  })
  const res = await service.client.post(
    '/v1/contacts/civic-panel/managed',
    { inviteMessage: INVITE, consentVersion: '2026-10-22' },
    { headers: headers(slug), validateStatus: () => true },
  )
  expect(res.status).toBe(HttpStatus.OK)
  const panel = await service.prisma.managedCivicPanel.update({
    where: { organizationSlug: slug },
    data: { firstSendDate: format(pacificDay(20), DAY) },
  })
  const row = await service.prisma.outreach.findUniqueOrThrow({
    where: { managedCivicPanelId: panel.id },
  })
  return { slug, panel, row }
}

const history = async (slug: string) =>
  (
    await service.client.get<HistoryRow[]>('/v1/outreach/serve', {
      headers: headers(slug),
    })
  ).data

const edit = (slug: string, id: number, message: string) =>
  service.client.patch<OutreachDetail>(
    `/v1/outreach/serve/${id}/civic-panel-invite`,
    { message },
    { headers: headers(slug), validateStatus: () => true },
  )

const addWaveSend = async (panelId: string, slug: string, sent: boolean) => {
  const wave = await service.prisma.managedPanelWave.create({
    data: {
      enrollmentId: panelId,
      wave: 1,
      sentAt: sent ? new Date() : null,
    },
  })
  return service.prisma.outreach.create({
    data: {
      campaignId: null,
      organizationSlug: slug,
      outreachType: OutreachType.text,
      status: sent ? OutreachStatus.pending : OutreachStatus.pending_payment,
      fundedBy: sent ? OutreachFunding.goodparty_pilot : null,
      message: INVITE,
      textCount: 120,
      managedPanelWaveId: wave.id,
    },
  })
}

describe('a managed civic panel in the outreach history', () => {
  it('is one scheduled row from approval, with the invite and first day', async () => {
    const { slug, panel, row } = await approvedPanel()

    expect(row).toMatchObject({
      organizationSlug: slug,
      campaignId: null,
      outreachType: OutreachType.text,
      status: OutreachStatus.pending,
      message: INVITE,
    })
    const rows = await history(slug)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: row.id,
      scheduledLocalDate: panel.firstSendDate,
      civicPanel: {
        status: 'building',
        wavesSent: 0,
        firstSendDate: panel.firstSendDate,
        editable: true,
      },
    })
  })

  it('keeps each wave send out of the history and counts it on the row', async () => {
    const { slug, panel, row } = await approvedPanel()
    await addWaveSend(panel.id, slug, true)

    const rows = await history(slug)
    expect(rows.map((r) => r.id)).toEqual([row.id])
    expect(rows[0]).toMatchObject({
      textCount: 120,
      civicPanel: { wavesSent: 1, editable: false },
    })
  })

  it('rolls every wave up into the results read', async () => {
    const { slug, panel, row } = await approvedPanel()
    const send = await addWaveSend(panel.id, slug, true)
    await service.prisma.contactInteractionText.createMany({
      data: [
        { personId: randomUUID(), respondedAt: new Date() },
        { personId: randomUUID(), optedOutAt: new Date() },
        { personId: randomUUID() },
      ].map((person) => ({
        ...person,
        organizationSlug: slug,
        outreachId: send.id,
        occurredAt: new Date(),
      })),
    })

    const res = await service.client.get<SmsOutreachResults>(
      `/v1/outreach/serve/${row.id}/results`,
      { headers: headers(slug) },
    )
    expect(res.data).toEqual({
      contacts: 3,
      responded: 1,
      optedOut: 1,
      notDelivered: null,
    })
  })

  it('takes the new words, off the shelf, when a stopped panel is approved again', async () => {
    const { slug, panel, row } = await approvedPanel()
    await service.prisma.managedCivicPanel.update({
      where: { id: panel.id },
      data: { status: 'stopped', stoppedAt: new Date() },
    })
    await service.prisma.outreach.update({
      where: { id: row.id },
      data: { archivedAt: new Date() },
    })

    const res = await service.client.post(
      '/v1/contacts/civic-panel/managed',
      { inviteMessage: EDITED, consentVersion: '2026-10-22' },
      { headers: headers(slug), validateStatus: () => true },
    )

    expect(res.status).toBe(HttpStatus.OK)
    const after = await service.prisma.outreach.findUniqueOrThrow({
      where: { managedCivicPanelId: panel.id },
    })
    expect(after).toMatchObject({
      id: row.id,
      message: EDITED,
      archivedAt: null,
    })
  })

  it("lists every wave's replies under the row", async () => {
    const { slug, panel, row } = await approvedPanel()
    const send = await addWaveSend(panel.id, slug, true)
    const reply = await service.prisma.pollIndividualMessage.create({
      data: {
        id: randomUUID(),
        personId: randomUUID(),
        sentAt: new Date(),
        sender: PollIndividualMessageSender.CONSTITUENT,
        content: 'JOIN',
        outreachId: send.id,
      },
    })

    const res = await service.client.get<SmsOutreachReplies>(
      `/v1/outreach/serve/${row.id}/replies`,
      { headers: headers(slug) },
    )

    expect(res.data.total).toBe(1)
    expect(res.data.replies.map((r) => r.id)).toEqual([reply.id])
  })

  it('is never read as an unfunded send by the funding reconcile', async () => {
    await approvedPanel()
    const mismatches = await service.app
      .get(ManagedPanelFundingReconcileService)
      .reconcile()
    expect(mismatches).toEqual([])
  })
})

describe('editing an approved invite', () => {
  it('records the edit on the panel and the row without approving again', async () => {
    const { slug, panel, row } = await approvedPanel()

    const res = await edit(slug, row.id, EDITED)

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.message).toBe(EDITED)
    const after = await service.prisma.managedCivicPanel.findUniqueOrThrow({
      where: { id: panel.id },
    })
    expect(after).toMatchObject({
      inviteMessage: EDITED,
      editedById: service.user.id,
      consentVersion: panel.consentVersion,
      approvedAt: panel.approvedAt,
    })
    expect(after.editedAt).not.toBeNull()
  })

  it('409s once the first wave is drawn', async () => {
    const { slug, panel, row } = await approvedPanel()
    await addWaveSend(panel.id, slug, false)

    expect((await edit(slug, row.id, EDITED)).status).toBe(HttpStatus.CONFLICT)
    const after = await service.prisma.managedCivicPanel.findUniqueOrThrow({
      where: { id: panel.id },
    })
    expect(after.inviteMessage).toBe(INVITE)
  })

  it('409s from the day before the first send', async () => {
    const { slug, panel, row } = await approvedPanel()
    await service.prisma.managedCivicPanel.update({
      where: { id: panel.id },
      data: { firstSendDate: format(pacificDay(1), DAY) },
    })

    expect((await edit(slug, row.id, EDITED)).status).toBe(HttpStatus.CONFLICT)
  })

  // Between 00:00 and 08:00 UTC the UTC date is a day ahead of Pacific, so
  // a fixture or guard that reads the UTC calendar lands a day off. Pin the
  // clock inside that window so the boundary is checked on every run.
  it.each([
    { daysOut: 1, status: HttpStatus.CONFLICT },
    { daysOut: 2, status: HttpStatus.OK },
  ])(
    'on a Pacific evening, $daysOut Pacific day(s) out gives $status',
    async ({ daysOut, status }) => {
      const now = new Date()
      const pinned = new Date(now)
      pinned.setUTCHours(0, 30, 0, 0)
      if (pinned > now) pinned.setUTCDate(pinned.getUTCDate() - 1)
      vi.useFakeTimers({ toFake: ['Date'], now: pinned })
      onTestFinished(() => {
        vi.useRealTimers()
      })
      expect(formatInTimeZone(pinned, 'America/Los_Angeles', DAY)).not.toBe(
        formatInTimeZone(pinned, 'UTC', DAY),
      )

      const { slug, panel, row } = await approvedPanel()
      await service.prisma.managedCivicPanel.update({
        where: { id: panel.id },
        data: { firstSendDate: format(pacificDay(daysOut), DAY) },
      })

      expect((await edit(slug, row.id, EDITED)).status).toBe(status)
    },
  )

  it('400s an invite without its join line', async () => {
    const { slug, row } = await approvedPanel()
    const res = await edit(slug, row.id, 'Hi there.\n\nReply STOP to opt out.')
    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it("404s another office's row and a row that is not a panel's", async () => {
    const { row } = await approvedPanel()
    const other = await approvedPanel()
    expect((await edit(other.slug, row.id, EDITED)).status).toBe(
      HttpStatus.NOT_FOUND,
    )
    const plain = await service.prisma.outreach.create({
      data: {
        campaignId: null,
        organizationSlug: other.slug,
        outreachType: OutreachType.text,
        status: OutreachStatus.pending,
        message: INVITE,
      },
    })
    expect((await edit(other.slug, plain.id, EDITED)).status).toBe(
      HttpStatus.NOT_FOUND,
    )
  })

  it('404s with the civic panel flag off', async () => {
    const { slug, row } = await approvedPanel()
    const flag = vi
      .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
      .mockResolvedValue(false)
    onTestFinished(() => flag.mockRestore())
    expect((await edit(slug, row.id, EDITED)).status).toBe(HttpStatus.NOT_FOUND)
  })
})
