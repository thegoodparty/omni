import { addBusinessDays, addDays, format, max, parseISO } from 'date-fns'
import { HttpStatus } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FOLLOW_UP_BUSINESS_DAYS } from '@goodparty_org/contracts'
import {
  AUTH_PROVIDER_TOKEN,
  AuthProvider,
} from '@/authentication/interfaces/auth-provider.interface'
import { useTestService } from '@/test-service'
import { roundTwoDrawCutoff } from './services/outreachServeSmsCreate.service'
import {
  Outreach,
  OutreachStatus,
  OutreachType,
  PollIndividualMessageSender,
} from '../generated/prisma'

const service = useTestService()

const ORG_SLUG = 'eo-send-date'
const BASE = '/v1/outreach/admin/results'
const PERSON_ID = 'person-send-date'
const STAFF = 'staffer@goodparty.org'
const DAY = 'yyyy-MM-dd'

const dayFromNow = (days: number) => format(addDays(new Date(), days), DAY)

let send: Outreach

const createSend = (data: {
  status: OutreachStatus
  scheduledLocalDate: string
}) =>
  service.prisma.outreach.create({
    data: {
      organizationSlug: ORG_SLUG,
      outreachType: OutreachType.text,
      name: 'Stay or switch',
      message: 'Should we stay or switch? Reply STOP to opt out.',
      ...data,
    },
  })

const handOff = async (outreachId: number) => {
  await service.prisma.outreachTextRecipient.create({
    data: {
      outreachId,
      organizationSlug: ORG_SLUG,
      personId: PERSON_ID,
      phone: '+13035550101',
    },
  })
  await service.prisma.contactInteractionText.create({
    data: {
      outreachId,
      organizationSlug: ORG_SLUG,
      personId: PERSON_ID,
      occurredAt: new Date(),
      manual: false,
    },
  })
}

const correct = (outreachId: number, sentOn: string) =>
  service.client.put(`${BASE}/sms/${outreachId}/send-date`, {
    sentOn,
    correctedBy: STAFF,
  })

const scheduledOf = async (outreachId: number) =>
  (
    await service.prisma.outreach.findUniqueOrThrow({
      where: { id: outreachId },
    })
  ).scheduledLocalDate

beforeEach(async () => {
  vi.spyOn(
    service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
    'verifyM2MToken',
  ).mockResolvedValue({ id: 'mt_test', subject: 'mch_gp_admin' })
  service.client.defaults.headers.Authorization = 'Bearer mt_test'
  await service.prisma.organization.create({
    data: { slug: ORG_SLUG, ownerId: service.user.id },
  })
  await service.prisma.electedOffice.create({
    data: { organizationSlug: ORG_SLUG, userId: service.user.id },
  })
  // Handed to fulfilment for a day still to come.
  send = await createSend({
    status: OutreachStatus.in_progress,
    scheduledLocalDate: dayFromNow(5),
  })
  await handOff(send.id)
})

describe('GET /v1/outreach/admin/results/sms/:id', () => {
  it("carries the send's date and its first reply's day", async () => {
    await service.prisma.pollIndividualMessage.create({
      data: {
        id: 'reply-1',
        outreachId: send.id,
        personId: PERSON_ID,
        content: 'Stay',
        sender: PollIndividualMessageSender.CONSTITUENT,
        sentAt: new Date('2026-12-10T19:00:00Z'),
      },
    })

    const result = await service.client.get(`${BASE}/sms/${send.id}`)

    expect(result.status).toBe(HttpStatus.OK)
    expect(result.data.sendDate).toEqual({
      sentOn: dayFromNow(5),
      firstReplyOn: '2026-12-10',
      followUpOn: null,
      correctedAt: null,
      correctedBy: null,
    })
  })

  it('has no send date for a text not handed to fulfilment', async () => {
    const pending = await createSend({
      status: OutreachStatus.pending,
      scheduledLocalDate: dayFromNow(5),
    })

    const result = await service.client.get(`${BASE}/sms/${pending.id}`)

    expect(result.status).toBe(HttpStatus.OK)
    expect(result.data.sendDate).toBeNull()
  })
})

