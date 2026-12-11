import {
  TEXT_SEND_ROBOCALL_SWAPS,
  VOTER_CONTACT_SCHEDULE,
  voterContactSendDate,
} from '@goodparty_org/contracts'
import { dateUsHelper } from 'helpers/dateHelper'
import type { StrategicLandscapeData } from 'gpApi/api-endpoints'
import type { CitationLink } from '@shared/citations'
import type { RaceCandidate, RaceMilestones } from 'helpers/types'
import {
  computeBudget,
  LITERATURE_PACK_COST,
  LITERATURE_PACK_SIZE,
  MAIL_COST_PER_PIECE,
  resolveVoterContactGoal,
  ROBOCALL_COST,
  TEXT_COST,
} from '../../components/budget'
import {
  type CampaignHours,
  computeCampaignHours,
  CONTACTS_PER_VOLUNTEER_HOUR,
  resolveWeeksRemaining,
} from '../../components/volunteerHours'
import {
  planVotesCast,
  planWinGoal,
  resolveSeatContext,
  winNumberPlanSource,
} from '../../components/winNumberCopy'
import { VOTER_DEADLINES_2026 } from '../data/voterDeadlines2026'

const ONE_DAY_MS = 24 * 60 * 60 * 1000

const addDays = (date: Date, days: number): Date =>
  new Date(date.getTime() + days * ONE_DAY_MS)

const formatDate = (date: Date): string => dateUsHelper(date.toISOString())

