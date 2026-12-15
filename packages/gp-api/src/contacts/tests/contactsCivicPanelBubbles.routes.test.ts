import { randomUUID } from 'node:crypto'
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
  it('serves stored squares once counted, never one under three', async () => {
    const squares = vi
      .spyOn(service.app.get(StatsService), 'findPlaceBubbles')
      .mockResolvedValue([
        { row: 4400, col: -10300, people: 4, share: 0.8, districtShare: 0.3 },
        { row: 4401, col: -10300, people: 1, share: 0.2, districtShare: 0.1 },
      ])
    const members = await join(5)

    const first = await summary()

    expect(first.data.bubbles).toEqual([])
    await service.jobs.settle()
    expect(squares).toHaveBeenCalledWith(
      'd-1',
      { base: 'voters' },
      expect.arrayContaining(members),
      0.008,
      3,
    )
    squares.mockClear()

    const counted = await summary()

    expect(counted.data.bubbles).toEqual([
      { lat: 35.204, lng: -82.396, people: 4, share: 0.8, districtShare: 0.3 },
    ])
    expect(squares).not.toHaveBeenCalled()
  })

  it('counts again when the members change', async () => {
    const squares = vi
      .spyOn(service.app.get(StatsService), 'findPlaceBubbles')
      .mockResolvedValue([])
    await join(3)
    await summary()
    await service.jobs.settle()
    expect(squares).toHaveBeenCalledTimes(1)

    await join(1)
    await summary()
    await service.jobs.settle()

    expect(squares).toHaveBeenCalledTimes(2)
  })

  it('reads nothing for a panel too small to draw', async () => {
    const squares = vi.spyOn(service.app.get(StatsService), 'findPlaceBubbles')
    await join(2)

    const res = await summary()
    await service.jobs.settle()

    expect(res.data.bubbles).toEqual([])
    expect(squares).not.toHaveBeenCalled()
  })
})
