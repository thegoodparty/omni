/**
 * Door knocking drafts, Win and Serve.
 *
 * Contract under test:
 *   - POST/PUT /v1/outreach/drafts and /v1/outreach/serve/drafts save a door
 *     knocking draft: an envelope with its flow in `draftState` and no turf,
 *     route or list.
 *   - The database lets a draft envelope go without a turf, and still refuses
 *     any other door knocking envelope without one.
 *   - A draft is not a campaign: no turf can join it, and the turf rail and
 *     campaign reads never see it.
 *   - The anchor turf's create with `sourceDraftOutreachId` deletes the draft
 *     in the same write, and only a door knocking draft of the same scope.
 */

import { HttpStatus } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GeoJsonPolygon } from '@goodparty_org/contracts'
import { useTestService } from '@/test-service'
import { OutreachStatus, OutreachType } from '../../generated/prisma'
import { DoorKnockingPeopleApiService } from '../services/doorKnockingPeopleApi.service'

const service = useTestService()

const DISTRICT_ID = '457a1cd7-4184-f823-49d3-f207af693521'

const GEO_POLY: GeoJsonPolygon = {
  type: 'Polygon',
  coordinates: [
    [
      [-87.66, 41.89],
      [-87.64, 41.89],
      [-87.65, 41.91],
      [-87.66, 41.89],
    ],
  ],
}

const person = (index: number, lat: number, lng: number) => ({
  id: `${String(index).padStart(8, '0')}-1111-1111-1111-111111111111`,
  firstName: 'Voter',
  lastName: `Number${index}`,
  lat,
  lng,
  addressKey: `KEY-${index}`,
  displayAddress: `${index} W Elm St`,
})

const doorKnockingDraft = (overrides: Record<string, unknown> = {}) => ({
  outreachType: 'nativeDoorKnocking',
  name: 'Saturday walk',
  draftState: {
    channel: 'doorKnocking',
    stage: 'draw',
    purpose: 'introduce_myself',
    savedListId: null,
    audiencePicked: true,
    filters: { age18to25: true },
    precincts: [],
    votedStatus: [],
    talkingPoints: '• Say hello',
    pointsEdited: false,
    instructions: '',
    name: 'Saturday walk',
    turfs: [
      {
        name: 'Elm St',
        color: '#22aa55',
        assigneeId: null,
        polygon: [
          [-87.66, 41.89],
          [-87.64, 41.89],
          [-87.65, 41.91],
        ],
      },
    ],
    ...overrides,
  },
})

let winOrgSlug: string
let campaignId: number
let winFilterId: number
let eoOrgSlug: string
let eoFilterId: number

beforeEach(async () => {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  winOrgSlug = `campaign-dkd-${suffix}`
  await service.prisma.organization.create({
    data: {
      slug: winOrgSlug,
      ownerId: service.user.id,
      overrideDistrictId: DISTRICT_ID,
    },
  })
  const campaign = await service.prisma.campaign.create({
    data: {
      userId: service.user.id,
      slug: `dkd-${suffix}`,
      organizationSlug: winOrgSlug,
      isPro: true,
    },
  })
  campaignId = campaign.id
  winFilterId = (
    await service.prisma.voterFileFilter.create({
      data: { organizationSlug: winOrgSlug, name: 'Walk list' },
    })
  ).id

  eoOrgSlug = `eo-dkd-${suffix}`
  await service.prisma.organization.create({
    data: {
      slug: eoOrgSlug,
      ownerId: service.user.id,
      overrideDistrictId: DISTRICT_ID,
    },
  })
  await service.prisma.electedOffice.create({
    data: { userId: service.user.id, organizationSlug: eoOrgSlug },
  })
  eoFilterId = (
    await service.prisma.voterFileFilter.create({
      data: { organizationSlug: eoOrgSlug, name: 'Serve walk list' },
    })
  ).id

  const peopleApi = service.app.get(DoorKnockingPeopleApiService)
  vi.spyOn(peopleApi, 'evaluate').mockResolvedValue({
    people: [person(1, 41.9, -87.65), person(2, 41.901, -87.651)],
  } as never)
})