const parseDateIso = (value: string | null | undefined): Date | null => {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

const formatDateMaybe = (value: string | null | undefined): string | null => {
  const d = parseDateIso(value)
  return d ? formatDate(d) : null
}

// Subset of CustomIssue/CandidateStance the plan cares about; we accept loose
// shapes here so the caller can pass campaign.details.customIssues /
// campaign.Stances straight through.
export interface PlanIssueInput {
  title?: string
  position?: string
  order?: number
}

export interface PlanStanceInput {
  issueName?: string
  statement?: string
}

export interface PlanOpponentInput {
  name?: string
  party?: string
  description?: string
}

export interface PlanInput {
  candidateName: string
  race: string
  district: string
  city: string
  state: string
  partisanType: string
  electionDateIso: string | null | undefined
  // When the campaign's plan timeline started (the tracker's start), so a late
  // joiner's past-due sends are compressed the same way the tracker does.
  // Unset before the tracker exists, when the plan is starting today.
  planStartIso?: string | null
  // gp-api's texting window is closed: the plan swaps its text sends for
  // robocalls the way the tracker does, and drops the text budget.
  smsClosed?: boolean
  filingDateStartIso: string | null | undefined
  filingDateEndIso: string | null | undefined
  winNumber: number
  projectedTurnout: number
  voterContactGoal: number
  runningAgainst: PlanOpponentInput[]
  customIssues: PlanIssueInput[]
  stances: PlanStanceInput[]
  hubspotIncumbent: string | null
  filingFee: number | null
  filingRequirementsText: string | null
  // From raceTargetMetrics (election-api campaign-strategy-context). All
  // nullable — null when the BR race hash didn't resolve or upstream data is
  // sparse. When null, fallback heuristics kick in.
  registeredVoters: number | null
  uniqueCellphones: number | null
  uniqueLandlines: number | null
  projectedTurnoutLower: number | null
  projectedTurnoutUpper: number | null
  winNumberLower: number | null
  winNumberUpper: number | null
  // Seats the race fills. Null when unknown, and the win-number copy then
  // makes no seat claim (see winNumberCopy.ts).
  numberOfSeats: number | null
  raceCandidates: RaceCandidate[]
  // Per-category BR milestone windows. Null when election-api couldn't
  // fetch them; individual category nullable when BR has no data for it.
  // Drives Section 6 Campaign Timeline dates; falls back to E-offset
  // approximations when null.
  milestones: RaceMilestones | null
  // Strategic landscape from /campaignStrategy/mine/strategic-landscape.
  // Undefined while polling or on error; when present takes precedence over
  // raceCandidates + the legacy runningAgainst + hubspotIncumbent fallback
  // for opponents and is the only source for opportunities + challenges.
  strategicLandscape?: StrategicLandscapeData
  // Press outlets from GET /v1/onboarding/local-news. Undefined while polling
  // or on error, real array (possibly empty) when ready. Falls back to
  // `buildPressOutlets` templated rows when undefined.
  pressOutletsFromApi?: ApiPressOutlet[]
  // Top voter issues from GET /v1/onboarding/voter-issues. Already fetched
  // in an earlier onboarding step (TopVoterIssuesSection), so we read it
  // from the React Query cache rather than refetching. Undefined when the
  // cache miss happens (e.g. direct nav to success without going through
  // onboarding) — buildVoterInsights then falls through to candidate
  // customIssues/stances and finally the stub.
  voterIssuesFromApi?: ApiVoterIssue[]
}

// Subset of the GET /v1/onboarding/voter-issues response shape. Matches
// the on-screen TopVoterIssuesSection consumer.
export interface ApiVoterIssue {
  label: string
  score: number
  priority: 'high' | 'medium' | 'low'
}

// Subset of the GET /v1/onboarding/local-news outlet shape we render.
// Kept loose (all contact fields nullable) so callers don't have to
// pre-normalize.
export interface ApiPressOutlet {
  name: string
  type: 'TV' | 'print' | 'radio'
  description: string
  email?: string | null
  phone?: string | null
  address?: string | null
  // The pages the outlet's details were read from, where the search said.
  citations?: CitationLink[] | null
}

export interface KeyTarget {
  metric: string
  target: string
}

export interface KeyDate {
  date: string
  description: string
}

export interface TimelineRow {
  date: string
  milestone: string
  notes: string
}

export interface MetricRow {
  metric: string
  target: string
  source: string
}

export interface BudgetRow {
  category: string
  amount: string
  rationale: string
}

export interface TimeRow {
  category: string
  amount: string
  rationale: string
}

export interface FundraisingRow {
  source: string
  share: string
}

export interface PressOutlet {
  outlet: string
  type: string
  angle: string
  contact: string
  citations: CitationLink[]
}

export interface ContactSend {
  date: string
  tactic: string
  purpose: string
}

export interface DataSourceRow {
  metric: string
  source: string
  lastUpdated: string
}

export interface ConfidenceRow {
  estimate: string
  pointValue: string
  range: string
  notes: string
}

export interface GlossaryRow {
  term: string
  definition: string
}

// Mirrors `StrategicLandscapeOpponent` from gp-api. Who is running: name,
// party, incumbency. Narrative profiling (summary, key facts, websites) isn't
// part of this section.
export interface Opponent {
  fullName: string
  partyAffiliation: string
  incumbent: boolean | null
}

export interface VoterInsightIssue {
  title: string
  description: string
}

export type ElectionType = 'partisan' | 'nonpartisan' | 'unknown'

export interface PlanData {
  candidateName: string
  race: string
  location: string
  districtName: string
  hasDistrict: boolean
  electionType: ElectionType
  electionDate: string
  electionDateRaw: Date | null
  planGenerationDate: string
  contactWindowStart: string
  smsClosed: boolean

  winNumber: number
  projectedTurnout: number
  registeredVoters: number
  voterContactGoal: number
  // Seat-aware pieces of the "Projected Votes Needed to Win" summary (see
  // winNumberCopy.ts). votesCast is null when the seat count is unknown, and
  // the summary then states turnout instead.
  votesCast: number | null
  winNumberGoal: string

  opponentCount: number
  volunteerHourTarget: number
  totalBudget: number
  averageTouchesPerVoter: number
  mediaCount: number

  weeksRemaining: number
  filingDateStart: string | null
  filingDateEnd: string | null
  filingDeadline: string | null

  planAtAGlance: { title: string; body: string }[]
  keyCampaignTargets: KeyTarget[]
  keyDates: KeyDate[]

  voterInsightsIssues: VoterInsightIssue[]

  opportunities: string[]
  challenges: string[]
  opponents: Opponent[]
  incumbent: Opponent | null

  metrics: MetricRow[]

  timeline: TimelineRow[]

  budgetLineItems: BudgetRow[]
  timeBreakdown: TimeRow[]
  totalCampaignHours: number
  fundraisingMix: FundraisingRow[]

  pressOutlets: PressOutlet[]

  contactSchedule: ContactSend[]

  dataSources: DataSourceRow[]
  keyAssumptions: string[]
  confidenceEstimates: ConfidenceRow[]
  planDoesNotDo: string[]

  glossary: GlossaryRow[]

  filingFee: number | null
  filingRequirementsText: string | null
}

const buildTimeline = (
  electionDate: Date | null,
  filingDateStart: Date | null,
  filingDateEnd: Date | null,
  milestones: RaceMilestones | null,
  stateCode: string,
  smsClosed: boolean,
): {
  timeline: TimelineRow[]
  keyDates: KeyDate[]
} => {
  if (!electionDate) {
    return { timeline: [], keyDates: [] }
  }

  // Row order, copy, and source mapping per ClickUp Campaign Plan
  // Template § 6 (2026-05-30):
  //   1. filing_end_date           — Nomination papers filed
  //   2. EARLY_VOTING.OPEN         — Early voting begins
  //   3. EARLY_VOTING.CLOSE        — Early voting ends
  //   4. REQUEST_BALLOT.OPEN       — Absentee ballot request opens
  //   5. REGISTRATION.OPEN         — Voter registration opens
  //   6. REGISTRATION.CLOSE        — Voter registration deadline
  //   7. REQUEST_BALLOT.CLOSE      — Absentee ballot request deadline
  //   8. VOTING.CLOSE              — Election Day
  //
  // Source priority per row: real BR milestone date if present (>90% fill
  // rate per Nigel's screenshot), else E-offset approximation. Notes
  // column flags which one is in play so the candidate knows.
  const filing = filingDateEnd ?? filingDateStart ?? addDays(electionDate, -40)
  const filingIsReal = filingDateEnd != null
  const earlyVotingStart =
    parseDateIso(milestones?.early_voting?.start ?? null) ??
    addDays(electionDate, -14)
  const earlyVotingStartIsReal = milestones?.early_voting?.start != null
  const earlyVotingEnd =
    parseDateIso(milestones?.early_voting?.end ?? null) ??
    addDays(electionDate, -2)
  const earlyVotingEndIsReal = milestones?.early_voting?.end != null
  const requestBallotStart =
    parseDateIso(milestones?.request_ballot?.start ?? null) ??
    addDays(electionDate, -45)
  const requestBallotStartIsReal = milestones?.request_ballot?.start != null
  const voterRegOpen = parseDateIso(
    milestones?.voter_registration?.start ?? null,
  )

  // Voter registration deadline + absentee request deadline pull from a
  // curated SOS-verified table per state (see voterDeadlines2026.ts) rather
  // than BallotReady. BR's data for these two has been wrong on enough
  // states (CA registration showed Nov 2 vs actual Oct 19; CA "absentee
  // request deadline" rendered even though CA is universal vote-by-mail
  // and there is no request). Falls back to BR / E-offset only when the
  // state isn't in the curated table.
  //
  // Year-and-month guard: the curated table covers the Nov 3, 2026
  // general election only. Every `date` in there is in Oct/Nov 2026 (or
  // null for SDR states). A 2026 primary (e.g. CA's June primary) would
  // also have year === 2026 but render the general-election deadlines —
  // off by months and labeled as authoritative SOS data. Restrict to
  // the Oct/Nov 2026 window so primaries fall through to BR / E-offset
  // like every other non-2026-general election.
  //
  // Known limitation: `isUniversalVbm` is a state characteristic, not a
  // year-tied date — for CA/CO/etc. in 2027+ elections this guard makes
  // the curated lookup miss and the absentee-request row reappears. The
  // test in planContent.test.ts documents that behavior; resolving it
  // properly means separating year-agnostic state facts from the dated
  // deadline data, which is a larger refactor.
  const isCuratedWindow =
    electionDate.getFullYear() === 2026 && electionDate.getMonth() >= 9
  const curated = isCuratedWindow
    ? VOTER_DEADLINES_2026[stateCode.toUpperCase()]
    : undefined

  const voterRegDeadline =
    parseDateIso(curated?.registration.date ?? null) ??
    parseDateIso(milestones?.voter_registration?.end ?? null) ??
    addDays(electionDate, -15)
  const voterRegSource: 'curated' | 'ballotReady' | 'approximate' = curated
    ?.registration.date
    ? 'curated'
    : milestones?.voter_registration?.end != null
      ? 'ballotReady'
      : 'approximate'
  const voterRegTierNote = curated?.registration.tierNote ?? null

  // States with no fixed registration cutoff (VT, NH = same-day reg
  // through Election Day; ND = no registration system at all) have
  // `registration.date: null` in the curated table. Render the milestone
  // with an explanatory note keyed to Election Day rather than falling
  // through to the E-offset fallback (which would invent a
  // electionDate-15-days row that doesn't apply).
  const voterRegHasNoDeadline =
    curated != null && curated.registration.date === null
  // The legal basis differs: VT/NH allow same-day registration at the
  // polls; ND has no voter-registration requirement at all (eligible
  // residents just vote). Same outcome — no deadline — but the
  // explanation has to be accurate.
  const NO_DEADLINE_COPY =
    stateCode.toUpperCase() === 'ND'
      ? 'There is no registration deadline as North Dakota has no voter registration requirement.'
      : 'There is no registration deadline as there is same day voting.'
  // NH (and any other no-deadline state with a non-trivial tier note)
  // has locally-set pre-registration windows that supplement the
  // same-day-voting option. Append them so the candidate still sees the
  // pre-registration context; skip when tier note is null (ND) or just
  // restates "Election Day" for all methods (VT). The split-by-"; "
  // check matches the format `tier_note` emits in the generated data.
  const tierNoteAddsInfo =
    voterRegTierNote !== null &&
    !voterRegTierNote
      .split('; ')
      .every((part) => /\bElection Day\b/i.test(part))
  const noDeadlineNotes =
    voterRegHasNoDeadline && tierNoteAddsInfo
      ? `${NO_DEADLINE_COPY} Local pre-registration: ${voterRegTierNote}.`
      : NO_DEADLINE_COPY

  // Universal VBM states (CA, CO, etc.) have no request window at all —
  // ballots auto-mail to all active voters. Drop both the request-opens
  // and request-deadline milestones for those rather than render a
  // misleading row (the opens row otherwise falls back to E-45, which put
  // a Sept 19 "absentee" date on a CA November plan).
  const absenteeOmitted = curated?.absentee.isUniversalVbm === true
  const requestBallotEnd =
    parseDateIso(curated?.absentee.date ?? null) ??
    parseDateIso(milestones?.request_ballot?.end ?? null) ??
    addDays(electionDate, -7)
  const requestBallotEndSource: 'curated' | 'ballotReady' | 'approximate' =
    curated?.absentee.date
      ? 'curated'
      : milestones?.request_ballot?.end != null
        ? 'ballotReady'
        : 'approximate'
  const requestBallotTierNote = curated?.absentee.tierNote ?? null

  const sourceNote = (isReal: boolean, baseNote: string): string =>
    isReal ? `Per BallotReady. ${baseNote}` : `Approximate. ${baseNote}`

  // For deadlines pulled from the curated table, attribute to SOS data and
  // append the tier breakdown when methods differ (e.g. ID online vs mail).
  const curatedNote = (
    source: 'curated' | 'ballotReady' | 'approximate',
    tierNote: string | null,
    baseNote: string,
  ): string => {
    if (source === 'curated') {
      const prefix = 'Per state SOS data.'
      const tiers = tierNote ? ` Method differences — ${tierNote}.` : ''
      return `${prefix}${tiers} ${baseNote}`
    }
    return sourceNote(source === 'ballotReady', baseNote)
  }

  const timelineRows: Array<{ date: Date; milestone: string; notes: string }> =
    [
      {
        date: filing,
        milestone: 'Nomination papers filed with Town Clerk',
        notes: filingIsReal
          ? 'Filing deadline per BallotReady. Bring two backup copies.'
          : 'Bring two backup copies.',
      },
      {
        date: earlyVotingStart,
        milestone: 'Early voting begins',
        notes: sourceNote(
          earlyVotingStartIsReal,
          'Persuasion contact should be wrapping up.',
        ),
      },
      {
        date: earlyVotingEnd,
        milestone: 'Early voting ends',
        notes: sourceNote(
          earlyVotingEndIsReal,
          'Last day for in-person early voting in most jurisdictions.',
        ),
      },
      ...(absenteeOmitted
        ? []
        : [
            {
              date: requestBallotStart,
              milestone: 'Absentee ballot request opens',
              notes: sourceNote(
                requestBallotStartIsReal,
                smsClosed
                  ? 'Plan introduction robocalls to land before this date.'
                  : 'Plan introduction texts and robocalls to land before this date.',
              ),
            },
          ]),
      // REGISTRATION.OPEN is the only row with no good E-offset fallback —
      // registration is year-round in most states. Show only when BR has a
      // real date so we don't render an invented one.
      ...(voterRegOpen
        ? [
            {
              date: voterRegOpen,
              milestone: 'Voter registration opens',
              notes: 'Per BallotReady.',
            },
          ]
        : []),
      voterRegHasNoDeadline
        ? {
            date: electionDate,
            milestone: 'Voter registration',
            notes: noDeadlineNotes,
          }
        : {
            date: voterRegDeadline,
            milestone: 'Voter registration deadline',
            notes: curatedNote(
              voterRegSource,
              voterRegTierNote,
              'Push via robocall.',
            ),
          },
      ...(absenteeOmitted
        ? []
        : [
            {
              date: requestBallotEnd,
              milestone: 'Absentee ballot request deadline',
              notes: curatedNote(
                requestBallotEndSource,
                requestBallotTierNote,
                smsClosed ? 'Push via robocall.' : 'Push via texts.',
              ),
            },
          ]),
      {
        date: electionDate,
        milestone: 'Election Day, polls open; absentee ballots due',
        notes: smsClosed
          ? 'All hands on deck; push via GOTV robocalls.'
          : 'All hands on deck; push via GOTV texts and robocalls.',
      },
    ]

  const timeline: TimelineRow[] = timelineRows
    .slice()
    .sort((a, b) => a.date.getTime() - b.date.getTime())
    .map((r) => ({
      date: formatDate(r.date),
      milestone: r.milestone,
      notes: r.notes,
    }))

  const keyDateRows: Array<{ date: Date; description: string }> = [
    {
      date: filing,
      description: 'Nomination papers filed with Town Clerk.',
    },
    ...(absenteeOmitted
      ? []
      : [
          {
            date: requestBallotStart,
            description:
              'Absentee / mail ballot requests open. First voter contact must land by this date.',
          },
        ]),
    {
      date: addDays(electionDate, -20),
      description:
        'Identify community events in your area to attend in person.',
    },
    voterRegHasNoDeadline
      ? {
          date: electionDate,
          description: noDeadlineNotes,
        }
      : {
          date: voterRegDeadline,
          description: 'Voter registration deadline.',
        },
    ...(absenteeOmitted
      ? []
      : [
          {
            date: requestBallotEnd,
            description: 'Absentee ballot request deadline.',
          },
        ]),
    {
      date: electionDate,
      description: 'Election Day.',
    },
  ]

  const keyDates: KeyDate[] = keyDateRows
    .slice()
    .sort((a, b) => a.date.getTime() - b.date.getTime())
    .map((r) => ({
      date: formatDate(r.date),
      description: r.description,
    }))

  return { timeline, keyDates }
}

// The send offsets/tactics/purposes come from the shared canonical schedule,
// and the dates from the same compression the tracker applies for a late
// joiner (voterContactSendDate), so this section, the tracker's outreach tasks,
// and the CAS ClickUp feed always show identical dates.
const buildContactSchedule = (
  electionDate: Date | null,
  planStart: Date,
  smsClosed: boolean,
): ContactSend[] => {
  if (!electionDate) return []
  const sends = VOTER_CONTACT_SCHEDULE.map((send) => ({
    catalogId: send.catalogId,
    date: formatDate(
      voterContactSendDate(send.catalogId, electionDate, planStart) ??
        addDays(electionDate, -send.daysBeforeElection),
    ),
    tactic: send.tactic,
    purpose: send.purpose,
  }))
  if (!smsClosed) {
    return sends.map(({ date, tactic, purpose }) => ({ date, tactic, purpose }))
  }
  // Past the texting cutoff each text send becomes the tracker's swapped
  // robocall on its date, unless a robocall already lands that day.
  const robocallDates = new Set(
    sends.filter((send) => send.tactic === 'Robocall').map((send) => send.date),
  )
  return sends.flatMap((send): ContactSend[] => {
    if (send.tactic !== 'Text') {
      return [{ date: send.date, tactic: send.tactic, purpose: send.purpose }]
    }
    const swap = TEXT_SEND_ROBOCALL_SWAPS.find(
      (candidate) => candidate.catalogId === send.catalogId,
    )
    if (!swap || robocallDates.has(send.date)) return []
    robocallDates.add(send.date)
    return [{ date: send.date, tactic: 'Robocall', purpose: swap.description }]
  })
}

const OUTLET_TYPE_LABEL: Record<ApiPressOutlet['type'], string> = {
  TV: 'Television',
  print: 'Print',
  radio: 'Radio',
}

const formatOutletContact = (outlet: ApiPressOutlet): string =>
  [outlet.address, outlet.phone, outlet.email]
    .filter(
      (part): part is string => typeof part === 'string' && part.length > 0,
    )
    .join('\n') || 'Contact info not yet available'

// Returns empty when the local-news endpoint hasn't resolved yet — the
// renderer shows a skeleton on the empty + generating combination so the
// user never sees stale templated rows.
const buildPressOutlets = (
  outletsFromApi: ApiPressOutlet[] | undefined,
): PressOutlet[] => {
  if (!outletsFromApi) return []
  return outletsFromApi.map((o) => ({
    outlet: o.name,
    type: OUTLET_TYPE_LABEL[o.type],
    // The local-news endpoint returns a one-sentence outlet description
    // ("coverage area and focus"). Use it verbatim as the pitch angle —
    // the candidate can tailor in Campaign Manager.
    angle: o.description,
    contact: formatOutletContact(o),
    citations: o.citations ?? [],
  }))
}

const formatDollars = (value: number): string =>
  `$${Math.round(value).toLocaleString('en-US')}`

interface BudgetBreakdown {
  totalBudget: number
  lineItems: BudgetRow[]
}

const buildBudgetBreakdown = (
  contactGoal: number,
  projectedTurnout: number,
  filingFee: number | null,
  smsClosed: boolean,
): BudgetBreakdown => {
  const budget = computeBudget(
    contactGoal,
    projectedTurnout,
    filingFee,
    smsClosed,
  )

  const lineItems: BudgetRow[] = [
    ...(smsClosed
      ? []
      : [
          {
            category: 'Texts',
            amount: formatDollars(budget.textCost),
            rationale: `60% of your ${contactGoal.toLocaleString(
              'en-US',
            )} voter contacts (${budget.textCount.toLocaleString(
              'en-US',
            )} texts) at $${TEXT_COST.toFixed(3)} per text.`,
          },
        ]),
    {
      category: 'Robocalls',
      amount: formatDollars(budget.robocallCost),
      rationale: `20% of your ${contactGoal.toLocaleString(
        'en-US',
      )} voter contacts (${budget.robocallCount.toLocaleString(
        'en-US',
      )} calls) at $${ROBOCALL_COST.toFixed(3)} per call.`,
    },
    {
      category: 'Literature',
      amount: formatDollars(budget.literatureCost),
      rationale: `Door hanger or palm card for each of ${budget.doorGoal.toLocaleString(
        'en-US',
      )} doors — ${budget.literaturePacks.toLocaleString(
        'en-US',
      )} packs of ${LITERATURE_PACK_SIZE} at $${LITERATURE_PACK_COST} per pack.`,
    },
    {
      category: 'Direct mail',
      amount: formatDollars(budget.mailCost),
      rationale: `${budget.mailCount.toLocaleString(
        'en-US',
      )} mailers (40% of likely voters) at $${MAIL_COST_PER_PIECE.toFixed(
        2,
      )} per piece.`,
    },
    {
      category: 'Yard signs',
      amount: formatDollars(budget.yardSignsCost),
      rationale: 'Flat estimate of 50 yard signs.',
    },
    {
      category: 'Filing fees',
      amount: formatDollars(budget.filingFee),
      rationale: budget.filingFeeIsDefault
        ? 'Estimated $100 default. Replaced with the BallotReady value once available.'
        : 'Sourced from BallotReady for this race.',
    },
    {
      category: 'Contingency (5%)',
      amount: formatDollars(budget.contingency),
      rationale: 'Reserve for last-week opportunities.',
    },
    {
      category: 'Total',
      amount: formatDollars(budget.totalBudget),
      rationale: 'Sum of all budget line-items.',
    },
  ]

  return { totalBudget: budget.totalBudget, lineItems }
}

const buildTimeBreakdown = (
  hours: CampaignHours,
  contactGoal: number,
): TimeRow[] => [
  {
    category: 'Your time (hours)',
    amount: `${hours.candidateHours.toLocaleString('en-US')} hours`,
    rationale: `${hours.candidateHoursPerWeek} hours per week for the ${hours.weeksRemaining} weeks remaining.`,
  },
  {
    category: 'Volunteer time (hours)',
    amount: `${hours.volunteerHours.toLocaleString('en-US')} hours`,
    rationale: `Assuming ${CONTACTS_PER_VOLUNTEER_HOUR} voter contact attempts per hour to reach your door-knocking goal of ${hours.doorGoal.toLocaleString(
      'en-US',
    )} doors (20% of your ${contactGoal.toLocaleString(
      'en-US',
    )} voter contacts).`,
  },
  {
    category: 'Total',
    amount: `${hours.totalHours.toLocaleString('en-US')} hours`,
    rationale: 'Sum of all time line-items.',
  },
]

const FUNDRAISING_MIX: FundraisingRow[] = [
  { source: 'Self-fund or loan', share: '30%' },
  { source: 'Friends & family', share: '30%' },
  { source: 'Small-dollar online', share: '25%' },
  { source: 'Events, house parties, larger checks', share: '15%' },
]

const KEY_ASSUMPTIONS: string[] = [
  'Turnout behaves like recent comparable off-year municipal elections in your area, roughly 18 to 24 percent of registered voters.',
  'Voter preferences distribute across the field without one opponent dominating. Candidates often win with fewer votes than our projection, but we plan to the more conservative number.',
  'You will execute the contact cadence on schedule. Any slippage materially reduces the probability of hitting the contact goal.',
]

const PLAN_DOES_NOT_DO: string[] = [
  'It does not include a persuasion model. We are not scoring individual voters for likelihood of supporting you specifically, which would require survey data we do not have.',
  'It does not forecast a win probability. The race is close by design, and small shifts in turnout can flip the outcome.',
  'It does not replace local political judgment. Your own read of the community should override any single number in this document.',
]

const GLOSSARY: GlossaryRow[] = [
  {
    term: 'Registered Voters',
    definition:
      'The total pool of voters eligible to cast a ballot for a race, pulled from the latest voter file.',
  },
  {
    term: 'Projected Votes Needed to Win',
    definition:
      "The vote total we project you need to win, given the modeled voter turnout. With 1 seat, that's 50% of votes + 1. With more seats, it's enough to finish among the winners.",
  },
  {
    term: 'Projected Voter Turnout',
    definition:
      'The estimated number of registered voters expected to cast a ballot in this specific election, derived from a turnout model applied to recent comparable cycles. Historically our projections have been +/- 1.5% of actual voter turnout.',
  },
  {
    term: 'Targeted Voter Contact Goal',
    definition:
      'The total number of contacts sent to voters that the campaign aims to deliver. Industry rule of thumb is 5× the projected votes needed to win.',
  },
  {
    term: 'Voter Contact',
    definition:
      'A contact attempt that reaches an intended voter via a channel capable of conveying the message (delivered text, answered call, in-person conversation).',
  },
  {
    term: 'Likely Votes',
    definition:
      'The estimated number of votes you are on track to receive based on voter contacts completed to date. Calculated by counting 1 likely vote for every 5 voter contacts made.',
  },
  {
    term: 'Text',
    definition:
      'A one-to-one SMS send from a volunteer-operated dashboard that complies with federal wireless regulations around automated dialing.',
  },
  {
    term: 'Robocall',
    definition:
      'An automated pre-recorded voice call, used here only to landlines to comply with applicable wireless rules.',
  },
  {
    term: 'Match Rate',
    definition:
      'The share of records in a voter file that are successfully appended with a phone number from a commercial data vendor.',
  },
  {
    term: '70% prediction interval',
    definition:
      "A range around a projection, measured from how far the model's past projections landed from actual results. The true value is expected to fall inside it about 70% of the time.",
  },
  {
    term: 'GOTV',
    definition:
      '"Get Out The Vote", the concentrated push in the final 72 hours to convert identified supporters into cast ballots.',
  },
]

const buildPlanAtAGlance = (
  projectedTurnout: number,
  contactWindowStart: string,
  electionDate: string,
  smsClosed: boolean,
  contactCount: number,
): { title: string; body: string }[] => [
  {
    title: 'Voter turnout is the ball game.',
    body: `In a ${projectedTurnout.toLocaleString(
      'en-US',
    )}-group of targeted voters with no party label to lean on, repeated name exposure and getting your people to the polls are the decisive levers.`,
  },
  {
    title: 'Stack the channels.',
    body: `${smsClosed ? `${contactCount} coordinated robocalls` : '7 coordinated voter contacts (text + robocall)'} blanket your targeted voters between ${
      contactWindowStart || '{12_weeks_before_election_date}'
    } and ${electionDate || '{election_date}'}.`,
  },
  {
    title: 'Show up in person.',
    body: 'Attending community events in person carries more weight per hour than any paid channel.',
  },
  {
    title: 'Message discipline.',
    body: 'Define your core values and top issues that matter to you and your voters and stay consistent in how you communicate them.',
  },
]

const normalizeName = (name: string): string =>
  name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/-/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/\./g, ''))
    .filter((t) => t.length > 1 && !['jr', 'sr', 'ii', 'iii', 'iv'].includes(t))
    .join(' ')