describe('PUT /v1/outreach/admin/results/sms/:id/send-date', () => {
  it('moves the send to the day it went out and records who did', async () => {
    const result = await correct(send.id, '2026-12-10')

    expect(result.status).toBe(HttpStatus.OK)
    expect(result.data).toMatchObject({
      sentOn: '2026-12-10',
      correctedBy: STAFF,
    })
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: send.id },
    })
    expect(row).toMatchObject({
      scheduledLocalDate: '2026-12-10',
      sendDateCorrectedBy: STAFF,
      sendDateCorrectedFrom: dayFromNow(5),
      status: OutreachStatus.in_progress,
    })
    expect(row.sendDateCorrectedAt).toBeInstanceOf(Date)
  })

  it("dates the contact's feed by the corrected day, now sent", async () => {
    const feed = () =>
      service.client.get(`/v1/contact-engagement/${PERSON_ID}/activities`, {
        headers: { 'x-organization-slug': ORG_SLUG },
      })
    delete service.client.defaults.headers.Authorization

    // Scheduled for a day to come, so nothing says it went out yet.
    const before = await feed()
    expect(before.status).toBe(HttpStatus.OK)
    expect(before.data.results[0].data.sentOn).toBeNull()

    service.client.defaults.headers.Authorization = 'Bearer mt_test'
    expect((await correct(send.id, '2026-12-10')).status).toBe(HttpStatus.OK)
    delete service.client.defaults.headers.Authorization

    const after = await feed()
    expect(after.data.results[0].data).toMatchObject({
      outreachId: send.id,
      sentOn: '2026-12-10',
    })
  })

  it('moves an undrawn follow-up with its first send', async () => {
    const list = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: ORG_SLUG, sampleSize: 40 },
    })
    const followUp = await service.prisma.outreach.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachType: OutreachType.text,
        status: OutreachStatus.pending,
        roundOneOutreachId: send.id,
        voterFileFilterId: list.id,
        scheduledLocalDate: format(
          addBusinessDays(parseISO(dayFromNow(5)), FOLLOW_UP_BUSINESS_DAYS),
          DAY,
        ),
      },
    })
    const sentOn = dayFromNow(1)
    const expected = format(
      max([
        addBusinessDays(parseISO(sentOn), FOLLOW_UP_BUSINESS_DAYS),
        addBusinessDays(parseISO(roundTwoDrawCutoff(new Date())), 1),
      ]),
      DAY,
    )

    const result = await correct(send.id, sentOn)

    expect(result.status).toBe(HttpStatus.OK)
    expect(result.data.followUpOn).toBe(expected)
    expect(
      await service.prisma.outreach.findUniqueOrThrow({
        where: { id: followUp.id },
      }),
    ).toMatchObject({
      scheduledLocalDate: expected,
      sendDateCorrectedBy: STAFF,
      sendDateCorrectedFrom: followUp.scheduledLocalDate,
    })
  })

  it('leaves a follow-up whose draw is already due', async () => {
    const list = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: ORG_SLUG, sampleSize: 40 },
    })
    const due = roundTwoDrawCutoff(new Date())
    const followUp = await service.prisma.outreach.create({
      data: {
        organizationSlug: ORG_SLUG,
        outreachType: OutreachType.text,
        status: OutreachStatus.pending,
        roundOneOutreachId: send.id,
        voterFileFilterId: list.id,
        scheduledLocalDate: due,
      },
    })

    const result = await correct(send.id, dayFromNow(-3))

    expect(result.status).toBe(HttpStatus.OK)
    expect(result.data.followUpOn).toBeNull()
    expect(await scheduledOf(followUp.id)).toBe(due)
  })

  it('refuses a text not handed to fulfilment', async () => {
    const pending = await createSend({
      status: OutreachStatus.pending,
      scheduledLocalDate: dayFromNow(5),
    })

    const result = await correct(pending.id, '2026-12-10')

    expect(result.status).toBe(HttpStatus.CONFLICT)
    expect(await scheduledOf(pending.id)).toBe(dayFromNow(5))
  })

  it('refuses a day that is not on the calendar', async () => {
    const result = await correct(send.id, '2026-02-30')

    expect(result.status).toBe(HttpStatus.BAD_REQUEST)
    expect(await scheduledOf(send.id)).toBe(dayFromNow(5))
  })

  it('404s an id that is not a text send', async () => {
    expect((await correct(999_999, '2026-12-10')).status).toBe(
      HttpStatus.NOT_FOUND,
    )
  })

  it('refuses a signed-in user', async () => {
    delete service.client.defaults.headers.Authorization

    const result = await correct(send.id, '2026-12-10')

    expect(result.status).toBe(HttpStatus.FORBIDDEN)
    expect(await scheduledOf(send.id)).toBe(dayFromNow(5))
  })
})
