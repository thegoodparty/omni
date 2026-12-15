import { createHash } from 'node:crypto'
import { BadRequestException, Inject, Injectable } from '@nestjs/common'
import { PinoLogger } from 'nestjs-pino'
import {
  answersNeeded,
  CONTACT_REST_DAYS,
  PANEL_ACTIVE_WINDOW_DAYS,
  panelExpectedAnswers,
  panelGoalMembers,
  NO_CIVIC_PANEL_JOINS,
  PLACE_BUBBLE_MIN_PEOPLE,
  type PlaceBubble,
  type CivicPanelComposition,
  type CivicPanelJoinedBy,
  type CivicPanelSummary,
} from '@goodparty_org/contracts'
import { getTime, isAfter, subDays, subHours, subMinutes } from 'date-fns'
import {
  CivicPanelStatus,
  ContactStatusField,
  ContactStatusSource,
  ManagedCivicPanelStatus,
  Organization,
  Prisma,
} from '../../generated/prisma'
import { JobsService } from '@/jobs/jobs.service'
import type { JobRun } from '@/jobs/jobs.registry'
import { PrismaService } from '@/prisma/prisma.service'
import { CivicPanelHistoryService } from '@/contactInteraction/services/civicPanelHistory.service'
import { ContactStatusService } from '@/contactInteraction/services/contactStatus.service'
import { ContactsMadeResolutionService } from '@/contactInteraction/services/contactsMadeResolution.service'
import { mapRespondentCells } from '@/peopleDb/databricks/districtCensusSql.util'
import type { PeopleDataset } from '@/peopleDb/services/peopleDataset.service'
import { VoterQueryService } from '@/peopleDb/services/voterQuery.service'
import { weightingTargets } from '@/priorities/util/censusWeighting.util'
import { fixtureCells } from '@/testMode/util/fixtureCensus.util'
import {
  CENSUS_COMPOSITION_SOURCE,
  type CensusCompositionSource,
} from '@/priorities/services/censusComposition'
import { answeredPersonIds } from '@/priorities/util/priorityRespondents.util'
import {
  panelSteering,
  precinctPlaces,
  type PanelMix,
  type PanelSteering,
} from '../utils/civicPanelSteering.util'
import { ContactsService } from './contacts.service'
import { CensusTractNameService } from './censusTractName.service'

// A panel's census read is kept this long per set of members, so the panel
// page and the Constituents section do not each re-read the warehouse.
const MIX_CACHE_MS = 15 * 60 * 1000

// Part of every stored bubbles row's inputsKey. Bump it with any change to
// how the bubbles are counted, so every office's refreshes on its next view.
const BUBBLES_VERSION = 1

// Stored bubbles a view leaves alone, and how soon one the warehouse did not
// give is tried again.
const BUBBLES_FRESH_HOURS = 20
const BUBBLES_RETRY_MINUTES = 60

const bubblesKeyOf = (members: string[]): string =>
  `${BUBBLES_VERSION}:` +
  createHash('sha256')
    .update([...members].sort().join(','))
    .digest('hex')

// A test office's people are not in the warehouse, and fewer members than
// one square needs draw nothing.
const bubblesWantedFor = (
  organization: Organization,
  members: string[],
): boolean =>
  members.length >= PLACE_BUBBLE_MIN_PEOPLE &&
  organization.testModeCreatedAt === null

// Each join source's share of the summary's `joinedBy`. A join from the
// retired share page came by text.
const JOINED_BY_BUCKET: Record<ContactStatusSource, keyof CivicPanelJoinedBy> =
  {
    [ContactStatusSource.sms]: 'text',
    [ContactStatusSource.share_page]: 'text',
    [ContactStatusSource.door_knock]: 'door',
    [ContactStatusSource.phone_banking]: 'phone',
    [ContactStatusSource.manual]: 'hand',
  }