const buildOpponents = (
  strategicLandscape: StrategicLandscapeData | undefined,
  raceCandidates: RaceCandidate[],
  runningAgainst: PlanOpponentInput[],
  hubspotIncumbentName: string | null,
  candidateName: string,
): Opponent[] => {
  // Source priority:
  //   1. strategicLandscape — the CAP endpoint's opponent roster.
  //   2. raceCandidates — BR/election-api filings via raceTargetMetrics.
  //      Authoritative for who's on the ballot + incumbent flag.
  //   3. runningAgainst — user-entered onboarding answers.
  //   4. hubspotIncumbent — last-ditch incumbent name from HubSpot.
  // Rosters can include the candidate's own row. Drop it on every path, or the
  // candidate is listed as their own opponent with the roster's incumbent flag.
  const ownName = normalizeName(candidateName)
  const fromLandscape: Opponent[] = (strategicLandscape?.opponents ?? [])
    .filter((o) => ownName === '' || normalizeName(o.fullName) !== ownName)
    .map((o) => ({
      fullName: o.fullName,
      partyAffiliation: o.partyAffiliation,
      incumbent: o.incumbent,
    }))
  if (fromLandscape.length > 0) return fromLandscape
  const fromRaceCandidates: Opponent[] = raceCandidates
    .filter((c) => c.fullName.trim() !== '')
    .filter((c) => ownName === '' || normalizeName(c.fullName) !== ownName)
    .map((c) => ({
      fullName: c.fullName.trim(),
      partyAffiliation: c.party?.trim() ?? '',
      incumbent: c.isIncumbent,
    }))
  if (fromRaceCandidates.length > 0) return fromRaceCandidates
  const fromRunningAgainst: Opponent[] = runningAgainst
    .filter((o) => (o.name ?? '').trim() !== '')
    .map((o) => ({
      fullName: o.name?.trim() ?? '',
      partyAffiliation: o.party?.trim() ?? '',
      incumbent: false,
    }))
  if (fromRunningAgainst.length > 0) return fromRunningAgainst
  if (hubspotIncumbentName && hubspotIncumbentName.trim() !== '') {
    return [
      {
        fullName: hubspotIncumbentName.trim(),
        partyAffiliation: '',
        incumbent: true,
      },
    ]
  }
  return []
}

