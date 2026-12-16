import { describe, expect, it } from 'vitest'
import {
  OutreachHandoffHandler,
  OutreachStatus,
  OutreachType,
} from '@/generated/prisma'
import { isUniqueConstraintError } from '@/prisma/util/prismaErrors.util'
import { useTestService } from '@/test-service'

const service = useTestService()

const SLUG = 'eo-handoff-key'

const seedOutreach = async () => {
  await service.prisma.organization.upsert({
    where: { slug: SLUG },
    update: {},
    create: { slug: SLUG, ownerId: service.user.id },
  })
  return service.prisma.outreach.create({
    data: {
      organizationSlug: SLUG,
      campaignId: null,
      outreachType: OutreachType.text,
      status: OutreachStatus.pending,
      textCount: 10,
    },
  })
}

const handoffData = (outreachId: number, sendSeq?: number) => ({
  outreachId,
  sendSeq,
  handler: OutreachHandoffHandler.api,
  mode: 'auto',
  sendAt: new Date('2026-12-09T16:00:00Z'),
  timeZone: 'America/Denver',
})

describe('OutreachTextHandoff key', () => {
  it('reads a row seeded without sendSeq back as the first send', async () => {
    const outreach = await seedOutreach()

    const row = await service.prisma.outreachTextHandoff.create({
      data: handoffData(outreach.id),
    })

    expect(row.sendSeq).toBe(1)
  })

  it('holds one row per send of an outreach', async () => {
    const outreach = await seedOutreach()

    await service.prisma.outreachTextHandoff.create({
      data: handoffData(outreach.id, 1),
    })
    await service.prisma.outreachTextHandoff.create({
      data: handoffData(outreach.id, 2),
    })

    const rows = await service.prisma.outreachTextHandoff.findMany({
      where: { outreachId: outreach.id },
      orderBy: { sendSeq: 'asc' },
    })
    expect(rows.map((row) => row.sendSeq)).toEqual([1, 2])
  })

  it('rejects a second row for the same send', async () => {
    const outreach = await seedOutreach()
    await service.prisma.outreachTextHandoff.create({
      data: handoffData(outreach.id, 2),
    })

    const second = service.prisma.outreachTextHandoff.create({
      data: handoffData(outreach.id, 2),
    })

    await expect(second).rejects.toSatisfy(isUniqueConstraintError)
    expect(
      await service.prisma.outreachTextHandoff.count({
        where: { outreachId: outreach.id },
      }),
    ).toBe(1)
  })
})
