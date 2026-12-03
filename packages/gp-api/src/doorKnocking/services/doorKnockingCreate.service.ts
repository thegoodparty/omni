import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common'
import { Injectable } from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import {
  BuildDoorKnockingRoute,
  CreateDoorKnockingTurf,
  DoorKnockingTurf,
  GeoJsonPolygon,
} from '@goodparty_org/contracts'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { PriorityStatusService } from '@/priorities/services/priorityStatus.service'
import {
  resolveProposalLink,
  type ProposalOutreachLink,
} from '@/priorities/util/proposalLink.util'
import type { ProposalLink } from '@goodparty_org/contracts'
import { ContactsService } from '@/contacts/services/contacts.service'
import { ContactStatusService } from '@/contactInteraction/services/contactStatus.service'
import {
  GeoapifyRoutePlannerService,
  RoutePlanRejectedError,
} from '@/vendors/geoapify/services/geoapifyRoutePlanner.service'
import type {
  LngLat,
  RoutePathGeometry,
  RoutePlannerPlan,
} from '@/vendors/geoapify/services/geoapifyRoutePlanner.service'
import type { GeoapifyApi } from '@/vendors/geoapify/observability/geoapify.metrics'
import { recordGeoapifyCredits } from '@/vendors/geoapify/observability/geoapify.metrics'
import {
  ContactStatusField,
  DoNotKnockStatus,
  NotAVoterStatus,
  Organization,
  OrganizationRole,
  OutreachStatus,
  OutreachType,
  Prisma,
} from '../../generated/prisma'
import { DoorKnockingPeopleApiService } from './doorKnockingPeopleApi.service'
import { DoorKnockingStatsService } from './doorKnockingStats.service'
import { DoorKnockingTurfService } from './doorKnockingTurf.service'
import { pointInPolygon, polygonBbox } from '@/shared/util/geo.util'
import {
  type BlockFace,
  coordinateKey,
  groupIntoBlockFaces,
  metersBetween,
  representativeOf,
  sequenceBlockFaces,
} from '../utils/blockFace.util'
import {
  emptyAudienceMessage,
  emptyTurfMessage,
} from '../utils/emptyAudience.util'
import { routePlannerCredits, routingCredits } from '../utils/geoapifyCost.util'
import { assertVolunteerAssignedToOutreach } from '../utils/doorKnockingAccess.util'
import { lockTurf } from '../utils/turfLock.util'
import { activeTurfScope } from '../utils/turfScope.util'
import { recordWaypointSpend } from '../utils/waypointSpend.util'

// Leadership-approved hard cap; the DB CHECK on stop.seq enforces the same
// bound. Exported so the draw-step preview materializes addresses only up to
// the number of stops a savable list can hold, rather than carrying a second
// 150 that can drift from this one.
export const MAX_STOPS = 150
// The route purchase, when a create is handed a travel mode, happens inside
// the transaction by design, so the timeout must absorb that vendor call. The
// people-db scan does not run in there any more — see `create`.
const CREATE_TX_TIMEOUT_MS = 120_000

// What one create cost, kept split by API until the metric records it that
// way and totalled for everything else. The two rates have nothing in common,
// so a single number here would be a number nobody could take apart again.
type RouteCredits = Record<Exclude<GeoapifyApi, 'reverse_geocode'>, number>

// Geoapify rejects a WALKING request whose locations span more than this, with
// a 400 that our client would otherwise re-raise as a 502 — blaming the vendor
// for a request we should never have sent, and telling the candidate to wait
// for something that will never change. Measured against the live API rather
// than read off the docs: 99 km plans, 101 km returns "Too long distance
// between locations. Distance should not exceed 100000 meters for a regular
// API call". Driving has no equivalent cliff (120 km plans normally), so this
// gates one mode only.
const WALK_SPREAD_LIMIT_METERS = 100_000

// How many addresses a refusal names before it stops listing them. Long enough
// to show a pattern, short enough to stay a sentence.
const MAX_NAMED_UNROUTABLE = 3

// O(n²) over at most MAX_STOPS face representatives — about 11k equirectangular
// distances at the ceiling, which is nothing beside the vendor round trip it
// stands in front of. The approximation is the one metersBetween documents, and
// a threshold this coarse has no use for a better one.
const maxPairwiseMeters = (points: RoutableStop[]): number => {
  let max = 0
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const meters = metersBetween(points[i]!, points[j]!)
      if (meters > max) max = meters
    }
  }
  return max
}

// The answer a one-face turf's vendor call would have had, had the vendor been
// able to give one — see planStops. The single face is job 0 and there is no
// face before it to arrive from, so its incoming leg is zero exactly as the
// vendor reports a free-start first job. Both counts are zero because no call
// was made, which is the whole point: `locations` and `routingWaypoints` are
// what the ledger prices, and a request never sent is not owed for.
const SINGLE_FACE_PLAN: RoutePlannerPlan = {
  orderedJobIds: ['0'],
  legSeconds: [0],
  legMeters: [0],
  totalSeconds: 0,
  totalMeters: 0,
  locations: 0,
  routingWaypoints: 0,
  pathGeometry: null,
}

// The vendor answers with positions: `orderedJobIds[position]` is the index
// of the stop walked at that position, and the leg arrays are parallel to it.
// Inverted here so a stop can be asked what its own place in the walk is,
// which is the direction both writers need.
const walkOrderByStopIndex = (
  plan: RoutePlannerPlan | null,
): Map<number, { seq: number; legSeconds: number; legMeters: number }> => {
  const order = new Map<
    number,
    { seq: number; legSeconds: number; legMeters: number }
  >()
  plan?.orderedJobIds.forEach((jobId, position) => {
    order.set(Number(jobId), {
      seq: position + 1,
      legSeconds: plan.legSeconds[position] ?? 0,
      legMeters: plan.legMeters[position] ?? 0,
    })
  })
  return order
}

type EvaluatedPerson = {
  id: string
  firstName: string | null
  lastName: string | null
  lat: number
  lng: number
  addressKey: string
  displayAddress: string
}

// What the vendor call and the block-face grouping need from a door: where
// it is, what it is called, and the address keys behind it (the street line
// is derived from those). Deliberately narrower than `PlannedStop` — the buy
// reads its doors back from the frozen rows and has no `EvaluatedPerson` to
// offer, only the keys those rows stored.
type RoutableStop = {
  lat: number
  lng: number
  displayAddress: string
  people: Array<{ addressKey: string }>
}