const headers = (slug: string) => ({
  headers: { 'x-organization-slug': slug },
  validateStatus: () => true,
})

const turfBody = (filterId: number, extra: Record<string, unknown> = {}) => ({
  voterFileFilterId: filterId,
  name: 'Elm St',
  color: '#22aa55',
  geoPoly: GEO_POLY,
  campaignName: 'Saturday walk',
  ...extra,
})

describe('Win door knocking drafts', () => {
  const postDraft = (body: object) =>
    service.client.post('/v1/outreach/drafts', body, headers(winOrgSlug))

  it('saves the flow with no turf, route or list', async () => {
    const res = await postDraft(doorKnockingDraft())

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toMatchObject({
      outreachType: OutreachType.nativeDoorKnocking,
      status: OutreachStatus.draft,
      name: 'Saturday walk',
      script: '• Say hello',
      draftState: { channel: 'doorKnocking', stage: 'draw' },
    })
    expect(res.data.doorKnocking).toBeUndefined()
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: res.data.id },
    })
    expect(row.campaignId).toBe(campaignId)
    expect(row.doorKnockingTurfId).toBeNull()
    expect(await service.prisma.doorKnockingTurf.count()).toBe(0)
    expect(await service.prisma.voterFileFilter.count()).toBe(2)
  })

  it('updates the draft in place', async () => {
    const created = await postDraft(doorKnockingDraft())

    const res = await service.client.put(
      `/v1/outreach/drafts/${created.data.id}`,
      {
        ...doorKnockingDraft({ stage: 'name', name: 'Sunday walk' }),
        name: 'Sunday walk',
        voterFileFilterId: winFilterId,
      },
      headers(winOrgSlug),
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toMatchObject({
      id: created.data.id,
      name: 'Sunday walk',
      voterFileFilterId: winFilterId,
      draftState: { stage: 'name', name: 'Sunday walk' },
    })
  })

  it('refuses a draft state from another channel', async () => {
    const res = await postDraft({
      ...doorKnockingDraft(),
      outreachType: 'nativePhoneBanking',
    })

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('keeps a draft out of the turf rail and the campaign reads', async () => {
    const draft = await postDraft(doorKnockingDraft())

    const rail = await service.client.get(
      '/v1/door-knocking/turfs',
      headers(winOrgSlug),
    )
    expect(rail.data).toEqual([])
    const campaignTurfs = await service.client.get(
      `/v1/door-knocking/campaigns/${draft.data.id}`,
      headers(winOrgSlug),
    )
    expect(campaignTurfs.data).toEqual([])
    const results = await service.client.get(
      `/v1/door-knocking/campaigns/${draft.data.id}/results`,
      headers(winOrgSlug),
    )
    expect(results.status).toBe(HttpStatus.NOT_FOUND)
    const complete = await service.client.post(
      `/v1/door-knocking/campaigns/${draft.data.id}/complete`,
      {},
      headers(winOrgSlug),
    )
    expect(complete.status).toBe(HttpStatus.NOT_FOUND)
  })

  it('lists the draft in outreach history as a draft of its own', async () => {
    const draft = await postDraft(doorKnockingDraft())

    const res = await service.client.get('/v1/outreach', headers(winOrgSlug))

    expect(res.status).toBe(HttpStatus.OK)
    const rows = (res.data.data ?? res.data) as Array<{
      id: number
      status: string
      turfCount: number
    }>
    expect(rows.find((row) => row.id === draft.data.id)).toMatchObject({
      status: OutreachStatus.draft,
      turfCount: 1,
    })
  })

  it('refuses a turf joining a draft as its campaign', async () => {
    const draft = await postDraft(doorKnockingDraft())

    const res = await service.client.post(
      '/v1/door-knocking/turfs',
      turfBody(winFilterId, { campaignOutreachId: draft.data.id }),
      headers(winOrgSlug),
    )

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(await service.prisma.doorKnockingTurf.count()).toBe(0)
  })

  it('deletes the draft when its campaign is created', async () => {
    const draft = await postDraft(doorKnockingDraft())

    const res = await service.client.post(
      '/v1/door-knocking/turfs',
      turfBody(winFilterId, { sourceDraftOutreachId: draft.data.id }),
      headers(winOrgSlug),
    )

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(
      await service.prisma.outreach.findUnique({
        where: { id: draft.data.id },
      }),
    ).toBeNull()
    const envelope = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: res.data.outreachId },
    })
    expect(envelope).toMatchObject({
      status: OutreachStatus.in_progress,
      name: 'Saturday walk',
    })
  })

  it('leaves another channel draft named as the source', async () => {
    const other = await postDraft({
      outreachType: 'nativePhoneBanking',
      name: 'Calls',
      draftState: {
        channel: 'phoneBanking',
        step: 'script',
        purpose: 'get_out_the_vote',
        tone: 'direct',
        script: 'Hi',
        ownWords: false,
        instructions: '',
        sheetCount: 1,
      },
    })

    const res = await service.client.post(
      '/v1/door-knocking/turfs',
      turfBody(winFilterId, { sourceDraftOutreachId: other.data.id }),
      headers(winOrgSlug),
    )

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(
      await service.prisma.outreach.findUnique({
        where: { id: other.data.id },
      }),
    ).not.toBeNull()
  })

  it('refuses a source draft on a turf joining a campaign', async () => {
    const res = await service.client.post(
      '/v1/door-knocking/turfs',
      turfBody(winFilterId, {
        campaignOutreachId: 1,
        sourceDraftOutreachId: 2,
      }),
      headers(winOrgSlug),
    )

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })
})

