import { beforeEach, describe, expect, it } from 'vitest'
import { useTestService } from '@/test-service'
import { OutreachReviewService } from '../services/outreachReview.service'
import {
  Campaign,
  OutreachReviewTrigger,
  OutreachReviewVerdict,
  OutreachType,
} from '../../generated/prisma'

const service = useTestService()

let campaign: Campaign
let orgSlug: string

beforeEach(async () => {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  orgSlug = `outreach-review-${suffix}`
  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id },
  })
  campaign = await service.prisma.campaign.create({
    data: {
      organizationSlug: orgSlug,
      userId: service.user.id,
      slug: `outreach-review-campaign-${suffix}`,
      details: {},
      data: {},
    },
  })
})

const createOutreach = () =>
  service.prisma.outreach.create({
    data: {
      campaignId: campaign.id,
      organizationSlug: orgSlug,
      outreachType: OutreachType.text,
      name: 'Text',
    },
  })

const addReview = (
  outreachId: number,
  verdict: OutreachReviewVerdict,
  createdAt: Date,
) =>
  service.prisma.outreachReview.create({
    data: {
      outreachId,
      createdAt,
      verdict,
      trigger: OutreachReviewTrigger.finalize,
      findings: [],
      messageHash: 'hash',
      shadow: true,
      durationMs: 10,
    },
  })

describe('OutreachReviewService', () => {
  it('returns the newest review for each outreach and omits unreviewed ones', async () => {
    const reviews = service.app.get(OutreachReviewService)
    const a = await createOutreach()
    const b = await createOutreach()
    const c = await createOutreach()
    await addReview(a.id, OutreachReviewVerdict.fail, new Date('2026-01-01'))
    const newestA = await addReview(
      a.id,
      OutreachReviewVerdict.pass,
      new Date('2026-01-03'),
    )
    await addReview(a.id, OutreachReviewVerdict.unsure, new Date('2026-01-02'))
    const onlyB = await addReview(
      b.id,
      OutreachReviewVerdict.unsure,
      new Date('2026-01-01'),
    )

    const latest = await reviews.latestForMany([a.id, b.id, c.id])

    expect(latest.map((r) => r.id).sort()).toEqual([newestA.id, onlyB.id])
    expect((await reviews.latestFor(a.id))?.id).toBe(newestA.id)
    expect(await reviews.latestFor(c.id)).toBeNull()
  })

  it('deletes reviews when the outreach is deleted', async () => {
    const outreach = await createOutreach()
    await addReview(outreach.id, OutreachReviewVerdict.pass, new Date())

    await service.prisma.outreach.delete({ where: { id: outreach.id } })

    expect(
      await service.prisma.outreachReview.count({
        where: { outreachId: outreach.id },
      }),
    ).toBe(0)
  })
})
