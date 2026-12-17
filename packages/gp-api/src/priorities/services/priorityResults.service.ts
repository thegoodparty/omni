import {
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { createHash } from 'node:crypto'
import { ModuleRef } from '@nestjs/core'
import { getTime, isAfter, subHours, subMinutes } from 'date-fns'
import {
  isCivicPanelOnlyList,
  PANEL_MIN_MEMBERS_FOR_BALANCE,
  type GeoJsonShape,
  type PriorityAnswerShare,
  type PriorityOutcome,
  type PriorityReadStatus,
  type PriorityResults,
  type PriorityResultsOverview,
  type PriorityResultsPlace,
  type PriorityResultsAreaName,
  type PriorityResultsChannel,
  type PriorityResultsSend,
  type PriorityTheme,
  UNDERREPRESENTED_GROUP_NAMES,
} from '@goodparty_org/contracts'
import {
  CivicPanelStatus,
  ContactStatusField,
  ElectedOffice,
  ManagedCivicPanelStatus,
  Organization,
  Outreach,
  OutreachStatus,
  OutreachType,
  PollIndividualMessageSender,
  Prisma,
  SynthesisRunStatus,
  SynthesisScope,
} from '../../generated/prisma'
import { createPrismaBase, MODELS } from '@/prisma/util/prisma.util'
import { JobsService } from '@/jobs/jobs.service'
import type { JobRun } from '@/jobs/jobs.registry'
import { ContactsService } from '@/contacts/services/contacts.service'
import { CIVIC_PANEL_ONLY_SELECT } from '@/voters/util/civicPanelOnlySelect.util'
import { MIN_CONFIRMED_FOR_SYNTHESIS } from '@/constituentFeedback/services/feedbackReport.service'
import {
  CENSUS_COMPOSITION_SOURCE,
  type CensusCompositionSource,
} from './censusComposition'
import { PriorityReadService } from './priorityRead.service'
import { CensusTractNameService } from '@/contacts/services/censusTractName.service'
import {
  formatTractLabel,
  type TractLabelParts,
} from '@/contacts/utils/censusTractName.util'
import { TRACT_GEOID_LENGTH } from '@/peopleDb/databricks/districtCensusSql.util'
import { fixtureCells } from '@/testMode/util/fixtureCensus.util'
import { PRIORITY_UNSENT_STATUSES } from '../util/priorityRespondents.util'
import {
  answerFloor,
  answerGroups,
  answerPlaces,
  groupReadStatus,
  holdingBackTracts,
  shortMajorGroups,
  themeVoices,
  type PriorityGroupRead,
} from '../util/priorityGroupRead.util'
import { answerSplit, outcomeOf, signalOf } from '../util/priorityOutcome.util'
import type { WeightingCensus } from '../util/censusWeighting.util'

const CHANNEL_BY_TYPE: Partial<Record<OutreachType, PriorityResultsChannel>> = {
  [OutreachType.text]: 'text',
  [OutreachType.nativePhoneBanking]: 'phoneBanking',
  [OutreachType.nativeDoorKnocking]: 'doorKnocking',
  [OutreachType.socialMedia]: 'social',
}

// A test org's theme people are Test mode's made-up people: each theme's
// spread across the read's own group shares instead of looked up.
const fixtureThemeCells = (
  read: PriorityGroupRead,
  themes: ThemePeople[],
): Array<{ values: Record<string, string | null>; themes: number[] }> => {
  const marginals: Record<string, Record<string, number>> = {}
  for (const { dimension, value, share } of read.result.groups) {
    ;(marginals[dimension] ??= {})[value] = share
  }
  return themes.flatMap(({ people }, index) =>
    fixtureCells(marginals, people).map(({ values, count }) => ({
      values,
      themes: themes.map((_, other) => (other === index ? count : 0)),
    })),
  )
}

// A tract named from a street is stored as "around <street>", and two tracts
// sharing a neighborhood as "<neighborhood>, around <street>".
const aroundLabel = (named: string): string => {
  const base = named.replace(/, around .*$/i, '')
  return /^around /i.test(base)
    ? `Around ${base.slice('around '.length)}`
    : `Around ${base}`
}

// A list writes an area short: its name without "around", the street and
// direction kept as parts.
const shortAreaName = (parts: TractLabelParts): PriorityResultsAreaName => ({
  ...parts,
  name: parts.name.replace(/^around /i, ''),
})

const UNSENT_STATUSES = PRIORITY_UNSENT_STATUSES

interface FollowUpState {
  next?: { scheduledLocalDate: string; texts: number }
  sent: boolean
}

interface SendRespondents {
  send: PriorityResultsSend
  respondentIds: string[]
  // Its list can only hold civic panel members.
  civicPanelOnly?: boolean
}

// `answer` is the listed option the pipeline grouped the theme by, on a
// choice question.
type PooledRunSummary = {
  id: string
  resultSummary: string | null
  topAnswerLabel: string | null
  topAnswerPhrase: string | null
}

const residents = (count: number): string =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'resident' : 'residents'}`

const askedLine = (sentTo: number, answered: number): string =>
  `We asked ${residents(sentTo)} and ${answered.toLocaleString('en-US')} answered.`

// A clear outcome reads as a sentence ("71% want to keep the current waste
// provider") once the run's phrase is written for the answer that leads;
// until then, or for another answer, it stays the bare label.
const phrasedOutcome = (input: {
  outcome: PriorityOutcome | null
  run: PooledRunSummary | null
  split: PriorityAnswerShare[]
  themes: ThemePeople[]
  answered: number
}): PriorityOutcome | null => {
  const { outcome, run, split, themes, answered } = input
  if (outcome?.kind !== 'clear' || !run?.topAnswerPhrase) return outcome
  const [topOption] = split
  const topTheme = themes[0]
  const lead =
    topOption !== undefined
      ? { label: topOption.label, share: topOption.share }
      : topTheme !== undefined && answered > 0
        ? { label: topTheme.title, share: topTheme.people / answered }
        : null
  if (lead === null || lead.label !== run.topAnswerLabel) return outcome
  return {
    kind: 'clear',
    headline: `${Math.round(lead.share * 100)}% ${run.topAnswerPhrase}`,
  }
}

type ThemePeople = PriorityTheme & {
  personIds: string[]
  answer: string | null
}

interface StoredCensus {
  themeCells: PrismaJson.PriorityThemeCells | null
  areaTracts: PrismaJson.PriorityAreaTracts | null
  bubbles: PrismaJson.PlaceBubbles | null
}

// Part of every stored census's inputsKey. Bump it with any change to how
// the cells are counted, so every stored census refreshes on its next view.
const CENSUS_VERSION = 1

// The bubbles' own version, part of their key. Bump it with any change to
// how the cells are counted.
const BUBBLES_VERSION = 3

// A stored census the view leaves alone, as the read's refresh does.
const CENSUS_FRESH_HOURS = 20

// A census the warehouse did not give is tried again on a view this long
// after.
const CENSUS_RETRY_MINUTES = 60

// What a stored census was counted from: the read it was counted for (its
// inputsKey, which moves with the answers), whether the read wanted the
// tracts of its areas, and the themes, so a new run or a theme whose people
// changed counts again.
const censusKeyOf = (
  readKey: string | null,
  areasWanted: boolean,
  themes: ThemePeople[],
): string =>
  [
    CENSUS_VERSION,
    readKey ?? 'none',
    areasWanted ? 'areas' : 'tracts',
    ...themes.map(({ id, personIds }) => `${id}:${personIds.length}`),
  ].join(',')

// What stored bubbles were counted from: the respondents they place.
const bubblesKeyOf = (respondentIds: string[]): string =>
  `${BUBBLES_VERSION}:` +
  createHash('sha256')
    .update([...respondentIds].sort().join(','))
    .digest('hex')

// Whether a stored count can be served as is: counted for these inputs, and
// recently enough (sooner again when the warehouse gave nothing).
const countFresh = (
  sameKey: boolean,
  computedAt: Date | null | undefined,
  missing: boolean,
  now: Date,
): boolean =>
  sameKey &&
  computedAt != null &&
  isAfter(
    computedAt,
    missing
      ? subMinutes(now, CENSUS_RETRY_MINUTES)
      : subHours(now, CENSUS_FRESH_HOURS),
  )

// Bubbles need a respondent to place, and a test office's people are not
// in the warehouse.
const bubblesWantedFor = (
  organization: Organization,
  respondentIds: string[],
): boolean =>
  respondentIds.length > 0 && organization.testModeCreatedAt === null

const isTract = (key: string): boolean => key.length === TRACT_GEOID_LENGTH

const wantsAreas = (read: PriorityGroupRead | null): boolean =>
  answerPlaces(read).some(({ key }) => !isTract(key))

@Injectable()
export class PriorityResultsService extends createPrismaBase(MODELS.Priority) {
  constructor(
    private readonly moduleRef: ModuleRef,
    private readonly priorityReads: PriorityReadService,
    private readonly jobs: JobsService,
    @Inject(CENSUS_COMPOSITION_SOURCE)
    private readonly census: CensusCompositionSource,
  ) {
    super()
  }

  async resultsFor(
    electedOffice: ElectedOffice,
    priorityId: string,
  ): Promise<PriorityResults> {
    await this.assertOwned(electedOffice, priorityId)

    const organizationSlug = electedOffice.organizationSlug
    const perSend =
      (await this.sendsFor(organizationSlug, [priorityId])).get(priorityId) ??
      []

    const byChannelPeople = {
      text: new Set<string>(),
      phoneBanking: new Set<string>(),
      doorKnocking: new Set<string>(),
    }
    const respondentIds = new Set<string>()
    for (const { send, respondentIds: ids } of perSend) {
      for (const id of ids) {
        respondentIds.add(id)
        if (send.channel !== 'social') byChannelPeople[send.channel].add(id)
      }
    }
    const byChannel = {
      text: byChannelPeople.text.size,
      phoneBanking: byChannelPeople.phoneBanking.size,
      doorKnocking: byChannelPeople.doorKnocking.size,
    }
    const ids = [...respondentIds]

    const joinedCivicPanel =
      ids.length === 0
        ? 0
        : await this.client.contactCurrentStatus.count({
            where: {
              organizationSlug,
              field: ContactStatusField.civic_panel,
              value: 'member',
              personId: { in: ids },
            },
          })

    const organization = await this.client.organization.findUniqueOrThrow({
      where: { slug: organizationSlug },
    })
    const read =
      (await this.priorityReads.readsFor(organizationSlug, [priorityId])).get(
        priorityId,
      ) ?? null

    const { themes, summarizing, run } = await this.pooledThemes(
      organizationSlug,
      priorityId,
      ids.length,
    )
    const groupRead = groupReadStatus({ answers: ids.length, read })
    const census = await this.storedCensus(
      organization,
      priorityId,
      read,
      themes,
      ids,
    )

    const { places, areaNames } = await this.placesFor(
      organization,
      read,
      census.areaTracts,
    )
    const sends = perSend.map(({ send }) => send)

    return {
      priorityId,
      readStatus: {
        ...groupRead,
        ...this.shortCivicPanelState(
          perSend,
          groupRead.good,
          await this.askableShortCivicPanel(organizationSlug),
        ),
        ...this.outreachState(
          perSend.map(({ send }) => send),
          (await this.followUpsFor(organizationSlug, [priorityId])).get(
            priorityId,
          ),
        ),
      },
      sends,
      respondents: { total: ids.length, byChannel, joinedCivicPanel },
      themes: this.withVoices(organization, read, themes, census.themeCells),
      summarizing,
      groups: answerGroups(read),
      places,
      bubbles: census.bubbles ?? [],
      overview: await this.overviewOf({
        organizationSlug,
        sends,
        answered: ids.length,
        read,
        groupRead,
        themes,
        run,
        places,
        areaNames,
      }),
      points: [],
    }
  }

  async readStatusFor(
    electedOffice: ElectedOffice,
    priorityId: string,
  ): Promise<PriorityReadStatus> {
    await this.assertOwned(electedOffice, priorityId)
    const statuses = await this.readStatuses(electedOffice.organizationSlug, [
      priorityId,
    ])
    return (
      statuses.get(priorityId) ?? groupReadStatus({ answers: 0, read: null })
    )
  }

  // Answers pooled per priority, the same people resultsFor counts, against
  // the district. The caller has already scoped the ids to the office.
  async readStatuses(
    organizationSlug: string,
    priorityIds: string[],
  ): Promise<Map<string, PriorityReadStatus>> {
    if (priorityIds.length === 0) return new Map()
    const [sends, reads, followUps, shortPanel] = await Promise.all([
      this.sendsFor(organizationSlug, priorityIds),
      this.priorityReads.readsFor(organizationSlug, priorityIds),
      this.followUpsFor(organizationSlug, priorityIds),
      this.askableShortCivicPanel(organizationSlug),
    ])
    return new Map(
      priorityIds.map((id): [string, PriorityReadStatus] => {
        const people = [
          ...new Set(
            (sends.get(id) ?? []).flatMap((send) => send.respondentIds),
          ),
        ]
        const groupRead = groupReadStatus({
          answers: people.length,
          read: reads.get(id) ?? null,
        })
        return [
          id,
          {
            ...groupRead,
            ...this.shortCivicPanelState(
              sends.get(id) ?? [],
              groupRead.good,
              shortPanel,
            ),
            ...this.outreachState(
              (sends.get(id) ?? []).map(({ send }) => send),
              followUps.get(id),
            ),
            answeredOutreachIds: (sends.get(id) ?? [])
              .filter(({ respondentIds }) => respondentIds.length > 0)
              .map(({ send }) => send.outreachId),
          },
        ]
      }),
    )
  }

  // A read short of good whose every send asked a civic panel that ran out
  // of texts with enough members to ask: its answers show with a warning
  // instead of held back.
  private shortCivicPanelState(
    sends: SendRespondents[],
    good: boolean,
    shortPanel: boolean,
  ): Pick<PriorityReadStatus, 'shortCivicPanel'> {
    const asked = sends.filter(({ send }) => send.channel !== 'social')
    return shortPanel &&
      !good &&
      asked.length > 0 &&
      asked.every(({ civicPanelOnly }) => civicPanelOnly === true)
      ? { shortCivicPanel: true }
      : {}
  }

  private async askableShortCivicPanel(
    organizationSlug: string,
  ): Promise<boolean> {
    const panel = await this.client.managedCivicPanel.findUnique({
      where: { organizationSlug },
      select: { status: true },
    })
    if (panel?.status !== ManagedCivicPanelStatus.exhausted) return false
    const members = await this.client.contactCurrentStatus.count({
      where: {
        organizationSlug,
        field: ContactStatusField.civic_panel,
        value: CivicPanelStatus.member,
      },
    })
    return members >= PANEL_MIN_MEMBERS_FOR_BALANCE
  }

  // What has gone out on a priority: whether a check is out with residents
  // on any channel, and the state of its follow-up text.
  private outreachState(
    sends: PriorityResultsSend[],
    followUp: FollowUpState | undefined,
  ): Pick<PriorityReadStatus, 'checkOut' | 'followUp' | 'followUpSent'> {
    return {
      ...(sends.some((send) => send.channel !== 'social') && {
        checkOut: true,
      }),
      ...(followUp?.next && { followUp: followUp.next }),
      ...(followUp?.sent && { followUpSent: true }),
    }
  }

  // Each priority's follow-up text: the next one paid for (held `pending`
  // until its draw hands it off) and not sent yet, and whether one has gone
  // out.
  private async followUpsFor(
    organizationSlug: string,
    priorityIds: string[],
  ): Promise<Map<string, FollowUpState>> {
    const rows = await this.client.outreach.findMany({
      where: {
        organizationSlug,
        campaignId: null,
        priorityId: { in: priorityIds },
        roundOneOutreachId: { not: null },
        status: { notIn: UNSENT_STATUSES },
      },
      orderBy: { scheduledLocalDate: Prisma.SortOrder.asc },
      select: {
        priorityId: true,
        scheduledLocalDate: true,
        textCount: true,
        status: true,
      },
    })
    const byPriority = new Map<string, FollowUpState>()
    for (const row of rows) {
      if (row.priorityId === null) continue
      const state = byPriority.get(row.priorityId) ?? { sent: false }
      // A denied or failed follow-up never reached anyone but is closed: the
      // check gets no third text.
      if (
        row.status === OutreachStatus.in_progress ||
        row.status === OutreachStatus.completed ||
        row.status === OutreachStatus.denied ||
        row.status === OutreachStatus.failed
      ) {
        state.sent = true
      } else if (
        row.status === OutreachStatus.pending &&
        state.next === undefined &&
        row.scheduledLocalDate !== null &&
        row.textCount
      ) {
        state.next = {
          scheduledLocalDate: row.scheduledLocalDate,
          texts: row.textCount,
        }
      }
      byPriority.set(row.priorityId, state)
    }
    return byPriority
  }

  private async assertOwned(
    electedOffice: ElectedOffice,
    priorityId: string,
  ): Promise<void> {
    const priority = await this.model.findFirst({
      where: { id: priorityId, electedOfficeId: electedOffice.id },
      select: { id: true },
    })
    if (!priority) throw new NotFoundException('Priority not found')
  }

  private async sendsFor(
    organizationSlug: string,
    priorityIds: string[],
  ): Promise<Map<string, SendRespondents[]>> {
    const outreaches = await this.client.outreach.findMany({
      where: {
        priorityId: { in: priorityIds },
        organizationSlug,
        campaignId: null,
        status: { notIn: UNSENT_STATUSES },
      },
      include: { voterFileFilter: { select: CIVIC_PANEL_ONLY_SELECT } },
      orderBy: { createdAt: 'asc' },
    })
    const perSend = await Promise.all(
      outreaches.flatMap((outreach) => {
        const channel = CHANNEL_BY_TYPE[outreach.outreachType]
        const { priorityId } = outreach
        return channel && priorityId !== null
          ? [
              this.respondentsFor(outreach, channel).then((send) => ({
                priorityId,
                send: {
                  ...send,
                  civicPanelOnly:
                    outreach.voterFileFilter !== null &&
                    isCivicPanelOnlyList(outreach.voterFileFilter),
                },
              })),
            ]
          : []
      }),
    )
    const byPriority = new Map<string, SendRespondents[]>()
    for (const { priorityId, send } of perSend) {
      byPriority.set(priorityId, [...(byPriority.get(priorityId) ?? []), send])
    }
    return byPriority
  }

  // The district's census, for sizing a priority's first round of outreach.
  // No district, or a census read that fails, is null: the caller sizes
  // without it.
  async districtCensus(
    organization: Organization,
  ): Promise<WeightingCensus | null> {
    try {
      const district =
        await this.resolveContacts().resolveEligibleDistrict(organization)
      const inputs = await this.census.weightingInputs({
        ...district,
        personIds: [],
      })
      return inputs?.census ?? null
    } catch {
      return null
    }
  }

  // The neighborhoods the read has too few answers from, for a list saved
  // to hear from them: the same tracts the status names.
  // 404 on a priority another org holds.
  async unreachedAreaFor(
    organizationSlug: string,
    priorityId: string,
  ): Promise<GeoJsonShape | null> {
    const priority = await this.model.findFirst({
      where: { id: priorityId, electedOffice: { organizationSlug } },
      select: { id: true },
    })
    if (!priority) throw new NotFoundException('Priority not found')
    const read =
      (await this.priorityReads.readsFor(organizationSlug, [priorityId])).get(
        priorityId,
      ) ?? null
    if (read === null) {
      throw new ServiceUnavailableException('The district could not be read')
    }
    const organization = await this.client.organization.findUniqueOrThrow({
      where: { slug: organizationSlug },
    })
    const district =
      await this.resolveContacts().resolveEligibleDistrict(organization)
    return this.census.areaOfTracts({
      ...district,
      tracts: holdingBackTracts(read),
    })
  }

  // The latest completed pooled run's themes. A run in flight leaves the
  // previous themes up, the way an effort's report does. Summarizing also
  // covers the gap before the first run: enough answers, nothing completed
  // and nothing failed, since a send's run is requested after it commits.
  private async pooledThemes(
    organizationSlug: string,
    priorityId: string,
    answered: number,
  ): Promise<{
    themes: ThemePeople[]
    summarizing: boolean
    run: PooledRunSummary | null
  }> {
    const scope = {
      organizationSlug,
      priorityId,
      scope: SynthesisScope.priority,
    }
    const [latest, running] = await Promise.all([
      this.client.feedbackSynthesisRun.findFirst({
        where: { ...scope, status: SynthesisRunStatus.completed },
        orderBy: { completedAt: Prisma.SortOrder.desc },
        select: {
          id: true,
          resultSummary: true,
          topAnswerLabel: true,
          topAnswerPhrase: true,
          themes: {
            orderBy: { rank: Prisma.SortOrder.asc },
            select: {
              id: true,
              title: true,
              summary: true,
              answer: true,
              members: {
                where: {
                  OR: [
                    { feedback: { confirmedAt: { not: null } } },
                    { textReplyId: { not: null } },
                  ],
                },
                select: {
                  feedback: { select: { personId: true } },
                  textReply: { select: { personId: true } },
                },
              },
            },
          },
        },
      }),
      this.client.feedbackSynthesisRun.count({
        where: { ...scope, status: SynthesisRunStatus.running },
      }),
    ])
    const firstPending =
      latest === null &&
      answered >= MIN_CONFIRMED_FOR_SYNTHESIS &&
      (await this.client.feedbackSynthesisRun.count({
        where: { ...scope, status: SynthesisRunStatus.failed },
      })) === 0
    return {
      run:
        latest === null
          ? null
          : {
              id: latest.id,
              resultSummary: latest.resultSummary,
              topAnswerLabel: latest.topAnswerLabel,
              topAnswerPhrase: latest.topAnswerPhrase,
            },
      summarizing: running > 0 || firstPending,
      // Same rule as the agent's read (themesWithPeople in
      // priorityFlowOutreach.service.ts): confirmed notes and replies,
      // distinct people, empty themes left out.
      // Ranked by the people counted here, the run's own rank breaking ties:
      // the run ranks by notes, before unconfirmed ones are left out.
      themes: (latest?.themes ?? [])
        .flatMap((theme) => {
          const personIds = [
            ...new Set(
              theme.members.flatMap((member) => {
                const personId =
                  member.feedback?.personId ?? member.textReply?.personId
                return personId === undefined ? [] : [personId]
              }),
            ),
          ]
          return personIds.length === 0
            ? []
            : [
                {
                  id: theme.id,
                  title: theme.title,
                  summary: theme.summary,
                  people: personIds.length,
                  personIds,
                  answer: theme.answer,
                },
              ]
        })
        .sort((a, b) => b.people - a.people),
    }
  }

  // The page top: what was asked, how many answered and opted out, what the
  // answers came to, how far it can be leaned on, and who is still missing.
  private async overviewOf(input: {
    organizationSlug: string
    sends: PriorityResultsSend[]
    answered: number
    read: PriorityGroupRead | null
    groupRead: PriorityReadStatus
    themes: ThemePeople[]
    run: PooledRunSummary | null
    places: PriorityResultsPlace[]
    areaNames: Map<string, PriorityResultsAreaName>
  }): Promise<PriorityResultsOverview> {
    const { sends, answered, read, groupRead, themes, places, areaNames } =
      input
    const { run } = input
    if (run !== null && run.resultSummary === null) {
      await this.queueSummary(run.id, input.organizationSlug)
    }
    const [question, counts] = await Promise.all([
      this.paraphraseOf(sends),
      this.askedCounts(input.organizationSlug, sends),
    ])
    const split = answerSplit(themes)
    const outcome = outcomeOf({
      answered,
      floor: answerFloor(read),
      split,
      themes,
    })
    const short = shortMajorGroups(read)
    const labelOf = new Map(places.map(({ key, label }) => [key, label]))
    const named = short.tracts.flatMap((key) => {
      const label = labelOf.get(key)
      const name = areaNames.get(key)
      return label && name ? [{ label, name }] : []
    })
    return {
      question,
      summary:
        run?.resultSummary == null
          ? null
          : `${askedLine(counts.sentTo, answered)} ${run.resultSummary}`,
      questionType: split.length > 0 ? 'choice' : 'open_ended',
      counts: { ...counts, responded: answered },
      answers: split,
      outcome: phrasedOutcome({ outcome, run, split, themes, answered }),
      signal: signalOf(outcome, groupRead),
      gaps: {
        areas: named.map(({ label }) => label),
        areaNames: named.map(({ name }) => name),
        unnamedAreas: short.tracts.length - named.length,
        groups: short.groups.map(
          (group) => UNDERREPRESENTED_GROUP_NAMES[group],
        ),
      },
    }
  }

  // The page's summary and headline phrase are written by a job, never on a
  // read. Keyed by run, so a view queues it once per run.
  private async queueSummary(
    runId: string,
    organizationSlug: string,
  ): Promise<void> {
    await this.jobs
      .send('priorityResultsSummary', { runId }, { group: runId, key: runId })
      .catch((err: Error) =>
        this.logger.error(
          { err, runId, organizationSlug },
          'Could not queue the priority results summary',
        ),
      )
  }

  // The most recent send's paraphrase that has been written.
  private async paraphraseOf(
    sends: PriorityResultsSend[],
  ): Promise<string | null> {
    if (sends.length === 0) return null
    const latest = await this.client.outreach.findFirst({
      where: {
        id: { in: sends.map(({ outreachId }) => outreachId) },
        questionParaphrase: { not: null },
      },
      orderBy: [
        { createdAt: Prisma.SortOrder.desc },
        { id: Prisma.SortOrder.desc },
      ],
      select: { questionParaphrase: true },
    })
    return latest?.questionParaphrase ?? null
  }

  // Distinct people the sends asked, the same rows each send's `reached`
  // counts, and the people who replied to a text only to opt out. Calls and
  // doors carry no opt-out reply, so with no text send it is unknown.
  private async askedCounts(
    organizationSlug: string,
    sends: PriorityResultsSend[],
  ): Promise<{ sentTo: number; optedOut: number | null }> {
    const idsOn = (channel: PriorityResultsChannel): number[] =>
      sends
        .filter((send) => send.channel === channel)
        .map(({ outreachId }) => outreachId)
    const texts = idsOn('text')
    const calls = idsOn('phoneBanking')
    const walks = idsOn('doorKnocking')
    const lists =
      calls.length === 0
        ? []
        : (
            await this.client.outreach.findMany({
              where: { id: { in: calls }, phoneBankingListId: { not: null } },
              select: { phoneBankingListId: true },
            })
          ).flatMap(({ phoneBankingListId }) =>
            phoneBankingListId === null ? [] : [phoneBankingListId],
          )
    const [texted, called, knocked, optedOut] = await Promise.all([
      texts.length === 0
        ? []
        : this.client.contactInteractionText.findMany({
            where: { outreachId: { in: texts } },
            select: { personId: true },
            distinct: ['personId'],
          }),
      lists.length === 0
        ? []
        : this.client.contactInteractionPhoneBanking.findMany({
            where: { phoneBankingListId: { in: lists } },
            select: { personId: true },
            distinct: ['personId'],
          }),
      walks.length === 0
        ? []
        : this.client.contactInteractionDoorKnock.findMany({
            where: { organizationSlug, outreachId: { in: walks } },
            select: { personId: true },
            distinct: ['personId'],
          }),
      texts.length === 0
        ? null
        : this.client.pollIndividualMessage.findMany({
            where: {
              outreachId: { in: texts },
              sender: PollIndividualMessageSender.CONSTITUENT,
              isOptOut: true,
            },
            select: { personId: true },
            distinct: ['personId'],
          }),
    ])
    return {
      sentTo: new Set(
        [...texted, ...called, ...knocked].map(({ personId }) => personId),
      ).size,
      optedOut: optedOut === null ? null : optedOut.length,
    }
  }

  // The warehouse counts the page needs, as stored by the
  // priorityResultsCensusRefresh job. One missing or stale is served as it
  // is (theme cells only for the themes they were counted for) while a
  // refresh is queued, so no view waits on the warehouse.
  private async storedCensus(
    organization: Organization,
    priorityId: string,
    read: PriorityGroupRead | null,
    themes: ThemePeople[],
    respondentIds: string[],
  ): Promise<StoredCensus> {
    const cellsWanted =
      read !== null &&
      themes.length > 0 &&
      organization.testModeCreatedAt === null
    const areasWanted = wantsAreas(read)
    const bubblesWanted = bubblesWantedFor(organization, respondentIds)
    if (!cellsWanted && !areasWanted && !bubblesWanted) {
      return { themeCells: null, areaTracts: null, bubbles: null }
    }
    const [row, readKey] = await Promise.all([
      this.client.priorityResultsCensus.findUnique({
        where: { priorityId },
        select: {
          inputsKey: true,
          themeCells: true,
          areaTracts: true,
          bubbles: true,
          bubblesKey: true,
          bubblesComputedAt: true,
          computedAt: true,
        },
      }),
      this.readKeyOf(priorityId),
    ])
    const inputsKey = censusKeyOf(readKey, areasWanted, themes)
    const bubblesKey = bubblesKeyOf(respondentIds)
    const current = row?.inputsKey === inputsKey
    const now = new Date()
    // Under the current key, a count the read wanted is null only when the
    // warehouse gave nothing for it.
    const censusFresh =
      (!cellsWanted && !areasWanted) ||
      countFresh(
        current,
        row?.computedAt,
        (cellsWanted && row?.themeCells == null) ||
          (areasWanted && row?.areaTracts == null),
        now,
      )
    const bubblesFresh =
      !bubblesWanted ||
      countFresh(
        row?.bubblesKey === bubblesKey,
        row?.bubblesComputedAt,
        row?.bubbles == null,
        now,
      )
    if (!censusFresh || !bubblesFresh) {
      // The page is served whether or not the refresh could be queued: the
      // next view queues it again.
      await this.jobs
        .send(
          'priorityResultsCensusRefresh',
          { priorityId },
          {
            group: priorityId,
            key: [
              priorityId,
              inputsKey,
              bubblesKey,
              row ? getTime(row.computedAt) : 'none',
              row?.bubblesComputedAt ? getTime(row.bubblesComputedAt) : 'none',
            ].join(':'),
          },
        )
        .catch((err: Error) =>
          this.logger.error(
            { err, priorityId },
            'Could not queue a priority results census refresh',
          ),
        )
    }
    // An area's tracts follow the district, not the answers, so the last
    // ones stored still name the places while a refresh is queued. The last
    // bubbles stored are shown too: a few answers short of the newest is
    // better than no map.
    return {
      themeCells: current ? (row?.themeCells ?? null) : null,
      areaTracts: row?.areaTracts ?? null,
      bubbles: bubblesWanted ? (row?.bubbles ?? null) : null,
    }
  }

  // The priorityResultsCensusRefresh job's worker: counts the latest run's
  // themes in the read's cells and, for a district read by areas, which
  // tracts make each area; and, on their own key, the cells the
  // respondents live in. Only the stale part is counted again. All are
  // warehouse reads, which is why no request makes them.
  async refreshCensus(job: JobRun<{ priorityId: string }>): Promise<void> {
    const { priorityId } = job.data
    const priority = await this.model.findUnique({
      where: { id: priorityId },
      select: { electedOffice: { select: { organization: true } } },
    })
    if (priority === null) return
    const { organization } = priority.electedOffice
    const [storedRead, { themes }, perSend, row] = await Promise.all([
      this.client.priorityRead.findUnique({
        where: { priorityId },
        select: { inputsKey: true, read: true },
      }),
      this.pooledThemes(organization.slug, priorityId, 0),
      this.sendsFor(organization.slug, [priorityId]),
      this.client.priorityResultsCensus.findUnique({ where: { priorityId } }),
    ])
    const respondentIds = [
      ...new Set(
        (perSend.get(priorityId) ?? []).flatMap(
          ({ respondentIds: ids }) => ids,
        ),
      ),
    ]
    const bubblesWanted = bubblesWantedFor(organization, respondentIds)
    const read = storedRead?.read ?? null
    const readKey = storedRead?.inputsKey ?? null
    const cellsWanted =
      read !== null &&
      themes.length > 0 &&
      organization.testModeCreatedAt === null
    const areasWanted = wantsAreas(read)
    const inputsKey = censusKeyOf(readKey, areasWanted, themes)
    const bubblesKey = bubblesKeyOf(respondentIds)
    const now = new Date()
    const keepCensus =
      row !== null &&
      countFresh(
        row.inputsKey === inputsKey,
        row.computedAt,
        (cellsWanted && row.themeCells == null) ||
          (areasWanted && row.areaTracts == null),
        now,
      )
    const keepBubbles =
      row !== null &&
      countFresh(
        row.bubblesKey === bubblesKey,
        row.bubblesComputedAt,
        bubblesWanted && row.bubbles == null,
        now,
      )
    if (keepCensus && keepBubbles) return
    const district = await this.resolveContacts()
      .resolveEligibleDistrict(organization)
      .catch(() => null)
    const countCensus = !keepCensus && district !== null
    const countBubbles = !keepBubbles && district !== null
    const cells =
      countCensus && district && cellsWanted
        ? await this.census.themeCells({
            ...district,
            themes: themes.map(({ personIds }) => personIds),
          })
        : null
    const areas =
      countCensus && district && areasWanted
        ? await this.census.areaOfEachTract(district).catch((err: Error) => {
            this.logger.warn({ err }, 'Priority places area read failed')
            return null
          })
        : null
    const bubbles =
      countBubbles && district && bubblesWanted
        ? await this.census.placeBubbles({
            ...district,
            personIds: respondentIds,
          })
        : null
    // Most often a warehouse that did not answer: retried, and stored
    // without the counts only once the attempts are spent.
    if (
      ((countCensus &&
        ((cellsWanted && cells === null) || (areasWanted && areas === null))) ||
        (countBubbles && bubblesWanted && bubbles === null)) &&
      job.retryCount < job.retryLimit
    ) {
      throw new Error('The warehouse could not be read for priority results')
    }
    const areaTracts: PrismaJson.PriorityAreaTracts = {}
    for (const [tract, area] of areas ?? []) {
      areaTracts[area] = [...(areaTracts[area] ?? []), tract]
    }
    const census = keepCensus
      ? {}
      : {
          inputsKey,
          themeCells:
            cells === null
              ? Prisma.DbNull
              : cells.map(({ values, themes: counts }) => ({
                  values,
                  people: Object.fromEntries(
                    themes.map(({ id }, index) => [id, counts[index] ?? 0]),
                  ),
                })),
          areaTracts: areas === null ? Prisma.DbNull : areaTracts,
          computedAt: now,
        }
    const placed = keepBubbles
      ? {}
      : {
          bubblesKey,
          bubbles: bubbles === null ? Prisma.DbNull : bubbles,
          bubblesComputedAt: now,
        }
    await this.client.priorityResultsCensus.upsert({
      where: { priorityId },
      create: { priorityId, inputsKey, computedAt: now, ...census, ...placed },
      update: { ...census, ...placed },
    })
  }

  // The stored read's inputsKey: a census counted for another read is
  // counted again.
  private async readKeyOf(priorityId: string): Promise<string | null> {
    const row = await this.client.priorityRead.findUnique({
      where: { priorityId },
      select: { inputsKey: true },
    })
    return row?.inputsKey ?? null
  }

  // Each theme with how many of the read's groups have enough of its
  // people behind it. No read, or no stored counts for these themes,
  // leaves the themes without one.
  private withVoices(
    organization: Organization,
    read: PriorityGroupRead | null,
    themes: ThemePeople[],
    stored: PrismaJson.PriorityThemeCells | null,
  ): PriorityTheme[] {
    const bare = themes.map(({ id, title, summary, people }) => ({
      id,
      title,
      summary,
      people,
    }))
    if (read === null || themes.length === 0) return bare
    const cells = organization.testModeCreatedAt
      ? fixtureThemeCells(read, themes).map(({ values, themes: counts }) => ({
          values,
          people: Object.fromEntries(
            themes.map(({ id }, index) => [id, counts[index] ?? 0]),
          ),
        }))
      : stored
    if (cells === null) return bare
    return bare.map((theme) => {
      const voices = themeVoices(
        read,
        cells.map(({ values, people }) => ({
          values,
          people: people[theme.id] ?? 0,
        })),
      )
      return voices ? { ...theme, voices } : theme
    })
  }

  // The read's major places, each named for people: a tract by its stored
  // name (named after the response when it has none), an area of a large
  // district by its first named tract. Never a point, an address or a
  // number: a place with no name yet goes without a label.
  private async placesFor(
    organization: Organization,
    read: PriorityGroupRead | null,
    areaTracts: PrismaJson.PriorityAreaTracts | null,
  ): Promise<{
    places: PriorityResultsPlace[]
    areaNames: Map<string, PriorityResultsAreaName>
  }> {
    const places = answerPlaces(read)
    const areaNames = new Map<string, PriorityResultsAreaName>()
    if (places.length === 0) return { places: [], areaNames }
    const byArea = new Map(Object.entries(areaTracts ?? {}))
    const tracts = places.flatMap(({ key }) =>
      isTract(key) ? [key] : (byArea.get(key) ?? []),
    )
    const tractNames = this.moduleRef.get(CensusTractNameService, {
      strict: false,
    })
    const labels = await tractNames.labelPartsFor(tracts)
    if (tracts.some((tract) => !labels.has(tract))) {
      void this.resolveContacts()
        .resolveEligibleDistrict(organization)
        .then((district) => tractNames.fillMissing(district, tracts))
        .catch((err: Error) =>
          this.logger.warn({ err }, 'Priority places tract naming failed'),
        )
    }
    const labeled = places.map((place) => {
      if (isTract(place.key)) {
        const parts = labels.get(place.key)
        if (!parts) return place
        areaNames.set(place.key, shortAreaName(parts))
        return { ...place, label: formatTractLabel(parts) }
      }
      const parts = (byArea.get(place.key) ?? [])
        .map((tract) => labels.get(tract))
        .find((label) => label !== undefined)
      if (!parts) return place
      // An area keeps its first tract's direction only while it has no
      // street, as its label does.
      areaNames.set(
        place.key,
        shortAreaName(
          parts.street || !parts.direction
            ? { name: parts.name }
            : { name: parts.name, direction: parts.direction },
        ),
      )
      return { ...place, label: aroundLabel(formatTractLabel(parts)) }
    })
    return { places: labeled, areaNames }
  }

  // Resolved lazily: importing ContactsModule here closes the module cycle
  // through Campaigns that organizationTeam.service.ts describes.
  private resolveContacts(): ContactsService {
    return this.moduleRef.get(ContactsService, { strict: false })
  }

  private async respondentsFor(
    outreach: Outreach,
    channel: PriorityResultsChannel,
  ): Promise<SendRespondents> {
    const base = {
      outreachId: outreach.id,
      name: outreach.name,
      channel,
      date: (outreach.date ?? outreach.createdAt).toISOString(),
    }
    if (channel === 'text') {
      const reached = await this.client.contactInteractionText.count({
        where: { outreachId: outreach.id },
      })
      // Heard means they said something: a reply that was only STOP is an
      // opt-out, not an answer on the priority.
      const replies = await this.client.pollIndividualMessage.findMany({
        where: {
          outreachId: outreach.id,
          sender: PollIndividualMessageSender.CONSTITUENT,
          NOT: { isOptOut: true },
        },
        select: { personId: true },
        distinct: ['personId'],
      })
      const responded = replies.map((reply) => reply.personId)
      return {
        send: { ...base, reached, responded: responded.length },
        respondentIds: responded,
      }
    }
    if (channel === 'phoneBanking' && outreach.phoneBankingListId !== null) {
      const rows = await this.client.contactInteractionPhoneBanking.findMany({
        where: { phoneBankingListId: outreach.phoneBankingListId },
        select: { personId: true, outcome: true },
      })
      const reached = new Set(rows.map((row) => row.personId))
      const responded = [
        ...new Set(
          rows
            .filter((row) => row.outcome === 'answered')
            .map((row) => row.personId),
        ),
      ]
      return {
        send: { ...base, reached: reached.size, responded: responded.length },
        respondentIds: responded,
      }
    }
    if (channel === 'doorKnocking') {
      // The knock's own envelope, never the turf's stops: a person can sit
      // in two turfs, and a later CRM knock belongs to no walk.
      const rows = await this.client.contactInteractionDoorKnock.findMany({
        where: {
          organizationSlug: outreach.organizationSlug ?? undefined,
          outreachId: outreach.id,
        },
        select: { personId: true, outcome: true },
      })
      const reached = new Set(rows.map((row) => row.personId))
      const responded = [
        ...new Set(
          rows
            .filter((row) => row.outcome === 'answered')
            .map((row) => row.personId),
        ),
      ]
      return {
        send: { ...base, reached: reached.size, responded: responded.length },
        respondentIds: responded,
      }
    }
    return {
      send: { ...base, reached: null, responded: null },
      respondentIds: [],
    }
  }
}
