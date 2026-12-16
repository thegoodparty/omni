import { beforeEach, describe, expect, it, vi } from 'vitest'
import { addDays, differenceInCalendarDays } from 'date-fns'
import {
  DashboardCardType,
  OutreachStatus,
  OutreachType,
  PollIndividualMessageSender,
  PrioritySource,
} from '../../generated/prisma'
import { useTestService } from '@/test-service'
import { FeaturesService } from '@/features/services/features.service'
import type { DashboardCardsResponse } from '@goodparty_org/contracts'

const service = useTestService()

beforeEach(() => {
  // Off: the card is for every Serve text, not only civic panel offices.
  vi.spyOn(
    service.app.get(FeaturesService),
    'isFeatureEnabled',
  ).mockResolvedValue(false)
})

const seedOffice = async (orgSlug: string) => {
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id },
  })
  return service.prisma.electedOffice.create({
    data: { organizationSlug: orgSlug, userId: service.user.id },
  })
}

const seedSend = (
  organizationSlug: string,
  data: {
    name?: string | null
    priorityId?: string | null
    resultsFinalAt?: Date | null
    outreachType?: OutreachType
  } = {},
) =>
  service.prisma.outreach.create({
    data: {
      organizationSlug,
      campaignId: null,
      outreachType: data.outreachType ?? OutreachType.text,
      status: OutreachStatus.completed,
      name: data.name === undefined ? 'Park cleanup text' : data.name,
      priorityId: data.priorityId ?? null,
      resultsFinalAt:
        data.resultsFinalAt === undefined ? new Date() : data.resultsFinalAt,
      scheduledLocalDate: '2026-12-01',
      message: 'Hi, this is Alex.',
    },
  })

let messageSeq = 0
const seedReply = (
  outreachId: number,
  personId: string,
  content: string | null,
  isOptOut: boolean | null = null,
) =>
  service.prisma.pollIndividualMessage.create({
    data: {
      id: `reply-${++messageSeq}`,
      outreachId,
      personId,
      content,
      isOptOut,
      sender: PollIndividualMessageSender.CONSTITUENT,
      sentAt: new Date(),
    },
  })

const listCards = async (orgSlug: string, bucket = 'active') => {
  const res = await service.client.get<DashboardCardsResponse>(
    `/v1/dashboard/cards?bucket=${bucket}`,
    { headers: { 'x-organization-slug': orgSlug } },
  )
  expect(res.status).toBe(200)
  return res.data.cards.filter((card) => card.type === 'results_ready')
}

describe("the Chief of Staff's results ready card", () => {
  it('appears once a text has its last results file, linking to them', async () => {
    const slug = 'eo-results-ready-appears'
    await seedOffice(slug)
    const send = await seedSend(slug)
    await seedReply(send.id, 'person-1', 'Fix the swings')
    await seedReply(send.id, 'person-1', 'And the slide')
    await seedReply(send.id, 'person-2', 'More benches please')
    await seedReply(send.id, 'person-3', '   ')
    await seedReply(send.id, 'person-4', 'STOP', true)

    const cards = await listCards(slug)

    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({
      title: 'Results are in: Park cleanup text',
      summary: '2 people replied to your text.',
      ctaLabel: 'See what we heard',
      ctaHref: `/dashboard/issue-capture/${send.id}`,
      sourceExternalId: String(send.id),
      sourceItemId: null,
    })
    expect(
      differenceInCalendarDays(new Date(cards[0]!.dueDate), new Date()),
    ).toBe(14)
  })

  it("opens a priority send's results in the priority's conversation", async () => {
    const slug = 'eo-results-ready-priority'
    const office = await seedOffice(slug)
    const priority = await service.prisma.priority.create({
      data: {
        electedOfficeId: office.id,
        title: 'Downtown parking',
        description: 'Not enough of it.',
        source: PrioritySource.user_stated,
      },
    })
    const send = await seedSend(slug, { priorityId: priority.id, name: null })
    await seedReply(send.id, 'person-1', 'More parking')

    const [card] = await listCards(slug)

    expect(card).toMatchObject({
      title: 'Your results are in: Downtown parking',
      summary:
        '1 person answered your question. See what they said before you ' +
        'tell them what you heard.',
      ctaHref: `/dashboard/priorities/${priority.id}?results=${send.id}`,
    })
  })

  it('makes none for a priority send nobody answered', async () => {
    const slug = 'eo-results-ready-priority-empty'
    const office = await seedOffice(slug)
    const priority = await service.prisma.priority.create({
      data: {
        electedOfficeId: office.id,
        title: 'Downtown parking',
        description: 'Not enough of it.',
        source: PrioritySource.user_stated,
      },
    })
    await seedSend(slug, { priorityId: priority.id })

    expect(await listCards(slug)).toHaveLength(0)
  })

  it('says so when nobody replied', async () => {
    const slug = 'eo-results-ready-quiet'
    await seedOffice(slug)
    await seedSend(slug)

    const [card] = await listCards(slug)

    expect(card?.summary).toBe('Nobody replied to your text this time.')
  })

  it('makes one card per send, however often the list is read', async () => {
    const slug = 'eo-results-ready-once'
    await seedOffice(slug)
    await seedSend(slug)

    await Promise.all([listCards(slug), listCards(slug, 'skipped')])
    await listCards(slug)

    expect(
      await service.prisma.dashboardCard.count({
        where: { type: DashboardCardType.results_ready },
      }),
    ).toBe(1)
  })

  it('stays set aside once the official skips it', async () => {
    const slug = 'eo-results-ready-skipped'
    await seedOffice(slug)
    await seedSend(slug)
    const [card] = await listCards(slug)

    const res = await service.client.put(
      `/v1/dashboard/cards/${card!.id}/dismiss`,
      undefined,
      { headers: { 'x-organization-slug': slug } },
    )
    expect(res.status).toBe(204)

    expect(await listCards(slug)).toHaveLength(0)
    expect(await listCards(slug, 'skipped')).toHaveLength(1)
  })

  it('appears for a Serve poll too', async () => {
    const slug = 'eo-results-ready-poll'
    await seedOffice(slug)
    const send = await seedSend(slug, {
      name: 'Library hours poll',
      outreachType: OutreachType.poll,
    })
    await seedReply(send.id, 'person-1', 'Open later')

    const [card] = await listCards(slug)

    expect(card).toMatchObject({
      title: 'Results are in: Library hours poll',
      ctaHref: `/dashboard/issue-capture/${send.id}`,
    })
  })

  it('makes none for a send still waiting on results, or long finished', async () => {
    const slug = 'eo-results-ready-none'
    await seedOffice(slug)
    await seedSend(slug, { resultsFinalAt: null })
    await seedSend(slug, { resultsFinalAt: addDays(new Date(), -15) })
    await seedSend(slug, { outreachType: OutreachType.socialMedia })

    for (const bucket of ['active', 'missed', 'skipped', 'done']) {
      expect(await listCards(slug, bucket)).toHaveLength(0)
    }
  })

  it("never shows another office's sends", async () => {
    await seedOffice('eo-results-ready-mine')
    await seedOffice('eo-results-ready-theirs')
    await seedSend('eo-results-ready-theirs')

    expect(await listCards('eo-results-ready-mine')).toHaveLength(0)
  })
})
