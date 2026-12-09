import { HttpStatus } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import { LlmService } from '@/llm/services/llm.service'
import { AnalyticsService } from '@/analytics/analytics.service'
import { EVENTS } from '@/vendors/segment/segment.types'

const service = useTestService()

const CLEAN = [
  'Hi {first_name}, this is Jane Doe, candidate for City Council.',
  'Can I count on your vote?',
  'Reply STOP to opt out.',
  'Paid for by Friends of Jane Doe.',
].join('\n')

const passAll = {
  object: {
    jurisdiction_disclaimer: { verdict: 'pass' },
    prohibited_content_context: { verdict: 'pass' },
    voice_and_voting_claims: { verdict: 'pass' },
    engagement_prompt: { verdict: 'pass' },
  },
  tokens: 3,
  inputTokens: 2,
  outputTokens: 1,
  model: 'claude-test',
}

const orgSlug = 'campaign-4410'
let jsonCompletion: ReturnType<typeof vi.spyOn>
let track: ReturnType<typeof vi.spyOn>

const postReview = (script: string, headers: Record<string, string> = {}) =>
  service.client.post(
    '/v1/outreach/sms/review',
    { script },
    { headers: { 'x-organization-slug': orgSlug, ...headers } },
  )

beforeEach(async () => {
  await service.prisma.user.update({
    where: { id: service.user.id },
    data: { firstName: 'Jane', lastName: 'Doe' },
  })
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id },
  })
  await service.prisma.campaign.create({
    data: {
      id: 4410,
      organizationSlug: orgSlug,
      userId: service.user.id,
      slug: 'jane-doe-review',
      details: { state: 'TX' },
      data: {},
    },
  })
  jsonCompletion = vi
    .spyOn(service.app.get(LlmService), 'jsonCompletion')
    .mockResolvedValue(passAll as never)
  track = vi
    .spyOn(service.app.get(AnalyticsService), 'track')
    .mockResolvedValue(undefined as never)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('POST /v1/outreach/sms/review', () => {
  it('fails a script with no STOP line from code rules, without a model call', async () => {
    const res = await postReview(CLEAN.replace('Reply STOP to opt out.\n', ''))

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.verdict).toBe('fail')
    expect(res.data.findings).toContainEqual({
      rule: 'opt_out_line',
      source: 'code',
      verdict: 'fail',
    })
    expect(jsonCompletion).not.toHaveBeenCalled()
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Outreach.CampaignReviewCompleted,
      {
        channel: 'sms',
        stage: 'compose',
        verdict: 'fail',
        reason: 'opt_out_line',
        shadow: false,
      },
    )
  })

  it("returns the model's verdict for a clean script and writes nothing", async () => {
    jsonCompletion.mockResolvedValue({
      ...passAll,
      object: {
        ...passAll.object,
        jurisdiction_disclaimer: { verdict: 'unsure', note: 'Check TX rules.' },
      },
    } as never)

    const res = await postReview(CLEAN)

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toEqual({
      verdict: 'unsure',
      findings: expect.arrayContaining([
        {
          rule: 'jurisdiction_disclaimer',
          source: 'ai',
          verdict: 'unsure',
          note: 'Check TX rules.',
        },
      ]),
    })
    expect(await service.prisma.outreach.count()).toBe(0)
    expect(await service.prisma.outreachReview.count()).toBe(0)
  })

  it('answers unsure after 8s when the model hangs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    jsonCompletion.mockImplementation(
      () => new Promise(() => undefined) as never,
    )

    const pending = postReview(CLEAN)
    await vi.waitFor(() => expect(jsonCompletion).toHaveBeenCalled())
    await vi.advanceTimersByTimeAsync(8_000)
    const res = await pending

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.verdict).toBe('unsure')
  })

  it('rejects an unauthenticated caller without reviewing', async () => {
    const res = await postReview(CLEAN, {
      Authorization: 'Bearer not-a-valid-token',
    })

    expect(res.status).toBe(HttpStatus.UNAUTHORIZED)
    expect(jsonCompletion).not.toHaveBeenCalled()
  })

  it("refuses another user's campaign", async () => {
    const other = await service.prisma.user.create({
      data: { email: 'other-owner@example.com', clerkId: 'other-clerk-id' },
    })
    await service.prisma.organization.create({
      data: { slug: 'campaign-4411', ownerId: other.id },
    })
    await service.prisma.campaign.create({
      data: {
        id: 4411,
        organizationSlug: 'campaign-4411',
        userId: other.id,
        slug: 'other-review',
        details: { state: 'TX' },
        data: {},
      },
    })

    const res = await postReview(CLEAN, {
      'x-organization-slug': 'campaign-4411',
    })

    expect(res.status).toBeGreaterThanOrEqual(HttpStatus.BAD_REQUEST)
    expect(res.status).toBeLessThan(HttpStatus.INTERNAL_SERVER_ERROR)
    expect(jsonCompletion).not.toHaveBeenCalled()
  })

  it('returns the draft route error for a user whose org has no campaign', async () => {
    await service.prisma.organization.create({
      data: { slug: 'campaign-empty', ownerId: service.user.id },
    })
    const draft = await service.client.post(
      '/v1/outreach/sms/draft',
      { purpose: 'introduce_myself', tone: 'warm' },
      { headers: { 'x-organization-slug': 'campaign-empty' } },
    )

    const res = await postReview(CLEAN, {
      'x-organization-slug': 'campaign-empty',
    })

    expect(res.status).toBe(draft.status)
    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })
})