const PRIORITY_PHRASE: Record<'high' | 'medium' | 'low', string> = {
  high: 'top-priority',
  medium: 'mid-priority',
  low: 'lower-priority',
}

const describeApiIssue = (issue: ApiVoterIssue): string =>
  `Ranks as a ${
    PRIORITY_PHRASE[issue.priority]
  } concern for voters in this district.`

const buildVoterInsights = (
  customIssues: PlanIssueInput[],
  stances: PlanStanceInput[],
  voterIssuesFromApi: ApiVoterIssue[] | undefined,
): VoterInsightIssue[] => {
  // Prefer real district survey data when the cached query resolved. The
  // on-screen TopVoterIssuesSection in onboarding shows the same labels;
  // synthesizing a short description here keeps the PDF's title+body
  // DefinitionList shape intact without forcing the API to add copy.
  if (voterIssuesFromApi && voterIssuesFromApi.length > 0) {
    return voterIssuesFromApi.map((i) => ({
      title: i.label,
      description: describeApiIssue(i),
    }))
  }
  const fromCustom = customIssues
    .filter((i) => (i.title ?? '').trim() !== '')
    .map((i) => ({
      title: (i.title ?? '').trim(),
      description: (i.position ?? '').trim(),
    }))
  if (fromCustom.length > 0) {
    return fromCustom
  }
  const fromStances = stances
    .filter((s) => (s.issueName ?? '').trim() !== '')
    .map((s) => ({
      title: (s.issueName ?? '').trim(),
      description: (s.statement ?? '').trim(),
    }))
  if (fromStances.length > 0) {
    return fromStances
  }
  return [
    {
      title: 'Cost of living and local services',
      description:
        'Survey and voter data point to housing, services, and local tax pressure as the most common top concerns in this district.',
    },
    {
      title: 'Public safety and community trust',
      description:
        'Voters consistently rank safety, response times, and the quality of community-police relationships among their top issues.',
    },
    {
      title: 'Schools and youth programs',
      description:
        'Education funding, after-school programs, and youth services drive turnout among the most reliable voters in races at this level.',
    },
  ]
}

