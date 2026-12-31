import {
  GatewayTimeoutException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import {
  DoorKnockingDemographicsShape,
  DoorKnockingResidentsResponse,
  DoorKnockingRoutePayload,
  DoorKnockStatus,
  isCivicPanelOnlyList,
  NotAVoterReason,
  RoutePayloadAddress,
  RoutePayloadRepresenting,
  RoutePayloadTarget,
  RoutePayloadTargetNotes,
  RouteTargetActivity,
} from '@goodparty_org/contracts'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { VOTER_QUERY_TIMEOUT_ERROR_CODE } from '@/shared/constants/voterData.consts'
import { CIVIC_PANEL_ONLY_SELECT } from '@/voters/util/civicPanelOnlySelect.util'
import { ContactsService } from '@/contacts/services/contacts.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import {
  DoorKnockingStopTarget,
  Organization,
  OrganizationRole,
  Prisma,
} from '../../generated/prisma'
import { assertVolunteerAssignedToOutreach } from '../utils/doorKnockingAccess.util'
import { DoorKnockingActivityService } from './doorKnockingActivity.service'
import { DoorKnockingNotesService } from './doorKnockingNotes.service'
import { DoorKnockingPeopleApiService } from './doorKnockingPeopleApi.service'
import { DoorKnockingStatusService } from './doorKnockingStatus.service'
import {
  renderDoorAddress,
  splitUnitAddress,
  streetLineOfStop,
} from '../utils/unitAddress.util'
import { activeTurfScope } from '../utils/turfScope.util'

// The stops hang off the TURF and are ordered by the route's `seq`, so the
// walk is one include off the turf rather than two. `seq` is non-null for
// every stop here — an unrouted turf is refused before this is read.
//
// The envelope is on the turf too. Its id resolves a volunteer's
// OutreachAssignment (ENG-11051); `script` is the talking-points card the
// candidate froze with the list.
const TURF_INCLUDE = {
  stops: {
    orderBy: { seq: Prisma.SortOrder.asc },
    include: { targets: true },
  },
  outreach: { select: { id: true, script: true } },
  route: true,
  voterFileFilter: { select: CIVIC_PANEL_ONLY_SELECT },
} as const satisfies Prisma.DoorKnockingTurfInclude

type LiveAddress = DoorKnockingResidentsResponse['addresses'][number]

const isVoterQueryTimeout = (err: GatewayTimeoutException): boolean => {
  const response = err.getResponse()
  return (
    typeof response === 'object' &&
    response !== null &&
    'errorCode' in response &&
    response.errorCode === VOTER_QUERY_TIMEOUT_ERROR_CODE
  )
}

const composeName = (
  person: { firstName: string | null; lastName: string | null } | undefined,
): string | null =>
  person
    ? [person.firstName, person.lastName].filter(Boolean).join(' ') || null
    : null

type LiveTarget = LiveAddress['targets'][number]

// The eleven attributes people-api resolved for a live target, copied onto the
// route payload one for one. Every one is null for a target with no live row
// (`mayHaveMoved`), like age, party and the phone numbers beside them.
//
// Hand-written rather than a spread of `livePerson` so the two contracts stay
// two decisions: the residents response is an internal S2S shape and the route
// payload is what reaches a canvasser's phone, and a field added to the former
// should not arrive on the latter without anyone choosing it. The explicit
// `Pick` is what makes forgetting one a type error instead of a hole.
const demographicsOf = (
  livePerson: LiveTarget | undefined,
  isServe: boolean,
): Pick<RoutePayloadTarget, keyof typeof DoorKnockingDemographicsShape> => ({
  registeredVoter: livePerson?.registeredVoter ?? null,
  turnoutLikelihood: livePerson?.turnoutLikelihood ?? null,
  maritalStatus: livePerson?.maritalStatus ?? null,
  hasChildrenUnder18: livePerson?.hasChildrenUnder18 ?? null,
  veteranStatus: livePerson?.veteranStatus ?? null,
  homeowner: livePerson?.homeowner ?? null,
  businessOwner: livePerson?.businessOwner ?? null,
  levelOfEducation: livePerson?.levelOfEducation ?? null,
  estimatedIncomeAmount: livePerson?.estimatedIncomeAmount ?? null,
  language: livePerson?.language ?? null,
  // Never for Serve, on the same terms as `politicalParty` below: an
  // elected official may not have a list cut by ethnicity (#1933), and a
  // per-person value at the door is that cut arriving one canvasser at a
  // time. Nulled at the payload rather than filtered out of the people-api
  // read, because the residents response is shared with the pack's own
  // district-scoped ethnicity dim.
  ethnicityGroup: isServe ? null : (livePerson?.ethnicityGroup ?? null),
})

