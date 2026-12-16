import { createHash, randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CivicPanelSummary } from '@goodparty_org/contracts'
import { useTestService } from '@/test-service'
import {
  CivicPanelStatus,
  ContactStatusField,
  ContactStatusSource,
} from '@/generated/prisma'
import { ContactStatusService } from '@/contactInteraction/services/contactStatus.service'
import { ContactsService } from '@/contacts/services/contacts.service'
import { StatsService } from '@/peopleDb/services/stats.service'

const service = useTestService({ jobs: true })

let slug: string

const summary = () =>
  service.client.get<CivicPanelSummary>('/v1/contacts/civic-panel', {
    headers: { 'X-Organization-Slug': slug },
  })

const join = async (count: number) => {
  const ids = Array.from({ length: count }, () => randomUUID())
  for (const personId of ids) {
    await service.app.get(ContactStatusService).changeStatus({
      organizationSlug: slug,
      personId,
      field: ContactStatusField.civic_panel,
      toValue: CivicPanelStatus.member,
      source: ContactStatusSource.manual,
      actorUserId: service.user.id,
      fallbackFromValue: CivicPanelStatus.left,
    })
  }
  return ids
}

beforeEach(async () => {
  slug = `eo-civic-panel-bubbles-${randomUUID()}`
  await service.prisma.organization.create({
    data: { slug, ownerId: service.user.id, overrideDistrictId: randomUUID() },
  })
  vi.spyOn(
    service.app.get(ContactsService),
    'resolveEligibleDistrict',
  ).mockResolvedValue({ districtId: 'd-1', dataset: { base: 'voters' } })
})

describe('GET /v1/contacts/civic-panel bubbles', () => {
  it('serves stored tenth-mile cells once counted, one member included, and the unheard residents on half-mile squares, never an id', async () => {
    const cells = vi
      .spyOn(service.app.get(StatsService), 'findPlaceBubbles')
      .mockResolvedValue([
        {
          row: 23470,
          col: -54930,
          grain: 1,
          people: 4,
          share: 0.8,
          districtShare: 0.3,
          areaShare: 0.8,
          areaDistrictShare: 0.5,
        },
        {
          row: 23471,
          col: -54930,
          grain: 1,
          people: 1,
          share: 0.2,
          districtShare: 0.1,
        },
        {
          row: 4694,
          col: -10986,
          grain: 5,
          people: 0,
          share: 0,
          districtShare: 0.4,
        },
      ])
    const members = await join(5)

    const first = await summary()

    expect(first.data.bubbles).toEqual([])
    await service.jobs.settle()
    expect(cells).toHaveBeenCalledWith(
      'd-1',
      { base: 'voters' },
      expect.arrayContaining(members),
      0.0015,
    )
    cells.mockClear()

    const counted = await summary()

    expect(counted.data.bubbles).toEqual([
      {
        lat: 35.20575,
        lng: -82.39425,
        people: 4,
        share: 0.8,
        districtShare: 0.3,
        areaShare: 0.8,
        areaDistrictShare: 0.5,
      },
      {
        lat: 35.20725,
        lng: -82.39425,
        people: 1,
        share: 0.2,
        districtShare: 0.1,
      },
      {
        lat: 35.20875,
        lng: -82.39125,
        people: 0,
        share: 0,
        districtShare: 0.4,
      },
    ])
    const sent = JSON.stringify(counted.data.bubbles)
    for (const id of members) expect(sent).not.toContain(id)
    expect(cells).not.toHaveBeenCalled()
  })

  it('counts again when the members change', async () => {
    const cells = vi
      .spyOn(service.app.get(StatsService), 'findPlaceBubbles')
      .mockResolvedValue([])
    await join(3)
    await summary()
    await service.jobs.settle()
    expect(cells).toHaveBeenCalledTimes(1)

    await join(1)
    await summary()
    await service.jobs.settle()

    expect(cells).toHaveBeenCalledTimes(2)
  })

  it('serves the half-mile squares stored before while the cells are recounted', async () => {
    const cells = vi
      .spyOn(service.app.get(StatsService), 'findPlaceBubbles')
      .mockResolvedValue([
        {
          row: 23470,
          col: -54930,
          grain: 1,
          people: 1,
          share: 1,
          districtShare: 0.1,
        },
      ])
    const members = await join(1)
    const square = {
      lat: 35.204,
      lng: -82.396,
      people: 3,
      share: 1,
      districtShare: 0.2,
    }
    await service.prisma.civicPanelBubbles.create({
      data: {
        organizationSlug: slug,
        inputsKey:
          '1:' +
          createHash('sha256')
            .update([...members].sort().join(','))
            .digest('hex'),
        bubbles: [square],
        computedAt: new Date(),
      },
    })

    const stale = await summary()

    expect(stale.data.bubbles).toEqual([square])
    await service.jobs.settle()
    expect(cells).toHaveBeenCalledTimes(1)
    const recounted = await summary()
    expect(recounted.data.bubbles).toEqual([
      {
        lat: 35.20575,
        lng: -82.39425,
        people: 1,
        share: 1,
        districtShare: 0.1,
      },
    ])
  })
})
