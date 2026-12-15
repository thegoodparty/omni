import { HttpStatus } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTH_PROVIDER_TOKEN,
  AuthProvider,
} from '@/authentication/interfaces/auth-provider.interface'
import { AnalyticsService } from '@/analytics/analytics.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { useTestService } from '@/test-service'
import {
  Outreach,
  OutreachStatus,
  OutreachType,
  PollIndividualMessageSender,
} from '../generated/prisma'

const service = useTestService({ jobs: true })

const ORG_SLUG = 'serve-org-results-ready'
const BASE = '/v1/outreach/admin/results'

const RESULTS_CSV = [
  'Contact Phone Number,Message Text,Sent At,Send Direction',
  '3035550101,The potholes on Elm are getting worse,2026-08-11T15:04:05.000Z,INBOUND',
  '+1 (303) 555-0102,STOP,2026-08-11T16:00:00.000Z,INBOUND',
].join('\n')

let outreach: Outreach

beforeEach(async () => {
  vi.spyOn(
    service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
    'verifyM2MToken',
  ).mockResolvedValue({ id: 'mt_test', subject: 'mch_gp_admin' })
  service.client.defaults.headers.Authorization = 'Bearer mt_test'
  await service.prisma.organization.create({
    data: { slug: ORG_SLUG, ownerId: service.user.id, positionId: 'pos-1' },
  })
  await service.prisma.electedOffice.create({
    data: { organizationSlug: ORG_SLUG, userId: service.user.id },
  })
  outreach = await service.prisma.outreach.create({
    data: {
      organizationSlug: ORG_SLUG,
      outreachType: OutreachType.text,
      status: OutreachStatus.in_progress,
      name: 'September newsletter text',
      message: 'Hi from the Mayor. Reply STOP to opt out.',
      scheduledLocalDate: '2026-08-10',
    },
  })
  const recipients = [
    { personId: 'person-1', phone: '+13035550101' },
    { personId: 'person-2', phone: '(303) 555-0102' },
  ]
  await service.prisma.outreachTextRecipient.createMany({
    data: recipients.map((recipient) => ({
      outreachId: outreach.id,
      organizationSlug: ORG_SLUG,
      ...recipient,
    })),
  })
  await service.prisma.contactInteractionText.createMany({
    data: recipients.map((recipient) => ({
      outreachId: outreach.id,
      organizationSlug: ORG_SLUG,
      personId: recipient.personId,
      occurredAt: new Date(),
    })),
  })
})

const uploadFinal = (final: boolean, dryRun = false) =>
  service.client.post(`${BASE}/sms/${outreach.id}`, {
    fileName: 'results.csv',
    csv: RESULTS_CSV,
    dryRun,
    sourceLabel: 'gp-admin upload by staffer@goodparty.org',
    final,
  })

const trackSpy = () => vi.spyOn(service.app.get(AnalyticsService), 'track')

const readyEvents = (track: ReturnType<typeof trackSpy>) =>
  track.mock.calls.filter(
    ([, event]) => event === EVENTS.ServeOutreach.ResultsReady,
  )

const finalAt = async () =>
  (
    await service.prisma.outreach.findUniqueOrThrow({
      where: { id: outreach.id },
    })
  ).resultsFinalAt

describe('POST /v1/outreach/admin/results/:outreachId — the last file', () => {
  it('tells the official once, with where to read their results', async () => {
    const track = trackSpy()

    expect((await uploadFinal(true)).status).toBe(HttpStatus.CREATED)
    await uploadFinal(true)
    await service.jobs.settle()

    const sent = readyEvents(track)
    expect(sent).toHaveLength(1)
    expect(sent[0]![0]).toBe(service.user.id)
    // The STOP reply is an opt-out, so one person answered.
    expect(sent[0]![2]).toEqual({
      outreachId: outreach.id,
      priorityId: null,
      path: `/dashboard/issue-capture/${outreach.id}`,
      peopleCount: 1,
    })
    expect(sent[0]![4]).toBe(`serve-outreach-results-ready:${outreach.id}`)
    expect(sent[0]![5]).toEqual({ awaitDelivery: true })
    expect(await finalAt()).not.toBeNull()
  })

  it('counts nobody whose only reply is blank', async () => {
    const track = trackSpy()
    await service.prisma.pollIndividualMessage.create({
      data: {
        id: 'blank-reply',
        outreachId: outreach.id,
        personId: 'person-3',
        sentAt: new Date(),
        sender: PollIndividualMessageSender.CONSTITUENT,
        content: '  ',
      },
    })

    await uploadFinal(true)
    await service.jobs.settle()

    expect(readyEvents(track)[0]![2]).toMatchObject({ peopleCount: 1 })
  })

  it('tells nobody about a file that is not the last', async () => {
    const track = trackSpy()

    await uploadFinal(false)
    await service.jobs.settle()

    expect(readyEvents(track)).toHaveLength(0)
    expect(await finalAt()).toBeNull()
  })

  it('tells nobody on a dry run', async () => {
    const track = trackSpy()

    await uploadFinal(true, true)
    await service.jobs.settle()

    expect(readyEvents(track)).toHaveLength(0)
    expect(await finalAt()).toBeNull()
  })

  it('sends again when Segment did not take the event', async () => {
    const track = trackSpy().mockRejectedValueOnce(new Error('delivery failed'))

    expect((await uploadFinal(true)).status).toBe(HttpStatus.CREATED)
    await service.jobs.settle()

    expect(readyEvents(track)).toHaveLength(2)
    expect(await finalAt()).not.toBeNull()
  })
})