@Injectable()
export class DoorKnockingServeService extends createPrismaBase(
  MODELS.DoorKnockingRoute,
) {
  constructor(
    private readonly peopleApi: DoorKnockingPeopleApiService,
    private readonly contacts: ContactsService,
    // The same derivation the rail's per-list counts read. Shared rather than
    // duplicated: the sheet quoting this payload and the row above it must
    // report one list identically.
    private readonly status: DoorKnockingStatusService,
    private readonly activity: DoorKnockingActivityService,
    private readonly notes: DoorKnockingNotesService,
    // For the position name behind the door script's opener. Injected rather
    // than reached through `moduleRef` like the assignment check below:
    // OrganizationsModule is a plain import of this module with no cycle
    // through it, so there is nothing here for a lazy lookup to break.
    private readonly organizations: OrganizationsService,
    private readonly moduleRef: ModuleRef,
  ) {
    super()
  }

  // Every read of a route = the frozen artifact + live enrichment: current
  // residents from people-api and org-wide knock statuses from the CRM's
  // door-knock interactions (prior-route and prior-campaign contact is
  // deliberately visible at the door).
  async serve(
    turfId: number,
    organization: Organization,
    userId: number,
    role: OrganizationRole | undefined,
  ): Promise<DoorKnockingRoutePayload> {
    const turf = await this.client.doorKnockingTurf.findFirst({
      where: { id: turfId, ...activeTurfScope(organization.slug) },
      include: TURF_INCLUDE,
    })
    if (!turf) {
      throw new NotFoundException('Turf not found')
    }
    // The doors exist from the moment the turf is drawn; the ORDER to walk
    // them in does not, and a walk with no order is not a walk. So this is
    // still the unrouted refusal it always was.
    if (!turf.route) {
      throw new NotFoundException('This turf has not been knocked yet')
    }
    const route = turf.route
    if (!turf.outreach) {
      throw new Error(
        `Door-knocking turf ${turf.id} has no outreach envelope; every ` +
          'turf is created with one in the same transaction',
      )
    }
    await assertVolunteerAssignedToOutreach(
      this.moduleRef,
      role,
      turf.outreach.id,
      userId,
      'Turf not found',
    )

    // The walk order, narrowed once. The three columns are nullable because
    // a turf's doors exist before its route does, but they are written in
    // the same transaction that creates the route — so a null here on a
    // routed turf is a broken invariant and not a case to render around.
    const stops = turf.stops.map((stop) => {
      const { seq, legSeconds, legMeters } = stop
      if (seq === null || legSeconds === null || legMeters === null) {
        throw new Error(
          `Door-knocking stop ${stop.id} has no walk order although turf ` +
            `${turf.id} is routed; the route writes both together`,
        )
      }
      return { ...stop, seq, legSeconds, legMeters }
    })

    const targets = stops.flatMap((stop) => stop.targets)
    const addressKeys = [...new Set(targets.map((t) => t.addressKey))]
    const targetPersonIds = [...new Set(targets.map((t) => t.personId))]

    // knock() can't freeze a targetless route, but guard anyway: people-api
    // rejects empty key arrays, which would surface here as a 502.
    let residents: DoorKnockingResidentsResponse = { addresses: [] }
    let liveLookupUnavailable = false
    if (targets.length > 0) {
      const { districtId, dataset } =
        await this.contacts.resolveEligibleDistrict(organization)
      const loadResidents = () =>
        this.peopleApi.residents({
          districtId,
          dataset,
          addressKeys,
          targetPersonIds,
        })
      // A 504 from the 10-second inline wait is usually queue time, not a bad
      // route: retry once, then serve the frozen route with live-only fields
      // null rather than blocking the whole walk. A 502 and a 500 still fail.
      for (let attempt = 1; ; attempt++) {
        try {
          residents = await loadResidents()
          break
        } catch (err) {
          if (
            !(
              err instanceof GatewayTimeoutException && isVoterQueryTimeout(err)
            )
          ) {
            throw err
          }
          if (attempt < 2) continue
          liveLookupUnavailable = true
          this.logger.warn(
            { turfId: turf.id, districtId },
            'Door-knocking live voter refresh timed out twice; serving ' +
              'frozen route',
          )
          break
        }
      }
    }
    const liveByAddressKey = new Map<string, LiveAddress>(
      residents.addresses.map((address) => [address.addressKey, address]),
    )
    // The system-wide Win/Serve signal — the `eo-` slug prefix and nothing
    // else (src/contacts/AGENTS.md), the same check `phoneBankingList.service`
    // makes. It answers two questions here: what the payload declares itself
    // to be, and whether party may appear on it at all.
    const isServe = organization.slug.startsWith('eo-')

    const [
      statusByPersonId,
      doNotKnockPersonIds,
      notAVoterReasons,
      historyByPersonId,
      notesByPersonId,
      representing,
    ] = await Promise.all([
      this.status.latestKnockStatuses(organization.slug, targetPersonIds),
      this.status.doNotKnockPersonIds(organization.slug, targetPersonIds),
      this.status.notAVoterReasons(organization.slug, targetPersonIds),
      this.activity.historyByPersonId(organization.slug, targetPersonIds),
      // Every target's notes in one query, alongside the other live reads
      // rather than per target inside the map below.
      this.notes.notesByPersonId(organization.slug, targetPersonIds),
      this.resolveRepresenting(organization),
    ])

    return {
      route: {
        id: route.id,
        doorKnockingTurfId: route.doorKnockingTurfId,
        mode: route.mode,
        loop: route.loop,
        totalSeconds: route.totalSeconds,
        totalMeters: route.totalMeters,
        stopCount: stops.length,
        createdAt: route.createdAt,
      },
      pathGeometry: route.pathGeometry ?? null,
      stops: stops.map((stop) => {
        // The building's own line, with whichever door's unit the frozen
        // column happened to capture taken back off. Computed once and used
        // for both the stop's name and the full address of every door under
        // it, so the two cannot disagree about which house this is.
        const streetLine = streetLineOfStop(
          stop.displayAddress,
          stop.targets.map((target) => target.addressKey),
        )
        const addresses = this.buildAddresses(
          stop.targets,
          streetLine,
          liveByAddressKey,
          statusByPersonId,
          doNotKnockPersonIds,
          notAVoterReasons,
          historyByPersonId,
          notesByPersonId,
          isServe,
          liveLookupUnavailable,
        )
        return {
          id: stop.id,
          seq: stop.seq,
          lat: stop.lat,
          lng: stop.lng,
          displayAddress: streetLine,
          legSeconds: stop.legSeconds,
          legMeters: stop.legMeters,
          addresses,
        }
      }),
      isServe,
      representing,
      // Omitted rather than sent as '' when the envelope has no script, which
      // is every list created before the wizard's points step shipped and
      // every list whose candidate skipped it. The client falls back to the
      // static card on both, so absent and empty must not be distinguishable
      // — see the field's note on the payload schema.
      ...(turf.outreach.script ? { talkingPoints: turf.outreach.script } : {}),
      civicPanelOnly: isServe && isCivicPanelOnlyList(turf.voterFileFilter),
    }
  }

  // Whose campaign or office this walk is for. The owner is the candidate on
  // Win and the office holder on Serve — the same person `useUser()` resolves
  // to on the dashboard walk, which is why a candidate knocking their own turf
  // reads the identical opener whether it came from here or from their session.
  //
  // Best-effort by design: `resolvePositionNameByOrganizationSlug` calls
  // election-api when the org carries a `positionId`, and a canvasser standing
  // on a porch should not lose their walk because that call failed. A thrown
  // error or a missing name yields `undefined`, which the contract documents as
  // "fall back to the pre-ship opener" rather than an error state.
  private async resolveRepresenting(
    organization: Organization,
  ): Promise<RoutePayloadRepresenting | undefined> {
    try {
      const [owner, office] = await Promise.all([
        this.client.user.findUnique({
          where: { id: organization.ownerId },
          select: { firstName: true, lastName: true, name: true },
        }),
        this.organizations.resolvePositionNameByOrganizationSlug(
          organization.slug,
        ),
      ])
      const name =
        [owner?.firstName, owner?.lastName].filter(Boolean).join(' ').trim() ||
        (owner?.name ?? '').trim()
      // The name is what makes this key worth sending: the Serve door intro
      // speaks as the official named here, and without a name it cannot
      // introduce them. Sending it anyway would look like a resolution that
      // worked.
      if (!name) return undefined
      return { name, office: office ?? '' }
    } catch {
      return undefined
    }
  }

  private buildAddresses(
    targets: DoorKnockingStopTarget[],
    streetLine: string,
    liveByAddressKey: Map<string, LiveAddress>,
    statusByPersonId: Map<string, DoorKnockStatus>,
    doNotKnockPersonIds: Set<string>,
    notAVoterReasons: Map<string, NotAVoterReason>,
    historyByPersonId: Map<string, RouteTargetActivity[]>,
    notesByPersonId: Map<string, RoutePayloadTargetNotes>,
    isServe: boolean,
    liveLookupUnavailable: boolean,
  ): RoutePayloadAddress[] {
    const byAddressKey = new Map<string, DoorKnockingStopTarget[]>()
    for (const target of targets) {
      const group = byAddressKey.get(target.addressKey) ?? []
      group.push(target)
      byAddressKey.set(target.addressKey, group)
    }

    return [...byAddressKey.entries()].map(([addressKey, group]) => {
      const live = liveByAddressKey.get(addressKey)
      const liveTargetsById = new Map(
        (live?.targets ?? []).map((person) => [person.personId, person]),
      )
      // Frozen at the lock: read from the key's own segments — never
      // re-derived from live data, so the walk view matches what was routed.
      // The unit key is ADDRESSLINE|APT|ZIP
      // (DOOR_KNOCKING_UNIT_KEY_COLUMNS order); `splitUnitAddress` also
      // handles the component-composed keys older routes froze.
      const { line2 } = splitUnitAddress(addressKey)
      return {
        addressKey,
        // The whole address, cased after the stop it hangs under so one house
        // is not announced as "205 Benton Dr" by the stop and "205 BENTON DR"
        // by the door directly beneath it.
        address: renderDoorAddress(addressKey, streetLine),
        unit: line2,
        targets: group.map((target) => {
          const livePerson = liveTargetsById.get(target.personId)
          return {
            stopTargetId: target.id,
            personId: target.personId,
            // Live name when the person is still there; the frozen snapshot
            // name renders for movers.
            name: composeName(livePerson) ?? target.name,
            age: livePerson?.age ?? null,
            // Never for Serve. A party value in any `eo-` response is a bug
            // (src/contacts/AGENTS.md) — this is the last door-knocking
            // surface that leaked one, and it leaked to four at once, since
            // the walk, the person sheet, the printed sheet and the PDF all
            // read this field.
            //
            // Nulled here rather than filtered out of the people-api read,
            // because the residents response is shared with the pack's own
            // district-scoped party dim; the choke point is the payload that
            // reaches a canvasser's phone.
            politicalParty: isServe
              ? null
              : (livePerson?.politicalParty ?? null),
            // Live-only, so a mover carries no number: livePerson is what
            // mayHaveMoved is derived from.
            cellPhone: livePerson?.cellPhone ?? null,
            landline: livePerson?.landline ?? null,
            // The demographic profile, live-only for the same reason: a target
            // who no longer appears at the frozen addressKey carries nulls
            // rather than the profile of whoever lives there now. Spelled out
            // field by field rather than spread, so the payload can never pick
            // up a key the residents response grows later without someone
            // deciding it belongs at the door.
            ...demographicsOf(livePerson, isServe),
            knockStatus: statusByPersonId.get(target.personId) ?? 'unknown',
            // mayHaveMoved is the voter file disagreeing with the frozen
            // snapshot; notAVoterReason is a person at the door saying so.
            // They are independent on purpose — the file lags, and a mover's
            // live row is still where phone numbers come from.
            mayHaveMoved: liveLookupUnavailable ? null : !livePerson,
            doNotKnock: doNotKnockPersonIds.has(target.personId),
            notAVoterReason: notAVoterReasons.get(target.personId),
            // Keyed by personId, so it is this resident's history
            // and not the household's — the two people behind one door often
            // answered differently, and merging them at the door attributes a
            // neighbor's refusal to whoever opens it.
            history: historyByPersonId.get(target.personId) ?? [],
            // Notes. Per-resident like the feed above, and always present
            // even when empty: a resident nobody has written anything about is
            // a fact the sheet states, and it has to read differently from a
            // payload snapshotted before this field existed, where the key is
            // missing and nothing is being claimed at all.
            notes: notesByPersonId.get(target.personId) ?? {
              entries: [],
              total: 0,
            },
          }
        }),
        otherResidents: (live?.otherResidents ?? []).map((person) => ({
          name: composeName(person),
        })),
      }
    })
  }
}