// A door on its way INTO the database: the same thing with the full
// residents, which is what the stop targets are written from.
type PlannedStop = {
  lat: number
  lng: number
  displayAddress: string
  people: EvaluatedPerson[]
}

// The envelope's scope, chosen by the caller rather than derived from whether
// the org happens to hold a Campaign. `campaignId: null` is what makes a row
// a Serve one, and an org mid-transition holds both — deriving it here is
// exactly the ENG-10976 leak. Same shape phone banking's list service takes.
export type DoorKnockingOutreachScope = {
  campaignId: number | null
  organizationSlug: string
}

// A live door-knocking campaign anchor in this scope (Win same campaign,
// Serve same org), so a client can't glue a new turf onto a stranger's
// campaign or an archived one.
const campaignAnchorWhere = (
  scope: DoorKnockingOutreachScope,
  id: number,
): Prisma.OutreachWhereInput => ({
  id,
  outreachType: OutreachType.nativeDoorKnocking,
  archivedAt: null,
  // A saved draft has no turf yet, and a turf cannot join it.
  status: { not: OutreachStatus.draft },
  // Anchors only. Without this a caller can pass a SIBLING's id: it matches
  // on scope, type and archive state, so the new turf is written pointing at
  // a sibling — and `collapseDoorKnockingCampaigns` resolves
  // `campaignOutreachId ?? id` to an id with no anchor row in the result set,
  // so the turf surfaces as a broken solo campaign instead of joining the one
  // it asked for. The webapp always sends the anchor, so this closes an
  // API-only hole rather than a reachable bug, and it corrupts silently
  // rather than erroring.
  campaignOutreachId: null,
  ...(scope.campaignId !== null
    ? { campaignId: scope.campaignId }
    : { campaignId: null, organizationSlug: scope.organizationSlug }),
})