const DATA_SOURCES: DataSourceRow[] = [
  {
    metric: 'Registered voters in your district',
    source: 'L2 Voter Data',
    lastUpdated: 'Refreshed monthly',
  },
  {
    metric: 'Historical turnout',
    source: 'Official Election Results',
    lastUpdated: 'As of last 3 certified elections',
  },
  {
    metric: 'Phone match rates',
    source: 'Match between voter information and commercial data',
    lastUpdated: 'Rolling 90-day refresh',
  },
  {
    metric: 'Candidate-field data (opponents, seats)',
    source: 'BallotReady candidate filings',
    lastUpdated: 'As of filing deadline',
  },
  {
    metric: 'Filing fee & requirements',
    source: 'BallotReady recruitment data, parsed by election-api',
    lastUpdated: 'Rolling',
  },
  {
    metric: 'Press and media outlets',
    source: 'GoodParty.org local-media directory',
    lastUpdated: 'Rolling',
  },
]

// The model supplies an interval for turnout and, through the win-number
// math, for votes needed. It has none for registered voters, which is a count
// rather than a projection, so that row shows no range at all.
const formatRange = (low: number | null, high: number | null): string =>
  low !== null && high !== null
    ? `${low.toLocaleString('en-US')}–${high.toLocaleString('en-US')}`
    : ''