describe('Serve door knocking drafts', () => {
  const postDraft = (body: object) =>
    service.client.post('/v1/outreach/serve/drafts', body, headers(eoOrgSlug))

  it('saves the draft to the org with no campaign', async () => {
    const res = await postDraft(doorKnockingDraft())

    expect(res.status).toBe(HttpStatus.CREATED)
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: res.data.id },
    })
    expect(row).toMatchObject({
      campaignId: null,
      organizationSlug: eoOrgSlug,
      status: OutreachStatus.draft,
      doorKnockingTurfId: null,
    })
  })

  it('deletes the draft when its campaign is created', async () => {
    const draft = await postDraft(doorKnockingDraft())

    const res = await service.client.post(
      '/v1/door-knocking/serve/turfs',
      turfBody(eoFilterId, { sourceDraftOutreachId: draft.data.id }),
      headers(eoOrgSlug),
    )

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(
      await service.prisma.outreach.findUnique({
        where: { id: draft.data.id },
      }),
    ).toBeNull()
  })

  it("leaves a Win campaign's draft named from Serve", async () => {
    const winDraft = await service.client.post(
      '/v1/outreach/drafts',
      doorKnockingDraft(),
      headers(winOrgSlug),
    )

    const res = await service.client.post(
      '/v1/door-knocking/serve/turfs',
      turfBody(eoFilterId, { sourceDraftOutreachId: winDraft.data.id }),
      headers(eoOrgSlug),
    )

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(
      await service.prisma.outreach.findUnique({
        where: { id: winDraft.data.id },
      }),
    ).not.toBeNull()
  })
})

describe('the door knocking envelope check', () => {
  const envelope = (status: OutreachStatus) =>
    service.prisma.outreach.create({
      data: {
        campaignId,
        organizationSlug: winOrgSlug,
        outreachType: OutreachType.nativeDoorKnocking,
        status,
      },
    })

  it('accepts a draft envelope with no turf', async () => {
    await expect(envelope(OutreachStatus.draft)).resolves.toMatchObject({
      doorKnockingTurfId: null,
    })
  })

  it('still refuses a walk envelope with no turf', async () => {
    await expect(envelope(OutreachStatus.in_progress)).rejects.toThrow(
      /outreach_native_door_knocking_turf_or_draft_check/,
    )
  })
})
