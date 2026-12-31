import { subDays } from 'date-fns'
import { Readable } from 'node:stream'
import {
  BadGatewayException,
  GatewayTimeoutException,
  HttpStatus,
  InternalServerErrorException,
} from '@nestjs/common'
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'
import jwt from 'jsonwebtoken'
import {
  DoorKnockingPackRequest,
  GeoJsonPolygon,
  PACK_STREAM_ALIGNMENT,
  PACK_STREAM_FRAME_HEADER_BYTES,
  PACK_STREAM_FRAME_KINDS,
  PACK_STREAM_MAGIC,
  PACK_STREAM_MAGIC_BYTES,
  ROUTE_TARGET_ACTIVITY_LIMIT,
  ROUTE_TARGET_NOTE_LIMIT,
  parsePriorityStatus,
} from '@goodparty_org/contracts'
import { useTestService } from '@/test-service'
import { VOTER_QUERY_TIMEOUT_ERROR_CODE } from '@/shared/constants/voterData.consts'
import { ContactInteractionTextService } from '@/contactInteraction/services/contactInteractionText.service'
import { ContactsMadeResolutionService } from '@/contactInteraction/services/contactsMadeResolution.service'
import { DoorKnockingPeopleApiService } from '../services/doorKnockingPeopleApi.service'
import { DoorKnockingCreateService } from '../services/doorKnockingCreate.service'
import { DoorKnockingNotesService } from '../services/doorKnockingNotes.service'
import { DoorKnockingServeService } from '../services/doorKnockingServe.service'
import { DoorKnockingStatsService } from '../services/doorKnockingStats.service'
import { DoorKnockingTurfCountsService } from '../services/doorKnockingTurfCounts.service'
import { DoorKnockingPackService } from '../services/doorKnockingPack.service'
import { PACK_BUILD_FAILED_EVENT } from '../utils/packStream.util'
import { VoterPackTooLargeError } from '@/peopleDb/services/voterPack.service'
import {
  Campaign,
  OrganizationRole,
  OutreachStatus,
  OutreachType,
  PrioritySource,
  VoterFileFilter,
} from '../../generated/prisma'

const service = useTestService()

const DISTRICT_ID = '457a1cd7-4184-f823-49d3-f207af693521'

// A triangle, not a rectangle: its bbox has corners OUTSIDE the polygon, so
// the tests can prove the ray-cast drops bbox-only people.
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

const person = (
  index: number,
  lat: number,
  lng: number,
  addressKey = `KEY-${index}`,
) => ({
  id: `${String(index).padStart(8, '0')}-1111-1111-1111-111111111111`,
  firstName: 'Voter',
  lastName: `Number${index}`,
  lat,
  lng,
  addressKey,
  displayAddress: `${index} W Elm St`,
})

// A key in the format routes froze under before the unit key moved to the
// file's AddressLine: HOUSE|PREFIXDIR|STREET|DESIGNATOR|SUFFIXDIR|APT|ZIP
// (DOOR_KNOCKING_LEGACY_UNIT_KEY_COLUMNS order). Lists knocked under it are
// still being walked, so serve still has to render one.
const PIPED_KEY = '1200|W|ELM|ST||3B|62704'

// Current production unit-key format: ADDRESSLINE|APT|ZIP
// (DOOR_KNOCKING_UNIT_KEY_COLUMNS order). Deliberately a Salt Lake City grid
// address — on a grid the cardinal directions carry most of the address, so
// this is the case where losing them turns a findable corner into two bare
// numbers a canvasser cannot navigate to.
const GRID_KEY = '1234 S 5678 W|3B|84116'

// Three distinct coordinates inside the polygon, two people sharing one of
// them (dedupes to one stop), plus one person inside the bbox but OUTSIDE
// the polygon corner cut — the ray-cast must drop them.
const insidePeople = [
  person(1, 41.9, -87.65, PIPED_KEY),
  person(2, 41.9, -87.65, PIPED_KEY),
  person(3, 41.901, -87.651),
  person(4, 41.902, -87.652),
]
const bboxOnlyPerson = person(9, 41.9, -87.6401)

type PostBody = {
  jobs: Array<{ id: string; location?: [number, number] }>
  agents?: Array<Record<string, unknown>>
}

// Geoapify visits the jobs in REVERSED id order so tests prove the FACE order
// comes from the vendor plan and not from input order. What it no longer
// proves is the order of the stops: a job is a block face now, and the doors
// inside one are sequenced by house number locally (see blockFace.util.ts), so
// reversing the jobs reverses which face is walked first and nothing else.
// Response-faithful FeatureCollection: the SDK's result converter reads
// properties.params (the input echo) and each feature's agent_index.
const geoapifyPlan = (body: PostBody) => {
  const ordered = [...body.jobs].reverse()
  return {
    type: 'FeatureCollection',
    properties: {
      mode: 'walk',
      params: {
        mode: 'walk',
        agents: body.agents ?? [{}],
        jobs: body.jobs,
        shipments: [],
        locations: [],
      },
    },
    features: [
      {
        type: 'Feature',
        properties: {
          agent_index: 0,
          time: 900,
          distance: 1200,
          mode: 'walk',
          actions: ordered.map((job) => ({ type: 'job', job_id: job.id })),
          legs: ordered.map((_, i) => ({ time: 60 + i, distance: 100 + i })),
          waypoints: ordered.map((job) => ({
            original_location: job.location ?? [0, 0],
            location: job.location ?? [0, 0],
            actions: [],
          })),
        },
      },
    ],
  }
}

// What an address the road network cannot reach actually produces: every other
// face plans normally and the unreachable one is simply absent, with its index
// in `issues.unassigned_jobs`. Confirmed against the live Route Planner — a
// job dropped into open water comes back exactly like this, in under a second.
const geoapifyPlanSkipping = (skipJobId: string) => (body: PostBody) => {
  const planned = [...body.jobs].reverse().filter((job) => job.id !== skipJobId)
  return {
    type: 'FeatureCollection',
    properties: {
      mode: 'walk',
      params: {
        mode: 'walk',
        agents: body.agents ?? [{}],
        jobs: body.jobs,
        shipments: [],
        locations: [],
      },
      issues: { unassigned_jobs: [Number(skipJobId)] },
    },
    features: [
      {
        type: 'Feature',
        properties: {
          agent_index: 0,
          time: 900,
          distance: 1200,
          mode: 'walk',
          actions: planned.map((job) => ({ type: 'job', job_id: job.id })),
          legs: planned.map((_, i) => ({ time: 60 + i, distance: 100 + i })),
          waypoints: planned.map((job) => ({
            original_location: job.location ?? [0, 0],
            location: job.location ?? [0, 0],
            actions: [],
          })),
        },
      },
    ],
  }
}

// A 200 carrying no plan at all. Live, this is what an agent anchored on an
// unreachable coordinate eventually returns — with every job unassigned, so
// there is no subset to blame.
const geoapifyNoPlan = (body: PostBody) => ({
  type: 'FeatureCollection',
  properties: {
    mode: 'walk',
    params: {
      mode: 'walk',
      agents: body.agents ?? [{}],
      jobs: body.jobs,
      shipments: [],
      locations: [],
    },
    issues: {
      unassigned_agents: [0],
      unassigned_jobs: body.jobs.map((_, index) => index),
    },
  },
  features: [],
})

// people-db targeting rides the in-process DoorKnockingPeopleApiService; the
// Geoapify SDK rides global fetch — two seams. stubVendors sets both and
// returns the FETCH spy, whose first call arg is the routeplanner URL (the
// geoapify-call-count assertions filter on it).
// Captured before any spy replaces it — a later capture inside stubVendors
// would grab the previous test's spy and recurse.
const realFetch = globalThis.fetch.bind(globalThis)