const buildConfidenceEstimates = (
  registeredVoters: number,
  projectedTurnout: number,
  projectedTurnoutRange: string,
  winNumber: number,
  winNumberRange: string,
): ConfidenceRow[] => [
  {
    estimate: 'Registered voters',
    pointValue: registeredVoters.toLocaleString('en-US'),
    range: '',
    notes: 'Based on the latest voter file for your district.',
  },
  {
    estimate: 'Projected voter turnout',
    pointValue: projectedTurnout.toLocaleString('en-US'),
    range: projectedTurnoutRange,
    notes: 'Based on 3-cycle turnout average.',
  },
  {
    estimate: 'Projected votes needed to win',
    pointValue: winNumber.toLocaleString('en-US'),
    range: winNumberRange,
    notes: 'Moves with the targeted voters.',
  },
]

const resolveElectionType = (partisanType: string): ElectionType => {
  const t = partisanType.trim().toLowerCase()
  if (t === 'partisan') return 'partisan'
  if (t === 'nonpartisan' || t === 'non-partisan') return 'nonpartisan'
  return 'unknown'
}

export const buildPlanData = (input: PlanInput): PlanData => {
  const candidateName = input.candidateName || 'Your campaign'
  const race = input.race || 'Your race'
  const location = [input.city, input.state].filter(Boolean).join(', ')
  const districtName = (input.district ?? '').trim()
  const hasDistrict = districtName !== ''
  const electionType = resolveElectionType(input.partisanType ?? '')
  const smsClosed = input.smsClosed ?? false

  const electionDateValid = parseDateIso(input.electionDateIso)
  const electionDate = electionDateValid ? formatDate(electionDateValid) : ''
  const filingDateStart = parseDateIso(input.filingDateStartIso)
  const filingDateEnd = parseDateIso(input.filingDateEndIso)
  const contactWindowStart = electionDateValid
    ? formatDate(addDays(electionDateValid, -84))
    : ''

  const planGenerationDate = formatDate(new Date())

  const winNumber = input.winNumber
  const projectedTurnout = input.projectedTurnout
  const seatContext = resolveSeatContext({
    numberOfSeats: input.numberOfSeats,
    winNumber,
    projectedTurnout,
  })
  const voterContactGoal = resolveVoterContactGoal(
    input.voterContactGoal,
    winNumber,
  )

  // Prefer the real registered-voter count from election-api when present.
  // Falls back to the ~22%-turnout heuristic on projectedTurnout when the
  // race hash didn't resolve or upstream data is sparse.
  const registeredVoters =
    input.registeredVoters && input.registeredVoters > 0
      ? input.registeredVoters
      : projectedTurnout > 0
        ? Math.round(projectedTurnout / 0.22)
        : 0

  const averageTouchesPerVoter =
    projectedTurnout > 0
      ? Number((voterContactGoal / projectedTurnout).toFixed(1))
      : 0

  // Mirror the onboarding step's guard: without a contact goal and projected
  // turnout the plan's resourcing is degenerate (direct mail keys off
  // turnout), so emit empty budget and time tables together rather than
  // silently wrong ones.
  const metricsReady = voterContactGoal > 0 && projectedTurnout > 0
  const emptyBudget: BudgetBreakdown = { totalBudget: 0, lineItems: [] }
  const { totalBudget, lineItems: budgetLineItems } = metricsReady
    ? buildBudgetBreakdown(
        voterContactGoal,
        projectedTurnout,
        input.filingFee,
        smsClosed,
      )
    : emptyBudget

  const weeksRemaining = resolveWeeksRemaining(electionDateValid)
  const campaignHours = computeCampaignHours(voterContactGoal, weeksRemaining)
  const volunteerHourTarget = campaignHours.volunteerHours
  const timeBreakdown: TimeRow[] = metricsReady
    ? buildTimeBreakdown(campaignHours, voterContactGoal)
    : []
  const totalCampaignHours = campaignHours.totalHours

  const pressOutlets = buildPressOutlets(input.pressOutletsFromApi)
  const mediaCount = pressOutlets.length

  const { timeline, keyDates } = buildTimeline(
    electionDateValid,
    filingDateStart,
    filingDateEnd,
    input.milestones,
    input.state,
    smsClosed,
  )
  const contactSchedule = buildContactSchedule(
    electionDateValid,
    // Local midnight, like the election date, so the two compare by day.
    input.planStartIso
      ? new Date(input.planStartIso.slice(0, 10).replace(/-/g, '/'))
      : new Date(new Date().setHours(0, 0, 0, 0)),
    smsClosed,
  )

  const confidenceEstimates = buildConfidenceEstimates(
    registeredVoters,
    projectedTurnout,
    formatRange(input.projectedTurnoutLower, input.projectedTurnoutUpper),
    winNumber,
    formatRange(input.winNumberLower, input.winNumberUpper),
  )
  const planAtAGlance = buildPlanAtAGlance(
    projectedTurnout,
    contactWindowStart,
    electionDate,
    smsClosed,
    contactSchedule.length,
  )

  const opponents = buildOpponents(
    input.strategicLandscape,
    input.raceCandidates,
    input.runningAgainst,
    input.hubspotIncumbent,
    input.candidateName,
  )
  const opponentCount = opponents.length
  const incumbent = opponents.find((o) => o.incumbent === true) ?? null

  const voterInsightsIssues = buildVoterInsights(
    input.customIssues,
    input.stances,
    input.voterIssuesFromApi,
  )

  const keyCampaignTargets: KeyTarget[] = [
    {
      metric: 'Projected Votes Needed to Win',
      target: winNumber.toLocaleString('en-US'),
    },
    {
      metric: 'Targeted Voter Contact Goal',
      target: voterContactGoal.toLocaleString('en-US'),
    },
    {
      metric: 'Recommended Budget',
      target: `$${totalBudget.toLocaleString('en-US')}`,
    },
    {
      metric: 'Volunteer-Hour Goal',
      target: `${volunteerHourTarget.toLocaleString('en-US')}+`,
    },
  ]

  const metrics: MetricRow[] = [
    {
      metric: 'Registered Voters',
      target: `${registeredVoters.toLocaleString('en-US')} registered voters`,
      source:
        'The total pool of voters eligible to cast a ballot in your race, pulled from the latest voter file.',
    },
    {
      metric: 'Projected Votes Needed to Win',
      target: `${winNumber.toLocaleString('en-US')} votes needed to win`,
      source: winNumberPlanSource(seatContext),
    },
    {
      metric: 'Contacts Per Likely Voter',
      target: '5 contacts per likely voter',
      source: 'Industry standard number of contacts for winning campaigns.',
    },
    {
      metric: 'Voter Contact Target',
      target: `${voterContactGoal.toLocaleString(
        'en-US',
      )} total voter contacts`,
      source: 'Voter Contacts × Votes Needed to Win.',
    },
    {
      metric: 'Volunteer-Hour Target',
      target: `${volunteerHourTarget.toLocaleString('en-US')} volunteer hours`,
      source: `Door-knocking goal ÷ ${CONTACTS_PER_VOLUNTEER_HOUR} contact attempts per volunteer hour.`,
    },
  ]

  return {
    candidateName,
    race,
    location,
    districtName,
    hasDistrict,
    electionType,
    electionDate,
    electionDateRaw: electionDateValid,
    planGenerationDate,
    contactWindowStart,
    smsClosed,
    winNumber,
    projectedTurnout,
    registeredVoters,
    voterContactGoal,
    votesCast: planVotesCast(seatContext, projectedTurnout),
    winNumberGoal: planWinGoal(seatContext),
    opponentCount,
    volunteerHourTarget,
    totalBudget,
    averageTouchesPerVoter,
    mediaCount,
    weeksRemaining,
    filingDateStart: formatDateMaybe(input.filingDateStartIso),
    filingDateEnd: formatDateMaybe(input.filingDateEndIso),
    filingDeadline: formatDateMaybe(input.filingDateEndIso),
    planAtAGlance,
    keyCampaignTargets,
    keyDates,
    voterInsightsIssues,
    // Strategy data overrides — empty arrays while polling / on error, so
    // Section 2 should suppress its render in those cases (see PlanSections).
    opportunities: input.strategicLandscape?.opportunities ?? [],
    challenges: input.strategicLandscape?.challenges ?? [],
    opponents,
    incumbent,
    metrics,
    timeline,
    budgetLineItems,
    timeBreakdown,
    totalCampaignHours,
    fundraisingMix: FUNDRAISING_MIX,
    pressOutlets,
    contactSchedule,
    dataSources: DATA_SOURCES,
    keyAssumptions: KEY_ASSUMPTIONS,
    confidenceEstimates,
    planDoesNotDo: PLAN_DOES_NOT_DO,
    glossary: smsClosed
      ? GLOSSARY.filter((row) => row.term !== 'Text')
      : GLOSSARY,
    filingFee: input.filingFee,
    filingRequirementsText: input.filingRequirementsText,
  }
}
