import { addDays, format, startOfDay } from 'date-fns'
import type {
  FocusOption,
  OnboardingFocus,
  ResidentVoicesResponse,
} from '@goodparty_org/contracts'
import type {
  ElectedOffice,
  MeetingsListItemDto,
  Organization,
} from 'gpApi/api-endpoints'
import type { User } from 'helpers/types'

// Local demo only. A made-up winner in a real place, and a stand-in for
// gp-api that answers every call the Win to Serve screens make. It keeps
// what the demo saves, so later screens show it.

const EO_ID = 'demo-office-1'
const EO_SLUG = `eo-${EO_ID}`
const CAMPAIGN_SLUG = 'campaign-demo-7'

const iso = (day: Date): string => format(day, 'yyyy-MM-dd')
const today = startOfDay(new Date())

// Sworn in on the first Monday at least two weeks out, and the council
// meets that Thursday.
const termStart = (() => {
  let day = addDays(today, 14)
  while (day.getDay() !== 1) day = addDays(day, 1)
  return day
})()
const firstMeeting = addDays(termStart, 3)

export const DEMO_USER = {
  id: 4107,
  firstName: 'Maya',
  lastName: 'Okafor',
  name: 'Maya Okafor',
  email: 'maya@example.com',
  phone: '4135550142',
  zip: '01060',
  hasPassword: true,
  metaData: {},
} as unknown as User

export const POSITION_NAME = 'Northampton City Council'
export const ELECTION_DATE = '2026-11-03'

const position = { brPositionId: 'demo-position-1' }
const district = { l2Name: 'NORTHAMPTON CITY' }

export const CAMPAIGN_ORG = {
  slug: CAMPAIGN_SLUG,
  name: POSITION_NAME,
  positionName: POSITION_NAME,
  position,
  district,
  electedOfficeId: null,
  campaignId: 7,
  status: 'active',
  role: 'owner',
} as unknown as Organization

export const OFFICE_ORG = {
  slug: EO_SLUG,
  name: POSITION_NAME,
  positionName: POSITION_NAME,
  position,
  district,
  electedOfficeId: EO_ID,
  campaignId: null,
  status: 'active',
  role: 'owner',
} as unknown as Organization

const MEETINGS: MeetingsListItemDto[] = [
  firstMeeting,
  addDays(firstMeeting, 14),
].map((day) => ({
  meetingDate: iso(day),
  meetingTime: '19:00',
  meetingTimezone: 'America/New_York',
  durationMinutes: 120,
  meetingName: 'City Council',
  location: 'City Hall, 210 Main Street, Northampton, MA',
  hasBriefing: false,
}))

const VOICES: ResidentVoicesResponse = {
  voices: [
    {
      id: 'v1',
      quote:
        'Crossing Main Street with a stroller is a gamble. Please slow the cars down.',
      lat: 42.3189,
      lon: -72.6312,
      synthetic: false,
    },
    {
      id: 'v2',
      quote:
        'Our basement floods every big storm. The drains on our street can’t keep up.',
      lat: 42.3312,
      lon: -72.6668,
      synthetic: false,
    },
    {
      id: 'v3',
      quote:
        'Rent went up $300 this year. My kids’ teachers can’t afford to live here.',
      lat: 42.3254,
      lon: -72.6409,
      synthetic: false,
    },
    {
      id: 'v4',
      quote: 'We need a crossing guard back at the elementary school.',
      lat: 42.3391,
      lon: -72.6781,
      synthetic: false,
    },
    {
      id: 'v5',
      quote:
        'The bike path is the best thing in town. Light it so we can use it in winter.',
      lat: 42.3305,
      lon: -72.6352,
      synthetic: false,
    },
    {
      id: 'v6',
      quote: 'Downtown has too many empty storefronts. What is the plan?',
      lat: 42.3199,
      lon: -72.6289,
      synthetic: false,
    },
  ],
  syntheticCount: 0,
}

const FOCUS_OPTIONS: FocusOption[] = [
  {
    key: 'c1',
    kind: 'community',
    title: 'Safer crossings on Main Street',
    description: '',
    residentInterest: 'high',
    firstWin: 'months',
    recapLine: 'safer crossings on Main Street',
    citations: [
      { url: 'https://www.gazettenet.com/', label: 'gazettenet.com' },
      { url: 'https://northamptonma.gov/', label: 'northamptonma.gov' },
      { url: 'https://www.masslive.com/', label: 'masslive.com' },
    ],
  },
  {
    key: 'c2',
    kind: 'community',
    title: 'Street flooding after heavy rain',
    description: '',
    residentInterest: 'medium',
    firstWin: 'year_or_more',
    recapLine: 'street flooding after heavy rain',
    citations: [
      { url: 'https://northamptonma.gov/', label: 'northamptonma.gov' },
      { url: 'https://www.gazettenet.com/', label: 'gazettenet.com' },
    ],
  },
  {
    key: 'c3',
    kind: 'ran_on',
    title: 'A crossing guard at every elementary school',
    description: '',
    residentInterest: 'high',
    firstWin: 'weeks',
    recapLine: 'crossing guards at the elementary schools',
  },
]

