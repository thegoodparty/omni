import { randomUUID } from 'node:crypto'
import { HttpStatus } from '@nestjs/common'
import { Prisma } from '@/generated/prisma'
import { subDays } from 'date-fns'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { CensusTractShapesResponse } from '@goodparty_org/contracts'
import { useTestService } from '@/test-service'
import { FeaturesService } from '@/features/services/features.service'

const service = useTestService()

const STORED = '48157673101'
const FETCHED = '48157673102'
const NO_OUTLINE = '48157673103'

const square = (west: number): [number, number][][] => [
  [
    [west, 29.5],
    [west + 0.01, 29.5],
    [west + 0.01, 29.51],
    [west, 29.51],
    [west, 29.5],
  ],
]

const seedOrg = async () => {
  const slug = `eo-tract-shapes-${randomUUID()}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id },
  })
  return slug
}

const stubTigerweb = (
  features: Array<{ tract: string; coordinates: [number, number][][] }>,
  status: number = HttpStatus.OK,
) => {
  const fetchSpy = vi.spyOn(global, 'fetch').mockResolvedValue(
    new Response(
      JSON.stringify({
        type: 'FeatureCollection',
        features: features.map(({ tract, coordinates }) => ({
          type: 'Feature',
          properties: { GEOID: tract },
          geometry: { type: 'Polygon', coordinates },
        })),
      }),
      { status },
    ),
  )
  onTestFinished(() => fetchSpy.mockRestore())
  return fetchSpy
}

const get = (slug: string, tracts: string) =>
  service.client.get<CensusTractShapesResponse>(
    '/v1/contacts/civic-panel/tract-shapes',
    {
      params: { tracts },
      headers: { 'X-Organization-Slug': slug },
      validateStatus: () => true,
    },
  )

describe('GET /v1/contacts/civic-panel/tract-shapes', () => {
  it('reads a stored tract and fetches and keeps the rest', async () => {
    const slug = await seedOrg()
    await service.prisma.censusTractShape.create({
      data: {
        tractGeoid: STORED,
        shape: { type: 'Polygon', coordinates: square(-95.6) },
      },
    })
    const fetchSpy = stubTigerweb([
      { tract: FETCHED, coordinates: square(-95.5) },
    ])

    const res = await get(slug, `${STORED},${FETCHED},${NO_OUTLINE}`)

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.shapes.map(({ tract }) => tract).sort()).toEqual([
      STORED,
      FETCHED,
    ])
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const asked = new URL(String(fetchSpy.mock.calls[0]?.[0]))
    expect(asked.searchParams.get('where')).toBe(
      `GEOID IN ('${FETCHED}','${NO_OUTLINE}')`,
    )
    const kept = await service.prisma.censusTractShape.findMany({
      select: { tractGeoid: true, shape: true },
      orderBy: { tractGeoid: Prisma.SortOrder.asc },
    })
    expect(kept.map(({ tractGeoid, shape }) => [tractGeoid, !!shape])).toEqual([
      [STORED, true],
      [FETCHED, true],
      [NO_OUTLINE, false],
    ])
  })

  it('does not ask again for a tract with no outline for a while', async () => {
    const slug = await seedOrg()
    await service.prisma.censusTractShape.create({
      data: { tractGeoid: NO_OUTLINE, shape: Prisma.DbNull },
    })
    const fetchSpy = stubTigerweb([])

    const res = await get(slug, NO_OUTLINE)

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.shapes).toEqual([])
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('asks again after a month, and keeps the outline once there is one', async () => {
    const slug = await seedOrg()
    await service.prisma.censusTractShape.create({
      data: {
        tractGeoid: NO_OUTLINE,
        shape: Prisma.DbNull,
        createdAt: subDays(new Date(), 31),
      },
    })
    const fetchSpy = stubTigerweb([
      { tract: NO_OUTLINE, coordinates: square(-95.4) },
    ])

    const res = await get(slug, NO_OUTLINE)

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.shapes).toHaveLength(1)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const kept = await service.prisma.censusTractShape.findUnique({
      where: { tractGeoid: NO_OUTLINE },
    })
    expect(kept?.shape).toEqual({
      type: 'Polygon',
      coordinates: square(-95.4),
    })
  })

  it('never asks the Census Bureau for a tract it already has', async () => {
    const slug = await seedOrg()
    await service.prisma.censusTractShape.create({
      data: {
        tractGeoid: STORED,
        shape: { type: 'Polygon', coordinates: square(-95.6) },
      },
    })
    const fetchSpy = stubTigerweb([])

    const res = await get(slug, STORED)

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.shapes).toEqual([
      {
        tract: STORED,
        shape: { type: 'Polygon', coordinates: square(-95.6) },
      },
    ])
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('502s when the Census Bureau cannot be read', async () => {
    const slug = await seedOrg()
    stubTigerweb([], HttpStatus.SERVICE_UNAVAILABLE)

    const res = await get(slug, FETCHED)

    expect(res.status).toBe(HttpStatus.BAD_GATEWAY)
  })

  it('400s on something that is not a tract', async () => {
    const slug = await seedOrg()

    const res = await get(slug, 'not-a-tract')

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('404s with serve-citizen-panels off', async () => {
    const slug = await seedOrg()
    const flag = vi
      .spyOn(service.app.get(FeaturesService), 'isFeatureEnabled')
      .mockResolvedValue(false)
    onTestFinished(() => flag.mockRestore())

    const res = await get(slug, STORED)

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })
})