// Two ways into the same purchase, and the difference is when it happens.
//
// `create` writes the turf and its Outreach envelope, and buys a route in the
// same transaction IF it was handed a travel mode. `buildRouteForTurf` buys
// one for a turf that already exists, which is what the knock press calls.
// Both go through `buildRoute`, so there is one vendor call, one ledger write
// and one route row shape whichever door the request came in.
//
// A saved-but-unrouted turf is therefore a real state again, which brings
// back the thing the 1:1:1 chain retired: two presses of the same turf racing
// to buy it. `buildRouteForTurf` takes the per-turf advisory lock for exactly
// that, and `DoorKnockingRoute.doorKnockingTurfId` is `@unique` underneath it.
// Two CREATES racing each other are still not serialized and do not need to
// be — each makes its own turf — see the quota note below.
@Injectable()
export class DoorKnockingCreateService extends createPrismaBase(
  MODELS.DoorKnockingRoute,
) {
  constructor(
    private readonly peopleApi: DoorKnockingPeopleApiService,
    private readonly geoapify: GeoapifyRoutePlannerService,
    private readonly contacts: ContactsService,
    private readonly contactStatus: ContactStatusService,
    private readonly turfs: DoorKnockingTurfService,
    private readonly stats: DoorKnockingStatsService,
    // Lazy: the assignment check reaches OutreachModule, which imports this
    // module back through the door-knocking detail block.
    private readonly moduleRef: ModuleRef,
    private readonly priorityStatus: PriorityStatusService,
  ) {
    super()
  }

  resolveProposalLink(link: ProposalLink, electedOfficeId: string) {
    return resolveProposalLink(this.client, link, electedOfficeId)
  }

  // A chat card's link goes on the anchor envelope only: a campaign is one
  // walk, and a sibling turf joins it. A key this org already spent on a walk
  // means that walk is the send, so a second walk from the same card is its
  // own campaign, and the first is recorded again in case its status write
  // never landed.
  private async anchorLink(
    organizationSlug: string,
    input: CreateDoorKnockingTurf,
    link: ProposalOutreachLink,
  ): Promise<ProposalOutreachLink> {
    if (input.campaignOutreachId !== undefined || !link.proposalKey) return {}
    const holder = await this.client.outreach.findUnique({
      where: { proposalKey: link.proposalKey },
      select: { id: true, organizationSlug: true, outreachType: true },
    })
    if (!holder) return link
    if (
      holder.organizationSlug !== organizationSlug ||
      holder.outreachType !== OutreachType.nativeDoorKnocking
    ) {
      throw new ConflictException('Proposal key is already in use')
    }
    await this.priorityStatus.recordOutreachSentOrLog(
      holder.id,
      link.proposalKey,
    )
    return {}
  }

  // A turf joining a campaign is cut for the audience, purpose, question and
  // talking points the campaign already has, read off the anchor rather than
  // trusted off the wire. Every turf in a campaign shares them, and the
  // campaign's details view describes them once for all of its turfs, so a
  // turf added later must not walk a different list or read a different card.
  private async withCampaignSettings(
    scope: DoorKnockingOutreachScope,
    input: CreateDoorKnockingTurf,
  ): Promise<CreateDoorKnockingTurf> {
    if (input.campaignOutreachId === undefined) return input
    const anchor = await this.client.outreach.findFirst({
      where: campaignAnchorWhere(scope, input.campaignOutreachId),
      select: {
        script: true,
        doorKnockingTurf: {
          select: {
            voterFileFilterId: true,
            purpose: true,
            communityInputQuestion: true,
          },
        },
      },
    })
    if (!anchor?.doorKnockingTurf) {
      throw new BadRequestException(
        'Campaign anchor outreach not found in this scope',
      )
    }
    const { voterFileFilterId, purpose, communityInputQuestion } =
      anchor.doorKnockingTurf
    return {
      ...input,
      voterFileFilterId,
      purpose: purpose ?? undefined,
      communityInputQuestion: communityInputQuestion ?? undefined,
      talkingPoints: anchor.script ?? undefined,
    }
  }

  // A Serve org's scope is no longer a reason to skip the envelope — it is
  // written scoped by organization alone. That conditional envelope is what
  // forced the list lifecycle onto the turf in the first place, since a Serve
  // org would otherwise have had nowhere to record it.
  async create(
    organization: Organization,
    scope: DoorKnockingOutreachScope,
    requested: CreateDoorKnockingTurf,
    actorUserId: number,
    link: ProposalOutreachLink = {},
  ): Promise<DoorKnockingTurf> {
    const input = await this.withCampaignSettings(scope, requested)

    // Which product's words a create failure speaks in. The `eo-` prefix is
    // the whole rule, the same way every other Serve answer resolves it.
    const isServe = organization.slug.startsWith('eo-')

    // Runs the same eligibility gate as every other voter-data read — a
    // Win campaign without downloadable voter data can't knock either.
    const { districtId, dataset } =
      await this.contacts.resolveEligibleDistrict(organization)

    // Do-not-knock and not-a-voter. Read outside the transaction because they
    // touch a different table and would otherwise add two round trips to a
    // critical section that already contains a vendor call. Both sets are the
    // org's own flagged people, small by construction.
    //
    // One exclusion list, because evaluation has one job either way: leave
    // this person's door out of the route. Deduped because a person told
    // "don't come back" who also moved is two facts about one door.
    const [doNotKnockIds, notAVoterIds] = await Promise.all([
      this.contactStatus.personIdsByFieldValue(
        organization.slug,
        ContactStatusField.do_not_knock,
        [DoNotKnockStatus.active],
      ),
      this.contactStatus.personIdsByFieldValue(
        organization.slug,
        ContactStatusField.not_a_voter,
        [NotAVoterStatus.moved, NotAVoterStatus.deceased],
      ),
    ])
    const excludePersonIds = [...new Set([...doNotKnockIds, ...notAVoterIds])]

    // Read outside the transaction for the same reason the status reads above
    // are: the audience resolution needs it, and that resolution and the
    // people-db scan it feeds are what a create actually spends its time on.
    const filter = await this.client.voterFileFilter.findFirst({
      where: {
        id: input.voterFileFilterId,
        organizationSlug: organization.slug,
      },
      // activityConditions is a relation, so it has to be pulled in
      // explicitly — without it the resolution below sees a list with no
      // conditions and routes the unfiltered roster.
      include: { activityConditions: true },
    })
    if (!filter) {
      throw new NotFoundException('Voter file filter not found')
    }

    // The list's own saved filters, resolved exactly as the CRM resolves them.
    // Anything less and the list's activity conditions, support-status,
    // contacts-made and voter-likelihood overrides stop applying the moment it
    // is routed — the roster the candidate previewed in Contacts and the
    // roster they walk would quietly disagree.
    const resolved = await this.contacts.resolveSavedFilterForQuery(
      organization,
      filter,
    )
    if (resolved.empty) {
      // Nobody survives the list's own filters, so there is nothing to route —
      // and nothing about the polygon, which has not been looked at yet, could
      // change that. Raised before paying for a people-db scan that can only
      // come back empty.
      throw new BadRequestException(emptyAudienceMessage(filter, isServe))
    }

    // The doors, resolved BEFORE the transaction opens rather than inside it.
    // This is a Databricks statement over the voter file, not a Postgres
    // query: measured at 3.4s of a 3.5s transaction, against ~60ms for every
    // write the create makes. A transaction waiting on it holds one of the
    // instance's 20 connections (DB_CONN_LIMIT) doing nothing, so twenty saves
    // in flight together pinned the entire pool and the next one failed with
    // "The database was briefly unavailable" — Prisma allows a transaction two
    // seconds to acquire a connection and then gives up (P2028). A campaign
    // saved as one batch of lists passes twenty easily, and holding the
    // connection across this call was the only thing that made it possible.
    const { people } = await this.peopleApi.evaluate({
      districtId,
      dataset,
      bbox: polygonBbox(input.geoPoly),
      filters: resolved.filters,
      idOverrides: resolved.idOverrides,
      contactsMadeIdOverrides: resolved.contactsMadeIdOverrides,
      affinityColumn: await this.contacts.affinityColumnFor(
        organization,
        resolved.filters,
      ),
      excludePersonIds,
    })
    const stops = this.buildStops(people, input.geoPoly, isServe)

    const envelopeLink = await this.anchorLink(organization.slug, input, link)

    const created = await this.client
      .$transaction(
        async (tx) => {
          // The filter was read before the people-db scan, and a delete can land
          // in that window: `assertNotLocked` only refuses a filter already used
          // for outreach, and this create stamps that further down. Re-read it
          // here, where the turf insert that follows takes a key-share lock on
          // the row and holds the gap shut, so a racing delete gets "Voter file
          // filter not found" rather than a foreign-key violation surfacing as a
          // 500.
          const filterStillExists = await tx.voterFileFilter.findFirst({
            where: { id: filter.id, organizationSlug: organization.slug },
            select: { id: true },
          })
          if (!filterStillExists) {
            throw new NotFoundException('Voter file filter not found')
          }

          // A caller adding a turf to an existing campaign names the anchor
          // Outreach on the wire; we validate it belongs to this same scope
          // (Win same campaign, Serve same org) and is still a live
          // door-knocking envelope, so a client can't glue a new turf onto a
          // stranger's campaign or an archived one. Any legacy solo turf
          // remains its own anchor by leaving campaignOutreachId null.
          //
          // The anchor's own name comes back with it: a turf joining an
          // existing campaign inherits that campaign's title rather than
          // trusting one off the wire, so a late-added turf cannot rename a
          // campaign it is only joining.
          let anchorCampaignName: string | null = null
          if (input.campaignOutreachId !== undefined) {
            const anchor = await tx.outreach.findFirst({
              where: campaignAnchorWhere(scope, input.campaignOutreachId),
              select: { id: true, name: true },
            })
            if (!anchor) {
              throw new BadRequestException(
                'Campaign anchor outreach not found in this scope',
              )
            }
            anchorCampaignName = anchor.name
            // A campaign is finished once every turf in it is, so a finished
            // anchor alone is not refused: its siblings can still be live.
            // The drawer offers Add turf on exactly this condition. Counted
            // here rather than before the transaction, so the last turf
            // finishing while this one is set up cannot slip one in.
            const openTurfs = await tx.outreach.count({
              where: {
                OR: [
                  { id: input.campaignOutreachId },
                  { campaignOutreachId: input.campaignOutreachId },
                ],
                archivedAt: null,
                status: { not: OutreachStatus.completed },
              },
            })
            if (openTurfs === 0) {
              throw new BadRequestException('Campaign is already done')
            }
          }

          // The turf is inserted before the vendor call so the spend ledger can
          // name the turf that caused it, exactly as it did when the turf
          // already existed. The ledger holds a plain int and never joins, so a
          // rollback below leaving it pointing at an id that no longer exists is
          // the documented, intended behaviour: the money was still spent.
          const turf = await tx.doorKnockingTurf.create({
            data: {
              voterFileFilterId: filter.id,
              name: input.name,
              color: input.color,
              geoPoly: input.geoPoly,
              // Why the list was walked, kept on the turf beside the audience
              // it selected. Optional because every turf created before the
              // talking-points step existed has none, and because the wizard
              // does not require a purpose to route a walk.
              purpose: input.purpose,
              // Set only on a `community_input` effort, which the contract
              // enforces both ways. It is what gives issue capture's extraction
              // its context at every door on this turf.
              communityInputQuestion: input.communityInputQuestion,
            },
          })

          // A travel mode is what turns a create into a purchase. Sent, the
          // route is bought here exactly as it always was. Omitted, the turf
          // is saved unrouted and `buildRouteForTurf` buys it at first knock,
          // which is the only moment walk-or-drive has an honest answer.
          //
          // The contract refuses one without the other, so testing both is
          // narrowing rather than a third branch: there is no body that
          // reaches here with a mode and no loop.
          const route =
            input.mode !== undefined && input.loop !== undefined
              ? await this.buildRoute(tx, organization.slug, turf.id, stops, {
                  mode: input.mode,
                  loop: input.loop,
                })
              : null

          // The audience, frozen here and never resolved again — with the walk
          // order already on it when this create bought one. Written after the
          // vendor call so a failure here still leaves the spend recorded, the
          // ledger's whole reason for living on its own connection.
          await this.freezeStops(tx, turf.id, stops, route?.plan ?? null)

          // First use of this filter locks it from edits, same as any other
          // outreach launch (first-write-wins, never rolled back).
          await tx.voterFileFilter.updateMany({
            where: { id: filter.id, firstUsedForOutreachAt: null },
            data: { firstUsedForOutreachAt: new Date() },
          })

          // The envelope is the walk: it carries the lifecycle and it is what
          // outreach surfaces list.
          const envelope = await tx.outreach.create({
            data: {
              ...scope,
              outreachType: OutreachType.nativeDoorKnocking,
              status: OutreachStatus.in_progress,
              trackerTaskId: input.trackerTaskId,
              // The CAMPAIGN's title, not this turf's — history surfaces read
              // the anchor envelope and never a sibling, so this column is
              // where a campaign is named. Written on every sibling too, so
              // that deleting the anchor (which promotes the earliest survivor)
              // cannot rename the campaign out from under the candidate.
              //
              // Three sources, narrowest first: a campaign being joined owns
              // its name already, a campaign being created takes the one the
              // wizard asked for, and a client that sends neither is the
              // single-turf flow, where the turf's name IS the campaign's.
              name: anchorCampaignName ?? input.campaignName ?? turf.name,
              voterFileFilterId: filter.id,
              // The turf is the envelope's authoritative link and what the
              // CHECK requires, and it is what keeps a campaign in outreach
              // history before anybody walks it. The route is recorded when
              // this create bought one; `buildRouteForTurf` fills it in later
              // otherwise.
              doorKnockingTurfId: turf.id,
              doorKnockingRouteId: route?.id ?? null,
              date: new Date(),
              // The talking points, frozen with the walk on the same column
              // every other channel already stores its script in. Frozen for
              // the same reason the route is: a canvasser who started the list
              // and a canvasser who picks it up next week read the same card.
              script: input.talkingPoints,
              // Null on a solo turf; the anchor Outreach id when this turf
              // joins an existing campaign (validated above).
              campaignOutreachId: input.campaignOutreachId ?? null,
              ...envelopeLink,
            },
            select: { id: true },
          })

          // The saved draft this campaign was finished from goes with the
          // anchor's create. Only a door knocking draft of this scope matches.
          if (
            input.sourceDraftOutreachId !== undefined &&
            input.campaignOutreachId === undefined
          ) {
            await tx.outreach.deleteMany({
              where: {
                id: input.sourceDraftOutreachId,
                outreachType: OutreachType.nativeDoorKnocking,
                status: OutreachStatus.draft,
                campaignId: scope.campaignId,
                organizationSlug: scope.organizationSlug,
              },
            })
          }

          return { turfId: turf.id, outreachId: envelope.id }
        },
        { timeout: CREATE_TX_TIMEOUT_MS },
      )
      // Two presses of the same card raced past `anchorLink`, and the unique
      // index on the key let one through. Hand back that walk, as the other
      // proposal paths hand back theirs, and record it.
      .catch(async (err: Error) => {
        const replay =
          envelopeLink.proposalKey &&
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
            ? await this.client.outreach.findUnique({
                where: { proposalKey: envelopeLink.proposalKey },
                select: {
                  id: true,
                  organizationSlug: true,
                  outreachType: true,
                  doorKnockingTurfId: true,
                },
              })
            : null
        if (
          !replay ||
          replay.organizationSlug !== organization.slug ||
          replay.outreachType !== OutreachType.nativeDoorKnocking ||
          replay.doorKnockingTurfId === null
        ) {
          throw err
        }
        await this.priorityStatus.recordOutreachSentOrLog(
          replay.id,
          envelopeLink.proposalKey ?? null,
        )
        return { replayedTurfId: replay.doorKnockingTurfId }
      })
    if ('replayedTurfId' in created) {
      return this.turfs.get(
        created.replayedTurfId,
        organization.slug,
        actorUserId,
        undefined,
      )
    }
    const { turfId, outreachId } = created

    // Fired after the transaction commits so the rollup counts the turf that
    // was actually persisted, and void-and-caught so a Segment hiccup cannot
    // fail a create the vendor has already been paid for.
    void this.stats
      .emitCanvassingTotals(actorUserId, organization.slug)
      .catch(() => undefined)

    // Drawing the walk is when a door-knocking check is out, the way a phone
    // list being built is for a call.
    if (envelopeLink.proposalKey) {
      await this.priorityStatus.recordOutreachSentOrLog(
        outreachId,
        envelopeLink.proposalKey,
      )
    }

    // Read back outside the transaction so the response is built by the one
    // function that builds every turf response, counts included — the new
    // list appears on the rail with the same shape it will have on reload.
    // No role to check here: creating a turf is manager+ only, and the
    // creator reading back their own just-created turf needs no assignment
    // gate — an undefined role is the guard's own "unrestricted" no-op.
    return this.turfs.get(turfId, organization.slug, actorUserId, undefined)
  }

  // The buy at first knock. Creating a campaign no longer spends anything, so
  // this is where the money is: one press, by the person about to walk the
  // turf, who is the first person in the chain who actually knows whether
  // they are walking or driving it.
  //
  // It resolves no audience. The doors were frozen when the turf was drawn
  // (`freezeStops`), so all this buys is the ORDER to walk them in — which
  // is why it cannot fail on a roster that has grown past the 150-stop cap
  // in the meantime, and why it makes no people-db call at all.
  //
  // A volunteer may press it for a turf they are assigned to. That makes it
  // the first spend a volunteer can trigger, which is deliberate: they are
  // the ones at the door, and the alternative is a canvasser who cannot
  // start without a manager. The assignment check is the same one the walk
  // and the complete press already run.
  async buildRouteForTurf(
    organization: Organization,
    turfId: number,
    request: BuildDoorKnockingRoute,
    actorUserId: number,
    role: OrganizationRole | undefined,
  ): Promise<DoorKnockingTurf> {
    const turf = await this.turfs.findForOrganization(turfId, organization.slug)
    await assertVolunteerAssignedToOutreach(
      this.moduleRef,
      role,
      turf.outreach.id,
      actorUserId,
      'Turf not found',
    )

    // Already bought, so hand back what exists rather than buying a second
    // answer to the same question. This is the ordinary case, not the
    // exceptional one: two people on a team can open the same turf, and a
    // route is documented as never re-bought. The genuine race is closed
    // under the lock below; this is what keeps the common repeat free.
    if (turf.route) {
      return this.turfs.get(turfId, organization.slug, actorUserId, role)
    }

    await this.client.$transaction(
      async (tx) => {
        // The lock every other turf mutation takes, for the reason it was
        // written: two presses of the SAME turf must not both call the
        // vendor. That was impossible while routes were bought at create —
        // nothing else could name the turf yet — and it is possible again.
        // It also holds off a delete landing between the read above and the
        // write below.
        await lockTurf(tx, turfId)

        const locked = await tx.doorKnockingTurf.findFirst({
          where: { id: turfId, ...activeTurfScope(organization.slug) },
          select: {
            id: true,
            route: { select: { id: true } },
            stops: {
              orderBy: { id: Prisma.SortOrder.asc },
              select: {
                id: true,
                lat: true,
                lng: true,
                displayAddress: true,
                targets: { select: { addressKey: true } },
              },
            },
          },
        })
        if (!locked) {
          throw new NotFoundException('Turf not found')
        }
        // The loser of a real race. It waited on the lock, the winner bought
        // the route, and the honest answer is that route — the same one the
        // short-circuit above gives a press that arrived a second later.
        if (locked.route) return
        // A turf with no doors cannot be produced by `create`, which refuses
        // an empty polygon before it writes anything. Loud rather than a
        // vendor call with no jobs in it.
        if (locked.stops.length === 0) {
          throw new BadRequestException(
            'This turf has no doors to route. Delete it and draw a new one.',
          )
        }

        const stops = locked.stops.map((stop) => ({
          lat: stop.lat,
          lng: stop.lng,
          displayAddress: stop.displayAddress,
          people: stop.targets,
        }))

        const route = await this.buildRoute(
          tx,
          organization.slug,
          turfId,
          stops,
          request,
        )
        await this.applyWalkOrder(
          tx,
          route.plan,
          locked.stops.map((stop) => stop.id),
        )

        await tx.outreach.update({
          where: { doorKnockingTurfId: turfId },
          data: { doorKnockingRouteId: route.id },
        })
      },
      { timeout: CREATE_TX_TIMEOUT_MS },
    )

    return this.turfs.get(turfId, organization.slug, actorUserId, role)
  }

  // Freezes the audience. One stop per door and one target per resident
  // behind it, written the moment the turf is drawn and never resolved
  // again.
  //
  // This is what the 150-stop cap actually bounds. Re-resolving the roster
  // when the route is bought would let a turf drawn in March be walked in
  // June against June's registrations — and the cap is checked at drawing
  // time, so a turf that had grown past it in between would simply refuse to
  // route, discovered by a canvasser standing at the first door with nothing
  // to do about it.
  private async freezeStops(
    tx: Prisma.TransactionClient,
    turfId: number,
    stops: PlannedStop[],
    plan: RoutePlannerPlan | null,
  ): Promise<void> {
    // A create that bought a route already knows the order, so it lands on
    // the same insert rather than as an update a moment later. A create that
    // did not leaves all three null, and `applyWalkOrder` fills them in when
    // somebody buys.
    const order = walkOrderByStopIndex(plan)

    const rows = await tx.doorKnockingStop.createManyAndReturn({
      data: stops.map((stop, index) => ({
        doorKnockingTurfId: turfId,
        lat: stop.lat,
        lng: stop.lng,
        displayAddress: stop.displayAddress,
        seq: order.get(index)?.seq ?? null,
        legSeconds: order.get(index)?.legSeconds ?? null,
        legMeters: order.get(index)?.legMeters ?? null,
      })),
      select: { id: true, lat: true, lng: true },
    })

    // Matched back by COORDINATE rather than by array position. `buildStops`
    // groups doors on a ~1m coordinate key, so every stop here has a
    // distinct one and the match is provable; trusting the returned order
    // would be a silent mis-assignment of people to doors if it ever changed.
    const idByCoordinate = new Map(
      rows.map((row) => [coordinateKey(row.lat, row.lng), row.id]),
    )
    const stopIds = stops.map(
      (stop) => idByCoordinate.get(coordinateKey(stop.lat, stop.lng))!,
    )

    await tx.doorKnockingStopTarget.createMany({
      data: stops.flatMap((stop, index) =>
        stop.people.map((person) => ({
          doorKnockingStopId: stopIds[index]!,
          personId: person.id,
          name:
            [person.firstName, person.lastName].filter(Boolean).join(' ') ||
            null,
          addressKey: person.addressKey,
        })),
      ),
    })
  }

  // The paid half: the vendor call, the ledger write and the route row. It
  // is a method rather than lines inside `create` because the same purchase
  // has two callers, a create that was handed a travel mode and the buy at
  // first knock above.
  //
  // It returns the plan as well as the route because the two callers write
  // the walk order differently — a create has not inserted its stops yet and
  // puts the order straight onto them, the buy has to update rows that
  // already exist.
  private async buildRoute(
    tx: Prisma.TransactionClient,
    organizationSlug: string,
    turfId: number,
    stops: RoutableStop[],
    request: BuildDoorKnockingRoute,
  ): Promise<{ id: number; plan: RoutePlannerPlan }> {
    const plan = await this.planStops(stops, request, organizationSlug)

    // Priced off what the vendor was actually sent, not off stops.length:
    // the anchors are billed locations, the Route Planner's rate is
    // quadratic under ten of them, and the path-geometry fetch is a second
    // billed call whose waypoint count includes those anchors.
    // `routingWaypoints` is 0 when that call never completed, which is the
    // only thing that makes it free.
    const credits: RouteCredits = {
      route_planner: routePlannerCredits(plan.locations),
      routing: routingCredits(plan.routingWaypoints, plan.totalMeters),
    }

    // The vendor has been paid. Record it before anything below can fail,
    // and on `this.client` rather than `tx` so the ledger row survives a
    // rollback of the freeze — otherwise the budget forgets a call that
    // really happened and hands the same allowance out again.
    await this.recordSpend(organizationSlug, turfId, stops.length, credits)

    const route = await tx.doorKnockingRoute.create({
      data: {
        doorKnockingTurfId: turfId,
        mode: request.mode,
        loop: request.loop,
        totalSeconds: plan.totalSeconds,
        totalMeters: plan.totalMeters,
        credits: credits.route_planner + credits.routing,
        pathGeometry: plan.pathGeometry ?? undefined,
      },
      select: { id: true },
    })

    return { id: route.id, plan }
  }

  // The order, written onto doors that already exist — the buy's half of
  // what `freezeStops` does at creation. One statement rather than one per
  // stop, because there are up to 150 of them and this sits inside a
  // transaction that has just made a vendor call.
  //
  // Safe against the `(turf, seq)` unique index only because every seq it
  // touches is currently NULL: a route is bought once and never re-ordered,
  // so this never has to renumber rows around each other.
  private async applyWalkOrder(
    tx: Prisma.TransactionClient,
    plan: RoutePlannerPlan,
    stopIds: number[],
  ): Promise<void> {
    const order = walkOrderByStopIndex(plan)
    const entries = [...order.entries()]
    const ids = entries.map(([stopIndex]) => stopIds[stopIndex]!)
    const seqs = entries.map(([, leg]) => leg.seq)
    const legSeconds = entries.map(([, leg]) => leg.legSeconds)
    const legMeters = entries.map(([, leg]) => leg.legMeters)

    await tx.$executeRaw`
      UPDATE "door_knocking_stop" AS s
      SET "seq" = v.seq,
          "leg_seconds" = v.leg_seconds,
          "leg_meters" = v.leg_meters
      FROM unnest(
        ${ids}::int[],
        ${seqs}::smallint[],
        ${legSeconds}::int[],
        ${legMeters}::int[]
      ) AS v(id, seq, leg_seconds, leg_meters)
      WHERE s."id" = v.id
    `
  }

  // A failed ledger write must not fail a purchase the vendor already billed,
  // so this logs and continues. The consequence of losing a row is an
  // under-count of the daily budget — far cheaper than rejecting paid work.
  private async recordSpend(
    organizationSlug: string,
    turfId: number,
    stops: number,
    credits: RouteCredits,
  ): Promise<void> {
    const billed = credits.route_planner + credits.routing

    // `waypoints` is stops and only stops, and it does not convert into
    // `credits`, which counts two APIs at two rates. Read this line for money
    // through `credits` and for size through `waypoints`; neither divides into
    // the other. Nothing is denominated in stops any more — the daily budget
    // that was is gone — so `waypoints` is here to say how big the route was,
    // not what it was allowed to be.
    //
    // Emitted before the ledger write and independently of its outcome: the
    // vendor has already billed, so this line — not the ledger — is what every
    // spend query and all five credit alerts actually count. A lost ledger row
    // must not be able to hide money that left. Carries organizationSlug so
    // per-org-per-day spend is queryable in Loki without the cardinality cost
    // of a Prometheus label, which is how a fired budget tier gets narrowed to
    // the organization that caused it.
    this.logger.info({
      event: 'DoorKnockingSpend',
      organizationSlug,
      turfId,
      waypoints: stops,
      credits: billed,
    })
    recordGeoapifyCredits('route_planner', credits.route_planner)
    recordGeoapifyCredits('routing', credits.routing)

    try {
      await recordWaypointSpend(this.client, {
        organizationSlug,
        doorKnockingTurfId: turfId,
        waypoints: stops,
        credits: billed,
      })
    } catch (error) {
      this.logger.error(
        { error, organizationSlug, turfId, stops },
        'failed to record door-knocking route planner spend',
      )
    }
  }

  private buildStops(
    people: EvaluatedPerson[],
    polygon: GeoJsonPolygon,
    isServe: boolean,
  ): PlannedStop[] {
    // Deterministic input order (addressKey, then person id) so the same
    // turf always yields the same stops, anchors, and vendor request.
    const inside = people
      .filter((person) => pointInPolygon(person.lng, person.lat, polygon))
      .sort(
        (a, b) =>
          a.addressKey.localeCompare(b.addressKey) || a.id.localeCompare(b.id),
      )
    if (inside.length === 0) {
      throw new BadRequestException(emptyTurfMessage(isServe))
    }

    const byCoordinate = new Map<string, PlannedStop>()
    for (const person of inside) {
      // Snapped to ~1m rather than compared exactly: two voter rows for one
      // building whose coordinates differ in the last decimal used to become
      // two stops, which the route planner was then free to put a trip across
      // the street between. The stop still keeps the first resident's real
      // coordinate — this is a grouping key, not a position.
      const key = coordinateKey(person.lat, person.lng)
      let stop = byCoordinate.get(key)
      if (!stop) {
        stop = {
          lat: person.lat,
          lng: person.lng,
          displayAddress: person.displayAddress,
          people: [],
        }
        byCoordinate.set(key, stop)
      }
      stop.people.push(person)
    }

    const stops = [...byCoordinate.values()]
    if (stops.length > MAX_STOPS) {
      throw new BadRequestException(
        `This turf has ${stops.length} stops — the maximum is ${MAX_STOPS}. ` +
          'Draw a smaller area or narrow the filters',
      )
    }
    return stops
  }

  // The vendor orders BLOCK FACES; this orders the doors inside them.
  //
  // Sending it the doors themselves is what produced the reported zigzag: with
  // nothing but coordinates to go on it minimizes travel time, and crossing a
  // residential street costs about a minute either way, so two even-side
  // neighbours with an odd-side door between them is a perfectly good answer
  // to the question we were asking. Grouping first asks a better one — which
  // block face next — and leaves the part that is genuinely a routing problem
  // where the road network is. See utils/blockFace.util.ts.
  private async planStops(
    stops: RoutableStop[],
    request: BuildDoorKnockingRoute,
    organizationSlug: string,
  ): Promise<RoutePlannerPlan> {
    const faces = groupIntoBlockFaces(stops)

    // One face is not a routing problem, and asking anyway is a request the
    // vendor cannot answer. Every anchor below is placed ON a face
    // representative, so with a single face the lone job and both anchors are
    // the same point: the request collapses to one unique coordinate, and
    // Geoapify answers it with no plan at all and
    // `issues: {unassigned_agents: [0], unassigned_jobs: [0]}` — which
    // planRoute raises as a 502. Reproduced against the live API on known-good
    // walkable coordinates, where the identical one-job request plans fine as
    // soon as an anchor moves off the job, so what it refuses is the collapse
    // and not the geography.
    //
    // Not asking loses nothing. The vendor's only contribution is the face
    // ORDER, which is `[0]` when there is one face, and its legs and totals
    // are discarded and re-derived below in either case. `locations: 0` is
    // what keeps the ledger honest: no call was made, so nothing was billed.
    let plan: RoutePlannerPlan
    try {
      plan =
        faces.length < 2
          ? SINGLE_FACE_PLAN
          : await this.orderFaces(faces, stops, request, organizationSlug)
    } catch (error) {
      // A refusal is about these coordinates and will be the same refusal
      // tomorrow, so it becomes a 400 naming the addresses rather than a 502
      // asking the candidate to wait. Anything else — a timeout, a vendor 5xx,
      // a response we could not read — keeps the status planRoute gave it.
      if (error instanceof RoutePlanRejectedError) {
        throw this.unroutableTurfError(error, faces, stops, request)
      }
      throw error
    }

    // An open walk is planned as a closed one (see orderFaces) and opened at
    // its longest leg, so it starts and ends at the turf's edges rather than
    // being pinned to finish in the middle. The vendor reports the leg into
    // each face; the leg that closes the tour is what its total has left over.
    let faceOrder = plan.orderedJobIds.map(Number)
    let faceLegSeconds = plan.legSeconds
    let faceLegMeters = plan.legMeters
    if (!request.loop && faceOrder.length > 1) {
      const sum = (values: number[]) =>
        values.reduce((total, value) => total + value, 0)
      const closing = (legs: number[], total: number) =>
        total - sum(legs) + (legs[0] ?? 0)
      const cycleMeters = [
        closing(plan.legMeters, plan.totalMeters),
        ...plan.legMeters.slice(1),
      ]
      const cycleSeconds = [
        closing(plan.legSeconds, plan.totalSeconds),
        ...plan.legSeconds.slice(1),
      ]
      const cut = cycleMeters.reduce(
        (longest, meters, position) =>
          meters > cycleMeters[longest]! ? position : longest,
        0,
      )
      const rotate = <Value>(values: Value[]) => [
        ...values.slice(cut),
        ...values.slice(0, cut),
      ]
      faceOrder = rotate(faceOrder)
      faceLegSeconds = [0, ...rotate(cycleSeconds).slice(1)]
      faceLegMeters = [0, ...rotate(cycleMeters).slice(1)]
    }

    const sequenced = sequenceBlockFaces({
      stops,
      faces,
      faceOrder,
      faceLegSeconds,
      faceLegMeters,
      mode: request.mode,
      loop: request.loop,
    })

    // Straight legs between consecutive doors only hold along one side of one
    // street. A sparse list has a face per door, so every leg crosses the
    // neighbourhood, and drawn straight they cut through blocks and water. The
    // Routing API walks the final door order on the real streets and measures
    // each leg between the doors actually left and entered, at 1 credit per
    // door beside the planner's 10 per face.
    const walked = sequenced.stopIndexes.map(
      (stopIndex) => [stops[stopIndex]!.lng, stops[stopIndex]!.lat] as LngLat,
    )
    if (request.loop && walked.length > 1) walked.push(walked[0]!)
    const path = await this.geoapify.routeThrough({
      mode: request.mode,
      waypoints: walked,
      organizationSlug,
    })

    // Totals are re-derived rather than passed through: the vendor's are for
    // its own tour of representatives, and the per-leg numbers on the walk
    // sheet should add up to the total printed above them.
    if (!path.legs) {
      return {
        ...plan,
        orderedJobIds: sequenced.stopIndexes.map(String),
        legSeconds: sequenced.legSeconds,
        legMeters: sequenced.legMeters,
        totalSeconds: sequenced.totalSeconds,
        totalMeters: sequenced.totalMeters,
        routingWaypoints: path.billedWaypoints,
        pathGeometry: path.geometry,
      }
    }
    // Next-door neighbours on one side of one street keep the straight
    // sidewalk leg. Routing snaps each door to its nearest road, and a house
    // whose point sits nearer the street behind it would otherwise be reached
    // by walking around the block.
    const legs = path.legs.map((leg, index) =>
      sequenced.continuesFace[index + 1]
        ? {
            seconds: sequenced.legSeconds[index + 1]!,
            meters: sequenced.legMeters[index + 1]!,
          }
        : leg,
    )
    const geometry: RoutePathGeometry | null =
      path.geometry?.type === 'MultiLineString' &&
      path.geometry.coordinates.length === legs.length
        ? {
            type: 'MultiLineString',
            coordinates: path.geometry.coordinates.map((line, index) =>
              sequenced.continuesFace[index + 1]
                ? [walked[index]!, walked[index + 1]!]
                : line,
            ),
          }
        : path.geometry
    return {
      ...plan,
      orderedJobIds: sequenced.stopIndexes.map(String),
      legSeconds: sequenced.stopIndexes.map((_, position) =>
        position === 0 ? 0 : legs[position - 1]!.seconds,
      ),
      legMeters: sequenced.stopIndexes.map((_, position) =>
        position === 0 ? 0 : legs[position - 1]!.meters,
      ),
      totalSeconds: legs.reduce((sum, leg) => sum + leg.seconds, 0),
      totalMeters: legs.reduce((sum, leg) => sum + leg.meters, 0),
      routingWaypoints: path.billedWaypoints,
      pathGeometry: geometry,
    }
  }

  // Turns the vendor's opaque job ids back into addresses a candidate can find
  // on the map and redraw around.
  //
  // A job is a block FACE, and the vendor only ever saw that face's
  // representative — so the refusal is about that one coordinate, not about
  // every door on the street. Naming the representative is therefore the
  // honest answer, and naming all of the face's doors would invent a problem
  // for addresses nothing was ever asked about.
  private unroutableTurfError(
    error: RoutePlanRejectedError,
    faces: BlockFace[],
    stops: RoutableStop[],
    request: BuildDoorKnockingRoute,
  ): BadRequestException {
    const addresses = error.unroutableJobIds
      .map((jobId) => faces[Number(jobId)])
      .filter((face): face is BlockFace => face !== undefined)
      .map((face) => stops[representativeOf(face, stops)]!.displayAddress)

    // Kept as a log line as well as a message: 400s are excluded from the
    // route alerts by design (docs/observability.md § Server-errors-only
    // controllers), so without this the only record that the vendor could not
    // reach one of our geocodes would be the one the candidate reads and
    // closes.
    this.logger.warn(
      {
        unroutableJobIds: error.unroutableJobIds,
        addresses,
        mode: request.mode,
      },
      'door-knocking turf contains stops the route planner cannot reach',
    )

    const travel = request.mode === 'walk' ? 'on foot' : 'by road'
    if (!addresses.length) {
      return new BadRequestException(
        `We couldn't build a route for this turf. Some of these addresses may ` +
          `not be reachable ${travel} — try drawing a slightly different area.`,
      )
    }

    const named = addresses.slice(0, MAX_NAMED_UNROUTABLE).join(', ')
    const rest = addresses.length - MAX_NAMED_UNROUTABLE
    const list = rest > 0 ? `${named} and ${rest} more` : named
    const them = addresses.length > 1 ? 'them' : 'it'
    return new BadRequestException(
      `We couldn't find a way to reach ${list} ${travel}. Redraw the turf to ` +
        `leave ${them} out, then build the route again.`,
    )
  }

  // The billed call: which face to walk next, asked of the road network.
  private async orderFaces(
    faces: BlockFace[],
    stops: RoutableStop[],
    request: BuildDoorKnockingRoute,
    organizationSlug: string,
  ): Promise<RoutePlannerPlan> {
    const representatives = faces.map((face) => representativeOf(face, stops))
    const jobs = representatives.map((stopIndex, faceIndex) => ({
      id: String(faceIndex),
      location: [stops[stopIndex]!.lng, stops[stopIndex]!.lat] as LngLat,
    }))

    // Anchors are deterministic, never random, and are placed on face
    // representatives for the same reasons they were placed on stops. Loop:
    // start = end at the first by address (a closed tour is the same cycle
    // from anywhere, so the anchor is cost-free). Open: start = end on the
    // face nearest the centroid, and planStops opens that closed tour at its
    // longest leg. An end-only anchor there pinned every open walk to finish
    // in the middle of the turf: 1,400m against a best of 968m on a six-door
    // Cheyenne turf, where the closed-then-opened tour walks 1,066m.
    //
    // The open anchor sits on the face NEAREST the centroid, and the one thing
    // it must not be is the farthest — which is what it used to be, chosen so
    // the walk ended at the turf's far edge. The farthest face from the centre
    // is also exactly where a bad geocode lands, and an anchor the road network
    // cannot reach is the worst input this API takes: measured against the live
    // Route Planner, an unreachable anchor makes it sit on the request until its
    // own gateway gives up at 120s (3 of 3 attempts, HTTP 504), which our 30s
    // deadline turns into a timeout nobody can act on. Worse, when it does
    // answer it marks EVERY job unassigned, so the one broken address is
    // indistinguishable from a turf that cannot be walked at all.
    //
    // Anchoring at the centre buys the diagnosis. On an 8-face Lincoln Park
    // turf with one unroutable stop added, the far-edge anchor returns no plan and all 9 jobs unassigned, while the
    // central anchor returns the other 8 planned and `unassigned_jobs: [8]` —
    // the single address to name, which is what makes the 400 below possible.
    const anchorStops = representatives.map((stopIndex) => stops[stopIndex]!)
    let agent: { start_location?: LngLat; end_location?: LngLat }
    if (request.loop) {
      const anchorIndex = anchorStops.reduce(
        (best, stop, index) =>
          stop.displayAddress.localeCompare(anchorStops[best]!.displayAddress) <
          0
            ? index
            : best,
        0,
      )
      const anchor = jobs[anchorIndex]!.location
      agent = { start_location: anchor, end_location: anchor }
    } else {
      const centroidLat =
        anchorStops.reduce((sum, stop) => sum + stop.lat, 0) /
        anchorStops.length
      const centroidLng =
        anchorStops.reduce((sum, stop) => sum + stop.lng, 0) /
        anchorStops.length
      const anchorIndex = anchorStops.reduce((best, stop, index) => {
        const d = (s: RoutableStop) =>
          (s.lat - centroidLat) ** 2 + (s.lng - centroidLng) ** 2
        return d(stop) < d(anchorStops[best]!) ? index : best
      }, 0)
      const anchor = jobs[anchorIndex]!.location
      agent = { start_location: anchor, end_location: anchor }
    }

    // Checked here rather than on the stop list, because these are the
    // coordinates the request actually carries, and before the call rather
    // than after it, because the vendor's answer to this is a 400 we would
    // have to pay for and then mistranslate.
    if (request.mode === 'walk') {
      const spread = maxPairwiseMeters(anchorStops)
      if (spread > WALK_SPREAD_LIMIT_METERS) {
        throw new BadRequestException(
          `This turf spans about ${Math.round(spread / 1000)} km, which is too ` +
            `far apart to plan as a walk. Draw a smaller area, or switch to ` +
            `driving.`,
        )
      }
    }

    return this.geoapify.planRoute({
      mode: request.mode,
      agent,
      jobs,
      // The plan's polyline would thread the face representatives, not the
      // doors. planStops buys the path through the doors instead, once their
      // order is known.
      fetchGeometry: false,
      organizationSlug,
    })
  }
}