interface DemoPanel {
  id: string
  status: 'building'
  inviteMessage: string
  consentVersion: string
  approvedAt: string
  approvedByUserId: number
  goalMembers: number
  freeTextCap: number
  freeTextsUsed: number
  readyAt: null
  pausedAt: null
  stoppedAt: null
  createdAt: string
  updatedAt: string
  progress: {
    members: number
    goalMembers: number
    wavesSent: number
    nextWaveAt: null
    firstSendDate: string
    readyWeekOf: string
  }
}

const PANEL_GOAL = 100

interface Db {
  office: ElectedOffice
  focus: OnboardingFocus
  panel: DemoPanel | null
  plan: { inviteMessage: string; firstSendDate: string } | null
  cardsGone: string[]
  getStarted: Record<string, 'active' | 'skipped' | 'completed'>
  meetings: MeetingsListItemDto[]
}

const freshDb = (): Db => ({
  office: {
    id: EO_ID,
    swornInDate: null,
    electedDate: null,
    termStartDate: iso(termStart),
    termEndDate: null,
    termLengthDays: null,
    isActive: false,
    party: 'independent',
    pledgedAt: null,
    onboardingCompletedAt: null,
    selfReported: false,
    onboardingStep: 'confirm',
    campaignId: 7,
    votesReceived: 6812,
    briefingTextReminderAt: null,
  } as ElectedOffice,
  focus: {
    kind: 'mixed',
    options: FOCUS_OPTIONS,
    searchPending: false,
    saved: null,
  },
  panel: null,
  plan: null,
  cardsGone: [],
  getStarted: { meet: 'active', priorities: 'active' },
  meetings: MEETINGS,
})

let db = freshDb()

export const resetDemo = (): void => {
  db = freshDb()
}

interface Answer {
  status?: number
  data: unknown
}

type Handler = (
  body: Record<string, unknown>,
  match: RegExpMatchArray,
) => Answer

const NOT_FOUND: Answer = { status: 404, data: { message: 'Not Found' } }

// The cards gp-api makes for a winner who has just finished the welcome,
// in its own words (dashboardCards.service.ts and the contracts' card copy).
const homeCards = (): unknown[] => {
  const now = new Date().toISOString()
  const officeId = db.office.id
  const base = {
    sourceItemId: null,
    dismissedAt: null,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  }
  const cards: ({ id: string } & Record<string, unknown>)[] = []
  if (db.panel) {
    cards.push({
      ...base,
      id: 'card-heads-up',
      type: 'civic_panel',
      sourceExternalId: `managed-panel-heads-up:${officeId}`,
      title: 'Let your community know your invites are coming',
      summary:
        "Post on your most active social channels before the first texts go out, so residents know they're from you.",
      ctaLabel: 'Start the post',
      ctaHref: '/dashboard/constituent-outreach',
      dueDate: `${db.panel.progress.firstSendDate}T12:00:00.000Z`,
    })
    cards.push({
      ...base,
      id: 'card-panel',
      type: 'civic_panel',
      sourceExternalId: `managed-panel-progress:${officeId}`,
      sourceItemId: 'building',
      title: 'Your civic panel starts here',
      summary: `0 of ${PANEL_GOAL} residents have joined so far.`,
      ctaLabel: 'See your civic panel',
      ctaHref: '/dashboard/contacts/citizens-panel',
      dueDate: addDays(today, 30).toISOString(),
    })
  }
  if (db.focus.saved) {
    cards.push({
      ...base,
      id: 'card-focus',
      type: 'civic_panel',
      sourceExternalId: db.focus.saved.priorityId,
      title: db.focus.saved.title,
      summary: 'The problem',
      ctaLabel: 'Open priority',
      ctaHref: `/dashboard/priorities/${db.focus.saved.priorityId}`,
      dueDate: addDays(today, 30).toISOString(),
    })
  }
  return cards.filter((card) => !db.cardsGone.includes(card.id))
}

const approvePanel = (body: Record<string, unknown>): void => {
  const now = new Date().toISOString()
  const firstSendDate =
    typeof body.firstSendDate === 'string'
      ? body.firstSendDate
      : format(addDays(today, 1), 'yyyy-MM-dd')
  db.panel = {
    id: 'demo-panel-1',
    status: 'building',
    inviteMessage: String(body.inviteMessage ?? ''),
    consentVersion: String(body.consentVersion ?? ''),
    approvedAt: now,
    approvedByUserId: 1,
    goalMembers: PANEL_GOAL,
    freeTextCap: 5000,
    freeTextsUsed: 0,
    readyAt: null,
    pausedAt: null,
    stoppedAt: null,
    createdAt: now,
    updatedAt: now,
    progress: {
      members: 0,
      goalMembers: PANEL_GOAL,
      wavesSent: 0,
      nextWaveAt: null,
      firstSendDate,
      readyWeekOf: format(
        addDays(new Date(`${firstSendDate}T12:00:00`), 13),
        'yyyy-MM-dd',
      ),
    },
  }
}