// Serve's civic panel as a whole: how many are on it, how many can be
// asked now, where it stands toward its goal, and who is on it
// beside the district.
@Injectable()
export class CivicPanelSummaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly contactStatusService: ContactStatusService,
    private readonly civicPanelHistory: CivicPanelHistoryService,
    private readonly contactsMadeResolutionService: ContactsMadeResolutionService,
    private readonly contactsService: ContactsService,
    @Inject(CENSUS_COMPOSITION_SOURCE)
    private readonly census: CensusCompositionSource,
    private readonly voterQuery: VoterQueryService,
    private readonly tractNames: CensusTractNameService,
    private readonly jobs: JobsService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(CivicPanelSummaryService.name)
  }

  private readonly mixes = new Map<
    string,
    { key: string; mix: PanelMix; expiresAt: number }
  >()

  async summaryFor(organization: Organization): Promise<CivicPanelSummary> {
    const members = await this.memberIds(organization)
    const memberIds = new Set(members)
    const [needed, managedGoal] = await Promise.all([
      this.districtAnswersNeeded(organization),
      this.managedGoal(organization),
    ])
    // A managed civic panel turns ready at its own stored goal, so every
    // reader of this summary shows that one while it runs.
    const goal = managedGoal ?? panelGoalMembers(needed)
    const steering = await this.steeringFor(
      organization,
      memberIds,
      members.length >= goal,
    )
    const composition = await this.withTractNames(
      organization,
      await this.compositionFor(organization, memberIds, steering),
    )
    const standing = {
      progress: {
        members: members.length,
        goal,
        answersNeeded: needed,
        expectedAnswers: panelExpectedAnswers(members.length),
        groupsCovered: steering.coverage?.groupsCovered ?? 0,
        groupsTotal: steering.coverage?.groupsTotal ?? 0,
      },
      balance: steering.balance,
      composition,
      bubbles: await this.storedBubbles(organization, members),
    }
    if (members.length === 0) {
      return {
        members: 0,
        joinedBy: NO_CIVIC_PANEL_JOINS,
        reachedRecently: 0,
        askableNow: 0,
        lastOutreachAt: null,
        ...standing,
      }
    }
    // The notContactedRecently list filter's rule, so askableNow is exactly
    // who a "Not contacted in the last 30 days" panel list holds.
    const [reachedRecently, [lastOutreach], joinedBy] = await Promise.all([
      this.contactsMadeResolutionService.countContactedSinceAmong(
        organization.slug,
        subDays(new Date(), CONTACT_REST_DAYS),
        members,
      ),
      // The built-in list's history, cut to its newest row, so the list
      // row's "Last outreach" matches the sheet without its aggregates.
      this.contactsService.civicPanelOutreachHistory(
        organization.slug,
        members,
        1,
      ),
      this.joinedBy(organization, members.length),
    ])
    return {
      members: members.length,
      joinedBy,
      reachedRecently,
      askableNow: members.length - reachedRecently,
      lastOutreachAt: lastOutreach
        ? (lastOutreach.date ?? lastOutreach.createdAt)
        : null,
      ...standing,
    }
  }

  // Where the members live, as the civicPanelBubblesRefresh job stored it.
  // Missing or stale bubbles queue a refresh and the last ones stored are
  // served meanwhile, so no view waits on the warehouse.
  private async storedBubbles(
    organization: Organization,
    members: string[],
  ): Promise<PlaceBubble[]> {
    if (!bubblesWantedFor(organization, members)) return []
    const row = await this.prisma.civicPanelBubbles.findUnique({
      where: { organizationSlug: organization.slug },
      select: { inputsKey: true, bubbles: true, computedAt: true },
    })
    const inputsKey = bubblesKeyOf(members)
    const now = new Date()
    const fresh =
      row !== null &&
      row.inputsKey === inputsKey &&
      isAfter(
        row.computedAt,
        row.bubbles === null
          ? subMinutes(now, BUBBLES_RETRY_MINUTES)
          : subHours(now, BUBBLES_FRESH_HOURS),
      )
    if (!fresh) {
      // The page is served whether or not the refresh could be queued: the
      // next view queues it again.
      await this.jobs
        .send(
          'civicPanelBubblesRefresh',
          { organizationSlug: organization.slug },
          {
            group: organization.slug,
            key: `${organization.slug}:${inputsKey}:${row ? getTime(row.computedAt) : 'none'}`,
          },
        )
        .catch((err: Error) =>
          this.logger.error(
            { err, organizationSlug: organization.slug },
            'Could not queue a civic panel bubbles refresh',
          ),
        )
    }
    return row?.bubbles ?? []
  }

  // The civicPanelBubblesRefresh job's worker: counts the members in the
  // district's squares, a warehouse read, which is why no request makes it.
  async refreshBubbles(
    job: JobRun<{ organizationSlug: string }>,
  ): Promise<void> {
    const organization = await this.prisma.organization.findUnique({
      where: { slug: job.data.organizationSlug },
    })
    if (organization === null) return
    const members = await this.memberIds(organization)
    const wanted = bubblesWantedFor(organization, members)
    const district = wanted
      ? await this.contactsService
          .resolveEligibleDistrict(organization)
          .catch(() => null)
      : null
    const bubbles = district
      ? await this.census.placeBubbles({ ...district, personIds: members })
      : wanted
        ? null
        : []
    // Most often a warehouse that did not answer: retried, and stored as
    // missing only once the attempts are spent.
    if (district && bubbles === null && job.retryCount < job.retryLimit) {
      throw new Error('The warehouse could not be read for civic panel bubbles')
    }
    const stored = {
      inputsKey: bubblesKeyOf(members),
      bubbles: bubbles === null ? Prisma.DbNull : bubbles,
      computedAt: new Date(),
    }
    await this.prisma.civicPanelBubbles.upsert({
      where: { organizationSlug: organization.slug },
      create: { organizationSlug: organization.slug, ...stored },
      update: stored,
    })
  }

  // The members by how they last joined. A member with no join event (a
  // status written before the log) counts as added by hand, so the four
  // always add up to the members.
  private async joinedBy(
    organization: Organization,
    members: number,
  ): Promise<CivicPanelJoinedBy> {
    const counts = await this.civicPanelHistory.memberCountsByLatestJoinSource(
      organization.slug,
    )
    const joinedBy = { ...NO_CIVIC_PANEL_JOINS }
    for (const [source, count] of counts) {
      joinedBy[JOINED_BY_BUCKET[source]] += count
    }
    const counted =
      joinedBy.text + joinedBy.door + joinedBy.phone + joinedBy.hand
    joinedBy.hand += Math.max(0, members - counted)
    return joinedBy
  }

  private async memberIds(organization: Organization): Promise<string[]> {
    if (!organization.slug.startsWith('eo-')) {
      throw new BadRequestException(
        'The civic panel is not available for this organization',
      )
    }
    return this.contactStatusService.personIdsByFieldValue(
      organization.slug,
      ContactStatusField.civic_panel,
      [CivicPanelStatus.member],
    )
  }

  private async managedGoal(
    organization: Organization,
  ): Promise<number | null> {
    const managed = await this.prisma.managedCivicPanel.findUnique({
      where: { organizationSlug: organization.slug },
      select: { status: true, goalMembers: true },
    })
    return managed && managed.status !== ManagedCivicPanelStatus.stopped
      ? managed.goalMembers
      : null
  }

  // The answers a good read of the district needs, enough for every major
  // group to answer three times. A district that cannot be read is sized for
  // the smallest major group any district can have.
  private async districtAnswersNeeded(
    organization: Organization,
  ): Promise<number> {
    try {
      const district =
        await this.contactsService.resolveEligibleDistrict(organization)
      return (
        (await this.census.districtAnswersNeeded(district)) ?? answersNeeded()
      )
    } catch {
      return answersNeeded()
    }
  }

  // Which groups the panel covers, and the one status the official sees. A
  // panel with nobody on it has no census to read. Past its goal
  // (`pastGoal`) the panel is judged on its active members.
  private async steeringFor(
    organization: Organization,
    memberIds: Set<string>,
    pastGoal: boolean,
  ): Promise<PanelSteering> {
    const members = memberIds.size
    const mix =
      members === 0
        ? null
        : await this.mixOf(organization, [...memberIds], 'members')
    return panelSteering({
      members,
      mix,
      activeMix:
        pastGoal && mix
          ? await this.activeMixOf(organization, memberIds, mix)
          : null,
    })
  }

  // The panel page's seats and petals: by tract from the census, or by
  // precinct when the district has no tract data. Null when neither can be
  // read.
  private async compositionFor(
    organization: Organization,
    memberIds: Set<string>,
    steering: PanelSteering,
  ): Promise<CivicPanelComposition | null> {
    const fromCensus = steering.composition
    if (fromCensus && fromCensus.places.length > 0) return fromCensus
    if (memberIds.size === 0) return null
    try {
      const district =
        await this.contactsService.resolveEligibleDistrict(organization)
      const [precincts, members] = await Promise.all([
        this.voterQuery.findPrecincts(district.districtId, district.dataset),
        this.voterQuery.findPrecinctMembers(
          district.districtId,
          district.dataset,
          [...memberIds],
        ),
      ])
      const places = precinctPlaces(
        precincts.options.map(({ county, precinct, voters }) => ({
          county,
          precinct,
          people: voters,
        })),
        members,
      )
      if (places.length === 0) return fromCensus
      return {
        placeKind: 'precinct',
        places,
        groups: fromCensus?.groups ?? [],
      }
    } catch {
      return fromCensus
    }
  }

  // Each tract's human name where it has one. Tracts with none are named
  // after the response, once ever per tract (CensusTractNameService), so
  // only a district's first read pays for Geoapify.
  private async withTractNames(
    organization: Organization,
    composition: CivicPanelComposition | null,
  ): Promise<CivicPanelComposition | null> {
    if (composition?.placeKind !== 'tract') return composition
    const tracts = composition.places.map((place) => place.key)
    try {
      const labels = await this.tractNames.labelsFor(tracts)
      if (tracts.some((tract) => !labels.has(tract))) {
        void this.contactsService
          .resolveEligibleDistrict(organization)
          .then((district) => this.tractNames.fillMissing(district, tracts))
          .catch(() => undefined)
      }
      return {
        ...composition,
        places: composition.places.map((place) => {
          const label = labels.get(place.key)
          return label ? { ...place, label } : place
        }),
      }
    } catch {
      return composition
    }
  }

  // The members who answered a priority's text, call or door in the last
  // PANEL_ACTIVE_WINDOW_DAYS, counted the way the members are. Nobody active
  // is the census with no one on it.
  private async activeMixOf(
    organization: Organization,
    memberIds: Set<string>,
    memberMix: PanelMix,
  ): Promise<PanelMix | null> {
    const answered = await answeredPersonIds(
      this.prisma,
      organization.slug,
      null,
      subDays(new Date(), PANEL_ACTIVE_WINDOW_DAYS),
    )
    const active = answered.filter((personId) => memberIds.has(personId))
    if (active.length === 0) return { cells: [], census: memberMix.census }
    return this.mixOf(organization, active, 'active')
  }

  // A test org's members are Test mode's made-up people, whom the
  // warehouse has never heard of: the district's real census, with the
  // members spread across its shares instead of looked up.
  private async fixtureMixOf(
    district: { districtId: string; dataset: PeopleDataset },
    members: number,
  ): Promise<PanelMix | null> {
    const real = await this.census.weightingInputs({
      ...district,
      personIds: [],
    })
    if (!real) return null
    const cells = fixtureCells(weightingTargets(real.census), members)
    return {
      census: real.census,
      cells: mapRespondentCells(
        cells.map(({ values, count }) => [
          values.age ?? null,
          values.gender ?? null,
          values.tenure ?? null,
          values.tract ?? null,
          values.race ?? null,
          String(count),
        ]),
      ),
    }
  }

  private async mixOf(
    organization: Organization,
    personIds: string[],
    scope: 'members' | 'active',
  ): Promise<PanelMix | null> {
    const key = createHash('sha256')
      .update([...personIds].sort().join(','))
      .digest('hex')
    const now = Date.now()
    const cacheKey = `${organization.slug}:${scope}`
    const cached = this.mixes.get(cacheKey)
    if (cached && cached.key === key && cached.expiresAt > now) {
      return cached.mix
    }
    try {
      const district =
        await this.contactsService.resolveEligibleDistrict(organization)
      const mix = organization.testModeCreatedAt
        ? await this.fixtureMixOf(district, personIds.length)
        : await this.census.weightingInputs({ ...district, personIds })
      if (mix) {
        this.mixes.set(cacheKey, {
          key,
          mix,
          expiresAt: now + MIX_CACHE_MS,
        })
      }
      return mix
    } catch {
      return null
    }
  }
}