const stubVendors = (
  overrides: {
    people?: Array<ReturnType<typeof person>>
    geoapify?: (body: PostBody) => unknown
    residents?: { addresses: Array<Record<string, unknown>> }
  } = {},
) => {
  const peopleApi = service.app.get(DoorKnockingPeopleApiService)
  vi.spyOn(peopleApi, 'evaluate').mockResolvedValue({
    people: overrides.people ?? [...insidePeople, bboxOnlyPerson],
  } as never)
  vi.spyOn(peopleApi, 'residents').mockResolvedValue(
    (overrides.residents ?? { addresses: [] }) as never,
  )
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    // The street path through the final door order: one leg per consecutive
    // pair of waypoints, the shape the Routing API answers with.
    if (String(url).includes('/v1/routing')) {
      const waypoints =
        new URL(String(url)).searchParams.get('waypoints')?.split('|') ?? []
      return new Response(
        JSON.stringify({
          features: [
            {
              type: 'Feature',
              geometry: {
                type: 'MultiLineString',
                // One line per leg, as the Routing API answers. The bend in
                // each is what tells a routed leg from a straight one.
                coordinates: waypoints.slice(1).map(() => [
                  [-87.65, 41.9],
                  [-87.6505, 41.9002],
                  [-87.651, 41.901],
                ]),
              },
              properties: {
                legs: waypoints
                  .slice(1)
                  .map((_, i) => ({ time: 30 + i, distance: 40 + i })),
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    if (!String(url).includes('routeplanner')) {
      // Clerk enrichment etc. still ride real fetch.
      return realFetch(url as Parameters<typeof fetch>[0], init)
    }
    const body = JSON.parse(String(init?.body)) as PostBody
    const build = overrides.geoapify ?? geoapifyPlan
    return new Response(JSON.stringify(build(body)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })
}

describe('door-knocking routes', () => {
  let campaign: Campaign
  let orgSlug: string
  let filter: VoterFileFilter

  beforeAll(() => {
    vi.stubEnv('GEOAPIFY_API_KEY', 'test-key')
  })

  beforeEach(async () => {
    const suffix = Date.now()
    orgSlug = `campaign-dk-${suffix}`
    await service.prisma.organization.create({
      data: {
        slug: orgSlug,
        ownerId: service.user.id,
        overrideDistrictId: DISTRICT_ID,
      },
    })
    // Pro, because every route but the two suppression writes is gated on it
    // (ContactsService.assertProAccess). The non-Pro refusals live in their own
    // describe block below, which downgrades this campaign.
    campaign = await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: `dk-campaign-${suffix}`,
        organizationSlug: orgSlug,
        isPro: true,
      },
    })
    filter = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: orgSlug, name: 'DK audience' },
    })
  })

  const orgHeaders = () => ({ headers: { 'x-organization-slug': orgSlug } })

  // Creating a list buys its route, so every create needs both vendors
  // standing. Tests that care what the vendor did call `stubVendors` again
  // with their own responses; note that re-spying an already-spied `fetch`
  // hands back the SAME mock, calls included, so a test counting vendor
  // traffic after a create has to clear it rather than assume a fresh spy.
  beforeEach(() => {
    stubVendors()
  })

  // The whole write, in one request: turf, route, stops, targets and the
  // Outreach envelope. `mode` and `loop` are part of it now, which is what
  // retired the separate knock endpoint.
  const postTurf = (body: Record<string, unknown> = {}) =>
    service.client.post(
      '/v1/door-knocking/turfs',
      {
        voterFileFilterId: filter.id,
        name: 'Elm St turf',
        color: '#22aa55',
        geoPoly: GEO_POLY,
        mode: 'walk',
        loop: false,
        ...body,
      },
      { ...orgHeaders(), validateStatus: () => true },
    )

  const createTurf = async (name = 'Elm St turf') => {
    const res = await postTurf({ name })
    expect(res.status).toBe(201)
    return res.data as { id: number; doorCount: number }
  }

  // The envelope for a turf, read off the turf's own column. It used to be
  // reached through the route, which stopped working the moment a turf could
  // exist without one.
  const envelopeFor = (turfId: number) =>
    service.prisma.outreach.findFirstOrThrow({
      where: { doorKnockingTurfId: turfId },
    })

  // The 1:1:1 chain read back from the database, which is also how these
  // tests reach the envelope: the response is a turf, and the envelope is two
  // hops behind it.
  const routeIdFor = async (turfId: number) =>
    (
      await service.prisma.doorKnockingRoute.findFirstOrThrow({
        where: { doorKnockingTurfId: turfId },
      })
    ).id

  const routedTurf = async (name = 'Elm St turf') => {
    const turf = await createTurf(name)
    return { turf, routeId: await routeIdFor(turf.id) }
  }

  // A Serve org: an organization with an ElectedOffice and no Campaign. The
  // office row is the entitlement `@UseElectedOffice()` resolves, and it is
  // also what stands in for `isPro` — an elected official has no campaign to
  // carry the flag.
  const serveOrg = async (label: string) => {
    const slug = `eo-dk-${label}-${Date.now()}`
    await service.prisma.organization.create({
      data: {
        slug,
        ownerId: service.user.id,
        overrideDistrictId: DISTRICT_ID,
      },
    })
    await service.prisma.electedOffice.create({
      data: { userId: service.user.id, organizationSlug: slug },
    })
    const eoFilter = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: slug, name: `Serve DK audience ${label}` },
    })
    return {
      slug,
      filterId: eoFilter.id,
      headers: { headers: { 'x-organization-slug': slug } },
    }
  }

  describe('turf CRUD', () => {
    it('creates, lists, updates, and deletes a turf', async () => {
      const turf = await createTurf()

      const list = await service.client.get(
        '/v1/door-knocking/turfs',
        orgHeaders(),
      )
      expect(list.data).toHaveLength(1)

      const updated = await service.client.put(
        `/v1/door-knocking/turfs/${turf.id}`,
        { name: 'Renamed turf' },
        orgHeaders(),
      )
      expect(updated.data.name).toBe('Renamed turf')

      const del = await service.client.delete(
        `/v1/door-knocking/turfs/${turf.id}`,
        orgHeaders(),
      )
      expect(del.status).toBe(204)
    })

    // The polygon is what the route was computed from, so it is not editable
    // by anyone — which is the whole reason `assertNotLocked` could come off
    // update without a routed list becoming re-drawable. Name and colour stay
    // editable for the list's whole life, which is what the guard used to cost.
    it('refuses to redraw a turf, while still renaming it', async () => {
      const turf = await createTurf()

      const redrawn = await service.client.put(
        `/v1/door-knocking/turfs/${turf.id}`,
        { name: 'Renamed anyway', geoPoly: GEO_POLY },
        { ...orgHeaders(), validateStatus: () => true },
      )
      expect(redrawn.status).toBe(400)

      const renamed = await service.client.put(
        `/v1/door-knocking/turfs/${turf.id}`,
        { name: 'Renamed anyway', color: '#3355ff' },
        orgHeaders(),
      )
      expect(renamed.data).toMatchObject({
        name: 'Renamed anyway',
        color: '#3355ff',
      })
    })

    it('rejects a turf on a filter owned by another organization', async () => {
      await service.prisma.organization.create({
        data: { slug: 'someone-else', ownerId: service.user.id },
      })
      const foreign = await service.prisma.voterFileFilter.create({
        data: { organizationSlug: 'someone-else', name: 'not yours' },
      })
      const res = await postTurf({
        voterFileFilterId: foreign.id,
        name: 'Nope',
      })
      expect(res.status).toBe(404)
      // Nothing partial survives a refusal, which is the point of doing the
      // whole thing in one transaction.
      expect(await service.prisma.doorKnockingTurf.count()).toBe(0)
    })

    // The isolation the 1:1:1 invariant bought. A turf carries no campaign —
    // only an org, through its filter — so before 3.0 an org holding both a
    // Campaign and an ElectedOffice had one rail that both surfaces drew, the
    // ENG-10976 leak in the one channel that could not express the scope.
    // Every turf now has an envelope, the envelope carries `campaignId`, and
    // the rail filters through the route on it.
    it('keeps the Win and Serve rails off each other on a dual-role org', async () => {
      // The suite's own org, which already holds a Campaign, given the office
      // as well: the post-election transition, the only shape where this can
      // go wrong.
      await service.prisma.electedOffice.create({
        data: { userId: service.user.id, organizationSlug: orgSlug },
      })

      const win = await createTurf('Win turf')
      const serveRes = await service.client.post(
        '/v1/door-knocking/serve/turfs',
        {
          voterFileFilterId: filter.id,
          name: 'Serve turf',
          color: '#3355ff',
          geoPoly: GEO_POLY,
          mode: 'walk',
          loop: false,
        },
        { ...orgHeaders(), validateStatus: () => true },
      )
      expect(serveRes.status).toBe(201)

      const winRail = await service.client.get(
        '/v1/door-knocking/turfs',
        orgHeaders(),
      )
      const serveRail = await service.client.get(
        '/v1/door-knocking/serve/turfs',
        orgHeaders(),
      )

      expect(winRail.data.map((row: { id: number }) => row.id)).toEqual([
        win.id,
      ])
      expect(serveRail.data.map((row: { id: number }) => row.id)).toEqual([
        serveRes.data.id,
      ])
    })

    it('rejects a malformed polygon (unclosed ring)', async () => {
      const res = await postTurf({
        name: 'Bad poly',
        geoPoly: {
          type: 'Polygon',
          coordinates: [
            [
              [-87.66, 41.89],
              [-87.64, 41.89],
              [-87.64, 41.91],
              [-87.66, 41.91],
            ],
          ],
        },
      })
      expect(res.status).toBe(400)
    })
  })

  describe('list lifecycle', () => {
    const complete = (turfId: number) =>
      service.client.post(
        `/v1/door-knocking/turfs/${turfId}/complete`,
        {},
        {
          ...orgHeaders(),
          validateStatus: () => true,
        },
      )

    const setArchived = (turfId: number, archived: boolean) =>
      service.client.post(
        `/v1/door-knocking/turfs/${turfId}/archive`,
        { archived },
        { ...orgHeaders(), validateStatus: () => true },
      )

    // The two lifecycle routes take a TURF id and write the ENVELOPE it hangs
    // off, which is the one place 3.0's addressing and its storage differ. So
    // every assertion below reads the envelope back through the route rather
    // than trusting the response, and the turf's own columns are gone.
    it('completing a walk closes its outreach envelope', async () => {
      const { turf, routeId } = await routedTurf()

      const res = await complete(turf.id)
      expect(res.status).toBe(201)
      expect(res.data.completed).toBe(true)
      // The response still carries counts. It is assembled from the row read
      // inside the write transaction plus a counts read after it, rather than
      // by re-fetching the turf — so this is what catches that split coming
      // apart and silently answering nulls.
      expect(res.data.doorCount).toEqual(expect.any(Number))

      const envelope = await service.prisma.outreach.findFirst({
        where: { doorKnockingRouteId: routeId },
      })
      expect(envelope?.status).toBe(OutreachStatus.completed)
    })

    // The card renders the completion date, so a stray second tap must not
    // move it — that would misreport when the walk actually finished. The
    // guard survived 3.0 even though the mirror it used to be ordered against
    // did not: it is about the timestamp, not about a second row.
    it('completing twice keeps the original timestamp', async () => {
      const { turf, routeId } = await routedTurf()

      await complete(turf.id)
      const stamped = (await envelopeFor(routeId)).updatedAt
      const second = await complete(turf.id)

      expect(second.status).toBe(201)
      expect((await envelopeFor(routeId)).updatedAt).toEqual(stamped)
    })

    const envelopeFor = (routeId: number) =>
      service.prisma.outreach.findFirstOrThrow({
        where: { doorKnockingRouteId: routeId },
      })

    // Archived is a shelf the client renders differently, not a hidden state:
    // the row keeps coming back so there is something to restore, and so the
    // print path can still resolve the list's name.
    it('archives and restores on the outreach envelope', async () => {
      const { turf, routeId } = await routedTurf()

      const archived = await setArchived(turf.id, true)
      expect(archived.status).toBe(201)
      expect(archived.data.archivedAt).not.toBeNull()
      expect((await envelopeFor(routeId)).archivedAt?.toISOString()).toBe(
        archived.data.archivedAt,
      )

      const list = await service.client.get(
        '/v1/door-knocking/turfs',
        orgHeaders(),
      )
      expect(list.data).toHaveLength(1)
      expect(list.data[0].archivedAt).not.toBeNull()

      const restored = await setArchived(turf.id, false)
      expect(restored.data.archivedAt).toBeNull()
      expect((await envelopeFor(routeId)).archivedAt).toBeNull()
    })

    // Same reasoning as completing twice: the card renders "archived since",
    // so a double tap must not walk it forward.
    it('archiving twice keeps the original timestamp', async () => {
      const { turf, routeId } = await routedTurf()

      const first = await setArchived(turf.id, true)
      const second = await setArchived(turf.id, true)

      expect(second.data.archivedAt).toBe(first.data.archivedAt)
      expect((await envelopeFor(routeId)).archivedAt?.toISOString()).toBe(
        first.data.archivedAt,
      )
    })

    // A Serve org used to knock without an envelope at all, which is exactly
    // why the lifecycle lived on the turf. It has one now — scoped by
    // organization with `campaignId: null` — so the same write reaches the
    // same place on both surfaces.
    it('archives a Serve list through the envelope its create wrote', async () => {
      const { headers, filterId } = await serveOrg('archive')
      const created = await service.client.post(
        '/v1/door-knocking/serve/turfs',
        {
          voterFileFilterId: filterId,
          name: 'EO archive turf',
          color: '#3355ff',
          geoPoly: GEO_POLY,
          mode: 'walk',
          loop: false,
        },
        headers,
      )
      expect(created.status).toBe(201)
      const routeId = await routeIdFor(created.data.id as number)
      expect((await envelopeFor(routeId)).campaignId).toBeNull()

      const res = await service.client.post(
        `/v1/door-knocking/turfs/${created.data.id}/archive`,
        { archived: true },
        { ...headers, validateStatus: () => true },
      )

      expect(res.status).toBe(201)
      expect(res.data.archivedAt).not.toBeNull()
      expect((await envelopeFor(routeId)).archivedAt).not.toBeNull()
    })

    // The reason soft delete exists, and now the only case: every list was
    // billed for, so a hard delete would always cascade a paid route, its
    // frozen addresses and the outreach envelope. The unrouted drawing that
    // used to be hard-deleted has no state left to exist in.
    it('tombstones a list instead of cascading its paid route away', async () => {
      const { turf, routeId } = await routedTurf()

      const target =
        await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
          where: { stop: { turf: { route: { id: routeId } } } },
        })
      const logged = await service.client.post(
        '/v1/door-knocking/interactions',
        {
          stopTargetId: target.id,
          clientKey: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          outcome: 'answered',
        },
        orgHeaders(),
      )
      expect(logged.status).toBe(201)

      const res = await service.client.delete(
        `/v1/door-knocking/turfs/${turf.id}`,
        orgHeaders(),
      )
      expect(res.status).toBe(204)

      const row = await service.prisma.doorKnockingTurf.findUnique({
        where: { id: turf.id },
      })
      expect(row?.deletedAt).not.toBeNull()

      expect(
        await service.prisma.doorKnockingRoute.findUnique({
          where: { id: routeId },
        }),
      ).not.toBeNull()
      expect(
        await service.prisma.outreach.findFirst({
          where: { doorKnockingRouteId: routeId },
        }),
      ).not.toBeNull()
      // Knock history hangs off the organization rather than this chain, so it
      // was never at risk — asserted anyway, because that independence is the
      // premise the whole delete policy rests on.
      expect(await service.prisma.contactInteractionDoorKnock.count()).toBe(1)
    })

    it('treats a tombstoned list as gone from every read and write path', async () => {
      const { turf } = await routedTurf()
      await service.client.delete(
        `/v1/door-knocking/turfs/${turf.id}`,
        orgHeaders(),
      )

      const opts = { ...orgHeaders(), validateStatus: () => true }
      const list = await service.client.get(
        '/v1/door-knocking/turfs',
        orgHeaders(),
      )
      expect(list.data).toHaveLength(0)

      expect(
        (await service.client.get(`/v1/door-knocking/turfs/${turf.id}`, opts))
          .status,
      ).toBe(404)
      expect(
        (
          await service.client.get(
            `/v1/door-knocking/turfs/${turf.id}/route`,
            opts,
          )
        ).status,
      ).toBe(404)
      // The write paths that remain. Re-buying a route against a deleted list
      // is no longer expressible at all — there is no endpoint that takes a
      // turf id and spends money — so what is left to pin is that its
      // lifecycle cannot be moved either.
      expect(
        (
          await service.client.post(
            `/v1/door-knocking/turfs/${turf.id}/complete`,
            {},
            opts,
          )
        ).status,
      ).toBe(404)
      expect(
        (
          await service.client.put(
            `/v1/door-knocking/turfs/${turf.id}`,
            { name: 'Zombie' },
            opts,
          )
        ).status,
      ).toBe(404)
    })

    // The deliberate exception to the line above, pinned because it reads like
    // an oversight. The phone snapshots the route and syncs later, so a list
    // deleted mid-walk must not turn a canvasser's queued knocks into 404s and
    // throw away work they actually did. These rows hang off the organization
    // rather than the turf, so they outlive the list by design.
    it('still accepts a knock synced against a tombstoned list', async () => {
      const { turf, routeId } = await routedTurf()
      const target =
        await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
          where: { stop: { turf: { route: { id: routeId } } } },
        })

      await service.client.delete(
        `/v1/door-knocking/turfs/${turf.id}`,
        orgHeaders(),
      )

      const logged = await service.client.post(
        '/v1/door-knocking/interactions',
        {
          stopTargetId: target.id,
          clientKey: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
          outcome: 'not_home',
        },
        { ...orgHeaders(), validateStatus: () => true },
      )
      expect(logged.status).toBe(201)
      expect(await service.prisma.contactInteractionDoorKnock.count()).toBe(1)
    })

    it('refuses a knock on a turf with no outreach envelope', async () => {
      const { turf, routeId } = await routedTurf()
      const target =
        await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
          where: { stop: { turf: { route: { id: routeId } } } },
        })
      await service.prisma.outreach.delete({
        where: { id: (await envelopeFor(turf.id)).id },
      })

      const logged = await service.client.post(
        '/v1/door-knocking/interactions',
        {
          stopTargetId: target.id,
          clientKey: 'cccccccc-dddd-4eee-8fff-aaaaaaaaaaaa',
          outcome: 'answered',
        },
        { ...orgHeaders(), validateStatus: () => true },
      )
      expect(logged.status).toBe(404)
      expect(await service.prisma.contactInteractionDoorKnock.count()).toBe(0)
    })
  })

  // Creating a list IS the purchase. One request, one transaction: turf,
  // route, stops, targets and the Outreach envelope, or none of them. That is
  // what removed the saved-but-unrouted turf, and with it the whole re-knock
  // question — there is no second request that can buy a route for a turf that
  // already has one, because there is no turf without one.
  describe('create (the money path)', () => {
    it('writes the whole chain atomically: stops in walk order, targets, envelope, filter lock', async () => {
      const spy = stubVendors()

      const res = await postTurf()

      expect(res.status).toBe(201)
      expect(res.data.doorCount).toBe(3)
      expect(res.data.completed).toBe(false)
      expect(res.data.archivedAt).toBeNull()

      const route = await service.prisma.doorKnockingRoute.findFirstOrThrow({
        where: { doorKnockingTurfId: res.data.id },
      })
      // The path is bought through the doors in walk order, so the map draws
      // streets rather than straight lines across blocks.
      // The crossing keeps the routed street path; the neighbour hop from 3
      // to 1 W Elm St is drawn straight from door to door.
      expect(route.pathGeometry).toEqual({
        type: 'MultiLineString',
        coordinates: [
          [
            [-87.65, 41.9],
            [-87.6505, 41.9002],
            [-87.651, 41.901],
          ],
          [
            [-87.651, 41.901],
            [-87.65, 41.9],
          ],
        ],
      })
      // Two faces (odd and even W Elm St) and a start and an end anchor is
      // four billed Route Planner locations, under the crossover so squared
      // rather than multiplied: 16. Routing through three doors is two
      // pairs: 2.
      expect(route.credits).toBe(18)

      const stops = await service.prisma.doorKnockingStop.findMany({
        where: { doorKnockingTurfId: route.doorKnockingTurfId },
        orderBy: { seq: 'asc' },
        include: { targets: true },
      })
      expect(stops).toHaveLength(3)
      // The first stop has no incoming leg. Crossing W Elm St takes the
      // Routing API's leg; 3 to 1 is one side of one street, so it keeps the
      // straight sidewalk leg (~180m on foot) rather than a routed detour.
      expect(stops.map((stop) => stop.displayAddress)).toEqual([
        '4 W Elm St',
        '3 W Elm St',
        '1 W Elm St',
      ])
      expect(stops.map((stop) => stop.legSeconds)).toEqual([0, 30, 130])
      // Totals are re-derived from the legs actually written, so the per-leg
      // minutes on the walk sheet add up to the total printed above them.
      const legTotal = stops.reduce(
        (sum, stop) => sum + (stop.legSeconds ?? 0),
        0,
      )
      expect(route.totalSeconds).toBe(legTotal)
      expect(res.data.routeSeconds).toBe(legTotal)
      const dedupedStop = stops.find((stop) => stop.targets.length === 2)
      expect(dedupedStop?.targets.map((t) => t.addressKey)).toEqual([
        PIPED_KEY,
        PIPED_KEY,
      ])
      // The bbox-only person sits outside the polygon: never frozen.
      const allTargets = stops.flatMap((stop) => stop.targets)
      expect(allTargets).toHaveLength(4)

      const envelope = await service.prisma.outreach.findFirst({
        where: { doorKnockingTurfId: route.doorKnockingTurfId },
      })
      expect(envelope).toMatchObject({
        campaignId: campaign.id,
        organizationSlug: orgSlug,
        outreachType: OutreachType.nativeDoorKnocking,
        status: OutreachStatus.in_progress,
      })

      const lockedFilter = await service.prisma.voterFileFilter.findUnique({
        where: { id: filter.id },
      })
      expect(lockedFilter?.firstUsedForOutreachAt).not.toBeNull()

      expect(
        spy.mock.calls.filter(([url]) => String(url).includes('routeplanner')),
      ).toHaveLength(1)
      expect(
        spy.mock.calls.filter(([url]) => String(url).includes('/v1/routing')),
      ).toHaveLength(1)
    })

    // The audience scan is a Databricks statement over the voter
    // file, measured at 3.4 of the 3.5 seconds a create took, and it used to
    // run inside this transaction — so every save in flight held one of the
    // instance's 20 Postgres connections for seconds doing nothing but wait on
    // a third party. A campaign saved as one batch of lists put ~90 saves in
    // flight at once, the pool ran out, and Prisma gave up on the later
    // transactions after its 2s acquisition window (P2028), which the request
    // layer renders as a 503 "The database was briefly unavailable". Ordering
    // is the invariant, so ordering is what this asserts: nothing opens a
    // transaction until the doors are known.
    it('resolves the audience before it opens a transaction', async () => {
      const order: string[] = []
      const peopleApi = service.app.get(DoorKnockingPeopleApiService)
      const evaluate = vi
        .spyOn(peopleApi, 'evaluate')
        .mockImplementation((async () => {
          order.push('people-db')
          return { people: insidePeople }
        }) as never)
      // Bound before the spy replaces it, the way `realFetch` is.
      const openTransaction = service.prisma.$transaction.bind(service.prisma)
      const transaction = vi
        .spyOn(service.prisma, '$transaction')
        .mockImplementation(((...args: unknown[]) => {
          order.push('transaction')
          // Prisma's $transaction is overloaded (array form and interactive
          // form); this passes whichever it was handed straight through.
          return (openTransaction as (...a: unknown[]) => unknown)(...args)
        }) as never)
      // clearMocks only clears calls, so a leaked implementation would follow
      // this test around the file.
      onTestFinished(() => {
        evaluate.mockRestore()
        transaction.mockRestore()
      })

      const res = await postTurf()

      expect(res.status).toBe(201)
      expect(order).toContain('people-db')
      expect(order).toContain('transaction')
      expect(order.indexOf('people-db')).toBeLessThan(
        order.indexOf('transaction'),
      )
    })

    // The bug QA filmed: 3620 -> 3629 -> 3630 NE 64th Ave, two even-side
    // neighbours with a trip across the street wedged between them, every leg
    // logged "1m walk". Geoapify was answering the question it was asked —
    // minimize travel time over bare coordinates, where crossing a
    // residential street is free — so the doors are grouped into block faces
    // before it sees them and it orders the groups instead.
    it('finishes one side of a street before crossing to the other', async () => {
      // NE 64th Ave runs north-south, so its two sides are two longitudes a
      // street apart. Placed inside the test polygon, which is around Chicago.
      const evenSide = -87.65
      const oddSide = -87.6503
      const door = (houseNumber: number, lat: number, lng: number) => ({
        ...person(houseNumber, lat, lng, `${houseNumber} NE 64TH AVE`),
        displayAddress: `${houseNumber} NE 64th Ave`,
      })
      stubVendors({
        people: [
          door(3620, 41.9, evenSide),
          door(3629, 41.9001, oddSide),
          door(3630, 41.9002, evenSide),
        ],
      })

      const res = await postTurf()

      expect(res.status).toBe(201)
      const route = await service.prisma.doorKnockingRoute.findFirstOrThrow({
        where: { doorKnockingTurfId: res.data.id },
      })
      const walked = (
        await service.prisma.doorKnockingStop.findMany({
          where: { doorKnockingTurfId: route.doorKnockingTurfId },
          orderBy: { seq: 'asc' },
        })
      ).map((stop) => stop.displayAddress)

      expect(walked).toHaveLength(3)
      const evens = [
        walked.indexOf('3620 NE 64th Ave'),
        walked.indexOf('3630 NE 64th Ave'),
      ].sort((a, b) => a - b)
      // Adjacent in the walk, with the odd-side door before or after the pair
      // but never between them.
      expect(evens[1]! - evens[0]!).toBe(1)
    })

    // A turf drawn down one side of one street is a single block face, and a
    // single face used to 502 every time. The anchors are placed ON face
    // representatives, so with one face the only job and both anchors were the
    // same point — a request whose every location is one coordinate, which
    // Geoapify refuses outright with `unassigned_agents: [0],
    // unassigned_jobs: [0]` and no plan, which planRoute raises as a
    // BadGateway. Confirmed against the live API: move an anchor off the job
    // and the same one-job request plans, so it is the collapse to a single
    // coordinate that it will not answer, not the geography.
    //
    // Three users hit this in a month. It is not an exotic shape — one side of
    // one street is a normal thing to draw, and a long thin turf lands there
    // with any number of doors.
    describe('a turf that is one block face', () => {
      // Three distinct coordinates, all odd-side W Elm St: three stops that
      // group into a single face.
      const oneSideOfOneStreet = [
        person(1, 41.9, -87.65),
        person(3, 41.901, -87.651),
        person(5, 41.902, -87.652),
      ]

      it('builds the walk without asking the vendor to order one face', async () => {
        const spy = stubVendors({ people: oneSideOfOneStreet })

        const res = await postTurf()

        expect(res.status).toBe(201)
        expect(
          spy.mock.calls.filter(([url]) =>
            String(url).includes('routeplanner'),
          ),
        ).toHaveLength(0)
      })

      // The vendor's only contribution was ever the order of the faces, and
      // the doors inside one are sequenced locally either way — so skipping
      // the call costs nothing a canvasser can see.
      it('still walks the doors in house-number order', async () => {
        stubVendors({ people: oneSideOfOneStreet })

        const res = await postTurf()

        expect(res.status).toBe(201)
        const route = await service.prisma.doorKnockingRoute.findFirstOrThrow({
          where: { doorKnockingTurfId: res.data.id },
        })
        const walked = (
          await service.prisma.doorKnockingStop.findMany({
            where: { doorKnockingTurfId: route.doorKnockingTurfId },
            orderBy: { seq: 'asc' },
          })
        ).map((stop) => stop.displayAddress)
        expect(walked).toEqual(['1 W Elm St', '3 W Elm St', '5 W Elm St'])
      })

      // A call that was never made is not owed for, and the ledger is what the
      // budget alerts read. The planner is skipped, so the only charge is the
      // street path through three doors: two waypoint pairs.
      it('bills only the street path for the call it did not make', async () => {
        stubVendors({ people: oneSideOfOneStreet })

        const res = await postTurf()

        expect(res.status).toBe(201)
        const route = await service.prisma.doorKnockingRoute.findFirstOrThrow({
          where: { doorKnockingTurfId: res.data.id },
        })
        expect(route.credits).toBe(2)
        const spend =
          await service.prisma.doorKnockingRoutePlannerSpend.findFirstOrThrow({
            where: { organizationSlug: orgSlug },
          })
        expect(spend.credits).toBe(2)
        // Stops measure the route rather than the bill, so this still counts
        // every door that was frozen.
        expect(spend.waypoints).toBe(3)
      })
    })

    // A geocode the road network cannot reach — open water, a parcel with no
    // way to it — is the other input Geoapify refuses, and all of this was
    // measured against the live API rather than reasoned about.
    //
    // Two things follow from that measurement. The vendor names the offending
    // job ONLY when the agent's anchor is somewhere reachable: anchor on the
    // bad coordinate instead and it sits on the request until its own gateway
    // gives up at 120s, or answers with every job unassigned and nothing to
    // blame. And the refusal is deterministic, so the candidate must not be
    // told to wait — these are 400s carrying the address, not 502s.
    describe('a turf with a stop the route planner cannot reach', () => {
      // Three faces — odd Elm, even Elm, odd Oak — placed so that the one
      // farthest from their centroid is NOT the one nearest it. That is the
      // whole point of the anchor test below, and the default fixture cannot
      // make it because its two faces are equidistant.
      const at = (
        index: number,
        lat: number,
        lng: number,
        displayAddress: string,
      ) => ({
        ...person(index, lat, lng, `KEY-${index}`),
        displayAddress,
      })
      const threeFaces = [
        at(1, 41.895, -87.652, '1 W Elm St'),
        at(2, 41.8955, -87.6515, '2 W Elm St'),
        at(3, 41.905, -87.6505, '1 N Oak St'),
      ]
      // Nearest the centroid of the three, and the farthest from it.
      const CENTRAL: [number, number] = [-87.6515, 41.8955]
      const FARTHEST: [number, number] = [-87.6505, 41.905]

      // The anchor used to be the farthest face, so that the walk ended at the
      // turf's far edge. The farthest face is also where a bad geocode lands,
      // and an unreachable anchor is the one input that makes this API hang.
      // Measured cost of moving to the centre on an 8-face turf: 1.6%.
      it('anchors an open route on the most central face, not the farthest', async () => {
        let agents: Array<Record<string, unknown>> | undefined
        stubVendors({
          people: threeFaces,
          geoapify: (body) => {
            agents = body.agents
            return geoapifyPlan(body)
          },
        })

        const res = await postTurf({ loop: false })

        expect(res.status).toBe(201)
        expect(agents?.[0]?.end_location).toEqual(CENTRAL)
        expect(agents?.[0]?.end_location).not.toEqual(FARTHEST)
      })

      // The payoff: a named address the candidate can find on their own map.
      it('names the unreachable address and does not blame the vendor', async () => {
        // Job "1" is the even-Elm face, whose only door is 2 W Elm St.
        stubVendors({
          people: threeFaces,
          geoapify: geoapifyPlanSkipping('1'),
        })

        const res = await postTurf()

        expect(res.status).toBe(400)
        expect(res.data.message).toContain('2 W Elm St')
        // The two readings the copy exists to deny: that waiting helps, and
        // that the other doors on that street are the problem.
        expect(res.data.message).not.toContain('try again in a moment')
        expect(res.data.message).not.toContain('1 W Elm St')
        expect(await service.prisma.doorKnockingTurf.count()).toBe(0)
      })

      // No plan at all means no subset to name, so the copy has to carry the
      // advice on its own — but it still must not be a 502.
      it('asks for a different area when nothing could be planned', async () => {
        stubVendors({ people: threeFaces, geoapify: geoapifyNoPlan })

        const res = await postTurf()

        expect(res.status).toBe(400)
        expect(res.data.message).toContain('drawing a slightly different area')
        expect(res.data.message).not.toContain('try again in a moment')
      })
    })

    // Geoapify hard-rejects a walking request spanning more than 100 km with a
    // 400 — measured, not read off the docs: 99 km plans and 101 km does not.
    // Sending it anyway buys a vendor error we would re-raise as a 502, which
    // blames Geoapify for a request that was ours and tells a candidate to wait
    // for a turf that will never get smaller on its own.
    it('refuses a walk spanning more than 100 km without calling the vendor', async () => {
      // The default polygon is a few km across, so this needs its own.
      const widePoly: GeoJsonPolygon = {
        type: 'Polygon',
        coordinates: [
          [
            [-90, 41],
            [-86, 41],
            [-88, 43],
            [-90, 41],
          ],
        ],
      }
      const spy = stubVendors({
        // ~217 km apart, odd and even so they are two faces and the vendor
        // would really have been called.
        people: [person(1, 41.5, -89.3), person(4, 41.5, -86.7)],
      })

      const res = await postTurf({ geoPoly: widePoly })

      expect(res.status).toBe(400)
      expect(res.data.message).toContain('too far apart to plan as a walk')
      expect(
        spy.mock.calls.filter(([url]) => String(url).includes('routeplanner')),
      ).toHaveLength(0)
      expect(await service.prisma.doorKnockingTurf.count()).toBe(0)
    })

    // The same spread is ordinary for a car, and the ceiling is walk-only —
    // 120 km plans fine in drive mode against the live API.
    it('allows the same spread when the turf is driven', async () => {
      const widePoly: GeoJsonPolygon = {
        type: 'Polygon',
        coordinates: [
          [
            [-90, 41],
            [-86, 41],
            [-88, 43],
            [-90, 41],
          ],
        ],
      }
      const spy = stubVendors({
        people: [person(1, 41.5, -89.3), person(4, 41.5, -86.7)],
      })

      const res = await postTurf({ geoPoly: widePoly, mode: 'drive' })

      expect(res.status).toBe(201)
      expect(
        spy.mock.calls.filter(([url]) => String(url).includes('routeplanner')),
      ).toHaveLength(1)
    })

    // The wizard's talking-points step: the purpose lands on the turf beside
    // the audience it selected, and the card lands on the envelope's `script`
    // column — the same one every other outreach channel keeps its script in.
    // Frozen here, in the transaction that buys the route, for the reason the
    // door list is: everyone works from the same plan.
    it('freezes the purpose and the talking points with the walk', async () => {
      stubVendors()
      const talkingPoints = [
        'What would you fix around here first?',
        'Fix our roads with a real maintenance plan, not patchwork.',
        'Point them to janedoe.org to learn more.',
        'Ask whether we can count on them in November.',
      ].join('\n')

      const res = await postTurf({
        purpose: 'election_day_turnout',
        talkingPoints,
      })

      expect(res.status).toBe(201)
      const turf = await service.prisma.doorKnockingTurf.findUniqueOrThrow({
        where: { id: res.data.id },
      })
      expect(turf.purpose).toBe('election_day_turnout')
      expect((await envelopeFor(turf.id)).script).toBe(talkingPoints)
      // Returned too, so the completion event can report it.
      expect(res.data.purpose).toBe('election_day_turnout')
    })

    // "Hear from voters" asks one question, kept on the turf so issue capture
    // can read every memo on this walk against it.
    it('freezes the hear-from-voters question with the turf', async () => {
      stubVendors()

      const res = await postTurf({
        purpose: 'community_input',
        communityInputQuestion: 'How do you feel about the road bond?',
      })

      expect(res.status).toBe(201)
      const turf = await service.prisma.doorKnockingTurf.findUniqueOrThrow({
        where: { id: res.data.id },
      })
      expect(turf.purpose).toBe('community_input')
      expect(turf.communityInputQuestion).toBe(
        'How do you feel about the road bond?',
      )
    })

    // Both fields are optional, and every list created before the step existed
    // has neither. A walk must still be buyable without a card.
    it('creates a turf with no purpose and no points', async () => {
      stubVendors()

      const res = await postTurf()

      expect(res.status).toBe(201)
      const turf = await service.prisma.doorKnockingTurf.findUniqueOrThrow({
        where: { id: res.data.id },
      })
      expect(turf.purpose).toBeNull()
      expect((await envelopeFor(turf.id)).script).toBeNull()
    })

    // A vendor outage is the failure mode the flow is built to absorb: nothing
    // is persisted, and the polygon, filters, name and mode are all still
    // client state, so the retry is the same request again.
    it('a vendor failure leaves zero rows and the retry succeeds', async () => {
      vi.spyOn(
        service.app.get(DoorKnockingPeopleApiService),
        'evaluate',
      ).mockResolvedValue({ people: insidePeople } as never)
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('vendor down'))

      const failed = await postTurf()
      expect(failed.status).toBe(502)
      expect(await service.prisma.doorKnockingTurf.count()).toBe(0)
      expect(await service.prisma.doorKnockingRoute.count()).toBe(0)
      expect(await service.prisma.doorKnockingStop.count()).toBe(0)
      expect(await service.prisma.outreach.count()).toBe(0)

      stubVendors()
      const retried = await postTurf()
      expect(retried.status).toBe(201)
    })

    it('loop routes anchor start=end and legs align from the anchor', async () => {
      let agentSent: Record<string, unknown> | undefined
      stubVendors({
        geoapify: (body) => {
          agentSent = body.agents?.[0]
          const ordered = [...body.jobs].reverse()
          return {
            type: 'FeatureCollection',
            properties: {
              mode: 'walk',
              params: {
                mode: 'walk',
                agents: body.agents ?? [{}],
                jobs: body.jobs,
                shipments: [],
                locations: [],
              },
            },
            features: [
              {
                type: 'Feature',
                properties: {
                  agent_index: 0,
                  time: 1200,
                  distance: 1500,
                  mode: 'walk',
                  actions: ordered.map((job) => ({
                    type: 'job',
                    job_id: job.id,
                  })),
                  // Closed tour: n + 1 legs (the extra one returns to the
                  // anchor and belongs to no stop).
                  legs: [...ordered, null].map((_, i) => ({
                    time: 60 + i,
                    distance: 100 + i,
                  })),
                  waypoints: ordered.map((job) => ({
                    original_location: job.location ?? [0, 0],
                    location: job.location ?? [0, 0],
                    actions: [],
                  })),
                },
              },
            ],
          }
        },
      })

      const res = await postTurf({ loop: true })

      expect(res.status).toBe(201)
      expect(agentSent?.start_location).toEqual(agentSent?.end_location)

      const route = await service.prisma.doorKnockingRoute.findFirstOrThrow({
        where: { doorKnockingTurfId: res.data.id },
      })
      expect(route.loop).toBe(true)

      const stops = await service.prisma.doorKnockingStop.findMany({
        where: { doorKnockingTurfId: route.doorKnockingTurfId },
        orderBy: { seq: 'asc' },
      })
      // The street path starts at the first door, so it has no incoming leg;
      // the trip home belongs to no door and is counted only in the total.
      expect(stops.map((stop) => stop.legSeconds)).toEqual([0, 30, 130])
      expect(route.totalSeconds).toBe(30 + 130 + 32)
    })

    // An open walk is planned as a closed tour anchored in the middle and then
    // opened at its longest leg. Anchoring only the end there pinned every
    // open walk to finish mid-turf, 45% longer than it needed to be on a
    // six-door turf.
    it('opens an open route at its longest leg', async () => {
      let agentSent: Record<string, unknown> | undefined
      let jobsSent: PostBody['jobs'] = []
      const door = (
        houseNumber: number,
        lat: number,
        lng: number,
        street: string,
      ) => ({
        ...person(houseNumber, lat, lng, `${houseNumber} ${street}`),
        displayAddress: `${houseNumber} ${street}`,
      })
      stubVendors({
        people: [
          door(10, 41.9, -87.65, 'A St'),
          door(20, 41.901, -87.651, 'B St'),
          door(30, 41.902, -87.652, 'C St'),
        ],
        geoapify: (body) => {
          agentSent = body.agents?.[0]
          jobsSent = body.jobs
          return {
            type: 'FeatureCollection',
            properties: {
              mode: 'walk',
              params: {
                mode: 'walk',
                agents: body.agents ?? [{}],
                jobs: body.jobs,
                shipments: [],
                locations: [],
              },
            },
            features: [
              {
                type: 'Feature',
                properties: {
                  agent_index: 0,
                  time: 1200,
                  distance: 1200,
                  mode: 'walk',
                  actions: body.jobs.map((job) => ({
                    type: 'job',
                    job_id: job.id,
                  })),
                  // Anchor to the first job, then the tour. The leg into the
                  // second job is the longest, so the walk starts there.
                  legs: [0, 900, 200, 100].map((meters) => ({
                    time: meters,
                    distance: meters,
                  })),
                  waypoints: body.jobs.map((job) => ({
                    original_location: job.location ?? [0, 0],
                    location: job.location ?? [0, 0],
                    actions: [],
                  })),
                },
              },
            ],
          }
        },
      })

      const res = await postTurf({ loop: false })

      expect(res.status).toBe(201)
      expect(agentSent?.start_location).toEqual(agentSent?.end_location)
      const stops = await service.prisma.doorKnockingStop.findMany({
        where: { doorKnockingTurfId: res.data.id },
        orderBy: { seq: 'asc' },
      })
      expect(stops.map((stop) => [stop.lng, stop.lat])).toEqual([
        jobsSent[1]?.location,
        jobsSent[2]?.location,
        jobsSent[0]?.location,
      ])
    })

    // The draw step's preview reports this same limit and blocks Build route on
    // it, so reaching the server means the data moved under a shape drawn
    // earlier. Pinned here because the preview is advisory and this is the
    // write — and because it must refuse before the vendor is paid.
    it('rejects a turf over the 150-stop cap before calling the vendor', async () => {
      // Spaced ~1.7m apart: far enough that the ~1m dedupe grid keeps them as
      // 151 separate stops, which is the point of the fixture. They used to
      // sit 0.1m apart, which is one building and now collapses to one stop.
      const manyPeople = Array.from({ length: 151 }, (_, i) =>
        person(i + 100, 41.9, -87.6515 + i * 0.00002),
      )
      const spy = stubVendors({ people: manyPeople })

      const res = await postTurf()

      expect(res.status).toBe(400)
      expect(res.data.message).toContain('150')
      expect(
        spy.mock.calls.filter(([url]) => String(url).includes('routeplanner')),
      ).toHaveLength(0)
      expect(await service.prisma.doorKnockingTurf.count()).toBe(0)
    })

    // The turf's audience is the saved list, and a saved list is more than its
    // demographic pills: activity conditions, support status, contacts-made
    // and voter-likelihood overrides all resolve through separate engines that
    // this path used to skip entirely, so a list previewed in Contacts froze a
    // different set of people than it displayed.
    it("resolves the list's support-status filter, excluding prior contacts", async () => {
      const priorContact = '000000aa-1111-1111-1111-111111111111'
      await service.prisma.voterFileFilter.update({
        where: { id: filter.id },
        data: { supportStatus: ['unknown'] },
      })
      await service.prisma.contactInteractionDoorKnock.create({
        data: {
          organizationSlug: orgSlug,
          personId: priorContact,
          occurredAt: new Date('2026-07-01T10:00:00Z'),
          outcome: 'answered',
          supportAnswer: 'supporter',
        },
      })
      stubVendors()
      const peopleApi = service.app.get(DoorKnockingPeopleApiService)

      const res = await postTurf()

      expect(res.status).toBe(201)
      // 'unknown' is the one rollup that can't be enumerated (a person with no
      // interaction row is derived-unknown but appears in no table), so it
      // resolves as "everyone except the known statuses" — here, the one
      // supporter logged above.
      const lastCall = vi.mocked(peopleApi.evaluate).mock.calls.at(-1)
      expect(lastCall?.[0].filters?.id).toEqual({ notIn: [priorContact] })
    })

    // supportStatus is a column on the filter row; activityConditions is a
    // relation, so it only reaches resolution if the create transaction's
    // filter read explicitly includes it. Loading the filter without that
    // include still type-checks and still resolves — as a list with no
    // conditions at all — so this asserts the outgoing id set, not merely that
    // the create succeeded.
    it("resolves the list's activity conditions, which live on a relation", async () => {
      const responded = '000000bb-1111-1111-1111-111111111111'
      const noResponse = '000000cc-1111-1111-1111-111111111111'
      const outreach = await service.prisma.outreach.create({
        data: {
          campaignId: campaign.id,
          organizationSlug: orgSlug,
          outreachType: OutreachType.text,
          status: OutreachStatus.completed,
        },
      })
      const texts = service.app.get(ContactInteractionTextService)
      await texts.create({
        organizationSlug: orgSlug,
        personId: noResponse,
        occurredAt: new Date(),
        outreachId: outreach.id,
      })
      await texts.create({
        organizationSlug: orgSlug,
        personId: responded,
        occurredAt: new Date(),
        outreachId: outreach.id,
        respondedAt: new Date(),
      })
      await service.prisma.voterFileFilter.update({
        where: { id: filter.id },
        data: {
          activityConditions: {
            create: [
              {
                outreachType: OutreachType.text,
                outreachId: outreach.id,
                actions: ['responded'],
              },
            ],
          },
        },
      })
      stubVendors()
      const peopleApi = service.app.get(DoorKnockingPeopleApiService)

      const res = await postTurf()

      expect(res.status).toBe(201)
      const lastCall = vi.mocked(peopleApi.evaluate).mock.calls.at(-1)
      expect(lastCall?.[0].filters?.id).toEqual({ in: [responded] })
    })

    // Unlike the two above, a precinct narrows the query instead of resolving
    // an id set — which is exactly why nothing else notices when it goes
    // missing. The audience check cannot see it (an empty precinct matches no
    // rows, but only the people database knows that), the pack cannot shade by
    // it (UNSHADEABLE_LIST_CRITERIA), and the create would still answer 201 on
    // the whole district. One clause on one outgoing call is the entire
    // observable behaviour, so it is asserted here rather than inferred from
    // the converter's own unit test.
    //
    // A single selection on purpose. `convertVoterFileFilterToFilters` handles
    // `precincts` explicitly because the generic array branch would get it
    // wrong twice over: it writes `filters[key]`, and the persisted column is
    // `precincts` while the filter key is `precinct`, and it emits `{ eq }`
    // for one value where the filter accepts only `in`. PeopleFiltersSchema
    // drops either mistake silently, widening the audience to the whole
    // district without erroring. The multi-value case shares the branch; this
    // is the one that fails quietly.
    it("applies the list's precinct, and never as an eq", async () => {
      await service.prisma.voterFileFilter.update({
        where: { id: filter.id },
        data: { precincts: ['ORANGE|711'] },
      })
      stubVendors()
      const peopleApi = service.app.get(DoorKnockingPeopleApiService)

      const res = await postTurf()

      expect(res.status).toBe(201)
      const lastCall = vi.mocked(peopleApi.evaluate).mock.calls.at(-1)
      expect(lastCall?.[0].filters?.precinct).toEqual({ in: ['ORANGE|711'] })
    })

    it('rejects a list that resolves to nobody without calling the vendor', async () => {
      await service.prisma.voterFileFilter.update({
        where: { id: filter.id },
        data: { supportStatus: ['supporter'] },
      })
      const spy = stubVendors()

      const res = await postTurf()

      // No interaction rows exist, so nobody derives to 'supporter' and the
      // list is empty before the polygon is even considered.
      expect(res.status).toBe(400)
      // Names the criterion that could have emptied the list, and says
      // nothing about the area — the polygon is fine and has not been read
      // yet, so telling them to widen it sends them to redraw a shape that
      // was never the problem. This is what QA reported.
      expect(res.data.message).toContain('support status')
      expect(res.data.message).not.toContain('widen the area')
      expect(
        spy.mock.calls.filter(([url]) => String(url).includes('routeplanner')),
      ).toHaveLength(0)
      expect(await service.prisma.doorKnockingTurf.count()).toBe(0)
    })

    // The other half of the pair, which had no test at all — which is how the
    // two came to share a sentence. `bboxOnlyPerson` is the fixture for
    // exactly this: near enough to survive the bbox the people-db is queried
    // with, outside the ring the ray cast then applies.
    it('blames the area, not the filters, when the shape encloses nobody', async () => {
      stubVendors({ people: [bboxOnlyPerson] })

      const res = await postTurf()

      expect(res.status).toBe(400)
      // The audience is real here — the list carries no criterion that could
      // resolve to nobody — so the boundary is the thing to change, and this
      // is the one of the two that should say so.
      expect(res.data.message).toContain('widen the area')
      expect(await service.prisma.doorKnockingTurf.count()).toBe(0)
    })

    // The limit these rows used to enforce is gone; the rows are not. Nothing
    // sums Geoapify spend across organizations except this ledger, and the
    // account-wide total is what the tiered budget alerts read — so the write
    // has to survive a rolled-back create, name the org that caused it, and
    // bill every vendor call that actually happened.
    describe('Geoapify spend ledger', () => {
      // The reason the ledger exists: the vendor call sits inside the create
      // transaction, so a later failure rolls the turf and route back. Spend
      // recorded on that same transaction would vanish with it and the budget
      // would hand the allowance out twice.
      it('keeps the spend when the create rolls back after the vendor call', async () => {
        // people-api hands back the same person twice at one coordinate. The
        // two rows dedupe into one stop carrying the person twice, and the
        // targets insert then hits `@@unique([doorKnockingStopId, personId])`
        // — a failure strictly AFTER the vendor has answered and been billed,
        // which is the only shape of failure this test is about.
        //
        // The second door is even-numbered so the turf is TWO block faces and
        // the vendor is actually called: a one-face turf is answered without
        // buying anything (see 'a turf that is one block face'), which would
        // leave this test asserting a rollback of a call that never happened.
        const duplicated = person(1, 41.9, -87.65, PIPED_KEY)
        const spy = stubVendors({
          people: [duplicated, duplicated, person(4, 41.901, -87.651)],
        })

        const res = await postTurf()

        expect(res.status).toBeGreaterThanOrEqual(400)
        expect(
          spy.mock.calls.filter(([url]) =>
            String(url).includes('routeplanner'),
          ),
        ).toHaveLength(1)
        // Nothing landed: not the turf, not the route it was bought for.
        expect(await service.prisma.doorKnockingTurf.count()).toBe(0)
        expect(await service.prisma.doorKnockingRoute.count()).toBe(0)
        // The spend survived anyway, which is the entire reason it lives in its
        // own table written on its own connection.
        const spend =
          await service.prisma.doorKnockingRoutePlannerSpend.aggregate({
            where: { organizationSlug: orgSlug },
            _sum: { waypoints: true },
          })
        expect(spend._sum.waypoints).toBe(2)
      })

      // The DoorKnockingSpend line is the only global view of Geoapify spend:
      // the route-planner-spend-ceiling alert sums its `credits` across every
      // organization, and the per-org-per-day queries in
      // docs/door-knocking.md group by its `organizationSlug`. Renaming the
      // event or dropping a field silently blinds both.
      it('logs the spend with the org and credits the ceiling alert reads', async () => {
        stubVendors()
        const logSpy = vi.spyOn(
          service.app.get(DoorKnockingCreateService).logger,
          'info',
        )

        const res = await postTurf()

        expect(res.status).toBe(201)
        expect(logSpy).toHaveBeenCalledWith({
          event: 'DoorKnockingSpend',
          organizationSlug: orgSlug,
          turfId: res.data.id,
          waypoints: 3,
          credits: 18,
        })
      })

      // The ledger's `credits` is where the bill is totalled. Pinned against
      // the rate card: two block faces plus a start and an end anchor is four
      // Route Planner locations, squared because that is under the crossover: 16.
      // The street path through three doors adds two waypoint pairs: 2.
      it('bills the vendor call to the ledger', async () => {
        stubVendors()

        const res = await postTurf()

        expect(res.status).toBe(201)
        const spend =
          await service.prisma.doorKnockingRoutePlannerSpend.findFirstOrThrow({
            where: { organizationSlug: orgSlug },
          })
        expect(spend.credits).toBe(18)
        // Stops, not credits, and stops rather than the faces the vendor was
        // billed for: this column says how big the route is, so it must not
        // move when the pricing beside it does.
        expect(spend.waypoints).toBe(3)
      })

      // Grouping the doors into faces before the vendor sees them cuts the
      // planner's half of the bill, which is ten credits a location against
      // the street path's one a door, so a silent regression would spend it
      // back.
      //
      // The job count is the exact figure here; the credits line is a
      // comparison against what this same turf used to cost, which is the
      // claim worth making at this seam. The exact credit total is pinned in
      // `logs the spend` above rather than restated here.
      it('bills fewer locations than the route has stops', async () => {
        let jobsSent = 0
        stubVendors({
          geoapify: (body) => {
            jobsSent = body.jobs.length
            return geoapifyPlan(body)
          },
        })

        const res = await postTurf()

        expect(res.status).toBe(201)
        // Three stops, two faces.
        expect(jobsSent).toBe(2)
        const route = await service.prisma.doorKnockingRoute.findFirstOrThrow({
          where: { doorKnockingTurfId: res.data.id },
        })
        expect(route.credits).toBeLessThan(
          // What the same turf would cost if the vendor ordered doors: three
          // jobs and two anchors, squared, plus a credit per waypoint pair.
          27,
        )
      })
    })

    it('rejects a create when the organization has no resolvable district', async () => {
      const suffix = Date.now()
      const noDistrictSlug = `no-district-dk-${suffix}`
      await service.prisma.organization.create({
        data: { slug: noDistrictSlug, ownerId: service.user.id },
      })
      // Pro, so the refusal under test is the missing district and not the
      // Pro gate every route here now runs first.
      await service.prisma.campaign.create({
        data: {
          userId: service.user.id,
          slug: `no-district-campaign-${suffix}`,
          organizationSlug: noDistrictSlug,
          isPro: true,
        },
      })
      const ndFilter = await service.prisma.voterFileFilter.create({
        data: { organizationSlug: noDistrictSlug, name: 'ND audience' },
      })

      const res = await service.client.post(
        '/v1/door-knocking/turfs',
        {
          voterFileFilterId: ndFilter.id,
          name: 'ND turf',
          color: '#ff0000',
          geoPoly: GEO_POLY,
          mode: 'walk',
          loop: false,
        },
        {
          headers: { 'x-organization-slug': noDistrictSlug },
          validateStatus: () => true,
        },
      )

      expect(res.status).toBe(400)
      expect(await service.prisma.doorKnockingTurf.count()).toBe(0)
    })

    // A Serve org has no campaign, and used to get no envelope at all as a
    // result — the `if (campaign)` guard that forced the lifecycle onto the
    // turf. It now gets one scoped by organization alone, and `campaignId:
    // null` is the value that makes it a Serve row rather than a missing one.
    it('writes a Serve envelope with campaignId null on its own endpoint', async () => {
      const { slug, filterId, headers } = await serveOrg('create')

      const res = await service.client.post(
        '/v1/door-knocking/serve/turfs',
        {
          voterFileFilterId: filterId,
          name: 'EO turf',
          color: '#3355ff',
          geoPoly: GEO_POLY,
          mode: 'walk',
          loop: false,
        },
        { ...headers, validateStatus: () => true },
      )

      expect(res.status).toBe(201)
      const route = await service.prisma.doorKnockingRoute.findFirstOrThrow({
        where: { doorKnockingTurfId: res.data.id },
      })
      const envelope = await service.prisma.outreach.findFirstOrThrow({
        where: { doorKnockingTurfId: route.doorKnockingTurfId },
      })
      expect(envelope).toMatchObject({
        campaignId: null,
        organizationSlug: slug,
        outreachType: OutreachType.nativeDoorKnocking,
        status: OutreachStatus.in_progress,
      })
    })

    // A walk drawn from a priority's check card is that check going out. The
    // card's link rides on the anchor envelope, and a second walk drawn from
    // the same card is its own campaign and records nothing new.
    it('puts the check a card proposed out when its walk is drawn, once', async () => {
      const { slug, filterId, headers } = await serveOrg('proposal')
      const office = await service.prisma.electedOffice.findFirstOrThrow({
        where: { organizationSlug: slug },
      })
      const priority = await service.prisma.priority.create({
        data: {
          electedOfficeId: office.id,
          title: 'Fix the flooding on Maple',
          description: 'The drains back up every storm.',
          source: PrioritySource.user_stated,
          status: {
            version: 3,
            steps: [
              {
                id: 'method',
                state: 'settled',
                summary: 'A drainage bond.',
                check: {
                  state: 'asked',
                  who: 'Owners on the flood blocks',
                  question: 'Would you back the bond?',
                  raised: 0,
                  offeredAt: '2026-09-30T12:00:00Z',
                },
              },
            ],
          },
        },
      })
      const proposalKey = '7d2e4c90-1a3b-4c5d-8e6f-a0b1c2d3e4f5'
      const walk = () =>
        service.client.post(
          '/v1/door-knocking/serve/turfs',
          {
            voterFileFilterId: filterId,
            name: 'Maple blocks',
            color: '#3355ff',
            geoPoly: GEO_POLY,
            proposalKey,
            priorityId: priority.id,
            stepId: 'method',
            side: 'main',
          },
          { ...headers, validateStatus: () => true },
        )
      const methodCheck = async () =>
        parsePriorityStatus(
          (
            await service.prisma.priority.findUniqueOrThrow({
              where: { id: priority.id },
            })
          ).status,
        ).steps.find((step) => step.id === 'method')?.check

      const first = await walk()
      expect(first.status).toBe(201)
      expect(
        await service.prisma.outreach.findFirstOrThrow({
          where: { doorKnockingTurfId: first.data.id },
        }),
      ).toMatchObject({
        proposalKey,
        priorityId: priority.id,
        priorityStepId: 'method',
        priorityCheckSide: 'main',
      })
      const sent = await methodCheck()
      expect(sent).toMatchObject({
        state: 'out',
        sentProposalKey: proposalKey,
        sentAt: expect.any(String),
      })

      // A first walk whose status write never landed: the next walk from the
      // same card records it.
      await service.prisma.priority.update({
        where: { id: priority.id },
        data: { status: priority.status ?? {} },
      })
      expect((await methodCheck())?.state).toBe('asked')

      const second = await walk()
      expect(second.status).toBe(201)
      expect(await methodCheck()).toMatchObject({
        state: 'out',
        sentProposalKey: proposalKey,
      })
      expect(
        await service.prisma.outreach.findFirstOrThrow({
          where: { doorKnockingTurfId: second.data.id },
        }),
      ).toMatchObject({ proposalKey: null, priorityStepId: null })
    })

    // Two presses of the same card racing past the key check: the unique
    // index lets one through, and the other gets that walk back.
    it('hands back the first walk when two creates race on one card', async () => {
      const { slug, filterId, headers } = await serveOrg('race')
      const office = await service.prisma.electedOffice.findFirstOrThrow({
        where: { organizationSlug: slug },
      })
      const priority = await service.prisma.priority.create({
        data: {
          electedOfficeId: office.id,
          title: 'Fix the flooding on Maple',
          description: 'The drains back up every storm.',
          source: PrioritySource.user_stated,
        },
      })
      const proposalKey = '8e3f5da1-2b4c-4d6e-9f70-b1c2d3e4f5a6'
      const walk = () =>
        service.client.post(
          '/v1/door-knocking/serve/turfs',
          {
            voterFileFilterId: filterId,
            name: 'Maple blocks',
            color: '#3355ff',
            geoPoly: GEO_POLY,
            proposalKey,
            priorityId: priority.id,
            stepId: 'method',
            side: 'main',
          },
          { ...headers, validateStatus: () => true },
        )

      const first = await walk()
      expect(first.status).toBe(201)
      // The second press reads the key as free, the way it would mid-race.
      vi.spyOn(service.prisma.outreach, 'findUnique').mockResolvedValueOnce(
        null,
      )
      const second = await walk()

      expect(second.status).toBe(201)
      expect(second.data.id).toBe(first.data.id)
      expect(
        await service.prisma.doorKnockingTurf.count({
          where: { voterFileFilter: { organizationSlug: slug } },
        }),
      ).toBe(1)
    })

    it("links a Campaign Manager card's key on the Win create's anchor", async () => {
      const proposalKey = '9f4a6eb2-3c5d-4e7f-8a81-c2d3e4f5a6b7'

      const first = await postTurf({ proposalKey })
      const second = await postTurf({ proposalKey, name: 'Oak St turf' })

      expect(first.status).toBe(201)
      expect(second.status).toBe(201)
      expect(
        await service.prisma.outreach.findFirstOrThrow({
          where: { doorKnockingTurfId: first.data.id },
        }),
      ).toMatchObject({ proposalKey, priorityId: null })
      // A key already spent on a walk leaves the next walk unlinked.
      expect(
        await service.prisma.outreach.findFirstOrThrow({
          where: { doorKnockingTurfId: second.data.id },
        }),
      ).toMatchObject({ proposalKey: null })
    })

    it('keeps a priority link off the Win create', async () => {
      const res = await postTurf({
        proposalKey: '7d2e4c90-1a3b-4c5d-8e6f-a0b1c2d3e4f5',
        priorityId: 'priority-1',
      })

      expect(res.status).toBe(400)
    })

    // A campaign has no row of its own — it is the anchor envelope plus
    // every sibling pointing at it — so what a campaign is CALLED is a
    // column on Outreach, while what a turf is called is a column on the
    // turf. The multi-turf wizard asks for both, and these are the four
    // ways the two can be told apart.
    describe('campaign naming', () => {
      it('titles the campaign from campaignName, not from the turf', async () => {
        const res = await postTurf({
          name: 'Turf 1',
          campaignName: 'Fall canvass',
        })
        expect(res.status).toBe(201)

        expect(res.data.name).toBe('Turf 1')
        const envelope = await envelopeFor(res.data.id)
        expect(envelope.name).toBe('Fall canvass')
      })

      it('falls back to the turf name when no campaignName is sent', async () => {
        // The single-turf flow, and every client that predates the field:
        // one turf whose name IS the campaign's.
        const turf = await createTurf('Elm St turf')

        const envelope = await envelopeFor(turf.id)
        expect(envelope.name).toBe('Elm St turf')
      })

      it('gives every turf in one campaign the same envelope name', async () => {
        const anchorRes = await postTurf({
          name: 'Turf 1',
          campaignName: 'Fall canvass',
        })
        expect(anchorRes.status).toBe(201)
        const anchor = await envelopeFor(anchorRes.data.id)

        const siblingRes = await postTurf({
          name: 'Turf 2',
          campaignOutreachId: anchor.id,
        })
        expect(siblingRes.status).toBe(201)

        // Only the anchor's name is ever displayed, but the sibling carries
        // it too: deleting the anchor promotes the earliest survivor, and a
        // campaign that renamed itself to that survivor's turf name is the
        // failure this avoids.
        const sibling = await envelopeFor(siblingRes.data.id)
        expect(sibling.name).toBe('Fall canvass')
        expect(siblingRes.data.name).toBe('Turf 2')
      })

      it('refuses to let a joining turf rename the campaign', async () => {
        const anchorRes = await postTurf({
          name: 'Turf 1',
          campaignName: 'Fall canvass',
        })
        const anchor = await envelopeFor(anchorRes.data.id)

        const siblingRes = await postTurf({
          name: 'Turf 2',
          campaignOutreachId: anchor.id,
          campaignName: 'Something else entirely',
        })
        expect(siblingRes.status).toBe(201)

        // The anchor's own name wins over anything on the wire, so a late
        // "Add turf" cannot retitle a campaign it is only joining.
        const sibling = await envelopeFor(siblingRes.data.id)
        expect(sibling.name).toBe('Fall canvass')
        const anchorAfter = await envelopeFor(anchorRes.data.id)
        expect(anchorAfter.name).toBe('Fall canvass')
      })
    })

    // "Add turf" from the campaign drawer goes straight to the map,
    // so a joining turf is never asked for an audience, a purpose or a card.
    // It walks the campaign's, whatever the wire says.
    describe('campaign settings', () => {
      it('gives a joining turf the campaign audience, purpose and card', async () => {
        const talkingPoints = [
          'What would you fix around here first?',
          'Fix our roads with a real maintenance plan.',
          'Point them to janedoe.org to learn more.',
          'Ask whether we can count on them.',
        ].join('\n')
        const anchorRes = await postTurf({
          name: 'Turf 1',
          purpose: 'community_input',
          communityInputQuestion: 'How do you feel about the road bond?',
          talkingPoints,
        })
        expect(anchorRes.status).toBe(201)
        const anchor = await envelopeFor(anchorRes.data.id)
        const otherFilter = await service.prisma.voterFileFilter.create({
          data: { organizationSlug: orgSlug, name: 'Another audience' },
        })

        const siblingRes = await postTurf({
          name: 'Turf 2',
          campaignOutreachId: anchor.id,
          voterFileFilterId: otherFilter.id,
          purpose: 'election_day_turnout',
          talkingPoints: 'Something else entirely',
        })
        expect(siblingRes.status).toBe(201)

        const sibling = await service.prisma.doorKnockingTurf.findUniqueOrThrow(
          { where: { id: siblingRes.data.id } },
        )
        expect(sibling.voterFileFilterId).toBe(filter.id)
        expect(sibling.purpose).toBe('community_input')
        expect(sibling.communityInputQuestion).toBe(
          'How do you feel about the road bond?',
        )
        const envelope = await envelopeFor(sibling.id)
        expect(envelope.voterFileFilterId).toBe(filter.id)
        expect(envelope.script).toBe(talkingPoints)
      })

      it('refuses to join a campaign whose every turf is done', async () => {
        const anchorRes = await postTurf({ name: 'Turf 1' })
        const anchor = await envelopeFor(anchorRes.data.id)
        const siblingRes = await postTurf({
          name: 'Turf 2',
          campaignOutreachId: anchor.id,
        })
        const sibling = await envelopeFor(siblingRes.data.id)
        await service.prisma.outreach.updateMany({
          where: { id: { in: [anchor.id, sibling.id] } },
          data: { status: OutreachStatus.completed },
        })

        const joinRes = await postTurf({
          name: 'Turf 3',
          campaignOutreachId: anchor.id,
        })
        expect(joinRes.status).toBe(400)
      })

      it('joins a campaign whose first turf is done but not the rest', async () => {
        const anchorRes = await postTurf({ name: 'Turf 1' })
        const anchor = await envelopeFor(anchorRes.data.id)
        await postTurf({ name: 'Turf 2', campaignOutreachId: anchor.id })
        await service.prisma.outreach.update({
          where: { id: anchor.id },
          data: { status: OutreachStatus.completed },
        })

        const joinRes = await postTurf({
          name: 'Turf 3',
          campaignOutreachId: anchor.id,
        })
        expect(joinRes.status).toBe(201)
      })

      it('refuses to join an archived campaign', async () => {
        const anchorRes = await postTurf({ name: 'Turf 1' })
        const anchor = await envelopeFor(anchorRes.data.id)
        await service.prisma.outreach.update({
          where: { id: anchor.id },
          data: { archivedAt: new Date() },
        })

        const siblingRes = await postTurf({
          name: 'Turf 2',
          campaignOutreachId: anchor.id,
        })
        expect(siblingRes.status).toBe(400)
      })
    })

    // The drawer's sibling read. It is the one turf endpoint whose `where`
    // fans out on a relation (`route.outreach.OR`), so the thing worth
    // pinning is which rows that fan-out reaches — and which it must not.
    describe('campaign list', () => {
      const listCampaign = (anchorId: number) =>
        service.client.get(`/v1/door-knocking/campaigns/${anchorId}`, {
          ...orgHeaders(),
          validateStatus: () => true,
        })

      it('returns the anchor and every turf pointing at it', async () => {
        const anchorRes = await postTurf({
          name: 'Turf 1',
          campaignName: 'Fall canvass',
        })
        expect(anchorRes.status).toBe(201)
        const anchorEnvelope = await envelopeFor(anchorRes.data.id)

        const siblingRes = await postTurf({
          name: 'Turf 2',
          campaignOutreachId: anchorEnvelope.id,
        })
        expect(siblingRes.status).toBe(201)

        const res = await listCampaign(anchorEnvelope.id)
        expect(res.status).toBe(200)
        // Both halves of the OR: the anchor matches on `id`, the sibling on
        // `campaignOutreachId`. Ordered by creation, which is what makes the
        // drawer's list stable as turfs are added.
        expect(res.data.map((turf: { name: string }) => turf.name)).toEqual([
          'Turf 1',
          'Turf 2',
        ])
      })

      it('leaves a solo campaign as a campaign of one', async () => {
        const turf = await createTurf('Elm St turf')
        const envelope = await envelopeFor(turf.id)

        const res = await listCampaign(envelope.id)
        expect(res.status).toBe(200)
        expect(res.data).toHaveLength(1)
        expect(res.data[0].id).toBe(turf.id)
      })

      it('returns nothing for an anchor belonging to another organization', async () => {
        const anchorRes = await postTurf({ name: 'Turf 1' })
        expect(anchorRes.status).toBe(201)
        const envelope = await envelopeFor(anchorRes.data.id)

        await service.prisma.organization.create({
          data: { slug: 'someone-else', ownerId: service.user.id },
        })
        // Pro, so what refuses the read is the org scope and not the Pro
        // gate every route here runs first — which would pass this test
        // while proving nothing about isolation.
        await service.prisma.campaign.create({
          data: {
            userId: service.user.id,
            slug: 'someone-else-campaign',
            organizationSlug: 'someone-else',
            isPro: true,
          },
        })

        // A real anchor id, asked for on someone else's behalf. The org scope
        // is applied to the TURF, so a foreign anchorId cannot pull a turf out
        // of another tenant — it comes back empty rather than 404, because the
        // caller is not entitled to learn the id exists.
        const res = await service.client.get(
          `/v1/door-knocking/campaigns/${envelope.id}`,
          {
            headers: { 'x-organization-slug': 'someone-else' },
            validateStatus: () => true,
          },
        )
        expect(res.status).toBe(200)
        expect(res.data).toEqual([])
      })
    })

    // The campaign-level pair. Like `list lifecycle`, every assertion reads
    // the envelopes back through their routes rather than trusting the
    // response: these routes take an ANCHOR id and write N envelopes, so the
    // addressing and the storage differ twice over.
    describe('campaign lifecycle', () => {
      const completeCampaign = (anchorId: number) =>
        service.client.post(
          `/v1/door-knocking/campaigns/${anchorId}/complete`,
          {},
          { ...orgHeaders(), validateStatus: () => true },
        )

      const archiveCampaign = (anchorId: number, archived: boolean) =>
        service.client.post(
          `/v1/door-knocking/campaigns/${anchorId}/archive`,
          { archived },
          { ...orgHeaders(), validateStatus: () => true },
        )

      const campaignOfTwo = async () => {
        const first = await postTurf({
          name: 'Turf 1',
          campaignName: 'Fall canvass',
        })
        expect(first.status).toBe(201)
        const anchor = await envelopeFor(first.data.id)
        const second = await postTurf({
          name: 'Turf 2',
          campaignOutreachId: anchor.id,
        })
        expect(second.status).toBe(201)
        return {
          anchorId: anchor.id,
          turfIds: [first.data.id, second.data.id] as number[],
        }
      }

      const envelopesFor = (turfIds: number[]) =>
        Promise.all(turfIds.map((turfId) => envelopeFor(turfId)))

      it('completes every sibling and answers with the campaign list', async () => {
        const { anchorId, turfIds } = await campaignOfTwo()

        const res = await completeCampaign(anchorId)

        expect(res.status).toBe(201)
        expect(
          res.data.every((turf: { completed: boolean }) => turf.completed),
        ).toBe(true)
        for (const envelope of await envelopesFor(turfIds)) {
          expect(envelope.status).toBe(OutreachStatus.completed)
        }
        // Identical to the read, ordering included. The drawer repaints from
        // the mutation rather than refetching, which only holds while both go
        // through the same scope, orderBy and counts.
        const list = await service.client.get(
          `/v1/door-knocking/campaigns/${anchorId}`,
          orgHeaders(),
        )
        expect(list.data).toEqual(res.data)
      })

      // "Done does not mean every door was knocked." Not one knock is logged
      // and the campaign still closes: the confirm dialog is the client's,
      // and the server has no completeness precondition to add.
      it('closes a campaign with no doors knocked at all', async () => {
        const { anchorId, turfIds } = await campaignOfTwo()
        expect(await service.prisma.contactInteractionDoorKnock.count()).toBe(0)

        expect((await completeCampaign(anchorId)).status).toBe(201)

        for (const envelope of await envelopesFor(turfIds)) {
          expect(envelope.status).toBe(OutreachStatus.completed)
        }
      })

      // The partial campaign, which is the state the feature exists for: one
      // turf finished by its canvasser, the rest closed by the candidate.
      it('completes the siblings a per-turf complete left behind', async () => {
        const { anchorId, turfIds } = await campaignOfTwo()
        const [first, second] = turfIds
        await service.client.post(
          `/v1/door-knocking/turfs/${first}/complete`,
          {},
          orgHeaders(),
        )
        const stamped = (await envelopeFor(first!)).updatedAt

        expect((await completeCampaign(anchorId)).status).toBe(201)

        // `status: in_progress` in the update's own `where` is what excludes
        // the finished one, so the column the outreach history sorts by keeps
        // its original value rather than being restamped.
        expect((await envelopeFor(first!)).updatedAt).toEqual(stamped)
        expect((await envelopeFor(second!)).status).toBe(
          OutreachStatus.completed,
        )
      })

      // Archive does not require completion, so an archived turf can sit at
      // `in_progress` forever. The client's confirm counts only UNARCHIVED
      // unfinished turfs, so finishing one here would make the press wider
      // than the number the candidate agreed to.
      it('does not finish a turf the candidate has already shelved', async () => {
        const { anchorId, turfIds } = await campaignOfTwo()
        const [first, second] = turfIds
        await service.client.post(
          `/v1/door-knocking/turfs/${first}/archive`,
          { archived: true },
          orgHeaders(),
        )

        expect((await completeCampaign(anchorId)).status).toBe(201)

        const shelved = await envelopeFor(first!)
        expect(shelved.status).toBe(OutreachStatus.in_progress)
        expect((await envelopeFor(second!)).status).toBe(
          OutreachStatus.completed,
        )
      })

      // Deleting a turf is a tombstone: the turf goes, its envelope stays,
      // and the collapse still counts that envelope when it decides whether
      // the campaign is done. So the write has to reach it — otherwise it
      // sits at `in_progress` with nothing able to move it and the campaign
      // can never read Done again, one turf deletion wide.
      it('still reaches the envelope of a deleted turf', async () => {
        const { anchorId, turfIds } = await campaignOfTwo()
        const [first, second] = turfIds
        const deleted = await service.client.delete(
          `/v1/door-knocking/turfs/${first}`,
          { ...orgHeaders(), validateStatus: () => true },
        )
        expect(deleted.status).toBeLessThan(300)

        expect((await completeCampaign(anchorId)).status).toBe(201)

        // Both envelopes, even though only one turf is still live — which is
        // what lets `collapseDoorKnockingCampaigns` read the campaign done.
        expect((await envelopeFor(first!)).status).toBe(
          OutreachStatus.completed,
        )
        expect((await envelopeFor(second!)).status).toBe(
          OutreachStatus.completed,
        )
      })

      // There is no completion timestamp anywhere, so idempotence is asserted
      // on the envelope's `updatedAt`, same as the per-turf pair.
      it('writes nothing on a second press', async () => {
        const { anchorId, turfIds } = await campaignOfTwo()
        await completeCampaign(anchorId)
        const stamps = (await envelopesFor(turfIds)).map((e) => e.updatedAt)

        const second = await completeCampaign(anchorId)

        expect(second.status).toBe(201)
        expect((await envelopesFor(turfIds)).map((e) => e.updatedAt)).toEqual(
          stamps,
        )
      })

      it('archives every sibling under one shared timestamp', async () => {
        const { anchorId, turfIds } = await campaignOfTwo()

        const res = await archiveCampaign(anchorId, true)

        expect(res.status).toBe(201)
        const stamps = (await envelopesFor(turfIds)).map((e) =>
          e.archivedAt?.toISOString(),
        )
        expect(stamps[0]).toBeDefined()
        // One statement, one bound parameter: siblings cannot come out of a
        // single press carrying different "archived since" dates.
        expect(new Set(stamps).size).toBe(1)
      })

      // The rule a repeat press must not break. The row renders "archived
      // since", so a sibling already shelved keeps its own date instead of
      // being walked forward onto the new one.
      it('leaves an already-archived sibling on its original date', async () => {
        const { anchorId, turfIds } = await campaignOfTwo()
        const [first, second] = turfIds
        await service.client.post(
          `/v1/door-knocking/turfs/${first}/archive`,
          { archived: true },
          orgHeaders(),
        )
        const original = (await envelopeFor(first!)).archivedAt

        await archiveCampaign(anchorId, true)

        expect((await envelopeFor(first!)).archivedAt).toEqual(original)
        expect((await envelopeFor(second!)).archivedAt).not.toBeNull()

        const before = (await envelopesFor(turfIds)).map((e) => e.archivedAt)
        await archiveCampaign(anchorId, true)
        expect((await envelopesFor(turfIds)).map((e) => e.archivedAt)).toEqual(
          before,
        )
      })

      it('restores every sibling', async () => {
        const { anchorId, turfIds } = await campaignOfTwo()
        await archiveCampaign(anchorId, true)

        const res = await archiveCampaign(anchorId, false)

        expect(res.status).toBe(201)
        for (const envelope of await envelopesFor(turfIds)) {
          expect(envelope.archivedAt).toBeNull()
        }
      })

      // The write fans out on `campaignOutreachId`, so what is worth pinning
      // is where the fan-out STOPS.
      it('does not reach a turf in another campaign', async () => {
        const { anchorId, turfIds } = await campaignOfTwo()
        const outsider = await postTurf({ name: 'Other campaign' })
        expect(outsider.status).toBe(201)

        await completeCampaign(anchorId)
        await archiveCampaign(anchorId, true)

        const other = await envelopeFor(outsider.data.id)
        expect(other.status).toBe(OutreachStatus.in_progress)
        expect(other.archivedAt).toBeNull()
        for (const envelope of await envelopesFor(turfIds)) {
          expect(envelope.status).toBe(OutreachStatus.completed)
        }
      })

      // The load-bearing one, and the reason this is a new route rather than
      // a flag on the turf pair: the walk's footer and `finishAndArchive`
      // both press the per-turf endpoints, so a canvasser finishing one turf
      // must not close or shelve its siblings. Completion has no undo, so the
      // regression this guards against is unrecoverable.
      it('keeps the per-turf routes strictly per-turf', async () => {
        const { turfIds } = await campaignOfTwo()
        const [first, second] = turfIds

        await service.client.post(
          `/v1/door-knocking/turfs/${first}/complete`,
          {},
          orgHeaders(),
        )
        await service.client.post(
          `/v1/door-knocking/turfs/${first}/archive`,
          { archived: true },
          orgHeaders(),
        )

        const sibling = await envelopeFor(second!)
        expect(sibling.status).toBe(OutreachStatus.in_progress)
        expect(sibling.archivedAt).toBeNull()
      })

      // Every turf deleted is unusual but real, and the envelopes are still
      // there. The write has to land and answer with no live turfs, rather
      // than 404 and roll itself back — which would strand the campaign on
      // the active list, the very dead end the envelope scope exists to
      // prevent.
      it('archives a campaign whose every turf has been deleted', async () => {
        const { anchorId, turfIds } = await campaignOfTwo()
        for (const turfId of turfIds) {
          const deleted = await service.client.delete(
            `/v1/door-knocking/turfs/${turfId}`,
            { ...orgHeaders(), validateStatus: () => true },
          )
          expect(deleted.status).toBeLessThan(300)
        }

        const res = await archiveCampaign(anchorId, true)

        expect(res.status).toBe(201)
        expect(res.data).toEqual([])
        for (const envelope of await envelopesFor(turfIds)) {
          expect(envelope.archivedAt).not.toBeNull()
        }
      })

      // The write 404s where the read returns `[]`. Asserted together so the
      // asymmetry reads as a decision: a press has to fail visibly, and a 404
      // leaks no more than the empty list already does.
      it("404s a write on another org's anchor while the read stays empty", async () => {
        const { anchorId, turfIds } = await campaignOfTwo()
        const outsiderSlug = `campaign-dk-outsider-${Date.now()}`
        await service.prisma.organization.create({
          data: { slug: outsiderSlug, ownerId: service.user.id },
        })
        await service.prisma.campaign.create({
          data: {
            userId: service.user.id,
            slug: `${outsiderSlug}-campaign`,
            organizationSlug: outsiderSlug,
            isPro: true,
          },
        })
        const cfg = {
          headers: { 'x-organization-slug': outsiderSlug },
          validateStatus: () => true,
        }

        const read = await service.client.get(
          `/v1/door-knocking/campaigns/${anchorId}`,
          cfg,
        )
        expect(read.status).toBe(200)
        expect(read.data).toEqual([])

        const completed = await service.client.post(
          `/v1/door-knocking/campaigns/${anchorId}/complete`,
          {},
          cfg,
        )
        expect(completed.status).toBe(404)
        const archived = await service.client.post(
          `/v1/door-knocking/campaigns/${anchorId}/archive`,
          { archived: true },
          cfg,
        )
        expect(archived.status).toBe(404)

        // And nothing moved on the real campaign.
        for (const envelope of await envelopesFor(turfIds)) {
          expect(envelope.status).toBe(OutreachStatus.in_progress)
          expect(envelope.archivedAt).toBeNull()
        }
      })

      // Serve needed nothing extra. The grouping is `Outreach.id` /
      // `campaignOutreachId` and the scope is the turf's own filter, so
      // neither reads `campaignId`, which is null on every sibling here.
      it('completes a Serve campaign whose envelopes carry no campaign', async () => {
        const { headers, filterId } = await serveOrg('campaign-complete')
        const body = {
          voterFileFilterId: filterId,
          color: '#3355ff',
          geoPoly: GEO_POLY,
          mode: 'walk',
          loop: false,
        }
        const first = await service.client.post(
          '/v1/door-knocking/serve/turfs',
          { ...body, name: 'EO turf 1', campaignName: 'Ward walk' },
          headers,
        )
        expect(first.status).toBe(201)
        const anchor = await envelopeFor(first.data.id)
        expect(anchor.campaignId).toBeNull()
        const second = await service.client.post(
          '/v1/door-knocking/serve/turfs',
          { ...body, name: 'EO turf 2', campaignOutreachId: anchor.id },
          headers,
        )
        expect(second.status).toBe(201)

        const res = await service.client.post(
          `/v1/door-knocking/campaigns/${anchor.id}/complete`,
          {},
          { ...headers, validateStatus: () => true },
        )

        expect(res.status).toBe(201)
        expect(res.data).toHaveLength(2)
        for (const turfId of [first.data.id, second.data.id]) {
          expect((await envelopeFor(turfId)).status).toBe(
            OutreachStatus.completed,
          )
        }
      })

      // The completion event counts a walk toward the priority whose card
      // opened it, and a sibling turf has no link of its own to read.
      it("names the card's priority on every turf of its campaign", async () => {
        const { slug, headers, filterId } = await serveOrg('campaign-priority')
        const office = await service.prisma.electedOffice.findFirstOrThrow({
          where: { organizationSlug: slug },
        })
        const priority = await service.prisma.priority.create({
          data: {
            electedOfficeId: office.id,
            title: 'Fix the flooding on Maple',
            description: 'The drains back up every storm.',
            source: PrioritySource.user_stated,
          },
        })
        const body = {
          voterFileFilterId: filterId,
          color: '#3355ff',
          geoPoly: GEO_POLY,
          mode: 'walk',
          loop: false,
        }
        const first = await service.client.post(
          '/v1/door-knocking/serve/turfs',
          {
            ...body,
            name: 'Maple 1',
            proposalKey: '0a5b7fc3-4d6e-4f80-9b92-d3e4f5a6b7c8',
            priorityId: priority.id,
          },
          headers,
        )
        expect(first.status).toBe(201)
        expect(first.data.priorityId).toBe(priority.id)
        const second = await service.client.post(
          '/v1/door-knocking/serve/turfs',
          {
            ...body,
            name: 'Maple 2',
            campaignOutreachId: first.data.outreachId,
          },
          headers,
        )
        expect(second.status).toBe(201)
        expect(second.data.priorityId).toBe(priority.id)
        const unlinked = await service.client.post(
          '/v1/door-knocking/serve/turfs',
          { ...body, name: 'Elsewhere' },
          headers,
        )
        expect(unlinked.data.priorityId).toBeNull()

        const done = await service.client.post(
          `/v1/door-knocking/turfs/${second.data.id}/complete`,
          {},
          headers,
        )
        expect(done.data).toMatchObject({
          completed: true,
          priorityId: priority.id,
        })

        const campaign = await service.client.post(
          `/v1/door-knocking/campaigns/${first.data.outreachId}/complete`,
          {},
          headers,
        )
        expect(
          campaign.data.map(
            (turf: { priorityId: string | null }) => turf.priorityId,
          ),
        ).toEqual([priority.id, priority.id])
      })
    })
  })
  // Creation stopping at the turf, and the route being bought at the door.
  // The wire shape is what carries it: `mode` and `loop` present means buy
  // now, absent means buy later, and `POST turfs/:id/route` is later.
  describe('the deferred route purchase', () => {
    const routeplannerCalls = (spy: ReturnType<typeof stubVendors>) =>
      spy.mock.calls.filter(([url]) => String(url).includes('routeplanner'))

    const postRoute = (turfId: number, body: Record<string, unknown> = {}) =>
      service.client.post(
        `/v1/door-knocking/turfs/${turfId}/route`,
        { mode: 'walk', loop: false, ...body },
        { ...orgHeaders(), validateStatus: () => true },
      )

    const unroutedTurf = async (name = 'Unwalked turf') => {
      const res = await postTurf({ name, mode: undefined, loop: undefined })
      expect(res.status).toBe(201)
      return res.data as { id: number }
    }

    it('saves a turf with its doors but no route, and pays nobody', async () => {
      const spy = stubVendors()
      spy.mockClear()

      const res = await postTurf({ mode: undefined, loop: undefined })

      expect(res.status).toBe(201)
      // The one field that says a turf is unrouted, and deliberately the
      // only one — a second `routed` boolean could disagree with it.
      expect(res.data.routeSeconds).toBeNull()
      // The doors are NOT zero. They are the turf's audience, frozen when it
      // was drawn, and the same three the routed create reports. Only the
      // walk order waits on the purchase.
      expect(res.data).toMatchObject({
        doorCount: 3,
        peopleCount: 4,
        loggedCount: 0,
        completed: false,
        archivedAt: null,
      })

      // Frozen with no order on them yet, which is the other half of the
      // same statement.
      const stops = await service.prisma.doorKnockingStop.findMany({
        where: { doorKnockingTurfId: res.data.id },
      })
      expect(stops).toHaveLength(3)
      expect(stops.every((stop) => stop.seq === null)).toBe(true)
      expect(
        await service.prisma.doorKnockingStopTarget.count({
          where: { stop: { doorKnockingTurfId: res.data.id } },
        }),
      ).toBe(4)

      expect(
        await service.prisma.doorKnockingRoute.count({
          where: { doorKnockingTurfId: res.data.id },
        }),
      ).toBe(0)
      expect(routeplannerCalls(spy)).toHaveLength(0)
      expect(
        await service.prisma.doorKnockingRoutePlannerSpend.count({
          where: { organizationSlug: orgSlug },
        }),
      ).toBe(0)
    })

    // The whole reason the envelope moved off the route. A campaign nobody
    // has walked still has to be a row in outreach history, with a name, a
    // status and a shelf — and the envelope is where all three live.
    it('gives an unrouted turf an envelope, a rail row and a history row', async () => {
      const turf = await unroutedTurf()

      const envelope = await envelopeFor(turf.id)
      expect(envelope).toMatchObject({
        campaignId: campaign.id,
        organizationSlug: orgSlug,
        outreachType: OutreachType.nativeDoorKnocking,
        status: OutreachStatus.in_progress,
        doorKnockingRouteId: null,
      })

      const rail = await service.client.get(
        '/v1/door-knocking/turfs',
        orgHeaders(),
      )
      expect(rail.data).toHaveLength(1)
      expect(rail.data[0]).toMatchObject({
        id: turf.id,
        outreachId: envelope.id,
        routeSeconds: null,
      })

      const history = await service.client.get('/v1/outreach', orgHeaders())
      expect(
        history.data.filter((row: { id: number }) => row.id === envelope.id),
      ).toHaveLength(1)
    })

    it('buys the route at first knock and attaches it to the envelope', async () => {
      const turf = await unroutedTurf()
      const spy = stubVendors()
      spy.mockClear()

      const res = await postRoute(turf.id)

      expect(res.status).toBe(201)
      expect(res.data.routeSeconds).toBeGreaterThan(0)
      expect(res.data.doorCount).toBe(3)
      expect(res.data.peopleCount).toBe(4)

      const route = await service.prisma.doorKnockingRoute.findFirstOrThrow({
        where: { doorKnockingTurfId: turf.id },
      })
      expect(route.mode).toBe('walk')
      expect(route.loop).toBe(false)
      expect(
        await service.prisma.doorKnockingStop.count({
          where: { doorKnockingTurfId: route.doorKnockingTurfId },
        }),
      ).toBe(3)

      // The envelope was already there; the buy fills in the route it had
      // been waiting for, which is what makes the walk reachable.
      expect((await envelopeFor(turf.id)).doorKnockingRouteId).toBe(route.id)
      expect(routeplannerCalls(spy)).toHaveLength(1)
    })

    // The press is a vendor call, so a repeat must not be a second one. The
    // short-circuit is what keeps the common repeat free; the advisory lock
    // in `buildRouteForTurf` is what closes the genuine race behind it.
    it('hands back the existing route rather than buying a second one', async () => {
      const turf = await unroutedTurf()
      const spy = stubVendors()
      spy.mockClear()

      const first = await postRoute(turf.id)
      const second = await postRoute(turf.id, { mode: 'drive', loop: true })

      expect(first.status).toBe(201)
      expect(second.status).toBe(201)
      expect(second.data.routeSeconds).toBe(first.data.routeSeconds)
      expect(routeplannerCalls(spy)).toHaveLength(1)

      // One route per turf is a database fact (`doorKnockingTurfId` is
      // `@unique`); the second press must not have re-frozen it under the
      // travel mode it asked for either.
      const routes = await service.prisma.doorKnockingRoute.findMany({
        where: { doorKnockingTurfId: turf.id },
      })
      expect(routes).toHaveLength(1)
      expect(routes[0]?.mode).toBe('walk')
      expect(routes[0]?.loop).toBe(false)
    })

    it('leaves a turf that was created routed alone', async () => {
      const { turf, routeId } = await routedTurf()
      const spy = stubVendors()
      spy.mockClear()

      const res = await postRoute(turf.id, { mode: 'drive', loop: true })

      expect(res.status).toBe(201)
      expect(await routeIdFor(turf.id)).toBe(routeId)
      expect(routeplannerCalls(spy)).toHaveLength(0)
    })

    // The lifecycle writes address the ENVELOPE, and they used to reach it
    // by its route id. A turf with no route is the case that would have
    // broken silently: the update would match nothing and the press would
    // report success having moved no row.
    it('completes and archives a turf that has no route', async () => {
      const turf = await unroutedTurf()

      const done = await service.client.post(
        `/v1/door-knocking/turfs/${turf.id}/complete`,
        {},
        orgHeaders(),
      )
      expect(done.data.completed).toBe(true)
      expect((await envelopeFor(turf.id)).status).toBe(OutreachStatus.completed)

      const shelved = await service.client.post(
        `/v1/door-knocking/turfs/${turf.id}/archive`,
        { archived: true },
        orgHeaders(),
      )
      expect(shelved.data.archivedAt).not.toBeNull()
      expect((await envelopeFor(turf.id)).archivedAt).not.toBeNull()
    })

    // Same for the campaign-level pair, which writes every sibling's
    // envelope through `campaignEnvelopeScope` — a scope that also reached
    // the envelope through the route.
    it('completes a campaign whose turfs have no routes', async () => {
      const anchor = await unroutedTurf('Anchor')
      const anchorId = (await envelopeFor(anchor.id)).id
      const siblingRes = await postTurf({
        name: 'Sibling',
        mode: undefined,
        loop: undefined,
        campaignOutreachId: anchorId,
      })
      expect(siblingRes.status).toBe(201)

      const res = await service.client.post(
        `/v1/door-knocking/campaigns/${anchorId}/complete`,
        {},
        orgHeaders(),
      )

      expect(res.status).toBe(201)
      expect(res.data).toHaveLength(2)
      for (const turfId of [anchor.id, siblingRes.data.id]) {
        expect((await envelopeFor(turfId)).status).toBe(
          OutreachStatus.completed,
        )
      }
    })

    // Half a travel decision is not a decision. Independently optional, this
    // body validated and saved the turf unrouted, silently discarding the
    // mode the caller asked to be routed by.
    it('refuses a create carrying one walk setting without the other', async () => {
      const spy = stubVendors()
      spy.mockClear()

      const modeOnly = await postTurf({ loop: undefined })
      expect(modeOnly.status).toBe(400)

      const loopOnly = await postTurf({ mode: undefined })
      expect(loopOnly.status).toBe(400)

      expect(await service.prisma.doorKnockingTurf.count()).toBe(0)
      expect(routeplannerCalls(spy)).toHaveLength(0)
    })

    // The reason the audience is frozen at creation rather than resolved at
    // purchase. The cap is checked when the turf is DRAWN, so a roster that
    // has grown past it since would make the turf permanently unbuyable —
    // and the canvasser would find out standing at the first door.
    it('routes the audience the turf was drawn against, however the roster has moved', async () => {
      const turf = await unroutedTurf()

      // Every original door is gone from the roster and two hundred new ones
      // have appeared: past the 150-stop cap, and not one of them is a door
      // this turf was ever drawn around.
      const flood = Array.from({ length: 200 }, (_, index) =>
        person(1000 + index, 41.9 + index / 100000, -87.6505),
      )
      const spy = stubVendors({ people: flood })
      spy.mockClear()
      // Re-spying an already-spied method hands back the SAME mock, calls
      // included, so the create above is still on it — clear it or this
      // asserts nothing.
      const peopleApi = service.app.get(DoorKnockingPeopleApiService)
      vi.mocked(peopleApi.evaluate).mockClear()

      const res = await postRoute(turf.id)

      expect(res.status).toBe(201)
      expect(res.data.doorCount).toBe(3)
      expect(res.data.peopleCount).toBe(4)

      // Not merely "it used the old audience" — it never asked for a new
      // one. The buy reads frozen rows and makes no people-db call at all,
      // which is also why it cannot fail on an audience that has emptied.
      expect(vi.mocked(peopleApi.evaluate)).not.toHaveBeenCalled()

      const stops = await service.prisma.doorKnockingStop.findMany({
        where: { doorKnockingTurfId: turf.id },
        orderBy: { seq: 'asc' },
      })
      expect(stops).toHaveLength(3)
      expect(stops.map((stop) => stop.displayAddress)).toEqual([
        '4 W Elm St',
        '3 W Elm St',
        '1 W Elm St',
      ])
      // The order arrived with the route; the doors were already there.
      expect(stops.map((stop) => stop.seq)).toEqual([1, 2, 3])
    })

    // Volunteers are the ones at the door, so they are the ones who press
    // this. It makes the buy the first spend a volunteer can trigger, which
    // is why the assignment is checked rather than assumed.
    it('lets an assigned volunteer buy the route, and refuses an unassigned one', async () => {
      const turf = await unroutedTurf()
      const outreachId = (await envelopeFor(turf.id)).id

      const authHeaderFor = (clerkId: string) => ({
        Authorization: `Bearer ${jwt.sign(
          { sub: clerkId },
          process.env.TRANSCRIPTION_SECRET!,
          { expiresIn: '1h' },
        )}`,
      })
      const makeVolunteer = async (label: string) => {
        const user = await service.prisma.user.create({
          data: { email: `${label}@example.com`, clerkId: `user_${label}` },
        })
        await service.prisma.organizationMembership.create({
          data: {
            organizationSlug: orgSlug,
            userId: user.id,
            role: OrganizationRole.volunteer,
          },
        })
        return user
      }
      const buyAs = (clerkId: string) =>
        service.client.post(
          `/v1/door-knocking/turfs/${turf.id}/route`,
          { mode: 'walk', loop: false },
          {
            headers: {
              'x-organization-slug': orgSlug,
              ...authHeaderFor(clerkId),
            },
            validateStatus: () => true,
          },
        )

      const assigned = await makeVolunteer('buy-volunteer')
      await makeVolunteer('other-volunteer')
      await service.prisma.outreachAssignment.create({
        data: {
          organizationSlug: orgSlug,
          outreachId,
          assigneeUserId: assigned.id,
        },
      })

      const spy = stubVendors()
      spy.mockClear()

      // Not their turf: the same 404 the walk gives them, and no vendor call.
      const refused = await buyAs('user_other-volunteer')
      expect(refused.status).toBe(404)
      expect(routeplannerCalls(spy)).toHaveLength(0)

      const allowed = await buyAs('user_buy-volunteer')
      expect(allowed.status).toBe(201)
      expect(allowed.data.routeSeconds).toBeGreaterThan(0)
      expect(routeplannerCalls(spy)).toHaveLength(1)
    })

    // The walk is what the route is for, so there is nothing to serve until
    // one exists. A 404 rather than an empty payload: a canvasser handed an
    // empty route would read it as a list with no doors in it.
    it('refuses to serve a turf with no route, and serves it once bought', async () => {
      const turf = await unroutedTurf()

      const before = await service.client.get(
        `/v1/door-knocking/turfs/${turf.id}/route`,
        { ...orgHeaders(), validateStatus: () => true },
      )
      expect(before.status).toBe(404)

      expect((await postRoute(turf.id)).status).toBe(201)

      const after = await service.client.get(
        `/v1/door-knocking/turfs/${turf.id}/route`,
        orgHeaders(),
      )
      expect(after.status).toBe(200)
      expect(after.data.stops).toHaveLength(3)
    })

    it("will not buy a route for another organization's turf", async () => {
      await service.prisma.organization.create({
        data: { slug: 'dk-outsider', ownerId: service.user.id },
      })
      const foreignFilter = await service.prisma.voterFileFilter.create({
        data: { organizationSlug: 'dk-outsider', name: 'not yours' },
      })
      const foreignTurf = await service.prisma.doorKnockingTurf.create({
        data: {
          voterFileFilterId: foreignFilter.id,
          name: 'Theirs',
          color: '#112233',
          geoPoly: GEO_POLY,
        },
      })

      const spy = stubVendors()
      spy.mockClear()
      const res = await postRoute(foreignTurf.id)

      expect(res.status).toBe(404)
      expect(routeplannerCalls(spy)).toHaveLength(0)
      expect(
        await service.prisma.doorKnockingRoute.count({
          where: { doorKnockingTurfId: foreignTurf.id },
        }),
      ).toBe(0)
    })

    it('will not buy a route for a deleted turf', async () => {
      const turf = await unroutedTurf()
      expect(
        (
          await service.client.delete(
            `/v1/door-knocking/turfs/${turf.id}`,
            orgHeaders(),
          )
        ).status,
      ).toBe(204)

      const spy = stubVendors()
      spy.mockClear()
      const res = await postRoute(turf.id)

      expect(res.status).toBe(404)
      expect(routeplannerCalls(spy)).toHaveLength(0)
    })
  })

  describe('serve', () => {
    const PERSON_1 = '00000001-1111-1111-1111-111111111111'
    const PERSON_2 = '00000002-1111-1111-1111-111111111111'
    const PERSON_3 = '00000003-1111-1111-1111-111111111111'
    const PERSON_4 = '00000004-1111-1111-1111-111111111111'
    // A non-target household member: the residents contract never returns a
    // requested targetPersonId in otherResidents.
    const PERSON_5 = '00000005-1111-1111-1111-111111111111'

    const liveResidents = {
      addresses: [
        {
          addressKey: PIPED_KEY,
          targets: [
            {
              personId: PERSON_1,
              firstName: 'Liv',
              lastName: 'Current',
              age: 51,
              politicalParty: 'Democratic',
              cellPhone: '(615) 555-0142',
              landline: '(615) 555-0199',
              // The eleven attributes people-api resolved, already through the
              // display mappers. A mix of answered and absent, because a real
              // row is usually partial.
              registeredVoter: true,
              turnoutLikelihood: 'Super',
              maritalStatus: 'Likely Married',
              hasChildrenUnder18: 'Yes',
              veteranStatus: 'Yes',
              homeowner: 'Homeowner',
              businessOwner: null,
              levelOfEducation: 'Graduate Degree',
              estimatedIncomeAmount: 82000,
              language: 'Spanish',
              ethnicityGroup: 'Hispanic',
            },
            {
              personId: PERSON_2,
              firstName: 'Also',
              lastName: 'Here',
              age: 48,
              politicalParty: null,
              cellPhone: null,
              landline: null,
            },
          ],
          otherResidents: [
            { personId: PERSON_5, firstName: 'Teo', lastName: 'Vega' },
          ],
        },
        {
          addressKey: 'KEY-3',
          targets: [
            {
              personId: PERSON_3,
              firstName: 'Marisol',
              lastName: 'Vega',
              age: 34,
              politicalParty: 'Independent',
              cellPhone: null,
              landline: null,
            },
          ],
          otherResidents: [],
        },
        // KEY-4 absent: its target moved away since the freeze.
      ],
    }

    const voterTimeout = () =>
      new GatewayTimeoutException({
        message:
          'The voter query took too long to run. Narrow the audience and try again.',
        errorCode: VOTER_QUERY_TIMEOUT_ERROR_CODE,
      })

    const knockAndServe = async (body: Record<string, unknown> = {}) => {
      stubVendors({ residents: liveResidents })
      const created = await postTurf({ name: 'Elm St turf', ...body })
      expect(created.status).toBe(201)
      const turf = created.data as { id: number; doorCount: number }
      const res = await service.client.get(
        `/v1/door-knocking/turfs/${turf.id}/route`,
        { ...orgHeaders(), validateStatus: () => true },
      )
      return { turf, res }
    }

    it('serves the frozen route enriched with live residents', async () => {
      const { res } = await knockAndServe()

      expect(res.status).toBe(200)
      expect(res.data.route.stopCount).toBe(3)
      expect(res.data.stops.map((s: { seq: number }) => s.seq)).toEqual([
        1, 2, 3,
      ])

      const stops = res.data.stops as Array<{
        addresses: Array<{
          addressKey: string
          address: string
          targets: Array<Record<string, unknown>>
          otherResidents: Array<{ name: string | null }>
        }>
      }>
      const dedupedAddress = stops
        .flatMap((s) => s.addresses)
        .find((a) => a.addressKey === PIPED_KEY)
      // The frozen display address is the key's street-line segment.
      expect(dedupedAddress?.address).toBe('1200 W ELM ST Apt 3B')
      expect(dedupedAddress?.targets).toHaveLength(2)
      expect(dedupedAddress?.targets[0]).toMatchObject({
        personId: PERSON_1,
        name: 'Liv Current',
        age: 51,
        politicalParty: 'Democratic',
        cellPhone: '(615) 555-0142',
        landline: '(615) 555-0199',
        mayHaveMoved: false,
      })
      expect(dedupedAddress?.otherResidents).toEqual([{ name: 'Teo Vega' }])
    })

    it('retries a timed-out live residents read once and serves live details', async () => {
      const turf = await createTurf()
      const residents = vi.spyOn(
        service.app.get(DoorKnockingPeopleApiService),
        'residents',
      )
      residents.mockReset()
      residents
        .mockRejectedValueOnce(voterTimeout())
        .mockResolvedValueOnce(liveResidents as never)

      const res = await service.client.get(
        `/v1/door-knocking/turfs/${turf.id}/route`,
        { ...orgHeaders(), validateStatus: () => true },
      )

      expect(res.status).toBe(HttpStatus.OK)
      expect(residents).toHaveBeenCalledTimes(2)
      const target = res.data.stops
        .flatMap((stop: { addresses: Array<{ targets: unknown[] }> }) =>
          stop.addresses.flatMap((address) => address.targets),
        )
        .find((t: { personId: string }) => t.personId === PERSON_1)
      expect(target).toMatchObject({
        personId: PERSON_1,
        name: 'Liv Current',
        age: 51,
        cellPhone: '(615) 555-0142',
        mayHaveMoved: false,
      })
    })

    it('serves the frozen route with a warning when the residents read times out twice', async () => {
      const turf = await createTurf()
      const residents = vi.spyOn(
        service.app.get(DoorKnockingPeopleApiService),
        'residents',
      )
      residents.mockReset()
      residents
        .mockRejectedValueOnce(voterTimeout())
        .mockRejectedValueOnce(voterTimeout())
      const { logger } = service.app.get(DoorKnockingServeService)
      const warn = vi.spyOn(logger, 'warn')

      const res = await service.client.get(
        `/v1/door-knocking/turfs/${turf.id}/route`,
        { ...orgHeaders(), validateStatus: () => true },
      )

      expect(res.status).toBe(HttpStatus.OK)
      expect(residents).toHaveBeenCalledTimes(2)
      expect(res.data.route.stopCount).toBe(3)
      expect(warn).toHaveBeenCalledWith(
        { turfId: turf.id, districtId: DISTRICT_ID },
        'Door-knocking live voter refresh timed out twice; serving ' +
          'frozen route',
      )
      const dedupedAddress = res.data.stops
        .flatMap(
          (stop: { addresses: Array<Record<string, unknown>> }) =>
            stop.addresses,
        )
        .find(
          (address: Record<string, unknown>) =>
            address.addressKey === PIPED_KEY,
        )
      const frozenTarget = (
        dedupedAddress?.targets as Array<Record<string, unknown>>
      ).find((target) => target.personId === PERSON_1)
      expect(frozenTarget).toMatchObject({
        personId: PERSON_1,
        name: 'Voter Number1',
        age: null,
        politicalParty: null,
        cellPhone: null,
        landline: null,
        mayHaveMoved: null,
        registeredVoter: null,
        turnoutLikelihood: null,
        ethnicityGroup: null,
      })
      expect(dedupedAddress?.otherResidents).toEqual([])
    })

    it.each([
      {
        status: HttpStatus.INTERNAL_SERVER_ERROR,
        error: new InternalServerErrorException('boom'),
      },
      {
        status: HttpStatus.BAD_GATEWAY,
        error: new BadGatewayException('warehouse unreachable'),
      },
    ])(
      'still fails with $status when the residents read fails',
      async ({ status, error }) => {
        const turf = await createTurf()
        const residents = vi.spyOn(
          service.app.get(DoorKnockingPeopleApiService),
          'residents',
        )
        residents.mockReset()
        residents.mockRejectedValueOnce(error)

        const res = await service.client.get(
          `/v1/door-knocking/turfs/${turf.id}/route`,
          { ...orgHeaders(), validateStatus: () => true },
        )

        expect(res.status).toBe(status)
        expect(residents).toHaveBeenCalledTimes(1)
      },
    )

    // The reported bug, at the boundary the walk-list PDF reads. Every printed
    // surface renders the address off this payload field, so a direction lost
    // here is a direction lost on paper — and on a grid that is the difference
    // between a specific corner of Salt Lake City and the unfindable "1234
    // 5678". The apartment still has to survive alongside it.
    it('keeps the cardinal directions in a served address', async () => {
      stubVendors({
        people: [
          person(1, 41.9, -87.65, GRID_KEY),
          person(3, 41.901, -87.651),
          person(4, 41.902, -87.652),
        ],
        residents: { addresses: [] },
      })
      const turf = await createTurf()

      const res = await service.client.get(
        `/v1/door-knocking/turfs/${turf.id}/route`,
        { ...orgHeaders(), validateStatus: () => true },
      )

      const address = (
        res.data.stops as Array<{
          addresses: Array<{ addressKey: string; address: string }>
        }>
      )
        .flatMap((stop) => stop.addresses)
        .find((entry) => entry.addressKey === GRID_KEY)
      expect(address?.address).toBe('1234 S 5678 W Apt 3B')
    })

    // The reported bug, end to end. A stop is a coordinate and a block of
    // flats is one coordinate with many doors, so the stop was frozen under
    // whichever resident sorted first and then announced the whole building by
    // that one tenant's apartment number — while every door beneath it said
    // its own unit twice, because AddressLine already contains the unit and
    // ApartmentNum was appended to it again.
    it('names a building by its street and its doors by their units', async () => {
      const at = (index: number, apartment: string) => ({
        ...person(
          index,
          41.9,
          -87.65,
          `205 BENTON DR APT ${apartment}|${apartment}|37013`,
        ),
        displayAddress: `205 Benton Dr Apt ${apartment}`,
      })
      stubVendors({
        people: [at(1, '8309'), at(3, '13205'), person(4, 41.902, -87.652)],
        residents: { addresses: [] },
      })
      const turf = await createTurf()

      const res = await service.client.get(
        `/v1/door-knocking/turfs/${turf.id}/route`,
        { ...orgHeaders(), validateStatus: () => true },
      )

      const building = (
        res.data.stops as Array<{
          displayAddress: string
          addresses: Array<{ address: string; unit: string }>
        }>
      ).find((stop) => stop.addresses.length > 1)

      // The building, not one of its tenants.
      expect(building?.displayAddress).toBe('205 Benton Dr')
      // Each door named by the unit that tells it from its neighbour, and its
      // whole address said once for the surfaces that print a door on its own.
      expect(building?.addresses).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            unit: 'Apt 8309',
            address: '205 Benton Dr Apt 8309',
          }),
          expect.objectContaining({
            unit: 'Apt 13205',
            address: '205 Benton Dr Apt 13205',
          }),
        ]),
      )
    })

    // A house has no unit, and the empty string is what tells the walk list to
    // skip the door row it would otherwise draw with nothing in it.
    it('gives a single-family stop no unit', async () => {
      stubVendors({
        people: [
          {
            ...person(1, 41.9, -87.65, '608 FANNIN CT||37013'),
            displayAddress: '608 Fannin Ct',
          },
          person(3, 41.901, -87.651),
          person(4, 41.902, -87.652),
        ],
        residents: { addresses: [] },
      })
      const turf = await createTurf()

      const res = await service.client.get(
        `/v1/door-knocking/turfs/${turf.id}/route`,
        { ...orgHeaders(), validateStatus: () => true },
      )

      const house = (
        res.data.stops as Array<{
          displayAddress: string
          addresses: Array<{
            addressKey: string
            address: string
            unit: string
          }>
        }>
      )
        .flatMap((stop) => stop.addresses)
        .find((entry) => entry.addressKey === '608 FANNIN CT||37013')
      expect(house).toMatchObject({ unit: '', address: '608 Fannin Ct' })
    })

    it('carries the demographic profile onto a live target', async () => {
      const { res } = await knockAndServe()

      const target = res.data.stops
        .flatMap((stop: { addresses: Array<{ targets: unknown[] }> }) =>
          stop.addresses.flatMap((address) => address.targets),
        )
        .find((t: { personId: string }) => t.personId === PERSON_1)

      expect(target).toMatchObject({
        registeredVoter: true,
        turnoutLikelihood: 'Super',
        maritalStatus: 'Likely Married',
        hasChildrenUnder18: 'Yes',
        veteranStatus: 'Yes',
        homeowner: 'Homeowner',
        // Presence-only: absent stays null, never 'No'.
        businessOwner: null,
        levelOfEducation: 'Graduate Degree',
        estimatedIncomeAmount: 82000,
        language: 'Spanish',
        ethnicityGroup: 'Hispanic',
      })
    })

    // Targets only. A non-target resident is household context for the
    // conversation, not someone the candidate asked to contact — the same rule
    // that already keeps phone numbers off them.
    it('leaves other residents name-only', async () => {
      const { res } = await knockAndServe()

      const residents = res.data.stops.flatMap(
        (stop: { addresses: Array<{ otherResidents: unknown[] }> }) =>
          stop.addresses.flatMap((address) => address.otherResidents),
      )

      expect(residents).not.toHaveLength(0)
      for (const resident of residents) {
        expect(Object.keys(resident as object)).toEqual(['name'])
      }
    })

    it('flags moved-away targets and falls back to the frozen name', async () => {
      const { res } = await knockAndServe()

      const movedAddress = (
        res.data.stops as Array<{
          addresses: Array<{
            addressKey: string
            address: string
            targets: Array<Record<string, unknown>>
          }>
        }>
      )
        .flatMap((s) => s.addresses)
        .find((a) => a.addressKey === 'KEY-4')
      // Legacy sub-7-segment keys render as their first segment.
      expect(movedAddress?.address).toBe('KEY-4')
      expect(movedAddress?.targets[0]).toMatchObject({
        personId: PERSON_4,
        name: 'Voter Number4',
        age: null,
        politicalParty: null,
        // Phones come from the live row, which is exactly what a mover has
        // none of — so the canvasser never gets a number that now belongs to
        // whoever lives there instead.
        cellPhone: null,
        landline: null,
        mayHaveMoved: true,
        // The demographic profile is live-only for the same reason: a mover has
        // no live row, so the card describes nobody rather than describing
        // whoever lives at that address now.
        registeredVoter: null,
        turnoutLikelihood: null,
        maritalStatus: null,
        hasChildrenUnder18: null,
        veteranStatus: null,
        homeowner: null,
        businessOwner: null,
        levelOfEducation: null,
        estimatedIncomeAmount: null,
        language: null,
        ethnicityGroup: null,
      })
    })

    it('derives org-wide knock statuses, firmest answer per person', async () => {
      await service.prisma.contactInteractionDoorKnock.createMany({
        data: [
          {
            organizationSlug: orgSlug,
            personId: PERSON_1,
            occurredAt: new Date('2026-07-01T10:00:00Z'),
            outcome: 'answered',
            supportAnswer: 'supporter',
          },
          {
            organizationSlug: orgSlug,
            personId: PERSON_1,
            occurredAt: new Date('2026-07-10T10:00:00Z'),
            outcome: 'not_home',
          },
          {
            organizationSlug: orgSlug,
            personId: PERSON_3,
            occurredAt: new Date('2026-07-05T10:00:00Z'),
            outcome: 'answered',
            supportAnswer: 'supporter',
          },
        ],
      })

      const { res } = await knockAndServe()

      const addresses = (
        res.data.stops as Array<{
          addresses: Array<{
            addressKey: string
            targets: Array<{ personId: string; knockStatus: string }>
          }>
        }>
      ).flatMap((stop) => stop.addresses)

      const key1 = addresses.find((a) => a.addressKey === PIPED_KEY)
      const statusFor = (personId: string) =>
        key1?.targets.find((t) => t.personId === personId)?.knockStatus
      // The FIRMEST answer wins, matching how Contacts derives the same
      // person: the newer not_home is a failed re-attempt, not a retraction of
      // the support they already gave.
      expect(statusFor(PERSON_1)).toBe('supporter')
      expect(statusFor(PERSON_2)).toBe('unknown')

      const key3 = addresses.find((a) => a.addressKey === 'KEY-3')
      expect(key3?.targets[0]?.knockStatus).toBe('supporter')
    })

    // The second half of the same rule, and the one QA reported: a re-canvass
    // where the resident was non-committal used to flip a known supporter to
    // "Support unknown" on the walk list, on the map, in the per-list counts
    // and in the CRM — which reads exactly like the first pass having been
    // overwritten. Both rows were always there; this is the projection over
    // them. Pinned at the door as well as in Contacts because the two showing
    // one person two different statuses is the failure this shares a constant
    // to prevent.
    it('keeps a firm answer when a later knock only got an unsure', async () => {
      await service.prisma.contactInteractionDoorKnock.createMany({
        data: [
          {
            organizationSlug: orgSlug,
            personId: PERSON_1,
            occurredAt: new Date('2026-07-01T10:00:00Z'),
            outcome: 'answered',
            supportAnswer: 'supporter',
          },
          {
            organizationSlug: orgSlug,
            personId: PERSON_1,
            occurredAt: new Date('2026-07-10T10:00:00Z'),
            outcome: 'answered',
            supportAnswer: 'unsure',
          },
          // A person whose only answer is unsure still reads unknown at the
          // door: there is no `undecided` in the door's vocabulary, and the
          // door is still worth knocking.
          {
            organizationSlug: orgSlug,
            personId: PERSON_3,
            occurredAt: new Date('2026-07-05T10:00:00Z'),
            outcome: 'answered',
            supportAnswer: 'unsure',
          },
        ],
      })

      const { res } = await knockAndServe()

      const addresses = (
        res.data.stops as Array<{
          addresses: Array<{
            addressKey: string
            targets: Array<{ personId: string; knockStatus: string }>
          }>
        }>
      ).flatMap((stop) => stop.addresses)

      expect(
        addresses
          .find((a) => a.addressKey === PIPED_KEY)
          ?.targets.find((t) => t.personId === PERSON_1)?.knockStatus,
      ).toBe('supporter')
      expect(
        addresses.find((a) => a.addressKey === 'KEY-3')?.targets[0]
          ?.knockStatus,
      ).toBe('unknown')
    })

    // Contacts lets a candidate correct a status by hand, and that correction
    // is the effective value everywhere else. The door is where it matters
    // most: knocking someone you've already marked a supporter, because the
    // map never saw the correction, is the mistake this prevents.
    it('honors a manual support-status override over the derived status', async () => {
      await service.prisma.contactInteractionDoorKnock.create({
        data: {
          organizationSlug: orgSlug,
          personId: PERSON_1,
          occurredAt: new Date('2026-07-01T10:00:00Z'),
          outcome: 'answered',
          supportAnswer: 'non_supporter',
        },
      })
      await service.prisma.contactCurrentStatus.create({
        data: {
          organizationSlug: orgSlug,
          personId: PERSON_1,
          field: 'support_status',
          value: 'supporter',
        },
      })

      const { res } = await knockAndServe()

      const target = (
        res.data.stops as Array<{
          addresses: Array<{
            addressKey: string
            targets: Array<{ personId: string; knockStatus: string }>
          }>
        }>
      )
        .flatMap((stop) => stop.addresses)
        .find((address) => address.addressKey === PIPED_KEY)
        ?.targets.find((t) => t.personId === PERSON_1)

      expect(target?.knockStatus).toBe('supporter')
    })

    // 'undecided' and 'refused' exist only as manual overrides — nothing
    // derives them from interaction rows — and the map has no 'undecided'
    // member, so it reads as unknown: still worth knocking.
    it('maps an undecided override onto unknown', async () => {
      await service.prisma.contactCurrentStatus.create({
        data: {
          organizationSlug: orgSlug,
          personId: PERSON_3,
          field: 'support_status',
          value: 'undecided',
        },
      })

      const { res } = await knockAndServe()

      const key3 = (
        res.data.stops as Array<{
          addresses: Array<{
            addressKey: string
            targets: Array<{ knockStatus: string }>
          }>
        }>
      )
        .flatMap((stop) => stop.addresses)
        .find((address) => address.addressKey === 'KEY-3')

      expect(key3?.targets[0]?.knockStatus).toBe('unknown')
    })

    // Every route is born with targets, so this state is reached by losing
    // them: the people it froze were later deleted from the people db, or the
    // org's own suppression emptied the stop. The serve still has stops to
    // draw and nobody to look up, and it must not ask the people db anyway.
    it('serves a targetless route without calling people-api', async () => {
      const spy = stubVendors()
      const turf = await createTurf()
      await service.prisma.doorKnockingStopTarget.deleteMany({
        where: { stop: { doorKnockingTurfId: turf.id } },
      })
      // The create bought a route, so the counters below start from what the
      // serve alone does rather than from zero.
      spy.mockClear()
      vi.mocked(
        service.app.get(DoorKnockingPeopleApiService).residents,
      ).mockClear()

      const res = await service.client.get(
        `/v1/door-knocking/turfs/${turf.id}/route`,
        { ...orgHeaders(), validateStatus: () => true },
      )

      expect(res.status).toBe(200)
      expect(res.data.stops[0].addresses).toEqual([])
      // No vendor traffic: neither Geoapify (fetch) nor the people-db
      // residents lookup (the shim).
      expect(
        spy.mock.calls.filter(([url]) =>
          String(url).includes('api.geoapify.com'),
        ),
      ).toHaveLength(0)
      expect(
        vi.mocked(service.app.get(DoorKnockingPeopleApiService).residents).mock
          .calls,
      ).toHaveLength(0)
    })

    // The feed rides the route payload rather than a per-person
    // fetch, so these assertions are what the walk has to work from when the
    // canvasser is a block into a dead zone.
    describe('per-resident activity feed', () => {
      const historyFor = (
        res: { data: { stops: unknown } },
        personId: string,
      ) =>
        (
          res.data.stops as Array<{
            addresses: Array<{
              targets: Array<{
                personId: string
                history: Array<{ type: string; date: string }>
              }>
            }>
          }>
        )
          .flatMap((stop) => stop.addresses)
          .flatMap((address) => address.targets)
          .find((target) => target.personId === personId)?.history

      it('serves an empty feed for a resident nobody has contacted', async () => {
        const { res } = await knockAndServe()

        expect(res.status).toBe(200)
        expect(historyFor(res, PERSON_2)).toEqual([])
      })

      it('orders several attempts newest first', async () => {
        await service.prisma.contactInteractionDoorKnock.createMany({
          data: [
            {
              organizationSlug: orgSlug,
              personId: PERSON_1,
              occurredAt: new Date('2026-06-01T10:00:00Z'),
              outcome: 'not_home',
            },
            {
              organizationSlug: orgSlug,
              personId: PERSON_1,
              occurredAt: new Date('2026-07-01T10:00:00Z'),
              outcome: 'refused_to_engage',
            },
            {
              organizationSlug: orgSlug,
              personId: PERSON_1,
              occurredAt: new Date('2026-06-15T10:00:00Z'),
              outcome: 'answered',
              supportAnswer: 'supporter',
              note: 'Wants a yard sign',
            },
          ],
        })

        const { res } = await knockAndServe()

        expect(historyFor(res, PERSON_1)).toEqual([
          {
            type: 'DOOR_KNOCK',
            date: '2026-07-01T10:00:00.000Z',
            data: expect.objectContaining({ outcome: 'refused_to_engage' }),
          },
          {
            type: 'DOOR_KNOCK',
            date: '2026-06-15T10:00:00.000Z',
            data: expect.objectContaining({
              outcome: 'answered',
              supportAnswer: 'supporter',
              note: 'Wants a yard sign',
            }),
          },
          {
            type: 'DOOR_KNOCK',
            date: '2026-06-01T10:00:00.000Z',
            data: expect.objectContaining({ outcome: 'not_home' }),
          },
        ])
      })

      // The whole reason this is keyed by personId. Two people behind one
      // door disagree, and reading a housemate's refusal onto whoever opens
      // it is worse than showing nothing at all.
      it('scopes the feed to the resident, not the household', async () => {
        await service.prisma.contactInteractionDoorKnock.createMany({
          data: [
            {
              organizationSlug: orgSlug,
              personId: PERSON_1,
              occurredAt: new Date('2026-07-01T10:00:00Z'),
              outcome: 'answered',
              supportAnswer: 'supporter',
            },
            {
              organizationSlug: orgSlug,
              personId: PERSON_2,
              occurredAt: new Date('2026-07-02T10:00:00Z'),
              outcome: 'refused_to_engage',
            },
          ],
        })

        const { res } = await knockAndServe()

        // PERSON_1 and PERSON_2 share PIPED_KEY — one address, one door.
        expect(historyFor(res, PERSON_1)).toMatchObject([
          { data: { outcome: 'answered' } },
        ])
        expect(historyFor(res, PERSON_2)).toMatchObject([
          { data: { outcome: 'refused_to_engage' } },
        ])
      })

      it('merges the other CRM channels in the same vocabulary', async () => {
        await service.prisma.contactInteractionText.create({
          data: {
            organizationSlug: orgSlug,
            personId: PERSON_1,
            occurredAt: new Date('2026-07-03T10:00:00Z'),
            respondedAt: new Date('2026-07-03T11:00:00Z'),
          },
        })
        await service.prisma.contactInteractionRobocall.create({
          data: {
            organizationSlug: orgSlug,
            personId: PERSON_1,
            occurredAt: new Date('2026-07-02T10:00:00Z'),
            voicemailLeftAt: new Date('2026-07-02T10:01:00Z'),
          },
        })
        // ENG-10944: phone banking is a household-fanned-out channel like
        // door knocking — this asserts a phone-banked household member's
        // call shows up in their own history, in the same merged vocabulary
        // as text/robocall/status-change.
        await service.prisma.contactInteractionPhoneBanking.create({
          data: {
            organizationSlug: orgSlug,
            personId: PERSON_1,
            occurredAt: new Date('2026-07-01T10:00:00Z'),
            outcome: 'answered',
            supportAnswer: 'supporter',
            actorUserId: service.user.id,
          },
        })
        await service.prisma.contactStatusEvent.create({
          data: {
            organizationSlug: orgSlug,
            personId: PERSON_1,
            field: 'do_not_knock',
            fromValue: 'cleared',
            toValue: 'active',
            source: 'door_knock',
            actorUserId: service.user.id,
            createdAt: new Date('2026-07-04T10:00:00Z'),
          },
        })

        const { res } = await knockAndServe()

        const history = historyFor(res, PERSON_1)
        expect(history?.map((entry) => entry.type)).toEqual([
          'STATUS_CHANGE',
          'TEXT',
          'ROBOCALL',
          'PHONE_BANKING',
        ])
        // The labels are resolveContactStatusLabel's, the same ones the CRM
        // person view renders — not a door-knocking translation of the enum.
        expect(history?.[0]).toMatchObject({
          data: { fromLabel: 'Off', toLabel: 'On' },
        })
        expect(history?.[3]).toMatchObject({
          data: {
            outcome: 'answered',
            supportAnswer: 'supporter',
            actorName: 'Johnny Goodparty',
            actorUserId: service.user.id,
          },
        })
      })

      // The cap is what keeps the payload's cost independent of how long a
      // person's CRM history runs; uncapped history made the payload too big.
      it(`caps a long history at ${ROUTE_TARGET_ACTIVITY_LIMIT} rows, keeping the newest`, async () => {
        await service.prisma.contactInteractionText.createMany({
          data: Array.from({ length: 12 }, (_, index) => ({
            organizationSlug: orgSlug,
            personId: PERSON_1,
            occurredAt: new Date(
              `2026-07-${String(index + 1).padStart(2, '0')}T10:00:00Z`,
            ),
          })),
        })

        const { res } = await knockAndServe()

        const history = historyFor(res, PERSON_1)
        expect(history).toHaveLength(ROUTE_TARGET_ACTIVITY_LIMIT)
        expect(history?.[0]?.date).toBe('2026-07-12T10:00:00.000Z')
        expect(history?.[ROUTE_TARGET_ACTIVITY_LIMIT - 1]?.date).toBe(
          '2026-07-08T10:00:00.000Z',
        )
      })

      it("never leaks another organization's history", async () => {
        const otherSlug = `campaign-elsewhere-${Date.now()}`
        await service.prisma.organization.create({
          data: {
            slug: otherSlug,
            ownerId: service.user.id,
            overrideDistrictId: DISTRICT_ID,
          },
        })
        await service.prisma.contactInteractionDoorKnock.create({
          data: {
            organizationSlug: otherSlug,
            personId: PERSON_1,
            occurredAt: new Date('2026-07-01T10:00:00Z'),
            outcome: 'answered',
            supportAnswer: 'supporter',
          },
        })

        const { res } = await knockAndServe()

        expect(historyFor(res, PERSON_1)).toEqual([])
      })
    })

    // Notes ride the payload for the reason the feed does: the
    // at-the-door sheet is fetch-free, so anything it cannot show from what
    // the walk opened with is not there when a canvasser is out of signal.
    describe('resident notes', () => {
      const notesFor = (res: { data: { stops: unknown } }, personId: string) =>
        (
          res.data.stops as Array<{
            addresses: Array<{
              targets: Array<{
                personId: string
                notes: {
                  entries: Array<{
                    id: string
                    personId: string
                    body: string
                    createdAt: string
                    updatedAt: string
                  }>
                  total: number
                }
              }>
            }>
          }>
        )
          .flatMap((stop) => stop.addresses)
          .flatMap((address) => address.targets)
          .find((target) => target.personId === personId)?.notes

      const writeNotes = (
        personId: string,
        notes: Array<{ body: string; createdAt: string; updatedAt?: string }>,
      ) =>
        service.prisma.contactNote.createMany({
          data: notes.map((note) => ({
            organizationSlug: orgSlug,
            personId,
            body: note.body,
            createdAt: new Date(note.createdAt),
            updatedAt: new Date(note.updatedAt ?? note.createdAt),
          })),
        })

      // Empty and absent are different claims, and this is the one that pins
      // it: the server always sends the block, so a missing `notes` key means
      // "this payload predates the field" rather than "nobody wrote anything".
      it('serves an empty block for a resident with no notes', async () => {
        const { res } = await knockAndServe()

        expect(res.status).toBe(200)
        expect(notesFor(res, PERSON_2)).toEqual({ entries: [], total: 0 })
      })

      it('orders notes newest first, with both timestamps', async () => {
        await writeNotes(PERSON_1, [
          {
            body: 'Asked about the sidewalk repairs',
            createdAt: '2026-06-01T10:00:00Z',
          },
          {
            body: 'Dog in the front yard, use the side gate',
            createdAt: '2026-07-01T10:00:00Z',
            // An edited note keeps its place in the list — ordering is by when
            // it was written, so fixing a typo does not resurface an old note.
            updatedAt: '2026-07-20T09:30:00Z',
          },
          { body: 'Wants a yard sign', createdAt: '2026-06-15T10:00:00Z' },
        ])

        const { res } = await knockAndServe()

        expect(notesFor(res, PERSON_1)).toMatchObject({
          total: 3,
          entries: [
            {
              body: 'Dog in the front yard, use the side gate',
              createdAt: '2026-07-01T10:00:00.000Z',
              updatedAt: '2026-07-20T09:30:00.000Z',
            },
            {
              body: 'Wants a yard sign',
              createdAt: '2026-06-15T10:00:00.000Z',
              updatedAt: '2026-06-15T10:00:00.000Z',
            },
            {
              body: 'Asked about the sidewalk repairs',
              createdAt: '2026-06-01T10:00:00.000Z',
            },
          ],
        })
      })

      // The id is what makes the note editable and deletable from the door,
      // and it is the CRM's own row id rather than anything derived here — the
      // webapp posts it straight back to `PATCH/DELETE contacts/notes/:id`.
      it('carries the CRM note id and personId through unchanged', async () => {
        await writeNotes(PERSON_1, [
          { body: 'Back door only', createdAt: '2026-07-01T10:00:00Z' },
        ])
        const saved = await service.prisma.contactNote.findFirstOrThrow({
          where: { organizationSlug: orgSlug, personId: PERSON_1 },
        })

        const { res } = await knockAndServe()

        expect(notesFor(res, PERSON_1)?.entries[0]).toMatchObject({
          id: saved.id,
          personId: PERSON_1,
        })
      })

      // The same reason the feed is keyed by personId: two people behind one
      // door are two records, and free text written about one of them read
      // against the other is worse material to get wrong than an outcome.
      it('scopes notes to the resident, not the household', async () => {
        await writeNotes(PERSON_1, [
          {
            body: 'Supportive, wants a sign',
            createdAt: '2026-07-01T10:00:00Z',
          },
        ])
        await writeNotes(PERSON_2, [
          {
            body: 'Asked us not to come back',
            createdAt: '2026-07-02T10:00:00Z',
          },
        ])

        const { res } = await knockAndServe()

        // PERSON_1 and PERSON_2 share PIPED_KEY — one address, one door.
        expect(notesFor(res, PERSON_1)?.entries.map((n) => n.body)).toEqual([
          'Supportive, wants a sign',
        ])
        expect(notesFor(res, PERSON_2)?.entries.map((n) => n.body)).toEqual([
          'Asked us not to come back',
        ])
      })

      // The cap bounds the payload; `total` is what stops the capped list
      // reading as the whole record. Without it the sheet would show three
      // notes out of nine and say nothing about the other six.
      it(`caps at ${ROUTE_TARGET_NOTE_LIMIT} newest and reports the true total`, async () => {
        await writeNotes(
          PERSON_1,
          Array.from({ length: 9 }, (_, index) => ({
            body: `Note ${index + 1}`,
            createdAt: `2026-07-${String(index + 1).padStart(2, '0')}T10:00:00Z`,
          })),
        )

        const { res } = await knockAndServe()

        const notes = notesFor(res, PERSON_1)
        expect(notes?.entries).toHaveLength(ROUTE_TARGET_NOTE_LIMIT)
        expect(notes?.entries.map((n) => n.body)).toEqual([
          'Note 9',
          'Note 8',
          'Note 7',
        ])
        expect(notes?.total).toBe(9)
      })

      // A resident sitting exactly on the cap is the case a renderer inferring
      // truncation from `entries.length` gets wrong, so the payload has to be
      // unambiguous about it.
      it('reports no truncation for a resident sitting on the cap', async () => {
        await writeNotes(
          PERSON_1,
          Array.from({ length: ROUTE_TARGET_NOTE_LIMIT }, (_, index) => ({
            body: `Note ${index + 1}`,
            createdAt: `2026-07-0${index + 1}T10:00:00Z`,
          })),
        )

        const { res } = await knockAndServe()

        expect(notesFor(res, PERSON_1)?.total).toBe(ROUTE_TARGET_NOTE_LIMIT)
      })

      it("never leaks another organization's notes", async () => {
        const otherSlug = `campaign-notes-elsewhere-${Date.now()}`
        await service.prisma.organization.create({
          data: {
            slug: otherSlug,
            ownerId: service.user.id,
            overrideDistrictId: DISTRICT_ID,
          },
        })
        await service.prisma.contactNote.create({
          data: {
            organizationSlug: otherSlug,
            personId: PERSON_1,
            body: 'Another campaign wrote this',
          },
        })

        const { res } = await knockAndServe()

        expect(notesFor(res, PERSON_1)).toEqual({ entries: [], total: 0 })
      })

      // The serve is this feature's heaviest read and runs on every walk open
      // and every map open, so notes are fetched for the whole route at once.
      // One call carrying every target's personId is what rules out the
      // per-target fetch; the service turns that into a single windowed
      // statement rather than a query per person.
      it('reads every target in one call rather than one per target', async () => {
        const notesService = service.app.get(DoorKnockingNotesService)
        const spy = vi.spyOn(notesService, 'notesByPersonId')

        const { res } = await knockAndServe()

        expect(res.status).toBe(200)
        expect(spy).toHaveBeenCalledTimes(1)
        expect(spy.mock.calls[0]?.[1]).toEqual(
          expect.arrayContaining([PERSON_1, PERSON_2, PERSON_3, PERSON_4]),
        )
      })
    })

    // The party-leak suite, on the last door-knocking surface that had one.
    // The system-wide invariant is that a party value in any `eo-` response is
    // a bug (src/contacts/AGENTS.md), and this route was outside it: the
    // people-api read hands back a live party for every resident, and the
    // payload copied it straight through to a canvasser's phone, the printed
    // walk sheet and the PDF.
    //
    // Asserted against the SAME live residents the Win case above is served —
    // two of them carrying a real party — so this cannot pass by the fixture
    // happening to be empty.
    describe('political party exposure (Win vs Serve)', () => {
      const serveTurf = async (label: string) => {
        stubVendors({ residents: liveResidents })
        const { filterId, headers } = await serveOrg(label)
        const created = await service.client.post(
          '/v1/door-knocking/serve/turfs',
          {
            voterFileFilterId: filterId,
            name: 'EO party turf',
            color: '#3355ff',
            geoPoly: GEO_POLY,
            mode: 'walk',
            loop: false,
          },
          headers,
        )
        expect(created.status).toBe(201)
        const res = await service.client.get(
          `/v1/door-knocking/turfs/${created.data.id}/route`,
          { ...headers, validateStatus: () => true },
        )
        return res
      }

      type ServedStops = Array<{
        addresses: Array<{
          targets: Array<{
            politicalParty: string | null
            ethnicityGroup: string | null
          }>
        }>
      }>

      const servedParties = (stops: ServedStops) =>
        stops
          .flatMap((stop) => stop.addresses)
          .flatMap((address) => address.targets)
          .map((target) => target.politicalParty)

      it('nulls politicalParty on every target for a Serve (eo-) org', async () => {
        const res = await serveTurf('party')

        expect(res.status).toBe(200)
        const parties = servedParties(res.data.stops as ServedStops)
        expect(parties.length).toBeGreaterThan(0)
        expect(parties.every((party) => party === null)).toBe(true)
      })

      // The other half, and the reason the assertion above is not vacuous: the
      // same fixture served to a Win org still carries the parties it holds.
      it('keeps politicalParty for a Win org', async () => {
        const { res } = await knockAndServe()

        expect(res.status).toBe(200)
        expect(servedParties(res.data.stops as ServedStops)).toContain(
          'Democratic',
        )
      })

      // The same leak, the same road, one rule later. #1933 barred subsetting
      // by ethnicity for both products; the Win half was reverted, so the
      // per-target value must still never reach an elected official.
      it('nulls ethnicityGroup on every target for a Serve (eo-) org', async () => {
        const res = await serveTurf('ethnicity')

        expect(res.status).toBe(200)
        const groups = (res.data.stops as ServedStops)
          .flatMap((stop) => stop.addresses)
          .flatMap((address) => address.targets)
          .map((target) => target.ethnicityGroup)
        expect(groups.length).toBeGreaterThan(0)
        expect(groups.every((group) => group === null)).toBe(true)
      })

      // The other half, so the assertion above cannot pass vacuously.
      it('keeps ethnicityGroup for a Win org', async () => {
        const { res } = await knockAndServe()

        expect(res.status).toBe(200)
        expect(
          (res.data.stops as ServedStops)
            .flatMap((stop) => stop.addresses)
            .flatMap((address) => address.targets)
            .map((target) => target.ethnicityGroup),
        ).toContain('Hispanic')
      })

      // The flag every downstream surface reads instead of re-deriving the
      // `eo-` prefix four times — the walk, the person sheet, the printed
      // sheet and the PDF. The two paper surfaces render server-side with no
      // organization provider above them, so this field is the only way they
      // can know.
      it('declares the surface on the payload', async () => {
        expect((await serveTurf('flag')).data.isServe).toBe(true)
        expect((await knockAndServe()).res.data.isServe).toBe(false)
      })

      // The walk asks a panel member whether they want to stay on rather
      // than whether they want to join, read off the turf's own list.
      it('says when the turf is civic panel members only', async () => {
        const res = await serveTurf('panelonly')
        expect(res.data.civicPanelOnly).toBe(false)

        const turf = await service.prisma.doorKnockingTurf.findFirstOrThrow({
          where: { id: res.data.route.doorKnockingTurfId },
        })
        const filter = await service.prisma.voterFileFilter.update({
          where: { id: turf.voterFileFilterId },
          data: { civicPanelMember: true },
        })
        const again = await service.client.get(
          `/v1/door-knocking/turfs/${turf.id}/route`,
          { headers: { 'x-organization-slug': filter.organizationSlug } },
        )
        expect(again.data.civicPanelOnly).toBe(true)
      })

      // Whose campaign the walk is for, riding the payload for the same reason
      // `isServe` above does with a sharper case: a volunteer's session has no
      // campaign at all (`GET /v1/campaigns/mine` 403s them, ENG-11072), so
      // this is the only way their door script can name the candidate. Without
      // it the card read "Hi, I'm {volunteer}." under a "Talking points"
      // heading.
      it('carries the campaign identity behind the door script opener', async () => {
        await service.prisma.organization.update({
          where: { slug: orgSlug },
          // No positionId on this fixture, so the name resolves off the org
          // itself and the served payload owes nothing to election-api.
          data: { customPositionName: 'Town Board of Commissioners' },
        })
        const owner = await service.prisma.user.findUniqueOrThrow({
          where: { id: service.user.id },
          select: { firstName: true, lastName: true, name: true },
        })

        const { res } = await knockAndServe()

        expect(res.data.representing).toEqual({
          // The org OWNER, never the requesting user — on a volunteer's walk
          // those are two different people, which is the whole point.
          name:
            [owner.firstName, owner.lastName]
              .filter(Boolean)
              .join(' ')
              .trim() || (owner.name ?? '').trim(),
          office: 'Town Board of Commissioners',
        })
      })

      // Best-effort by contract: an org with neither a resolvable office nor a
      // named owner sends no key at all, rather than a pair of empty strings a
      // renderer would have to tell apart from a real answer.
      it('omits the campaign identity when nothing resolves', async () => {
        // The owner is blanked in place rather than swapped for a nameless
        // one: both creating a turf and reading its route are gated on the
        // requesting user's claim to the org, so reassigning ownership makes
        // the whole path 404 and tests nothing about name resolution. Restored
        // in `finally` because two other cases in this file assert on this
        // user's name.
        const owner = await service.prisma.user.findUniqueOrThrow({
          where: { id: service.user.id },
          select: { firstName: true, lastName: true, name: true },
        })
        await service.prisma.user.update({
          where: { id: service.user.id },
          data: { firstName: '', lastName: '', name: '' },
        })
        await service.prisma.organization.update({
          where: { slug: orgSlug },
          data: { customPositionName: null },
        })

        try {
          const { res } = await knockAndServe()

          expect(res.status).toBe(200)
          expect(res.data.representing).toBeUndefined()
        } finally {
          await service.prisma.user.update({
            where: { id: service.user.id },
            data: owner,
          })
        }
      })

      // The one half-resolved case, and the reason the guard is on the name
      // alone. An office with no name in front of it cannot be said out loud,
      // so sending it would only make a failed resolution look like a real
      // answer — and the opener would drop it and fall back to the bare
      // "Hi, I'm {volunteer}" this whole path exists to fix.
      it('omits the campaign identity when only the office resolves', async () => {
        const owner = await service.prisma.user.findUniqueOrThrow({
          where: { id: service.user.id },
          select: { firstName: true, lastName: true, name: true },
        })
        await service.prisma.user.update({
          where: { id: service.user.id },
          data: { firstName: '', lastName: '', name: '' },
        })

        try {
          // customPositionName is left alone, so the office still resolves.
          const { res } = await knockAndServe()

          expect(res.status).toBe(200)
          expect(res.data.representing).toBeUndefined()
        } finally {
          await service.prisma.user.update({
            where: { id: service.user.id },
            data: owner,
          })
        }
      })

      // The card the candidate wrote in the wizard, read back at the door.
      // It rides the payload rather than being fetched by the person sheet
      // for the reason `representing` above does, plus one of its own: the
      // sheet is deliberately fetch-free because the moment a canvasser opens
      // it is the moment they are standing on a porch with no signal.
      it('carries the frozen talking points to the door', async () => {
        const talkingPoints = [
          'What would you fix around here first?',
          'Fix our roads with a real maintenance plan.',
          'Point them to janedoe.org to learn more.',
          'Ask whether we can count on them in November.',
        ].join('\n')

        const { res } = await knockAndServe({ talkingPoints })

        expect(res.status).toBe(200)
        expect(res.data.talkingPoints).toBe(talkingPoints)
      })

      // Every list created before the points step shipped, and every list
      // whose candidate skipped it. The key is absent rather than empty, so
      // the door script falls back to the static card on both.
      it('omits the talking points for a list that has none', async () => {
        const { res } = await knockAndServe()

        expect(res.status).toBe(200)
        expect(res.data.talkingPoints).toBeUndefined()
      })
    })

    // The routeless turf this used to guard against no longer exists — a turf
    // is born with its route — so the only 404 left on this path is an id that
    // names nothing.
    it('404s for a turf that does not exist', async () => {
      const res = await service.client.get(
        '/v1/door-knocking/turfs/999999/route',
        { ...orgHeaders(), validateStatus: () => true },
      )
      expect(res.status).toBe(404)
    })

    it("404s for another organization's route", async () => {
      const { turf } = await knockAndServe()
      const suffix = Date.now()
      const otherSlug = `campaign-other-${suffix}`
      await service.prisma.organization.create({
        data: {
          slug: otherSlug,
          ownerId: service.user.id,
          overrideDistrictId: DISTRICT_ID,
        },
      })
      // Pro, so this proves cross-org isolation rather than the Pro gate.
      await service.prisma.campaign.create({
        data: {
          userId: service.user.id,
          slug: `campaign-other-c-${suffix}`,
          organizationSlug: otherSlug,
          isPro: true,
        },
      })
      const res = await service.client.get(
        `/v1/door-knocking/turfs/${turf.id}/route`,
        {
          headers: { 'x-organization-slug': otherSlug },
          validateStatus: () => true,
        },
      )
      expect(res.status).toBe(404)
    })
  })

  // The rail's per-list counts. The requirement is not "three plausible
  // numbers" — it is that a list reads the same on the rail as it does in the
  // details sheet one tap later, so these assert the rail's counts against the
  // SERVE PAYLOAD's own derivation rather than against constants alone. The
  // constants are here too, so a change that breaks both sides identically
  // still fails.
  describe('turf counts', () => {
    const PERSON_1 = '00000001-1111-1111-1111-111111111111'
    const PERSON_2 = '00000002-1111-1111-1111-111111111111'
    const PERSON_3 = '00000003-1111-1111-1111-111111111111'
    const PERSON_4 = '00000004-1111-1111-1111-111111111111'

    type PayloadTarget = {
      personId: string
      knockStatus: string
      doNotKnock: boolean
      notAVoterReason?: string
    }
    type PayloadStop = { addresses: Array<{ targets: PayloadTarget[] }> }

    // `routeCounts.ts` in gp-webapp, transcribed: this is what the details
    // sheet and the walk view compute off the same payload. Kept as an
    // independent reference on purpose — gp-api cannot import the webapp
    // module, so the equivalence is asserted rather than assumed.
    const fromPayload = (stops: PayloadStop[]) => {
      const doors = stops.reduce(
        (total, stop) => total + stop.addresses.length,
        0,
      )
      const knockable = stops.flatMap((stop) =>
        stop.addresses.flatMap((address) =>
          address.targets.filter(
            (target) => !target.doNotKnock && !target.notAVoterReason,
          ),
        ),
      )
      return {
        // A stop is a COORDINATE with addresses behind it, so the payload's
        // own length is the reference: `buildStops` groups by coordinate,
        // and two addresses geocoded to one point are one stop and two
        // doors. That divergence is the whole reason both are printed.
        stopCount: stops.length,
        doorCount: doors,
        peopleCount: knockable.length,
        loggedCount: knockable.filter(
          (target) => target.knockStatus !== 'unknown',
        ).length,
      }
    }

    const listTurfs = async () => {
      const res = await service.client.get(
        '/v1/door-knocking/turfs',
        orgHeaders(),
      )
      expect(res.status).toBe(200)
      return res.data as Array<{
        id: number
        locked: boolean
        stopCount: number | null
        doorCount: number | null
        peopleCount: number | null
        loggedCount: number | null
      }>
    }

    const serveRoute = async (turfId: number) => {
      const res = await service.client.get(
        `/v1/door-knocking/turfs/${turfId}/route`,
        orgHeaders(),
      )
      expect(res.status).toBe(200)
      return res.data.stops as PayloadStop[]
    }

    // Every way the three numbers can diverge from a naive count, in one
    // route: a shared door (doors < people), a do-not-knock resident and a
    // not-a-voter resident (people < targets), an answered-but-unsure knock
    // that derives back to `unknown` (logged < knocked), and a not-home knock
    // that counts as logged even though nobody was reached.
    const messyFixture = async () => {
      await service.prisma.contactCurrentStatus.createMany({
        data: [
          {
            organizationSlug: orgSlug,
            personId: PERSON_1,
            field: 'do_not_knock',
            value: 'active',
          },
          {
            organizationSlug: orgSlug,
            personId: PERSON_3,
            field: 'not_a_voter',
            value: 'moved',
          },
        ],
      })
      await service.prisma.contactInteractionDoorKnock.createMany({
        data: [
          // Logged: nobody was reached, but the door has an answer written
          // down, which is what "logged" means.
          {
            organizationSlug: orgSlug,
            personId: PERSON_2,
            occurredAt: new Date('2026-07-02T10:00:00Z'),
            outcome: 'not_home',
          },
          // NOT logged: `deriveKnockStatus` collapses answered-but-unsure to
          // `unknown` on purpose — the door is still worth knocking.
          {
            organizationSlug: orgSlug,
            personId: PERSON_4,
            occurredAt: new Date('2026-07-03T10:00:00Z'),
            outcome: 'answered',
            supportAnswer: 'unsure',
          },
          // A flagged resident's own knock: it must not reach `loggedCount`,
          // because they are not in `peopleCount` to begin with.
          {
            organizationSlug: orgSlug,
            personId: PERSON_1,
            occurredAt: new Date('2026-07-04T10:00:00Z'),
            outcome: 'answered',
            supportAnswer: 'supporter',
          },
        ],
      })
    }

    it('reports counts the details sheet derives identically for the same list', async () => {
      await messyFixture()
      const turf = await createTurf()

      const stops = await serveRoute(turf.id)
      const [row] = await listTurfs()

      expect({
        stopCount: row?.stopCount,
        doorCount: row?.doorCount,
        peopleCount: row?.peopleCount,
        loggedCount: row?.loggedCount,
      }).toEqual(fromPayload(stops))
      // Two people share PIPED_KEY at one coordinate, so three doors hold
      // four targets; the two flags drop two of them; one of the two
      // survivors has an answer written down.
      expect(row).toMatchObject({
        doorCount: 3,
        peopleCount: 2,
        loggedCount: 1,
      })
    })

    // The point at which a naive count diverges, stated as a comparison
    // rather than a constant: the frozen route really does hold four targets.
    it('drops do-not-knock and not-a-voter residents from people, but not their doors', async () => {
      await messyFixture()
      await createTurf()

      const frozenTargets = await service.prisma.doorKnockingStopTarget.count()
      const [row] = await listTurfs()

      expect(frozenTargets).toBe(4)
      expect(row?.peopleCount).toBe(2)
      // A flagged resident is still behind a door somebody walks past, and
      // the details sheet's roster still lists them — so the door count is
      // unmoved by the flags.
      expect(row?.doorCount).toBe(3)
      // PERSON_1 is flagged AND has a supporter knock on file. Counting them
      // would put `loggedCount` above `peopleCount`.
      expect(row?.loggedCount).toBe(1)
    })

    // Counts are non-nullable in 3.0, and this is what that costs if it is
    // ever wrong. They used to be null on an unrouted list — nothing frozen,
    // nothing to count, and a zero would have claimed a walked list that came
    // back empty. Every list is routed from birth now, so a zero here means a
    // real miscount rather than a list that has not been bought yet.
    it('carries real counts from the moment the list exists', async () => {
      await createTurf()

      const [row] = await listTurfs()
      expect(row).toMatchObject({
        doorCount: 3,
        peopleCount: 4,
        knockedDoorCount: 0,
        loggedCount: 0,
      })
    })

    // The cost rule. `serve` is the feature's heaviest read — a nested route
    // fetch, a people-api round trip and four CRM queries — so the rail must
    // never reach for it, and the aggregate behind the counts must not grow a
    // round trip per list.
    it('answers every list from one batched aggregate, never a serve per list', async () => {
      for (const name of ['Ash St', 'Birch Ave', 'Cedar Ln']) {
        await createTurf(name)
      }

      // Spied after the creates, which each read their own new list back
      // through the same aggregate. Those are one call for one turf and not
      // what this is measuring.
      const countsService = service.app.get(DoorKnockingTurfCountsService)
      const serveService = service.app.get(DoorKnockingServeService)
      const forTurfs = vi.spyOn(countsService, 'forTurfs')
      const serve = vi.spyOn(serveService, 'serve')

      const rows = await listTurfs()

      expect(rows).toHaveLength(3)
      expect(rows.every((row) => row.doorCount === 3)).toBe(true)
      expect(forTurfs).toHaveBeenCalledTimes(1)
      expect(forTurfs.mock.calls[0]?.[1]).toHaveLength(3)
      expect(serve).not.toHaveBeenCalled()
    })
  })

  describe('interactions', () => {
    const CLIENT_KEY = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

    const knockAndGetTarget = async () => {
      await createTurf()
      const target =
        await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
          orderBy: { id: 'asc' },
        })
      return target
    }

    const record = (body: Record<string, unknown>) =>
      service.client.post('/v1/door-knocking/interactions', body, {
        ...orgHeaders(),
        validateStatus: () => true,
      })

    it('records a knock and returns the derived status', async () => {
      const target = await knockAndGetTarget()

      const res = await record({
        stopTargetId: target.id,
        clientKey: CLIENT_KEY,
        outcome: 'answered',
        supportAnswer: 'supporter',
        willVote: 'yes',
        note: 'Wants a yard sign',
      })

      expect(res.status).toBe(201)
      expect(res.data).toEqual({
        personId: target.personId,
        knockStatus: 'supporter',
      })

      const row =
        await service.prisma.contactInteractionDoorKnock.findFirstOrThrow({
          where: { organizationSlug: orgSlug },
        })
      expect(row).toMatchObject({
        personId: target.personId,
        outcome: 'answered',
        supportAnswer: 'supporter',
        willVote: 'yes',
        note: 'Wants a yard sign',
        sourceId: CLIENT_KEY,
        manual: false,
      })
      expect(row.occurredAt).toBeInstanceOf(Date)
    })

    // A person can sit in two turfs, so the person alone cannot say which
    // effort a knock counted toward. The envelope is resolved here anyway to
    // authorize volunteers; storing it is what gives an effort its own count.
    it('stamps the knock with its turf’s outreach envelope', async () => {
      const turf = await createTurf()
      const target =
        await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
          where: { stop: { doorKnockingTurfId: turf.id } },
        })

      const res = await record({
        stopTargetId: target.id,
        clientKey: CLIENT_KEY,
        outcome: 'answered',
      })

      expect(res.status).toBe(201)
      const envelope = await envelopeFor(turf.id)
      const row =
        await service.prisma.contactInteractionDoorKnock.findFirstOrThrow({
          where: { organizationSlug: orgSlug },
        })
      expect(row.outreachId).toBe(envelope.id)
    })

    it('reports the campaign outcomes by door, not by person', async () => {
      const turf = await createTurf()
      const targets = await service.prisma.doorKnockingStopTarget.findMany({
        where: { stop: { doorKnockingTurfId: turf.id } },
        orderBy: { id: 'asc' },
      })
      const doorOf = (target: (typeof targets)[number]) =>
        `${target.doorKnockingStopId}|${target.addressKey}`
      const [first] = targets
      expect(first).toBeDefined()
      const firstDoor = doorOf(first!)
      const doors = new Set(targets.map(doorOf))

      for (const [index, target] of targets.entries()) {
        const res = await record({
          stopTargetId: target.id,
          clientKey: `aaaaaaaa-bbbb-4ccc-8ddd-${String(index).padStart(12, '0')}`,
          ...(index === 0
            ? {
                outcome: 'answered',
                supportAnswer: 'supporter',
                willVote: 'yes',
              }
            : { outcome: 'not_home' }),
        })
        expect(res.status).toBe(201)
      }

      const envelope = await envelopeFor(turf.id)
      const res = await service.client.get(
        `/v1/door-knocking/campaigns/${envelope.id}/results`,
        orgHeaders(),
      )

      expect(res.status).toBe(200)
      expect(res.data.doorsKnocked).toBe(doors.size)
      // A housemate logged not home does not undo the door that opened.
      expect(res.data.byOutcome.answered).toBe(1)
      expect(res.data.byOutcome.not_home).toBe(
        [...doors].filter((door) => door !== firstDoor).length,
      )
      expect(res.data.bySupport).toEqual({
        supporter: 1,
        unsure: 0,
        non_supporter: 0,
      })
      expect(res.data.byWillVote.yes).toBe(1)
    })

    it('counts a knock once when the campaign has overlapping turfs', async () => {
      const first = await postTurf({ name: 'Turf 1', campaignName: 'Fall' })
      expect(first.status).toBe(201)
      const anchor = await envelopeFor(first.data.id)
      const second = await postTurf({
        name: 'Turf 2',
        campaignOutreachId: anchor.id,
      })
      expect(second.status).toBe(201)
      const target =
        await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
          where: { stop: { doorKnockingTurfId: first.data.id } },
        })
      // The same resident is on the second, overlapping turf too.
      expect(
        await service.prisma.doorKnockingStopTarget.count({
          where: {
            personId: target.personId,
            stop: { doorKnockingTurfId: second.data.id },
          },
        }),
      ).toBeGreaterThan(0)

      const knock = await record({
        stopTargetId: target.id,
        clientKey: CLIENT_KEY,
        outcome: 'answered',
      })
      expect(knock.status).toBe(201)
      const res = await service.client.get(
        `/v1/door-knocking/campaigns/${anchor.id}/results`,
        orgHeaders(),
      )

      expect(res.status).toBe(200)
      expect(res.data.doorsKnocked).toBe(1)
      expect(res.data.byOutcome.answered).toBe(1)
    })

    it('counts an unstamped walk knock from after the campaign began, never a manual log or an older one', async () => {
      const turf = await createTurf()
      const envelope = await envelopeFor(turf.id)
      const targets = await service.prisma.doorKnockingStopTarget.findMany({
        where: { stop: { doorKnockingTurfId: turf.id } },
        orderBy: { id: 'asc' },
      })
      const oneTargetPerDoor = [
        ...new Map(
          targets.map((target) => [
            `${target.doorKnockingStopId}|${target.addressKey}`,
            target,
          ]),
        ).values(),
      ]
      expect(oneTargetPerDoor.length).toBeGreaterThanOrEqual(3)
      const [legacy, manual, older] = oneTargetPerDoor
      const unstamped = (
        personId: string,
        occurredAt: Date,
        isManual: boolean,
      ) =>
        service.prisma.contactInteractionDoorKnock.create({
          data: {
            organizationSlug: orgSlug,
            personId,
            occurredAt,
            outcome: 'not_home',
            manual: isManual,
          },
        })
      await unstamped(legacy!.personId, new Date(), false)
      await unstamped(manual!.personId, new Date(), true)
      await unstamped(older!.personId, subDays(envelope.createdAt, 1), false)

      const res = await service.client.get(
        `/v1/door-knocking/campaigns/${envelope.id}/results`,
        orgHeaders(),
      )

      expect(res.status).toBe(200)
      expect(res.data.doorsKnocked).toBe(1)
      expect(res.data.byOutcome.not_home).toBe(1)
    })

    it('404s results for a campaign that is not yours', async () => {
      const res = await service.client.get(
        '/v1/door-knocking/campaigns/999999/results',
        { ...orgHeaders(), validateStatus: () => true },
      )
      expect(res.status).toBe(404)
    })

    // What comes back recolors the dot on the phone without re-fetching the
    // route, so it has to answer for the PERSON the way every other surface
    // does. Deriving it from the row just written made this the last place
    // that still answered by recency: the canvasser logged the unsure, watched
    // the dot go grey, and only a refresh put it back to green. That flicker
    // is the reported bug, seen sooner than anywhere else.
    it('returns the firmest status for the person, not the row just written', async () => {
      const target = await knockAndGetTarget()

      const first = await record({
        stopTargetId: target.id,
        clientKey: CLIENT_KEY,
        outcome: 'answered',
        supportAnswer: 'supporter',
      })
      expect(first.data.knockStatus).toBe('supporter')

      const second = await record({
        stopTargetId: target.id,
        clientKey: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
        outcome: 'answered',
        supportAnswer: 'unsure',
      })

      expect(second.status).toBe(201)
      expect(second.data.knockStatus).toBe('supporter')
      // Both knocks are on file — the unsure was recorded, it just doesn't
      // outrank the firm answer it followed.
      const rows = await service.prisma.contactInteractionDoorKnock.findMany({
        where: { organizationSlug: orgSlug },
        orderBy: { id: 'asc' },
      })
      expect(rows.map((r) => r.supportAnswer)).toEqual(['supporter', 'unsure'])
    })

    it('replaying the same clientKey re-syncs one row, never a duplicate', async () => {
      const target = await knockAndGetTarget()

      const first = await record({
        stopTargetId: target.id,
        clientKey: CLIENT_KEY,
        outcome: 'answered',
        supportAnswer: 'supporter',
      })
      const replay = await record({
        stopTargetId: target.id,
        clientKey: CLIENT_KEY,
        outcome: 'not_home',
      })

      expect(first.status).toBe(201)
      expect(replay.status).toBe(201)
      // Re-sync semantics (the CRM's recordIdempotent): the latest sync of
      // this clientKey wins, still exactly one row.
      expect(replay.data.knockStatus).toBe('not_home')
      const rows = await service.prisma.contactInteractionDoorKnock.findMany({
        where: { organizationSlug: orgSlug },
      })
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        outcome: 'not_home',
        supportAnswer: null,
      })
    })

    it('stamps the sync with the authenticated canvasser (ENG-10824)', async () => {
      const target = await knockAndGetTarget()

      const res = await record({
        stopTargetId: target.id,
        clientKey: CLIENT_KEY,
        outcome: 'answered',
      })

      expect(res.status).toBe(201)
      const row =
        await service.prisma.contactInteractionDoorKnock.findFirstOrThrow({
          where: { organizationSlug: orgSlug },
        })
      expect(row.actorUserId).toBe(service.user.id)
    })

    it('a re-sync of the same clientKey does not clear an existing stamp', async () => {
      const target = await knockAndGetTarget()
      const originalActor = await service.prisma.user.create({
        data: { clerkId: 'original-canvasser', email: 'orig@goodparty.org' },
      })

      const first = await record({
        stopTargetId: target.id,
        clientKey: CLIENT_KEY,
        outcome: 'answered',
      })
      expect(first.status).toBe(201)
      // Simulate the stamp having been set by a different canvasser than
      // whoever re-syncs this clientKey — the harness authenticates every
      // request as the same test user, so the row is mutated directly to
      // prove the update branch leaves an existing stamp alone rather than
      // overwriting it with the re-syncing caller's id.
      await service.prisma.contactInteractionDoorKnock.updateMany({
        where: { organizationSlug: orgSlug, sourceId: CLIENT_KEY },
        data: { actorUserId: originalActor.id },
      })

      const replay = await record({
        stopTargetId: target.id,
        clientKey: CLIENT_KEY,
        outcome: 'not_home',
      })
      expect(replay.status).toBe(201)

      const row =
        await service.prisma.contactInteractionDoorKnock.findFirstOrThrow({
          where: { organizationSlug: orgSlug, sourceId: CLIENT_KEY },
        })
      expect(row.outcome).toBe('not_home')
      expect(row.actorUserId).toBe(originalActor.id)
    })

    it('accepts the extended vocabulary end to end', async () => {
      const target = await knockAndGetTarget()

      const res = await record({
        stopTargetId: target.id,
        clientKey: CLIENT_KEY,
        outcome: 'inaccessible',
      })

      expect(res.status).toBe(201)
      expect(res.data.knockStatus).toBe('inaccessible')
    })

    it('rejects answers from doors that were not answered', async () => {
      const target = await knockAndGetTarget()

      const support = await record({
        stopTargetId: target.id,
        clientKey: CLIENT_KEY,
        outcome: 'inaccessible',
        supportAnswer: 'supporter',
      })
      const gotv = await record({
        stopTargetId: target.id,
        clientKey: CLIENT_KEY,
        outcome: 'not_home',
        willVote: 'yes',
      })

      expect(support.status).toBe(400)
      expect(gotv.status).toBe(400)
      expect(await service.prisma.contactInteractionDoorKnock.count()).toBe(0)
    })

    it("404s for another organization's stop target", async () => {
      const target = await knockAndGetTarget()
      const suffix = Date.now()
      const otherSlug = `campaign-int-${suffix}`
      await service.prisma.organization.create({
        data: {
          slug: otherSlug,
          ownerId: service.user.id,
          overrideDistrictId: DISTRICT_ID,
        },
      })
      // Pro, so this proves cross-org isolation rather than the Pro gate.
      await service.prisma.campaign.create({
        data: {
          userId: service.user.id,
          slug: `campaign-int-c-${suffix}`,
          organizationSlug: otherSlug,
          isPro: true,
        },
      })

      const res = await service.client.post(
        '/v1/door-knocking/interactions',
        {
          stopTargetId: target.id,
          clientKey: CLIENT_KEY,
          outcome: 'answered',
        },
        {
          headers: { 'x-organization-slug': otherSlug },
          validateStatus: () => true,
        },
      )

      expect(res.status).toBe(404)
      expect(await service.prisma.contactInteractionDoorKnock.count()).toBe(0)
    })

    it('the recorded status shows up on the next serve', async () => {
      stubVendors({ residents: { addresses: [] } })
      const turf = await createTurf()
      const target =
        await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
          orderBy: { id: 'asc' },
        })
      await record({
        stopTargetId: target.id,
        clientKey: CLIENT_KEY,
        outcome: 'answered',
        supportAnswer: 'non_supporter',
      })

      const res = await service.client.get(
        `/v1/door-knocking/turfs/${turf.id}/route`,
        { ...orgHeaders(), validateStatus: () => true },
      )

      expect(res.status).toBe(200)
      const targets = (
        res.data.stops as Array<{
          addresses: Array<{
            targets: Array<{ personId: string; knockStatus: string }>
          }>
        }>
      )
        .flatMap((s) => s.addresses)
        .flatMap((a) => a.targets)
      expect(
        targets.find((t) => t.personId === target.personId)?.knockStatus,
      ).toBe('non_supporter')
    })

    // Activity feed. The walk patches its own cache so the card updates
    // without a refetch; this is the other half — a re-serve agrees with what
    // the phone already showed, so leaving and re-entering the walk doesn't
    // drop it.
    it("the recorded knock shows up in that resident's feed on the next serve", async () => {
      stubVendors({ residents: { addresses: [] } })
      const turf = await createTurf()
      const target =
        await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
          orderBy: { id: 'asc' },
        })
      await record({
        stopTargetId: target.id,
        clientKey: CLIENT_KEY,
        outcome: 'answered',
        supportAnswer: 'supporter',
        note: 'Back after six',
      })

      const res = await service.client.get(
        `/v1/door-knocking/turfs/${turf.id}/route`,
        { ...orgHeaders(), validateStatus: () => true },
      )

      const history = (
        res.data.stops as Array<{
          addresses: Array<{
            targets: Array<{
              personId: string
              history: Array<{ type: string; data: { note: string | null } }>
            }>
          }>
        }>
      )
        .flatMap((s) => s.addresses)
        .flatMap((a) => a.targets)
        .find((t) => t.personId === target.personId)?.history

      expect(history).toMatchObject([
        {
          type: 'DOOR_KNOCK',
          data: { outcome: 'answered', note: 'Back after six' },
        },
      ])
    })
    // The Serve surface's terminal answer. It exists because without one a
    // conversation an elected official's canvasser actually had derives to
    // `unknown`, which every "logged" predicate in the product reads as a door
    // nobody has been to — so these assert the status, not merely the column.
    describe('follow-up, the Serve answer', () => {
      it('derives needs_follow_up and engaged from the answer', async () => {
        const target = await knockAndGetTarget()

        const yes = await record({
          stopTargetId: target.id,
          clientKey: CLIENT_KEY,
          outcome: 'answered',
          followUp: 'yes',
        })

        expect(yes.status).toBe(201)
        expect(yes.data).toEqual({
          personId: target.personId,
          knockStatus: 'needs_follow_up',
        })

        const row =
          await service.prisma.contactInteractionDoorKnock.findFirstOrThrow({
            where: { organizationSlug: orgSlug },
          })
        expect(row).toMatchObject({
          outcome: 'answered',
          followUp: 'yes',
          supportAnswer: null,
          willVote: null,
        })

        const no = await record({
          stopTargetId: target.id,
          clientKey: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
          outcome: 'answered',
          followUp: 'no',
        })
        expect(no.data.knockStatus).toBe('engaged')
      })

      // The whole point: `knockStatus !== 'unknown'` is what the walk view,
      // walk completion, the turf counts and both paper surfaces read as
      // "logged", so a Serve knock has to move the served route off `unknown`.
      it('the served route reports the Serve status back', async () => {
        stubVendors({ residents: { addresses: [] } })
        const turf = await createTurf()
        const target =
          await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
            orderBy: { id: 'asc' },
          })
        await record({
          stopTargetId: target.id,
          clientKey: CLIENT_KEY,
          outcome: 'answered',
          followUp: 'yes',
        })

        const res = await service.client.get(
          `/v1/door-knocking/turfs/${turf.id}/route`,
          { ...orgHeaders(), validateStatus: () => true },
        )

        const targets = (
          res.data.stops as Array<{
            addresses: Array<{
              targets: Array<{ personId: string; knockStatus: string }>
            }>
          }>
        )
          .flatMap((s) => s.addresses)
          .flatMap((a) => a.targets)
        expect(
          targets.find((t) => t.personId === target.personId)?.knockStatus,
        ).toBe('needs_follow_up')
      })

      // The anti-retraction half of `latestKnockStatuses`' answer preference,
      // asserted through the route because that is the derivation the walk-list
      // row a canvasser taps comes from. The pack has its own test for the same
      // property (`colors a pin from the newest answer`) and it exercises a
      // different implementation — the two agreeing is the whole point, and one
      // test could not have caught them diverging.
      //
      // A canvasser who has a conversation on Tuesday and finds the door shut
      // on Wednesday made a failed re-attempt, not a correction: the follow-up
      // they were asked for still stands.
      it('does not let a later empty knock retract the Serve answer', async () => {
        stubVendors({ residents: { addresses: [] } })
        const turf = await createTurf()
        const target =
          await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
            orderBy: { id: 'asc' },
          })
        await record({
          stopTargetId: target.id,
          clientKey: CLIENT_KEY,
          outcome: 'answered',
          followUp: 'yes',
        })
        await record({
          stopTargetId: target.id,
          clientKey: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
          outcome: 'not_home',
        })

        const res = await service.client.get(
          `/v1/door-knocking/turfs/${turf.id}/route`,
          { ...orgHeaders(), validateStatus: () => true },
        )

        const targets = (
          res.data.stops as Array<{
            addresses: Array<{
              targets: Array<{ personId: string; knockStatus: string }>
            }>
          }>
        )
          .flatMap((s) => s.addresses)
          .flatMap((a) => a.targets)
        expect(
          targets.find((t) => t.personId === target.personId)?.knockStatus,
        ).toBe('needs_follow_up')
      })

      // One surface's vocabulary per row. Both answers on one payload would
      // derive as Serve whatever the caller meant, since follow-up is checked
      // first, so the contract refuses it rather than letting a status be
      // decided by an ambiguity.
      it("refuses a payload carrying both surfaces' answers", async () => {
        const target = await knockAndGetTarget()

        const res = await record({
          stopTargetId: target.id,
          clientKey: CLIENT_KEY,
          outcome: 'answered',
          supportAnswer: 'supporter',
          followUp: 'yes',
        })

        expect(res.status).toBe(400)
      })

      // The other half of the Win ladder, refused separately: `willVote` is the
      // one field on this payload that leaves door knocking, so a row carrying
      // it alongside a follow-up answer is worth its own assertion even though
      // the likelihood writer would have declined it anyway.
      it('refuses a follow-up payload that also answers will-vote', async () => {
        const target = await knockAndGetTarget()

        const res = await record({
          stopTargetId: target.id,
          clientKey: CLIENT_KEY,
          outcome: 'answered',
          followUp: 'yes',
          willVote: 'yes',
        })

        expect(res.status).toBe(400)
      })

      it('refuses follow-up on a door that never answered', async () => {
        const target = await knockAndGetTarget()

        const res = await record({
          stopTargetId: target.id,
          clientKey: CLIENT_KEY,
          outcome: 'not_home',
          followUp: 'yes',
        })

        expect(res.status).toBe(400)
      })

      // ENG-10841's mapping is keyed off `willVote`, which a Serve row never
      // carries — and the writer already refuses `eo-` orgs outright. Asserted
      // so a later change to either cannot start writing a turnout model
      // against constituents of an office holder.
      it('writes no voter_likelihood event', async () => {
        const target = await knockAndGetTarget()
        await record({
          stopTargetId: target.id,
          clientKey: CLIENT_KEY,
          outcome: 'answered',
          followUp: 'yes',
        })

        const events = await service.prisma.contactStatusEvent.findMany({
          where: { organizationSlug: orgSlug, field: 'voter_likelihood' },
        })
        expect(events).toHaveLength(0)
      })

      // The inverse of the likelihood writer's guard: the standing follow-up
      // flag is Serve's, so a Win door that happens to carry the answer
      // records the column and nothing else.
      it('writes no follow_up event for a Win organization', async () => {
        const target = await knockAndGetTarget()
        await record({
          stopTargetId: target.id,
          clientKey: CLIENT_KEY,
          outcome: 'answered',
          followUp: 'yes',
        })

        const events = await service.prisma.contactStatusEvent.findMany({
          where: { organizationSlug: orgSlug, field: 'follow_up' },
        })
        expect(events).toHaveLength(0)
      })

      it('propagates a corrected follow-up answer on a re-synced knock', async () => {
        const { slug: eoSlug, filterId, headers } = await serveOrg('fixup')
        await service.client.post(
          '/v1/door-knocking/serve/turfs',
          {
            voterFileFilterId: filterId,
            name: 'EO follow-up correction turf',
            color: '#3355ff',
            geoPoly: GEO_POLY,
            mode: 'walk',
            loop: false,
          },
          headers,
        )
        const eoTarget =
          await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
            orderBy: { id: 'asc' },
          })

        const recordEo = (followUp: string) =>
          service.client.post(
            '/v1/door-knocking/interactions',
            {
              stopTargetId: eoTarget.id,
              clientKey: CLIENT_KEY,
              outcome: 'answered',
              followUp,
            },
            { headers: { 'x-organization-slug': eoSlug } },
          )

        expect((await recordEo('yes')).status).toBe(201)
        expect((await recordEo('no')).status).toBe(201)

        // The correction has to reach the projection, not just the column:
        // on a stable-per-knock sourceId the second write collided with the
        // first event and left the flag reading `requested` forever.
        const current =
          await service.prisma.contactCurrentStatus.findFirstOrThrow({
            where: { organizationSlug: eoSlug, field: 'follow_up' },
          })
        expect(current.value).toBe('cleared')

        const events = await service.prisma.contactStatusEvent.findMany({
          where: { organizationSlug: eoSlug, field: 'follow_up' },
          orderBy: { createdAt: 'asc' },
        })
        expect(events.map((event) => event.toValue)).toEqual([
          'requested',
          'cleared',
        ])
      })

      // Pinning a known limitation, not endorsing it (the likelihood twin
      // has the same one): the sourceId is keyed to the knock and its
      // answer, so a knock corrected BACK to an answer it already synced
      // collides with its own first event. Telling that apart from a
      // replayed sync needs a revision marker the row does not carry.
      it('does not propagate a correction back to an already-synced answer', async () => {
        const { slug: eoSlug, filterId, headers } = await serveOrg('flipback')
        await service.client.post(
          '/v1/door-knocking/serve/turfs',
          {
            voterFileFilterId: filterId,
            name: 'EO follow-up flip-back turf',
            color: '#3355ff',
            geoPoly: GEO_POLY,
            mode: 'walk',
            loop: false,
          },
          headers,
        )
        const eoTarget =
          await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
            orderBy: { id: 'asc' },
          })

        const recordEo = (followUp: string) =>
          service.client.post(
            '/v1/door-knocking/interactions',
            {
              stopTargetId: eoTarget.id,
              clientKey: CLIENT_KEY,
              outcome: 'answered',
              followUp,
            },
            { headers: { 'x-organization-slug': eoSlug } },
          )

        await recordEo('yes')
        await recordEo('no')
        expect((await recordEo('yes')).status).toBe(201)

        const current =
          await service.prisma.contactCurrentStatus.findFirstOrThrow({
            where: { organizationSlug: eoSlug, field: 'follow_up' },
          })
        expect(current.value).toBe('cleared')
      })

      it('writes a follow_up event for an eo- (Serve) organization, and no duplicate on a replayed knock', async () => {
        const { slug: eoSlug, filterId, headers } = await serveOrg('followup')
        await service.client.post(
          '/v1/door-knocking/serve/turfs',
          {
            voterFileFilterId: filterId,
            name: 'EO follow-up turf',
            color: '#3355ff',
            geoPoly: GEO_POLY,
            mode: 'walk',
            loop: false,
          },
          headers,
        )
        const eoTarget =
          await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
            orderBy: { id: 'asc' },
          })

        const recordEo = () =>
          service.client.post(
            '/v1/door-knocking/interactions',
            {
              stopTargetId: eoTarget.id,
              clientKey: CLIENT_KEY,
              outcome: 'answered',
              followUp: 'yes',
            },
            { headers: { 'x-organization-slug': eoSlug } },
          )

        expect((await recordEo()).status).toBe(201)

        const event = await service.prisma.contactStatusEvent.findFirstOrThrow({
          where: { organizationSlug: eoSlug, field: 'follow_up' },
        })
        expect(event).toMatchObject({
          personId: eoTarget.personId,
          fromValue: 'cleared',
          toValue: 'requested',
          source: 'door_knock',
        })

        expect((await recordEo()).status).toBe(201)
        expect(
          await service.prisma.contactStatusEvent.count({
            where: { organizationSlug: eoSlug, field: 'follow_up' },
          }),
        ).toBe(1)

        const current =
          await service.prisma.contactCurrentStatus.findFirstOrThrow({
            where: { organizationSlug: eoSlug, field: 'follow_up' },
          })
        expect(current.value).toBe('requested')
      })
    })

    describe('join civic panel, the Serve closing question', () => {
      const serveTarget = async (label: string) => {
        const { slug: eoSlug, filterId, headers } = await serveOrg(label)
        await service.client.post(
          '/v1/door-knocking/serve/turfs',
          {
            voterFileFilterId: filterId,
            name: `EO ${label} turf`,
            color: '#3355ff',
            geoPoly: GEO_POLY,
            mode: 'walk',
            loop: false,
          },
          headers,
        )
        const eoTarget =
          await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
            orderBy: { id: 'asc' },
          })
        const recordEo = (clientKey: string, joinCivicPanel: string) =>
          service.client.post(
            '/v1/door-knocking/interactions',
            {
              stopTargetId: eoTarget.id,
              clientKey,
              outcome: 'answered',
              followUp: 'no',
              joinCivicPanel,
            },
            { headers: { 'x-organization-slug': eoSlug } },
          )
        return { eoSlug, eoTarget, recordEo }
      }

      it('a yes makes them a member, and a replayed knock adds no event', async () => {
        const { eoSlug, eoTarget, recordEo } = await serveTarget('panelyes')

        expect((await recordEo(CLIENT_KEY, 'yes')).status).toBe(201)
        expect((await recordEo(CLIENT_KEY, 'yes')).status).toBe(201)

        const events = await service.prisma.contactStatusEvent.findMany({
          where: { organizationSlug: eoSlug, field: 'civic_panel' },
        })
        expect(events).toHaveLength(1)
        expect(events[0]).toMatchObject({
          personId: eoTarget.personId,
          fromValue: 'left',
          toValue: 'member',
          source: 'door_knock',
        })
        const knock =
          await service.prisma.contactInteractionDoorKnock.findFirstOrThrow({
            where: { organizationSlug: eoSlug },
          })
        expect(knock.joinCivicPanel).toBe('yes')
      })

      it('a later no at another knock leaves a member on the panel', async () => {
        const { eoSlug, recordEo } = await serveTarget('panelno')

        await recordEo(CLIENT_KEY, 'yes')
        expect(
          (await recordEo('bbbbbbbb-cccc-4ddd-8eee-ffffffffffff', 'no')).status,
        ).toBe(201)

        const current =
          await service.prisma.contactCurrentStatus.findFirstOrThrow({
            where: { organizationSlug: eoSlug, field: 'civic_panel' },
          })
        expect(current.value).toBe('member')
        expect(
          await service.prisma.contactStatusEvent.count({
            where: { organizationSlug: eoSlug, field: 'civic_panel' },
          }),
        ).toBe(1)
      })

      it('writes no civic_panel event for a Win organization', async () => {
        const target = await knockAndGetTarget()
        const res = await record({
          stopTargetId: target.id,
          clientKey: CLIENT_KEY,
          outcome: 'answered',
          joinCivicPanel: 'yes',
        })
        expect(res.status).toBe(201)

        const events = await service.prisma.contactStatusEvent.findMany({
          where: { organizationSlug: orgSlug, field: 'civic_panel' },
        })
        expect(events).toHaveLength(0)
      })

      it('refuses the answer on a door that never answered', async () => {
        const target = await knockAndGetTarget()
        const res = await record({
          stopTargetId: target.id,
          clientKey: CLIENT_KEY,
          outcome: 'not_home',
          joinCivicPanel: 'yes',
        })
        expect(res.status).toBe(400)
      })
    })

    describe('stay on civic panel, on a turf of panel members', () => {
      const panelTarget = async (label: string, panelOnly: boolean) => {
        const { slug: eoSlug, filterId, headers } = await serveOrg(label)
        await service.client.post(
          '/v1/door-knocking/serve/turfs',
          {
            voterFileFilterId: filterId,
            name: `EO ${label} turf`,
            color: '#3355ff',
            geoPoly: GEO_POLY,
            mode: 'walk',
            loop: false,
          },
          headers,
        )
        // Marked after the turf is drawn: the fixture district has no panel
        // members, so a panel-only list would draw an empty turf.
        if (panelOnly) {
          await service.prisma.voterFileFilter.update({
            where: { id: filterId },
            data: { civicPanelMember: true },
          })
        }
        const eoTarget =
          await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
            orderBy: { id: 'asc' },
          })
        await service.prisma.contactCurrentStatus.create({
          data: {
            organizationSlug: eoSlug,
            personId: eoTarget.personId,
            field: 'civic_panel',
            value: 'member',
          },
        })
        const recordEo = (stayOnCivicPanel: string) =>
          service.client.post(
            '/v1/door-knocking/interactions',
            {
              stopTargetId: eoTarget.id,
              clientKey: CLIENT_KEY,
              outcome: 'answered',
              followUp: 'no',
              stayOnCivicPanel,
            },
            { headers: { 'x-organization-slug': eoSlug } },
          )
        const panelStatus = async () =>
          (
            await service.prisma.contactCurrentStatus.findFirstOrThrow({
              where: { organizationSlug: eoSlug, field: 'civic_panel' },
            })
          ).value
        return { eoSlug, eoTarget, recordEo, panelStatus }
      }

      it('a no takes them off the panel, and a replayed knock adds no event', async () => {
        const { eoSlug, eoTarget, recordEo, panelStatus } = await panelTarget(
          'stayno',
          true,
        )

        expect((await recordEo('no')).status).toBe(201)
        expect((await recordEo('no')).status).toBe(201)

        expect(await panelStatus()).toBe('left')
        const events = await service.prisma.contactStatusEvent.findMany({
          where: { organizationSlug: eoSlug, field: 'civic_panel' },
        })
        expect(events).toHaveLength(1)
        expect(events[0]).toMatchObject({
          personId: eoTarget.personId,
          fromValue: 'member',
          toValue: 'left',
          source: 'door_knock',
        })
      })

      it('a yes leaves them on the panel and writes nothing', async () => {
        const { eoSlug, recordEo, panelStatus } = await panelTarget(
          'stayyes',
          true,
        )

        expect((await recordEo('yes')).status).toBe(201)

        expect(await panelStatus()).toBe('member')
        expect(
          await service.prisma.contactStatusEvent.count({
            where: { organizationSlug: eoSlug, field: 'civic_panel' },
          }),
        ).toBe(0)
      })

      it('ignores the answer on a turf that reaches beyond the panel', async () => {
        const { eoSlug, recordEo, panelStatus } = await panelTarget(
          'staywide',
          false,
        )

        expect((await recordEo('no')).status).toBe(201)

        expect(await panelStatus()).toBe('member')
        const knock =
          await service.prisma.contactInteractionDoorKnock.findFirstOrThrow({
            where: { organizationSlug: eoSlug },
          })
        expect(knock.stayOnCivicPanel).toBeNull()
      })

      it('refuses both panel questions on one knock', async () => {
        const target = await knockAndGetTarget()
        const res = await record({
          stopTargetId: target.id,
          clientKey: CLIENT_KEY,
          outcome: 'answered',
          joinCivicPanel: 'yes',
          stayOnCivicPanel: 'no',
        })
        expect(res.status).toBe(400)
      })
    })

    describe('willVote -> voter_likelihood override events (ENG-10841)', () => {
      const recordWillVote = async (willVote: string) => {
        const target = await knockAndGetTarget()
        const res = await record({
          stopTargetId: target.id,
          clientKey: CLIENT_KEY,
          outcome: 'answered',
          willVote,
        })
        expect(res.status).toBe(201)
        return target
      }

      it('yes writes a likely voter_likelihood event, sourced door_knock with the clientKey and no actor', async () => {
        const target = await recordWillVote('yes')

        const event = await service.prisma.contactStatusEvent.findFirstOrThrow({
          where: { organizationSlug: orgSlug, personId: target.personId },
        })
        expect(event).toMatchObject({
          field: 'voter_likelihood',
          toValue: 'likely',
          source: 'door_knock',
          actorUserId: null,
          sourceId: CLIENT_KEY,
        })

        const current =
          await service.prisma.contactCurrentStatus.findFirstOrThrow({
            where: {
              organizationSlug: orgSlug,
              personId: target.personId,
              field: 'voter_likelihood',
            },
          })
        expect(current.value).toBe('likely')
      })

      it('no writes an unlikely voter_likelihood event', async () => {
        const target = await recordWillVote('no')

        const event = await service.prisma.contactStatusEvent.findFirstOrThrow({
          where: { organizationSlug: orgSlug, personId: target.personId },
        })
        expect(event).toMatchObject({
          toValue: 'unlikely',
          source: 'door_knock',
        })
      })

      it('unsure writes no status event', async () => {
        const target = await recordWillVote('unsure')

        const events = await service.prisma.contactStatusEvent.findMany({
          where: { organizationSlug: orgSlug, personId: target.personId },
        })
        expect(events).toHaveLength(0)
        const current = await service.prisma.contactCurrentStatus.findFirst({
          where: {
            organizationSlug: orgSlug,
            personId: target.personId,
            field: 'voter_likelihood',
          },
        })
        expect(current).toBeNull()
      })

      // Proves the ContactStatusService no-op (not just the trivial
      // fromValue===toValue skip): sourceId is keyed to the physical knock,
      // so even a corrected answer on the same clientKey can't create a
      // second event — an accepted limitation, not a re-derivation of
      // "latest wins".
      it('replaying the same clientKey with a changed answer still writes no duplicate event', async () => {
        const target = await knockAndGetTarget()

        const first = await record({
          stopTargetId: target.id,
          clientKey: CLIENT_KEY,
          outcome: 'answered',
          willVote: 'yes',
        })
        const corrected = await record({
          stopTargetId: target.id,
          clientKey: CLIENT_KEY,
          outcome: 'answered',
          willVote: 'no',
        })

        expect(first.status).toBe(201)
        expect(corrected.status).toBe(201)
        const events = await service.prisma.contactStatusEvent.findMany({
          where: { organizationSlug: orgSlug, personId: target.personId },
        })
        expect(events).toHaveLength(1)
        expect(events[0]).toMatchObject({ toValue: 'likely' })
        const current =
          await service.prisma.contactCurrentStatus.findFirstOrThrow({
            where: {
              organizationSlug: orgSlug,
              personId: target.personId,
              field: 'voter_likelihood',
            },
          })
        expect(current.value).toBe('likely')
      })

      it('does not write a voter_likelihood event for an eo- (Serve) organization', async () => {
        const { slug: eoSlug, filterId, headers } = await serveOrg('willvote')
        await service.client.post(
          '/v1/door-knocking/serve/turfs',
          {
            voterFileFilterId: filterId,
            name: 'EO willVote turf',
            color: '#3355ff',
            geoPoly: GEO_POLY,
            mode: 'walk',
            loop: false,
          },
          headers,
        )
        const eoTarget =
          await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
            orderBy: { id: 'asc' },
          })

        const res = await service.client.post(
          '/v1/door-knocking/interactions',
          {
            stopTargetId: eoTarget.id,
            clientKey: CLIENT_KEY,
            outcome: 'answered',
            willVote: 'yes',
          },
          { headers: { 'x-organization-slug': eoSlug } },
        )

        expect(res.status).toBe(201)
        const events = await service.prisma.contactStatusEvent.findMany({
          where: { organizationSlug: eoSlug },
        })
        expect(events).toHaveLength(0)
      })
    })
    describe('do-not-knock', () => {
      const setDoNotKnock = (body: Record<string, unknown>) =>
        service.client.post('/v1/door-knocking/do-not-knock', body, {
          ...orgHeaders(),
          validateStatus: () => true,
        })

      // knockAndGetTarget drops the turf on the floor; the frozen-route
      // assertion needs it back.
      const knockAndGetTurfAndTarget = async () => {
        const turf = await createTurf()
        const target =
          await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
            orderBy: { id: 'asc' },
          })
        return { turf, target }
      }

      // stubVendors already replaced evaluate with a spy; read the last call
      // rather than the first, since building the fixture knocks once too.
      const lastEvaluateArg = () => {
        const { evaluate } = service.app.get(DoorKnockingPeopleApiService)
        const { calls } = (evaluate as unknown as ReturnType<typeof vi.fn>).mock
        return calls.at(-1)?.[0] as Record<string, unknown> | undefined
      }

      const currentFor = (personId: string) =>
        service.prisma.contactCurrentStatus.findFirst({
          where: {
            organizationSlug: orgSlug,
            personId,
            field: 'do_not_knock',
          },
        })

      it('flags a person, attributing it to the user who tapped it', async () => {
        const target = await knockAndGetTarget()

        const res = await setDoNotKnock({
          stopTargetId: target.id,
          value: 'active',
        })

        expect(res.status).toBe(201)
        expect(res.data).toEqual({
          personId: target.personId,
          doNotKnock: true,
        })

        const event = await service.prisma.contactStatusEvent.findFirstOrThrow({
          where: {
            organizationSlug: orgSlug,
            personId: target.personId,
            field: 'do_not_knock',
          },
        })
        expect(event).toMatchObject({
          fromValue: 'cleared',
          toValue: 'active',
          source: 'door_knock',
          // A person pressed a button, so unlike the willVote-derived events
          // above this one has an actor and no idempotency key.
          actorUserId: service.user.id,
          sourceId: null,
        })
        expect((await currentFor(target.personId))?.value).toBe('active')
      })

      // Reversal is the whole reason `cleared` is a value rather than a
      // deleted row: the log has to answer who lifted it and when.
      it('records the reversal rather than erasing the flag', async () => {
        const target = await knockAndGetTarget()
        await setDoNotKnock({ stopTargetId: target.id, value: 'active' })

        const res = await setDoNotKnock({
          stopTargetId: target.id,
          value: 'cleared',
        })

        expect(res.status).toBe(201)
        expect(res.data).toEqual({
          personId: target.personId,
          doNotKnock: false,
        })

        const events = await service.prisma.contactStatusEvent.findMany({
          where: {
            organizationSlug: orgSlug,
            personId: target.personId,
            field: 'do_not_knock',
          },
          orderBy: { createdAt: 'asc' },
        })
        expect(events.map((e) => [e.fromValue, e.toValue])).toEqual([
          ['cleared', 'active'],
          ['active', 'cleared'],
        ])
        expect((await currentFor(target.personId))?.value).toBe('cleared')
      })

      // The seed is `cleared`, so this is a no-op rather than a logged
      // transition that never happened.
      it('writes nothing when clearing a person who was never flagged', async () => {
        const target = await knockAndGetTarget()

        const res = await setDoNotKnock({
          stopTargetId: target.id,
          value: 'cleared',
        })

        expect(res.status).toBe(201)
        expect(res.data).toEqual({
          personId: target.personId,
          doNotKnock: false,
        })
        expect(
          await service.prisma.contactStatusEvent.findMany({
            where: { organizationSlug: orgSlug, field: 'do_not_knock' },
          }),
        ).toHaveLength(0)
      })

      // Holding a stopTargetId proves nothing on its own; resolving it under
      // the caller's org is the authorization.
      it('404s on a stop target belonging to another org', async () => {
        const target = await knockAndGetTarget()
        const otherSlug = `campaign-dk-other-${Date.now()}`
        await service.prisma.organization.create({
          data: {
            slug: otherSlug,
            ownerId: service.user.id,
            overrideDistrictId: DISTRICT_ID,
          },
        })

        const res = await service.client.post(
          '/v1/door-knocking/do-not-knock',
          { stopTargetId: target.id, value: 'active' },
          {
            headers: { 'x-organization-slug': otherSlug },
            validateStatus: () => true,
          },
        )

        expect(res.status).toBe(404)
        expect(await currentFor(target.personId)).toBeNull()
      })

      it('rejects a value outside the vocabulary', async () => {
        const target = await knockAndGetTarget()

        const res = await setDoNotKnock({
          stopTargetId: target.id,
          value: 'maybe',
        })

        expect(res.status).toBe(400)
      })

      // Suppression happens at evaluation, which a frozen route has already
      // passed, so the walk view has to read the flag live instead.
      it('marks a flagged person on an already-frozen route', async () => {
        const { turf, target } = await knockAndGetTurfAndTarget()
        await setDoNotKnock({ stopTargetId: target.id, value: 'active' })

        const res = await service.client.get(
          `/v1/door-knocking/turfs/${turf.id}/route`,
          { ...orgHeaders(), validateStatus: () => true },
        )

        expect(res.status).toBe(200)
        const targets = (
          res.data.stops as Array<{
            addresses: Array<{
              targets: Array<{ personId: string; doNotKnock: boolean }>
            }>
          }>
        )
          .flatMap((s) => s.addresses)
          .flatMap((a) => a.targets)
        expect(
          targets.find((t) => t.personId === target.personId)?.doNotKnock,
        ).toBe(true)
        // Everyone else on the same route is untouched.
        expect(
          targets
            .filter((t) => t.personId !== target.personId)
            .every((t) => t.doNotKnock === false),
        ).toBe(true)
      })

      // The point of the whole feature: the next list must not contain them.
      it('keeps flagged people out of a newly built route', async () => {
        const target = await knockAndGetTarget()
        await setDoNotKnock({ stopTargetId: target.id, value: 'active' })

        await createTurf('Second turf')

        expect(lastEvaluateArg()).toMatchObject({
          excludePersonIds: [target.personId],
        })
      })

      // The empty case is asserted against the DTO the adapter actually builds,
      // in doorKnockingPeopleApi.service.test.ts. Spying here sees only what
      // this route handed the adapter, which is the value under test's input
      // rather than its output.
    })
    describe('not-a-voter', () => {
      const setNotAVoter = (body: Record<string, unknown>) =>
        service.client.post('/v1/door-knocking/not-a-voter', body, {
          ...orgHeaders(),
          validateStatus: () => true,
        })

      const setDoNotKnock = (body: Record<string, unknown>) =>
        service.client.post('/v1/door-knocking/do-not-knock', body, {
          ...orgHeaders(),
          validateStatus: () => true,
        })

      const knockAndGetTurfAndTargets = async () => {
        const turf = await createTurf()
        const targets = await service.prisma.doorKnockingStopTarget.findMany({
          orderBy: { id: 'asc' },
        })
        return { turf, targets }
      }

      const lastEvaluateArg = () => {
        const { evaluate } = service.app.get(DoorKnockingPeopleApiService)
        const { calls } = (evaluate as unknown as ReturnType<typeof vi.fn>).mock
        return calls.at(-1)?.[0] as Record<string, unknown> | undefined
      }

      const currentFor = (personId: string) =>
        service.prisma.contactCurrentStatus.findFirst({
          where: {
            organizationSlug: orgSlug,
            personId,
            field: 'not_a_voter',
          },
        })

      const eventsFor = (personId: string) =>
        service.prisma.contactStatusEvent.findMany({
          where: {
            organizationSlug: orgSlug,
            personId,
            field: 'not_a_voter',
          },
          orderBy: { createdAt: 'asc' },
        })

      it('records the reason, attributing it to the user who tapped it', async () => {
        const target = await knockAndGetTarget()

        const res = await setNotAVoter({
          stopTargetId: target.id,
          value: 'moved',
        })

        expect(res.status).toBe(201)
        expect(res.data).toEqual({
          personId: target.personId,
          notAVoterReason: 'moved',
        })

        const [event] = await eventsFor(target.personId)
        expect(event).toMatchObject({
          fromValue: 'cleared',
          toValue: 'moved',
          source: 'door_knock',
          // A person pressed a button, so it has an actor and no idempotency
          // key — a correction on a later visit has to be able to reach this.
          actorUserId: service.user.id,
          sourceId: null,
        })
        expect((await currentFor(target.personId))?.value).toBe('moved')
      })

      // Nothing is removed: the whole point of recording a reason instead of
      // acting on the prototype's phrasing. The person stays on the frozen
      // route, keeps their stop target, and keeps whatever was logged at the
      // door before.
      it('leaves the frozen route and the interaction history intact', async () => {
        const target = await knockAndGetTarget()
        expect(
          (
            await record({
              stopTargetId: target.id,
              clientKey: CLIENT_KEY,
              outcome: 'not_a_voter',
            })
          ).status,
        ).toBe(201)

        await setNotAVoter({ stopTargetId: target.id, value: 'deceased' })

        expect(
          await service.prisma.doorKnockingStopTarget.findUnique({
            where: { id: target.id },
          }),
        ).not.toBeNull()
        expect(
          await service.prisma.contactInteractionDoorKnock.count({
            where: { organizationSlug: orgSlug, personId: target.personId },
          }),
        ).toBe(1)
      })

      // The two answers are exclusive, so the second replaces the first rather
      // than sitting beside it — the reason they share one field.
      it('replaces one reason with the other, recording the correction', async () => {
        const target = await knockAndGetTarget()
        await setNotAVoter({ stopTargetId: target.id, value: 'moved' })

        const res = await setNotAVoter({
          stopTargetId: target.id,
          value: 'deceased',
        })

        expect(res.data).toEqual({
          personId: target.personId,
          notAVoterReason: 'deceased',
        })
        expect(
          (await eventsFor(target.personId)).map((e) => [
            e.fromValue,
            e.toValue,
          ]),
        ).toEqual([
          ['cleared', 'moved'],
          ['moved', 'deceased'],
        ])
        expect((await currentFor(target.personId))?.value).toBe('deceased')
      })

      // A mis-tapped 'deceased' is the worst mistake here and the most
      // foreseeable one. Lifting it is recorded rather than erased, so "who
      // un-flagged a dead person, and when" still has an answer.
      it('records the reversal rather than erasing the flag', async () => {
        const target = await knockAndGetTarget()
        await setNotAVoter({ stopTargetId: target.id, value: 'deceased' })

        const res = await setNotAVoter({
          stopTargetId: target.id,
          value: 'cleared',
        })

        expect(res.status).toBe(201)
        // No reason left to render: `cleared` comes back as an absent key.
        expect(res.data).toEqual({ personId: target.personId })
        expect(
          (await eventsFor(target.personId)).map((e) => [
            e.fromValue,
            e.toValue,
          ]),
        ).toEqual([
          ['cleared', 'deceased'],
          ['deceased', 'cleared'],
        ])
        expect((await currentFor(target.personId))?.value).toBe('cleared')
      })

      // The seed is `cleared`, so this is a no-op rather than a logged
      // transition that never happened.
      it('writes nothing when clearing a person who was never flagged', async () => {
        const target = await knockAndGetTarget()

        const res = await setNotAVoter({
          stopTargetId: target.id,
          value: 'cleared',
        })

        expect(res.status).toBe(201)
        expect(res.data).toEqual({ personId: target.personId })
        expect(await eventsFor(target.personId)).toHaveLength(0)
      })

      it('404s on a stop target belonging to another org', async () => {
        const target = await knockAndGetTarget()
        const otherSlug = `campaign-nav-other-${Date.now()}`
        await service.prisma.organization.create({
          data: {
            slug: otherSlug,
            ownerId: service.user.id,
            overrideDistrictId: DISTRICT_ID,
          },
        })

        const res = await service.client.post(
          '/v1/door-knocking/not-a-voter',
          { stopTargetId: target.id, value: 'moved' },
          {
            headers: { 'x-organization-slug': otherSlug },
            validateStatus: () => true,
          },
        )

        expect(res.status).toBe(404)
        expect(await currentFor(target.personId)).toBeNull()
      })

      it('rejects a value outside the vocabulary', async () => {
        const target = await knockAndGetTarget()

        const res = await setNotAVoter({
          stopTargetId: target.id,
          value: 'jailed',
        })

        expect(res.status).toBe(400)
      })

      // Suppression happens at evaluation, which a frozen route has already
      // passed, so the walk view reads the reason live — and gets the reason
      // rather than a boolean, because "moved away" and "deceased" call for
      // very different tone at a door the rest of the household still lives at.
      it('marks a flagged person on an already-frozen route', async () => {
        const { turf, targets } = await knockAndGetTurfAndTargets()
        const flagged = targets[0]!
        await setNotAVoter({ stopTargetId: flagged.id, value: 'deceased' })

        const res = await service.client.get(
          `/v1/door-knocking/turfs/${turf.id}/route`,
          { ...orgHeaders(), validateStatus: () => true },
        )

        expect(res.status).toBe(200)
        const served = (
          res.data.stops as Array<{
            addresses: Array<{
              targets: Array<{ personId: string; notAVoterReason?: string }>
            }>
          }>
        )
          .flatMap((s) => s.addresses)
          .flatMap((a) => a.targets)
        // Still on the route — the paper list in someone's hand cannot change.
        expect(served).toHaveLength(4)
        expect(
          served.find((t) => t.personId === flagged.personId)?.notAVoterReason,
        ).toBe('deceased')
        expect(
          served
            .filter((t) => t.personId !== flagged.personId)
            .every((t) => t.notAVoterReason === undefined),
        ).toBe(true)
      })

      // The point of the feature, and the do-not-knock trap: this turf's saved
      // list carries no filters at all, which is exactly the case where an
      // `idOverrides`-shaped exclusion would contribute nothing. Both reasons
      // suppress, and a person who is also do-not-knock appears once.
      it('keeps flagged people out of a fresh evaluation, filters or not', async () => {
        const { targets } = await knockAndGetTurfAndTargets()
        const [moved, deceased, alsoDoNotKnock] = targets
        await setNotAVoter({ stopTargetId: moved!.id, value: 'moved' })
        await setNotAVoter({ stopTargetId: deceased!.id, value: 'deceased' })
        await setNotAVoter({
          stopTargetId: alsoDoNotKnock!.id,
          value: 'deceased',
        })
        await setDoNotKnock({
          stopTargetId: alsoDoNotKnock!.id,
          value: 'active',
        })

        await createTurf('Second turf')

        const evaluateArg = lastEvaluateArg()
        // The saved list is bare, so nothing rides the filter-borne slots —
        // the SQL half of that trap is asserted in
        // voterDoorKnocking.service.test.ts.
        expect(
          (evaluateArg?.filters as Record<string, unknown> | undefined)?.id,
        ).toBeUndefined()
        const excluded = evaluateArg?.excludePersonIds as string[]
        expect([...excluded].sort()).toEqual(
          [
            moved!.personId,
            deceased!.personId,
            alsoDoNotKnock!.personId,
          ].sort(),
        )
      })

      // A cleared flag stops suppressing, which is what makes the reversal
      // more than an audit entry.
      it('stops suppressing once the flag is cleared', async () => {
        const target = await knockAndGetTarget()
        await setNotAVoter({ stopTargetId: target.id, value: 'moved' })
        await setNotAVoter({ stopTargetId: target.id, value: 'cleared' })

        await createTurf('Reinstated turf')

        expect(lastEvaluateArg()?.excludePersonIds).toEqual([])
      })
    })
  })
  describe('pack', () => {
    const packBytes = Buffer.from([1, 2, 3, 4])

    // Reads the streaming envelope: magic, then frames, and returns the
    // payload of the pack frame. Mirrors the webapp's packDecoder.
    const unwrapPack = (body: Buffer) => {
      expect(body.subarray(0, PACK_STREAM_MAGIC_BYTES).toString('ascii')).toBe(
        PACK_STREAM_MAGIC,
      )
      let offset = PACK_STREAM_MAGIC_BYTES
      while (offset + PACK_STREAM_FRAME_HEADER_BYTES <= body.byteLength) {
        const kind = body.readUInt32LE(offset)
        const payloadBytes = body.readUInt32LE(offset + 4)
        const start = offset + PACK_STREAM_FRAME_HEADER_BYTES
        if (kind === PACK_STREAM_FRAME_KINDS.pack) {
          return body.subarray(start, start + payloadBytes)
        }
        offset =
          start +
          Math.ceil(payloadBytes / PACK_STREAM_ALIGNMENT) *
            PACK_STREAM_ALIGNMENT
      }
      throw new Error('no pack frame in the response')
    }

    it('proxies the binary and threads both campaign planes', async () => {
      const personId = '77777777-1111-1111-1111-111111111111'
      await service.prisma.contactInteractionDoorKnock.create({
        data: {
          organizationSlug: orgSlug,
          personId,
          occurredAt: new Date('2026-07-10T10:00:00Z'),
          outcome: 'answered',
          supportAnswer: 'supporter',
        },
      })
      let packRequest: DoorKnockingPackRequest | undefined
      vi.spyOn(
        service.app.get(DoorKnockingPeopleApiService),
        'pack',
      ).mockImplementation((request: DoorKnockingPackRequest) => {
        packRequest = request
        return Promise.resolve(packBytes)
      })

      const res = await service.client.get('/v1/door-knocking/pack', {
        ...orgHeaders(),
        responseType: 'arraybuffer',
        validateStatus: () => true,
      })

      expect(res.status).toBe(200)
      expect(res.headers['content-type']).toContain('application/octet-stream')
      expect(unwrapPack(Buffer.from(res.data as ArrayBuffer))).toEqual(
        packBytes,
      )
      expect(packRequest?.knockStatuses).toEqual([
        { personId, status: 'supporter' },
      ])
      // The same knock, counted by the OTHER campaign plane. Both are read in
      // gp-api and shipped with the request, so the district scan below stays
      // a pure function of districtId.
      expect(packRequest?.contactsMade).toEqual([{ personId, bucket: 1 }])
      expect(packRequest?.districtId).toBe(DISTRICT_ID)
    })

    // The pin and the row a tap later are two derivations of one history, and
    // they have to agree. Both prefer the newest ANSWER-bearing row over a
    // newer row without one — a later "not home" is a failed re-attempt, not a
    // retraction — and the pack used to take the newest row outright, which
    // showed a returned-to Serve door as `not_home` on the map while the walk
    // still read `needs_follow_up`.
    it('colors a pin from the newest answer, not the newest knock', async () => {
      const personId = '77777777-2222-2222-2222-222222222222'
      await service.prisma.contactInteractionDoorKnock.createMany({
        data: [
          {
            organizationSlug: orgSlug,
            personId,
            occurredAt: new Date('2026-07-10T10:00:00Z'),
            outcome: 'answered' as const,
            followUp: 'yes' as const,
          },
          {
            organizationSlug: orgSlug,
            personId,
            occurredAt: new Date('2026-07-11T10:00:00Z'),
            outcome: 'not_home' as const,
          },
        ],
      })
      let packRequest: DoorKnockingPackRequest | undefined
      vi.spyOn(
        service.app.get(DoorKnockingPeopleApiService),
        'pack',
      ).mockImplementation((request: DoorKnockingPackRequest) => {
        packRequest = request
        return Promise.resolve(packBytes)
      })

      await service.client.get('/v1/door-knocking/pack', {
        ...orgHeaders(),
        responseType: 'arraybuffer',
        validateStatus: () => true,
      })

      expect(packRequest?.knockStatuses).toEqual([
        { personId, status: 'needs_follow_up' },
      ])
    })

    // Absent, not empty: an empty array is an organization that has contacted
    // nobody, which the map CAN shade. This org has contacted somebody and
    // gp-api simply could not describe them all, which it must not silently
    // render as "nobody has been contacted".
    it('omits the contacts-made plane past the cap rather than truncating', async () => {
      await service.prisma.contactInteractionDoorKnock.createMany({
        data: ['a', 'b', 'c'].map((seed) => ({
          organizationSlug: orgSlug,
          personId: `7777777${seed === 'a' ? 1 : seed === 'b' ? 2 : 3}-1111-1111-1111-111111111111`,
          occurredAt: new Date('2026-07-10T10:00:00Z'),
          outcome: 'answered' as const,
        })),
      })
      vi.spyOn(
        service.app.get(ContactsMadeResolutionService),
        'contactsMadeBuckets',
      ).mockResolvedValue(null)
      let packRequest: DoorKnockingPackRequest | undefined
      vi.spyOn(
        service.app.get(DoorKnockingPeopleApiService),
        'pack',
      ).mockImplementation((request: DoorKnockingPackRequest) => {
        packRequest = request
        return Promise.resolve(packBytes)
      })

      await service.client.get('/v1/door-knocking/pack', {
        ...orgHeaders(),
        responseType: 'arraybuffer',
        validateStatus: () => true,
      })

      expect(packRequest).toBeDefined()
      expect(packRequest?.contactsMade).toBeUndefined()
    })

    // The production defect, at the wire: the route used to await the whole
    // build before sending anything, so the socket stayed idle for the length
    // of a district scan and the gateway killed it at 120s with no status
    // written. With the build held open below, a route that still buffered
    // would never send headers and this request would never resolve.
    it('sends the response head before the build has finished', async () => {
      let finishBuild: (pack: Buffer) => void = () => undefined
      let buildSettled = false
      let startBuild: () => void = () => undefined
      const buildStarted = new Promise<void>((resolve) => {
        startBuild = resolve
      })
      const packSpy = vi
        .spyOn(service.app.get(DoorKnockingPeopleApiService), 'pack')
        .mockImplementation(
          () =>
            new Promise<Buffer>((resolve) => {
              finishBuild = (pack) => {
                buildSettled = true
                resolve(pack)
              }
              startBuild()
            }),
        )
      // Until finishBuild runs this mock never settles, so an assertion that
      // throws before it would leave the mock in place for the rest of the
      // file — one app is booted per file, and clearMocks only clears calls,
      // not implementations. Restoring on finish rather than at the end of the
      // body keeps a failure here from hanging the later gated-route walk.
      onTestFinished(() => packSpy.mockRestore())

      const res = await service.client.get('/v1/door-knocking/pack', {
        ...orgHeaders(),
        responseType: 'stream',
        validateStatus: () => true,
      })
      const body = res.data as Readable
      const chunks: Buffer[] = []
      const firstChunk = new Promise<void>((resolve) =>
        body.on('data', (chunk: Buffer) => {
          chunks.push(chunk)
          resolve()
        }),
      )
      const ended = new Promise<void>((resolve) =>
        body.once('end', () => resolve()),
      )

      expect(res.status).toBe(200)
      await firstChunk
      expect(buildSettled).toBe(false)
      expect(
        chunks[0]?.subarray(0, PACK_STREAM_MAGIC_BYTES).toString('ascii'),
      ).toBe(PACK_STREAM_MAGIC)

      // The head lands ahead of the people-db call, not just ahead of its
      // result, so wait for the build to actually be in flight before
      // releasing it. Resolved from inside the call rather than polled for:
      // the two interaction reads in front of it are Postgres round trips,
      // which on a loaded runner outlast vi.waitFor's 1s default.
      await buildStarted
      finishBuild(packBytes)
      await ended
      expect(unwrapPack(Buffer.concat(chunks))).toEqual(packBytes)
    })

    // A build that dies after the head is out cannot be an HTTP error, so the
    // envelope has to carry the failure instead — otherwise the browser reads
    // a truncated 200 as an empty district.
    it('carries a post-head build failure as an error frame', async () => {
      vi.spyOn(
        service.app.get(DoorKnockingPeopleApiService),
        'pack',
      ).mockRejectedValue(new Error('people-db is down'))

      const res = await service.client.get('/v1/door-knocking/pack', {
        ...orgHeaders(),
        responseType: 'arraybuffer',
        validateStatus: () => true,
      })

      expect(res.status).toBe(200)
      const body = Buffer.from(res.data as ArrayBuffer)
      expect(() => unwrapPack(body)).toThrow('no pack frame')
      expect(body.readUInt32LE(PACK_STREAM_MAGIC_BYTES)).toBe(
        PACK_STREAM_FRAME_KINDS.error,
      )
    })

    // A statewide district is refused the same way every time it is opened,
    // so paging on it would page on a known limit, not an incident.
    it('refuses a district over the pack limit without paging', async () => {
      vi.spyOn(
        service.app.get(DoorKnockingPeopleApiService),
        'pack',
      ).mockRejectedValue(new VoterPackTooLargeError(21_515_109))
      const { logger } = service.app.get(DoorKnockingPackService)
      const error = vi.spyOn(logger, 'error')
      const warn = vi.spyOn(logger, 'warn')

      const res = await service.client.get('/v1/door-knocking/pack', {
        ...orgHeaders(),
        responseType: 'arraybuffer',
        validateStatus: () => true,
      })

      expect(res.status).toBe(200)
      expect(
        Buffer.from(res.data as ArrayBuffer).readUInt32LE(
          PACK_STREAM_MAGIC_BYTES,
        ),
      ).toBe(PACK_STREAM_FRAME_KINDS.error)
      expect(error).not.toHaveBeenCalledWith(
        expect.objectContaining({ event: PACK_BUILD_FAILED_EVENT }),
        expect.anything(),
      )
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ rows: 21_515_109 }),
        expect.any(String),
      )
    })

    // Cancellation is wired to the response stream's `close`, which assumes
    // Fastify destroys the stream it is sending when the client goes away. It
    // does, but that is a fact about the adapter rather than about this code,
    // so it is pinned here: without it the district scan outlives the browser
    // and the next attempt contends with a build nobody is waiting for.
    it('aborts the build when the client hangs up', async () => {
      let startBuild: (signal?: AbortSignal) => void = () => undefined
      const buildStarted = new Promise<AbortSignal | undefined>((resolve) => {
        startBuild = resolve
      })
      const packSpy = vi
        .spyOn(service.app.get(DoorKnockingPeopleApiService), 'pack')
        .mockImplementation((_request, _dataset, signal) => {
          startBuild(signal)
          return new Promise<Buffer>(() => undefined)
        })
      // Restored on finish rather than at the end of the body: this build
      // never resolves, so an assertion that throws first would leave the mock
      // in place, and the later test that walks every gated route would hang
      // on the pack route until its own 30s timeout.
      onTestFinished(() => packSpy.mockRestore())

      const abort = new AbortController()
      // Same reason as the restore above: the build behind this request never
      // resolves, so an assertion that throws before the abort below would
      // leave the response open and the suite's teardown would then blow its
      // own hook timeout waiting for the app to close. Aborting twice is a
      // no-op on the happy path.
      onTestFinished(() => abort.abort())
      const res = await service.client.get('/v1/door-knocking/pack', {
        ...orgHeaders(),
        responseType: 'stream',
        signal: abort.signal,
        validateStatus: () => true,
      })
      await new Promise<void>((resolve) =>
        (res.data as Readable).once('data', () => resolve()),
      )
      // The head is pushed before the build starts, so the first chunk above
      // says nothing about the build being in flight. What separates the two is
      // the interaction reads, which a loaded runner does not reliably finish
      // inside vi.waitFor's 1s default — so this waits on the call itself.
      const buildSignal = await buildStarted
      expect(buildSignal).toBeDefined()

      abort.abort()

      // Driven by the response stream's `close`, so it lands a socket teardown
      // later rather than on the next tick. Awaiting the event keeps that off
      // a polling deadline too.
      await new Promise<void>((resolve) => {
        if (buildSignal?.aborted) return resolve()
        buildSignal?.addEventListener('abort', () => resolve(), { once: true })
      })
      expect(buildSignal?.aborted).toBe(true)
    })

    // The 2026-09-30 page: an organization with no office and no district
    // override asked for its map, the resolve failed in under a millisecond,
    // and because it ran INSIDE the build the answer had to be an error frame
    // under a 200 — which is the mid-response build-failure alert, for a
    // request that was never answerable. Eligibility is decidable about the
    // request, so it belongs in front of the envelope, and this pins the
    // ordering at the wire: a status the client can act on, and no bytes.
    it('refuses an organization with no district before writing anything', async () => {
      const suffix = Date.now()
      const slug = `campaign-dk-nodistrict-${suffix}`
      await service.prisma.organization.create({
        data: { slug, ownerId: service.user.id },
      })
      // Pro, so the refusal below can only be the missing district.
      await service.prisma.campaign.create({
        data: {
          userId: service.user.id,
          slug: `dk-campaign-nodistrict-${suffix}`,
          organizationSlug: slug,
          isPro: true,
        },
      })
      const packSpy = vi.spyOn(
        service.app.get(DoorKnockingPeopleApiService),
        'pack',
      )

      const res = await service.client.get('/v1/door-knocking/pack', {
        headers: { 'x-organization-slug': slug },
        responseType: 'arraybuffer',
        validateStatus: () => true,
      })

      expect(res.status).toBe(400)
      // Not a truncated 200: the envelope never opened, so the decoder is never
      // handed a response whose only frame is an error.
      expect(
        Buffer.from(res.data as ArrayBuffer).toString('ascii'),
      ).not.toContain(PACK_STREAM_MAGIC)
      expect(packSpy).not.toHaveBeenCalled()
    })
  })

  // The knock's own evaluation, run without the vendor call, so the
  // draw step can name the doors before anything is bought.
  describe('address preview', () => {
    const previewOpts = () => ({ ...orgHeaders(), validateStatus: () => true })

    const preview = (body: Record<string, unknown> = {}) =>
      service.client.post(
        '/v1/door-knocking/address-preview',
        { geoPoly: GEO_POLY, filters: {}, ...body },
        previewOpts(),
      )

    const lastEvaluateArg = () => {
      const { evaluate } = service.app.get(DoorKnockingPeopleApiService)
      const { calls } = (evaluate as unknown as ReturnType<typeof vi.fn>).mock
      return calls.at(-1)?.[0] as Record<string, unknown> | undefined
    }

    // A second unit at the first building's coordinate: one stop the router
    // visits, two doors a canvasser knocks. The whole reason the preview
    // reports stops and doors as different numbers.
    const OTHER_UNIT_KEY = '1200|W|ELM|ST||4A|62704'

    it('lists unit addresses by stop, on the counts the freeze would produce', async () => {
      stubVendors({
        people: [
          person(1, 41.9, -87.65, PIPED_KEY),
          person(2, 41.9, -87.65, PIPED_KEY),
          person(3, 41.9, -87.65, OTHER_UNIT_KEY),
          person(4, 41.901, -87.651),
          bboxOnlyPerson,
        ],
      })

      const res = await preview()

      expect(res.status).toBe(201)
      // Two coordinates survive the ray-cast — the bbox-only person is
      // dropped, so neither their stop nor their door is counted anywhere.
      // Addresses render through the same helper the frozen route uses, so
      // the door previewed here and the door walked later read identically.
      expect(res.data).toEqual({
        stops: 2,
        doors: 3,
        people: 4,
        locations: [
          {
            doors: [
              { address: '1200 W ELM ST Apt 3B', people: 2 },
              { address: '1200 W ELM ST Apt 4A', people: 1 },
            ],
          },
          { doors: [{ address: 'KEY-4', people: 1 }] },
        ],
        audienceEmpty: false,
      })
    })

    // The file's AddressLine already ends in the unit, so appending
    // ApartmentNum to it printed the apartment twice — "205 BENTON DR APT 8309
    // Apt 8309". The casing half matters for the same reason the whole helper
    // is shared: this panel is the preview of a list the walk view will spell
    // in title case, and one house shown two ways reads as two.
    it('says a unit once, in the casing the walk view will use', async () => {
      const at = (index: number, apartment: string) => ({
        ...person(
          index,
          41.9,
          -87.65,
          `205 BENTON DR APT ${apartment}|${apartment}|37013`,
        ),
        displayAddress: `205 Benton Dr Apt ${apartment}`,
      })
      stubVendors({ people: [at(1, '8309'), at(3, '13205')] })

      const res = await preview()

      expect(res.data.locations).toEqual([
        {
          doors: [
            { address: '205 Benton Dr Apt 13205', people: 1 },
            { address: '205 Benton Dr Apt 8309', people: 1 },
          ],
        },
      ])
    })

    // A shape drawn over nothing is an ordinary moment in drawing, not a
    // failure — the create 400s here because it is committing a turf.
    it('answers an empty shape with zeros instead of the create 400', async () => {
      stubVendors({ people: [] })

      const res = await preview()

      expect(res.status).toBe(201)
      expect(res.data).toEqual({
        stops: 0,
        doors: 0,
        people: 0,
        locations: [],
        // The audience is real; the ring just missed it. Moving the boundary
        // is the fix, so this is the case that must NOT be flagged.
        audienceEmpty: false,
      })
    })

    // Same zeros, different cause — and the preview used to return them
    // identically, which is the create's two-messages-in-one bug wearing
    // another hat. No boundary rescues this one.
    it('distinguishes an empty audience from a shape that caught nobody', async () => {
      stubVendors()

      // No interaction rows exist, so nobody derives to 'supporter' and the
      // draft resolves to an empty id set — regardless of the ring, which is
      // the same ring every other test here draws people inside of.
      const res = await preview({ filters: { supportStatus: ['supporter'] } })

      expect(res.status).toBe(201)
      expect(res.data).toMatchObject({ stops: 0, audienceEmpty: true })
    })

    it('asks evaluation to drop the org suppressed people', async () => {
      await createTurf()
      const target =
        await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
          orderBy: { id: 'asc' },
        })
      await service.client.post(
        '/v1/door-knocking/do-not-knock',
        { stopTargetId: target.id, value: 'active' },
        previewOpts(),
      )

      expect((await preview()).status).toBe(201)

      // The exclusion is a WHERE clause, and its SQL half is asserted in
      // voterDoorKnocking.service.test.ts; what matters here is that the
      // preview asks for it at all. A door whose every resident is flagged
      // therefore has nobody to evaluate and never reaches the list — the
      // route built from this shape would not contain it either.
      expect(lastEvaluateArg()).toMatchObject({
        excludePersonIds: [target.personId],
      })
    })

    // The saved list is resolved through the identical three steps the create
    // transaction runs, so a draft carrying activity conditions previews the
    // audience it will freeze rather than the one
    // convertVoterFileFilterToFilters alone would produce.
    it('resolves the draft filters and bounds the scan by the ring bbox', async () => {
      stubVendors()

      expect((await preview({ filters: { partyDemocrat: true } })).status).toBe(
        201,
      )

      const arg = lastEvaluateArg()
      expect(arg?.districtId).toBe(DISTRICT_ID)
      expect(arg?.bbox).toEqual({
        minLat: 41.89,
        maxLat: 41.91,
        minLng: -87.66,
        maxLng: -87.64,
      })
    })

    // A list's boundary is frozen member rows the draft cannot carry. The
    // create resolves them off the list, so a preview sent the bare draft
    // counted doors the save then refused as an empty turf.
    it('narrows by a picked list the way the create does', async () => {
      const bounded = await service.prisma.voterFileFilter.create({
        data: {
          organizationSlug: orgSlug,
          name: 'Bounded',
          geoPoly: GEO_POLY,
          geoMembersResolvedAt: new Date(),
        },
      })

      const res = await preview({ voterFileFilterId: bounded.id })

      expect(res.status).toBe(201)
      expect(res.data).toMatchObject({ stops: 0, audienceEmpty: true })
    })

    it('refuses a list from another organization', async () => {
      await service.prisma.organization.create({
        data: { slug: 'someone-else', ownerId: service.user.id },
      })
      const foreign = await service.prisma.voterFileFilter.create({
        data: { organizationSlug: 'someone-else', name: 'not yours' },
      })
      const evaluateCalls = () => {
        const { evaluate } = service.app.get(DoorKnockingPeopleApiService)
        return (evaluate as unknown as ReturnType<typeof vi.fn>).mock.calls
          .length
      }
      const before = evaluateCalls()

      const res = await preview({ voterFileFilterId: foreign.id })

      expect(res.status).toBe(404)
      expect(evaluateCalls()).toBe(before)
    })

    it('spends no vendor credit and freezes nothing', async () => {
      const fetchSpy = stubVendors()

      expect((await preview()).status).toBe(201)

      expect(
        fetchSpy.mock.calls.filter(([url]) =>
          String(url).includes('routeplanner'),
        ),
      ).toHaveLength(0)
      expect(await service.prisma.doorKnockingRoute.count()).toBe(0)
      expect(await service.prisma.doorKnockingStop.count()).toBe(0)
      expect(await service.prisma.doorKnockingRoutePlannerSpend.count()).toBe(0)
    })

    // The counts are the draw step's only figures once a preview exists, so
    // the cap must bound what is materialized without bounding what is
    // reported — a shape the candidate has to shrink still has to say by how
    // much.
    it('caps the listing at the stop limit while still counting every stop', async () => {
      const crowd = Array.from({ length: 160 }, (_, index) =>
        person(index + 1, 41.895, -87.655 + index * 0.00005, `KEY-${index}`),
      )
      stubVendors({ people: crowd })

      const res = await preview()

      expect(res.status).toBe(201)
      expect(res.data.stops).toBe(160)
      expect(res.data.doors).toBe(160)
      expect(res.data.locations).toHaveLength(150)
      // Whole locations only: every listed stop shows all of its doors.
      expect(
        (res.data.locations as Array<{ doors: unknown[] }>).every(
          (location) => location.doors.length === 1,
        ),
      ).toBe(true)
    })
  })

  // The same refusal the create raises for an empty audience, asked before a
  // boundary exists. The create's own version is tested at 'rejects a list
  // that resolves to nobody without calling the vendor'; these pin that this
  // endpoint agrees with it, and that it pays nothing to do so.
  describe('audience check', () => {
    const checkOpts = () => ({ ...orgHeaders(), validateStatus: () => true })

    const check = (filters: Record<string, unknown> = {}) =>
      service.client.post(
        '/v1/door-knocking/audience-check',
        { filters },
        checkOpts(),
      )

    it('reports an audience its own filters resolve to nobody', async () => {
      stubVendors()

      const res = await check({ supportStatus: ['supporter'] })

      // No interaction rows exist, so nobody derives to 'supporter'. Same
      // condition the create refuses on, reached without a polygon.
      expect(res.status).toBe(201)
      expect(res.data.empty).toBe(true)
    })

    it('reports a list that keeps somebody', async () => {
      await service.prisma.contactCurrentStatus.create({
        data: {
          organizationSlug: orgSlug,
          // Any id: the resolution reads this table, and whether the person
          // also exists in the voter mart is the people-db question this
          // endpoint deliberately never asks.
          personId: 'audience-check-supporter',
          field: 'support_status',
          value: 'supporter',
        },
      })
      stubVendors()

      const res = await check({ supportStatus: ['supporter'] })

      expect(res.status).toBe(201)
      expect(res.data.empty).toBe(false)
    })

    // The weaker half of the contract, and the reason the gate refuses only
    // what it can prove. A party cut resolves no id set at all, so this
    // endpoint has nothing to say about it — whether anybody is a Democrat is
    // a question for the people database, which this deliberately never asks.
    it('does not call a filter empty just because it narrows', async () => {
      stubVendors()

      const res = await check({ partyDemocrat: true })

      expect(res.status).toBe(201)
      expect(res.data.empty).toBe(false)
    })

    // The whole reason this can fire on a list pick rather than on a press.
    // The address preview is an explicit request because it buys a people-db
    // scan; if this one did too, moving the check earlier would just move that
    // cost earlier with it.
    it('reads no voter data and spends no vendor credit', async () => {
      const fetchSpy = stubVendors()
      const peopleApi = service.app.get(DoorKnockingPeopleApiService)

      expect((await check({ supportStatus: ['supporter'] })).status).toBe(201)

      expect(vi.mocked(peopleApi.evaluate)).not.toHaveBeenCalled()
      expect(
        fetchSpy.mock.calls.filter(([url]) =>
          String(url).includes('routeplanner'),
        ),
      ).toHaveLength(0)
    })

    it('writes nothing', async () => {
      stubVendors()

      await check({ supportStatus: ['supporter'] })

      expect(await service.prisma.doorKnockingTurf.count()).toBe(0)
      expect(await service.prisma.doorKnockingRoute.count()).toBe(0)
    })
  })

  describe('Pro gate (ENG-10888)', () => {
    const downgrade = () =>
      service.prisma.campaign.update({
        where: { id: campaign.id },
        data: { isPro: false },
      })

    // Every route the gate covers, as (method, path, body) so one loop can
    // prove the refusal is uniform. Bodies are valid on purpose: the
    // @Body ZodValidationPipe runs before the method body, so a malformed one
    // would 400 as 'Validation failed' and prove nothing about the gate.
    const gatedRoutes = (turfId: number, anchorId: number) =>
      [
        [
          'post',
          '/v1/door-knocking/turfs',
          {
            voterFileFilterId: filter.id,
            name: 'Gated turf',
            color: '#22aa55',
            geoPoly: GEO_POLY,
            mode: 'walk',
            loop: false,
          },
        ],
        ['get', `/v1/door-knocking/turfs/${turfId}`, undefined],
        ['put', `/v1/door-knocking/turfs/${turfId}`, { name: 'Renamed' }],
        ['get', `/v1/door-knocking/turfs/${turfId}/route`, undefined],
        // Address preview: a read of voter data, so it is gated with the rest.
        [
          'post',
          '/v1/door-knocking/address-preview',
          { geoPoly: GEO_POLY, filters: {} },
        ],
        [
          'post',
          '/v1/door-knocking/interactions',
          {
            stopTargetId: 1,
            clientKey: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
            outcome: 'answered',
          },
        ],
        // `complete` takes no body but still needs `{}`: the loop below only
        // passes headers as the third argument, and axios reads a POST's second
        // argument as data — so `undefined` would send the headers as the
        // payload and lose the org, 404ing before the gate it is here to test.
        ['post', `/v1/door-knocking/turfs/${turfId}/complete`, {}],
        [
          'post',
          `/v1/door-knocking/turfs/${turfId}/archive`,
          { archived: true },
        ],
        // The campaign pair, addressed by the anchor envelope rather than the
        // turf. Same `{}` reason as `complete` above.
        ['post', `/v1/door-knocking/campaigns/${anchorId}/complete`, {}],
        [
          'post',
          `/v1/door-knocking/campaigns/${anchorId}/archive`,
          { archived: true },
        ],
        // Last on purpose: the Pro-org loop below shares one turf, and a delete
        // in the middle would leave every route after it answering 404 without
        // ever reaching the gate under test. Order is irrelevant to the non-Pro
        // loop, which never gets past the gate at all.
        ['delete', `/v1/door-knocking/turfs/${turfId}`, undefined],
      ] as const

    const opts = () => ({ ...orgHeaders(), validateStatus: () => true })

    it('refuses every gated route for a non-Pro organization', async () => {
      const turf = await createTurf()
      const anchorId = (await envelopeFor(turf.id)).id
      await downgrade()

      for (const [method, path, body] of gatedRoutes(turf.id, anchorId)) {
        const res =
          body === undefined
            ? await service.client[method](path, opts())
            : await service.client[method](path, body, opts())
        expect(res.status, `${method.toUpperCase()} ${path}`).toBe(403)
        expect(res.data.message, `${method.toUpperCase()} ${path}`).toBe(
          'This feature is only available for pro campaigns',
        )
      }
    })

    it('keeps every gated route open for a Pro organization', async () => {
      const turf = await createTurf()
      const anchorId = (await envelopeFor(turf.id)).id

      const list = await service.client.get('/v1/door-knocking/turfs', opts())
      expect(list.status).toBe(200)
      const get = await service.client.get(
        `/v1/door-knocking/turfs/${turf.id}`,
        opts(),
      )
      expect(get.status).toBe(200)

      // Then the whole list, asserted by the absence of the gate's own message
      // rather than by status. Run against a live Pro org most of these answer
      // 2xx, but one legitimately fails on its own terms: POST /interactions
      // carries a synthetic stopTargetId (404). A status assertion would be
      // testing that reason; this asserts exactly the one thing the gate could
      // get wrong, which is refusing an entitled org.
      for (const [method, path, body] of gatedRoutes(turf.id, anchorId)) {
        const res =
          body === undefined
            ? await service.client[method](path, opts())
            : await service.client[method](path, body, opts())
        expect(res.data?.message, `${method.toUpperCase()} ${path}`).not.toBe(
          'This feature is only available for pro campaigns',
        )
      }
    })

    // The four reads the create flow needs before Build route are open to a
    // free campaign: it can list, draw and shape a
    // list behind the in-flow gate; only the paid create is refused.
    it('admits a non-Pro organization to the reads the create flow needs', async () => {
      await createTurf()
      await downgrade()

      const turfs = await service.client.get('/v1/door-knocking/turfs', opts())
      expect(turfs.status).toBe(200)
      const check = await service.client.post(
        '/v1/door-knocking/audience-check',
        { filters: {} },
        opts(),
      )
      expect(check.status).not.toBe(403)
      const pack = await service.client.get('/v1/door-knocking/pack', opts())
      expect(pack.status).not.toBe(403)
    })

    // The org lapsing mid-pilot is exactly the case the two holes exist for:
    // the route it was walking is now unreachable, but a canvasser standing at
    // a door that asked not to be revisited can still record that.
    it('still accepts both suppression writes after a downgrade', async () => {
      const turf = await createTurf()
      const target =
        await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
          orderBy: { id: 'asc' },
        })

      await downgrade()

      // The walk itself is gone...
      const route = await service.client.get(
        `/v1/door-knocking/turfs/${turf.id}/route`,
        opts(),
      )
      expect(route.status).toBe(403)

      // ...but "don't come back" and "wrong door" still land.
      const dnk = await service.client.post(
        '/v1/door-knocking/do-not-knock',
        { stopTargetId: target.id, value: 'active' },
        opts(),
      )
      expect(dnk.status).toBe(201)
      expect(dnk.data).toEqual({
        personId: target.personId,
        doNotKnock: true,
      })

      const nav = await service.client.post(
        '/v1/door-knocking/not-a-voter',
        { stopTargetId: target.id, value: 'moved' },
        opts(),
      )
      expect(nav.status).toBe(201)
      expect(nav.data).toEqual({
        personId: target.personId,
        notAVoterReason: 'moved',
      })
    })

    // hasElectedOfficeAccess keys on the `eo-` slug prefix and short-circuits
    // before isPro is read, so a Serve org is license-equivalent to Pro here
    // exactly as it is across the CRM.
    it('grants access to an eo- organization with no Pro campaign', async () => {
      const suffix = Date.now()
      const eoSlug = `eo-dk-gate-${suffix}`
      await service.prisma.organization.create({
        data: {
          slug: eoSlug,
          ownerId: service.user.id,
          overrideDistrictId: DISTRICT_ID,
        },
      })
      await service.prisma.campaign.create({
        data: {
          userId: service.user.id,
          slug: `eo-dk-gate-campaign-${suffix}`,
          organizationSlug: eoSlug,
          isPro: false,
        },
      })

      const res = await service.client.get('/v1/door-knocking/turfs', {
        headers: { 'x-organization-slug': eoSlug },
        validateStatus: () => true,
      })

      expect(res.status).toBe(200)
      expect(res.data).toEqual([])
    })
  })

  describe('volunteer access (ENG-11051)', () => {
    const authHeaderFor = (clerkId: string) => ({
      Authorization: `Bearer ${jwt.sign(
        { sub: clerkId },
        process.env.TRANSCRIPTION_SECRET!,
        { expiresIn: '1h' },
      )}`,
    })

    const createVolunteer = (label: string, organizationSlug = orgSlug) =>
      service.prisma.user
        .create({
          data: { email: `${label}@example.com`, clerkId: `user_${label}` },
        })
        .then(async (user) => {
          await service.prisma.organizationMembership.create({
            data: {
              organizationSlug,
              userId: user.id,
              role: OrganizationRole.volunteer,
            },
          })
          return user
        })

    const configFor = (clerkId: string) => ({
      headers: { 'x-organization-slug': orgSlug, ...authHeaderFor(clerkId) },
      validateStatus: () => true,
    })

    const outreachIdForTurf = async (turfId: number) => {
      const routeId = await routeIdFor(turfId)
      return (
        await service.prisma.outreach.findFirstOrThrow({
          where: { doorKnockingRouteId: routeId },
        })
      ).id
    }

    const assign = (outreachId: number, assigneeUserId: number) =>
      service.prisma.outreachAssignment.create({
        data: { organizationSlug: orgSlug, outreachId, assigneeUserId },
      })

    it('lets an assigned volunteer walk their turf end to end', async () => {
      const turf = await createTurf()
      const target =
        await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
          orderBy: { id: 'asc' },
        })
      const outreachId = await outreachIdForTurf(turf.id)
      const volunteer = await createVolunteer('walk-volunteer')
      await assign(outreachId, volunteer.id)
      const cfg = configFor('user_walk-volunteer')

      expect(
        (await service.client.get(`/v1/door-knocking/turfs/${turf.id}`, cfg))
          .status,
      ).toBe(200)
      expect(
        (
          await service.client.get(
            `/v1/door-knocking/turfs/${turf.id}/route`,
            cfg,
          )
        ).status,
      ).toBe(200)

      const interaction = await service.client.post(
        '/v1/door-knocking/interactions',
        {
          stopTargetId: target.id,
          clientKey: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          outcome: 'answered',
        },
        cfg,
      )
      expect(interaction.status).toBe(201)
      const row =
        await service.prisma.contactInteractionDoorKnock.findFirstOrThrow({
          where: { organizationSlug: orgSlug, personId: target.personId },
        })
      // The row is attributed to the volunteer who actually knocked, not the
      // org owner (ENG-10824's existing stamp, now exercised by a non-owner).
      expect(row.actorUserId).toBe(volunteer.id)

      expect(
        (
          await service.client.post(
            '/v1/door-knocking/do-not-knock',
            { stopTargetId: target.id, value: 'active' },
            cfg,
          )
        ).status,
      ).toBe(201)
      expect(
        (
          await service.client.post(
            '/v1/door-knocking/not-a-voter',
            { stopTargetId: target.id, value: 'moved' },
            cfg,
          )
        ).status,
      ).toBe(201)

      const complete = await service.client.post(
        `/v1/door-knocking/turfs/${turf.id}/complete`,
        {},
        cfg,
      )
      expect(complete.status).toBe(201)
      expect(complete.data.completed).toBe(true)
      // Exactly the transition a manager's own complete makes — one envelope,
      // one lifecycle, whoever pressed the button.
      expect(
        (
          await service.prisma.outreach.findUniqueOrThrow({
            where: { id: outreachId },
          })
        ).status,
      ).toBe(OutreachStatus.completed)
    })

    it('404s an unassigned volunteer on all six opened routes', async () => {
      const turf = await createTurf()
      const target =
        await service.prisma.doorKnockingStopTarget.findFirstOrThrow({
          orderBy: { id: 'asc' },
        })
      await createVolunteer('unassigned-volunteer')
      const cfg = configFor('user_unassigned-volunteer')

      expect(
        (await service.client.get(`/v1/door-knocking/turfs/${turf.id}`, cfg))
          .status,
      ).toBe(404)
      expect(
        (
          await service.client.get(
            `/v1/door-knocking/turfs/${turf.id}/route`,
            cfg,
          )
        ).status,
      ).toBe(404)
      expect(
        (
          await service.client.post(
            `/v1/door-knocking/turfs/${turf.id}/complete`,
            {},
            cfg,
          )
        ).status,
      ).toBe(404)
      expect(
        (
          await service.client.post(
            '/v1/door-knocking/interactions',
            {
              stopTargetId: target.id,
              clientKey: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
              outcome: 'answered',
            },
            cfg,
          )
        ).status,
      ).toBe(404)
      expect(
        (
          await service.client.post(
            '/v1/door-knocking/do-not-knock',
            { stopTargetId: target.id, value: 'active' },
            cfg,
          )
        ).status,
      ).toBe(404)
      expect(
        (
          await service.client.post(
            '/v1/door-knocking/not-a-voter',
            { stopTargetId: target.id, value: 'moved' },
            cfg,
          )
        ).status,
      ).toBe(404)
      expect(
        await service.prisma.contactInteractionDoorKnock.count({
          where: { organizationSlug: orgSlug },
        }),
      ).toBe(0)
    })

    // The load-bearing one: `pack` answers for the whole district, not one
    // turf, so there is no assignment to scope it by — it must stay
    // manager+ no matter what the volunteer is assigned.
    it('403s a volunteer on GET pack', async () => {
      await createVolunteer('pack-volunteer')

      const res = await service.client.get(
        '/v1/door-knocking/pack',
        configFor('user_pack-volunteer'),
      )

      expect(res.status).toBe(403)
    })

    it('403s a volunteer on every other manager+ route', async () => {
      const turf = await createTurf()
      const anchorId = (await envelopeFor(turf.id)).id
      await createVolunteer('closed-routes-volunteer')
      const cfg = configFor('user_closed-routes-volunteer')

      const closedRoutes = [
        [
          'post',
          '/v1/door-knocking/turfs',
          {
            voterFileFilterId: filter.id,
            name: 'Nope',
            color: '#22aa55',
            geoPoly: GEO_POLY,
            mode: 'walk',
            loop: false,
          },
        ],
        ['get', '/v1/door-knocking/turfs', undefined],
        ['put', `/v1/door-knocking/turfs/${turf.id}`, { name: 'Nope' }],
        [
          'post',
          `/v1/door-knocking/turfs/${turf.id}/archive`,
          { archived: true },
        ],
        // The campaign pair has no @AllowVolunteer() and never will: the
        // assignment predicate is per envelope, so it has no answer for a
        // write spanning N of them.
        ['post', `/v1/door-knocking/campaigns/${anchorId}/complete`, {}],
        [
          'post',
          `/v1/door-knocking/campaigns/${anchorId}/archive`,
          { archived: true },
        ],
        [
          'post',
          '/v1/door-knocking/address-preview',
          { geoPoly: GEO_POLY, filters: {} },
        ],
        ['post', '/v1/door-knocking/audience-check', { filters: {} }],
        // Last: a delete would leave nothing for a later row in this list
        // to act on.
        ['delete', `/v1/door-knocking/turfs/${turf.id}`, undefined],
      ] as const

      for (const [method, path, body] of closedRoutes) {
        const res =
          body === undefined
            ? await service.client[method](path, cfg)
            : await service.client[method](path, body, cfg)
        expect(res.status, `${method.toUpperCase()} ${path}`).toBe(403)
      }
    })

    // Serve is out of scope for ENG-11051 — neither serve route carries
    // @AllowVolunteer(), so a volunteer membership on the eo- org (which the
    // product's own invite flow refuses to create, but a direct DB row can)
    // still 403s at OrganizationRoleGuard's default manager+ posture. Its
    // guards run ahead of UseElectedOfficeGuard on this decorator ordering,
    // so this never even reaches the elected-office lookup.
    it('keeps Serve turf routes closed to a volunteer', async () => {
      const serve = await serveOrg('volunteer-closed')
      await createVolunteer('serve-closed-volunteer', serve.slug)
      const cfg = {
        headers: {
          'x-organization-slug': serve.slug,
          ...authHeaderFor('user_serve-closed-volunteer'),
        },
        validateStatus: () => true,
      }

      expect(
        (
          await service.client.post(
            '/v1/door-knocking/serve/turfs',
            {
              voterFileFilterId: serve.filterId,
              name: 'Nope',
              color: '#22aa55',
              geoPoly: GEO_POLY,
              mode: 'walk',
              loop: false,
            },
            cfg,
          )
        ).status,
      ).toBe(403)
      expect(
        (await service.client.get('/v1/door-knocking/serve/turfs', cfg)).status,
      ).toBe(403)
    })

    // Existing manager/owner behavior on every route is covered by the rest
    // of this file's suite (129 assertions, all still driven by
    // service.user, an owner) — this describe block only adds the new
    // volunteer surface.
  })

  // The rollup's two list-lifecycle firing points. What each event CARRIES is
  // covered against a real database in doorKnockingStats.service.test.ts; what
  // matters here is that the two routes reach it at all, and with the user who
  // pressed the button rather than the org's owner.
  describe('canvassing totals rollup', () => {
    const spyOnEmit = () =>
      vi
        .spyOn(
          service.app.get(DoorKnockingStatsService),
          'emitCanvassingTotals',
        )
        .mockResolvedValue(undefined)

    it('fires from a turf create', async () => {
      const emit = spyOnEmit()

      await createTurf()

      expect(emit).toHaveBeenCalledWith(service.user.id, orgSlug)
    })

    it('fires from a turf complete', async () => {
      const turf = await createTurf()
      const emit = spyOnEmit()

      const res = await service.client.post(
        `/v1/door-knocking/turfs/${turf.id}/complete`,
        {},
        orgHeaders(),
      )

      expect(res.status).toBe(201)
      expect(emit).toHaveBeenCalledWith(service.user.id, orgSlug)
    })

    // Telemetry must never fail a canvasser's write: the create has already
    // paid Geoapify by the time this fires, and the complete has already
    // written the envelope.
    it('still succeeds when the rollup throws', async () => {
      vi.spyOn(
        service.app.get(DoorKnockingStatsService),
        'emitCanvassingTotals',
      ).mockRejectedValue(new Error('segment is down'))

      const res = await postTurf()

      expect(res.status).toBe(201)
    })

    // ONE event for the campaign, not one per turf. The totals it carries are
    // running numbers, so N events would not be wrong so much as N times the
    // cost: an org-wide aggregate, a Segment call and a HubSpot workflow run
    // each.
    it('fires exactly once from a campaign complete', async () => {
      const first = await postTurf({ name: 'Turf 1' })
      const anchor = await envelopeFor(first.data.id)
      await postTurf({ name: 'Turf 2', campaignOutreachId: anchor.id })
      // Cleared rather than freshly spied: re-spying an already-spied method
      // hands back the same mock, calls included (see `stubVendors` at the
      // top of this file), and the two creates above each fired one.
      const emit = spyOnEmit()
      emit.mockClear()

      const res = await service.client.post(
        `/v1/door-knocking/campaigns/${anchor.id}/complete`,
        {},
        orgHeaders(),
      )

      expect(res.status).toBe(201)
      expect(emit).toHaveBeenCalledTimes(1)
      expect(emit).toHaveBeenCalledWith(service.user.id, orgSlug)
    })

    // Behind the same guard as the write, so a second press on a finished
    // campaign says nothing at all.
    it('stays silent on a second campaign complete', async () => {
      const turf = await createTurf()
      const anchor = await envelopeFor(turf.id)
      await service.client.post(
        `/v1/door-knocking/campaigns/${anchor.id}/complete`,
        {},
        orgHeaders(),
      )
      const emit = spyOnEmit()
      emit.mockClear()

      await service.client.post(
        `/v1/door-knocking/campaigns/${anchor.id}/complete`,
        {},
        orgHeaders(),
      )

      expect(emit).not.toHaveBeenCalled()
    })

    // Archive moves none of the nine totals, so it is silent here exactly as
    // the per-turf archive is.
    it('stays silent on a campaign archive', async () => {
      const turf = await createTurf()
      const anchor = await envelopeFor(turf.id)
      const emit = spyOnEmit()
      emit.mockClear()

      const res = await service.client.post(
        `/v1/door-knocking/campaigns/${anchor.id}/archive`,
        { archived: true },
        orgHeaders(),
      )

      expect(res.status).toBe(201)
      expect(emit).not.toHaveBeenCalled()
    })
  })
})