const saveFocus = (body: Record<string, unknown>): FocusOption | undefined => {
  const picked = FOCUS_OPTIONS.find((each) => each.key === body.focusKey)
  const rated = Array.isArray(body.ratedKeys) ? body.ratedKeys : []
  db.focus = {
    ...db.focus,
    saved: {
      focusKey: String(body.focusKey),
      priorityId: 'demo-priority-1',
      title: picked?.title ?? '',
      recapLine: picked?.recapLine ?? '',
      pickedAt: new Date().toISOString(),
      shown: FOCUS_OPTIONS.map((each) => ({
        key: each.key,
        kind: each.kind,
        title: each.title,
        residentInterest: rated.includes(each.key)
          ? each.residentInterest
          : null,
        firstWin: rated.includes(each.key) ? each.firstWin : null,
        citations: each.citations,
        picked: each.key === body.focusKey,
      })),
    },
  }
  return picked
}

// Opening straight on the home: the same state the welcome leaves behind.
export const seedDemoHome = (): void => {
  saveFocus({
    focusKey: FOCUS_OPTIONS[0]?.key,
    ratedKeys: FOCUS_OPTIONS.map((each) => each.key),
  })
  const tuesday = [2, 3, 4, 5, 6, 7, 8]
    .map((days) => addDays(today, days))
    .find((day) => day.getDay() === 2)
  approvePanel({
    firstSendDate: tuesday ? format(tuesday, 'yyyy-MM-dd') : undefined,
  })
  db.office = {
    ...db.office,
    onboardingStep: 'warm-recap',
    onboardingCompletedAt: new Date().toISOString(),
  } as ElectedOffice
}

