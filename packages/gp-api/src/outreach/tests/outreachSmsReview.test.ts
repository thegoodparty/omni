import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import { LlmService } from '@/llm/services/llm.service'
import { Campaign, OutreachStatus, OutreachType } from '../../generated/prisma'
import { OutreachSmsReviewService } from '../services/outreachSmsReview.service'

const service = useTestService()

const MESSAGE = [
  'Hi {first_name}, this is Jane Doe, candidate for City Council.',
  'Can I count on your vote?',
  'Reply STOP to opt out.',
  'Paid for by Friends of Jane Doe.',
].join('\n')

const DAY = 24 * 60 * 60 * 1000
const BASE = new Date('2026-12-10T17:00:00Z')

let campaign: Campaign

const seed = (
  offsetDays: number,
  overrides: Partial<{
    phoneListId: number | null
    voterFileFilterId: number | null
    status: OutreachStatus
  }> = {},
) =>
  service.prisma.outreach.create({
    data: {
      campaignId: campaign.id,
      outreachType: OutreachType.p2p,
      name: 'Likely voters — SMS',
      status: OutreachStatus.pending,
      phoneListId: 77,
      date: new Date(BASE.getTime() + offsetDays * DAY),
      ...overrides,
    },
  })

const review = (
  outreach: Awaited<ReturnType<typeof seed>>,
  mode: 'compose' | 'job',
) =>
  service.app.get(OutreachSmsReviewService).review({
    message: MESSAGE,
    script: MESSAGE,
    campaign,
    outreach,
    mode,
    userId: String(service.user.id),
  })

beforeEach(async () => {
  await service.prisma.user.update({
    where: { id: service.user.id },
    data: { firstName: 'Jane', lastName: 'Doe' },
  })
  await service.prisma.organization.create({
    data: { slug: 'campaign-4402', ownerId: service.user.id },
  })
  campaign = await service.prisma.campaign.create({
    data: {
      id: 4402,
      organizationSlug: 'campaign-4402',
      userId: service.user.id,
      slug: 'jane-doe-frequency',
      details: { state: 'TX' },
      data: {},
    },
  })
  vi.spyOn(service.app.get(LlmService), 'jsonCompletion').mockResolvedValue({
    object: {
      jurisdiction_disclaimer: { verdict: 'pass' },
      prohibited_content_context: { verdict: 'pass' },
      voice_and_voting_claims: { verdict: 'pass' },
      engagement_prompt: { verdict: 'pass' },
    },
    tokens: 3,
    inputTokens: 2,
    outputTokens: 1,
    model: 'claude-sonnet-4-6',
  })
})

describe('OutreachSmsReviewService send frequency', () => {
  it('flags a third send to the same phone list within 7 days in job mode', async () => {
    await seed(-3)
    await seed(-1)
    const third = await seed(0)

    const result = await review(third, 'job')

    expect(result.verdict).toBe('unsure')
    expect(result.findings).toContainEqual({
      rule: 'send_frequency',
      source: 'code',
      verdict: 'unsure',
    })
  })

  it('says nothing about frequency in compose mode', async () => {
    await seed(-3)
    await seed(-1)
    const third = await seed(0)

    const result = await review(third, 'compose')

    expect(result.verdict).toBe('pass')
    expect(result.findings.map((f) => f.rule)).not.toContain('send_frequency')
  })

  it('ignores canceled, denied and unpaid sends, other lists and sends outside the window', async () => {
    await seed(-1, { status: OutreachStatus.canceled })
    await seed(-1, { status: OutreachStatus.denied })
    await seed(-1, { status: OutreachStatus.pending_payment })
    await seed(-2, { phoneListId: 78 })
    await seed(-9)
    await seed(-1)
    const current = await seed(0)

    const result = await review(current, 'job')

    expect(result.verdict).toBe('pass')
  })

  it('does not flag sends 6 days before and 6 days after, which never share a 7-day window', async () => {
    await seed(-6)
    await seed(6)
    const current = await seed(0)

    const result = await review(current, 'job')

    expect(result.findings.map((f) => f.rule)).not.toContain('send_frequency')
  })

  it('flags three sends that fit inside 7 days when the review is the middle one', async () => {
    await seed(-2)
    await seed(4)
    const current = await seed(0)

    const result = await review(current, 'job')

    expect(result.findings.map((f) => f.rule)).toContain('send_frequency')
  })

  it('counts sends that share a voter file filter even on different lists', async () => {
    const filter = await service.prisma.voterFileFilter.create({
      data: { name: 'Likely voters', organizationSlug: 'campaign-4402' },
    })
    const shared = { voterFileFilterId: filter.id }
    await seed(-2, { ...shared, phoneListId: 80 })
    await seed(-1, { ...shared, phoneListId: 81 })
    const third = await seed(0, { ...shared, phoneListId: 82 })

    const result = await review(third, 'job')

    expect(result.findings.map((f) => f.rule)).toContain('send_frequency')
  })
})