const routes: [method: string, path: RegExp, handler: Handler][] = [
  ['GET', /^\/elected-office\/current$/, () => ({ data: db.office })],
  [
    'GET',
    /^\/elected-office\/mine$/,
    () => ({
      data: [
        {
          ...db.office,
          hasWinIssues: true,
          campaignWasEverPro: true,
          prepared: false,
        },
      ],
    }),
  ],
  [
    'PUT',
    /^\/elected-office\/[^/]+$/,
    (body) => {
      db.office = { ...db.office, ...body } as ElectedOffice
      return { data: db.office }
    },
  ],
  ['GET', /^\/elected-office\/support-estimate$/, () => ({ data: null })],
  [
    'GET',
    /^\/organizations$/,
    () => ({ data: { organizations: [CAMPAIGN_ORG, OFFICE_ORG] } }),
  ],
  [
    'GET',
    /^\/organizations\/([^/]+)$/,
    (_body, match) => ({
      data: match[1] === CAMPAIGN_SLUG ? CAMPAIGN_ORG : OFFICE_ORG,
    }),
  ],
  [
    'GET',
    /^\/meetings$/,
    () => ({ data: { scheduleKnown: true, meetings: db.meetings } }),
  ],
  [
    'PUT',
    /^\/meetings\/first-meeting$/,
    (body) => {
      const first = db.meetings[0]
      if (first) {
        db.meetings = [
          {
            ...first,
            meetingDate: String(body.meetingDate),
            meetingTime: String(body.meetingTime),
          },
          ...db.meetings.slice(1),
        ]
      }
      return { data: body }
    },
  ],
  ['DELETE', /^\/meetings\/first-meeting$/, () => ({ data: {} })],
  [
    'POST',
    /^\/meetings\/dispatch-if-needed$/,
    () => ({ data: { dispatched: false } }),
  ],
  [
    'GET',
    /^\/onboarding\/contacts\/stats$/,
    () => ({
      data: {
        districtId: 'demo-district-1',
        totalConstituents: 21480,
        totalConstituentsWithCellPhone: 15210,
        districtPopulation: 29571,
        buckets: {
          age: [],
          homeowner: [],
          education: [],
          presenceOfChildren: [],
          estimatedIncomeRange: [],
        },
      },
    }),
  ],
  ['GET', /^\/resident-voices$/, () => ({ data: VOICES })],
  [
    'GET',
    /^\/contacts\/civic-panel$/,
    () => ({
      data: {
        members: 0,
        joinedBy: { text: 0, door: 0, phone: 0, hand: 0 },
        reachedRecently: 0,
        askableNow: 0,
        lastOutreachAt: null,
        progress: {
          members: 0,
          goal: PANEL_GOAL,
          answersNeeded: 0,
          expectedAnswers: 0,
          groupsCovered: 0,
          groupsTotal: 0,
        },
        balance: null,
        composition: null,
        bubbles: [],
      },
    }),
  ],
  [
    'GET',
    /^\/contacts\/civic-panel\/managed$/,
    () => ({ data: { panel: db.panel } }),
  ],
  [
    'POST',
    /^\/contacts\/civic-panel\/managed$/,
    (body) => {
      approvePanel(body)
      return { data: { panel: db.panel } }
    },
  ],
  [
    'GET',
    /^\/contacts\/civic-panel\/managed\/plan$/,
    () => ({ data: { plan: db.plan } }),
  ],
  [
    'PUT',
    /^\/contacts\/civic-panel\/managed\/plan$/,
    (body) => {
      db.plan = {
        inviteMessage: String(body.inviteMessage),
        firstSendDate: String(body.firstSendDate),
      }
      return {
        data: { plan: { ...body, createdAt: new Date().toISOString() } },
      }
    },
  ],
  [
    'POST',
    /^\/community-issues\/onboarding$/,
    () => ({ data: { queued: true } }),
  ],
  ['GET', /^\/priorities\/onboarding\/focus$/, () => ({ data: db.focus })],
  [
    'PUT',
    /^\/priorities\/onboarding\/focus$/,
    (body) => {
      const picked = saveFocus(body)
      return {
        data: {
          priorityId: 'demo-priority-1',
          title: picked?.title ?? '',
          recapLine: picked?.recapLine ?? '',
        },
      }
    },
  ],
  ['GET', /^\/campaigns\/mine$/, () => NOT_FOUND],
  ['GET', /^\/chats$/, () => ({ data: { conversations: [] } })],
  [
    'GET',
    /^\/eligibility$/,
    () => ({
      data: {
        hasActiveCampaign: false,
        holdsOffice: true,
        canStartCampaign: false,
        canGainOffice: false,
        reelectionOfficeSlug: null,
      },
    }),
  ],
  [
    'GET',
    /^\/dashboard\/onboarding-cards$/,
    () => ({
      data: {
        cards: Object.entries(db.getStarted).map(([key, status]) => ({
          key,
          status,
        })),
      },
    }),
  ],
  [
    'PUT',
    /^\/dashboard\/onboarding-cards\/([^/]+)\/(skip|complete)$/,
    (_body, match) => {
      const key = match[1] ?? ''
      db.getStarted[key] = match[2] === 'skip' ? 'skipped' : 'completed'
      return { data: {} }
    },
  ],
  [
    'GET',
    /^\/dashboard\/cards$/,
    () => ({ data: { bucket: 'active', cards: homeCards() } }),
  ],
  [
    'PUT',
    /^\/dashboard\/cards\/([^/]+)\/(dismiss|complete|snooze)$/,
    (_body, match) => {
      db.cardsGone.push(match[1] ?? '')
      return { data: {} }
    },
  ],
]

export const unhandled: string[] = []

// Every gp-api call from the demo page is answered here, so it needs no
// session and nothing is saved anywhere.
export const installDemoApi = (): void => {
  if (typeof window === 'undefined') return
  const marked = window as typeof window & { __demoApi?: boolean }
  if (marked.__demoApi) return
  marked.__demoApi = true
  const realFetch = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const request = input instanceof Request ? input : null
    const href =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    const url = new URL(href, window.location.origin)
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase()
    const sameOrigin = url.origin === window.location.origin
    // Analytics events and error reports from the demo are dropped here.
    const telemetry =
      sameOrigin && (url.pathname.startsWith('/mx/') || url.pathname === '/fx')
    if (telemetry && method !== 'GET') {
      return new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    const at = url.pathname.indexOf('/v1/')
    if (at === -1 || !sameOrigin) return realFetch(input, init)
    const path = url.pathname.slice(at + 3)
    let body: Record<string, unknown> = {}
    const raw = init?.body ?? (request ? await request.clone().text() : null)
    if (typeof raw === 'string' && raw) {
      try {
        body = JSON.parse(raw) as Record<string, unknown>
      } catch {
        body = {}
      }
    }
    let answer = NOT_FOUND
    let known = false
    for (const [routeMethod, pattern, handler] of routes) {
      const match = routeMethod === method ? path.match(pattern) : null
      if (match) {
        answer = handler(body, match)
        known = true
        break
      }
    }
    if (!known) {
      unhandled.push(`${method} ${path}`)
      console.warn('[demo] no answer for', method, path)
    }
    await new Promise((resolve) => setTimeout(resolve, 120))
    return new Response(JSON.stringify(answer.data), {
      status: answer.status ?? 200,
      headers: { 'content-type': 'application/json' },
    })
  }
}
