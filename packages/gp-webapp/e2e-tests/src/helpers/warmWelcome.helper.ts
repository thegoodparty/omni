import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  type Frame,
  type Locator,
  type Page,
  type Request,
  type TestInfo,
  expect,
} from '@playwright/test'
import type { AxiosInstance } from 'axios'
import { addDays, format } from 'date-fns'
import { withGatewayRetry } from '@goodparty_org/test-users'
import { setFlagOverrides } from 'src/helpers/campaignStory.helper'
import { setupProCampaignUser } from 'src/helpers/organizations'

// Helpers for the Serve warm welcome (app/serve/onboarding/warmWelcome), the
// onboarding a Pro candidate sees right after "I won".
//
// A preview finds no meeting schedule and serves the Civic Panel flag only to
// staff-shaped users, so a winner made the plain way sees few of the six
// screens. setupWelcomeWinner fills in the rest: typed campaign issues for
// the Priorities cards, a seeded meeting for First meeting and Meeting
// Briefing, and a staff-shaped email for the Civic Panel. It answers the
// resident comments read with none, so Residents opens on the Civic Panel
// ask and never on the map.

export type WelcomeScreen =
  | 'you-won'
  | 'first-meeting'
  | 'calendar'
  | 'meeting-briefing'
  | 'priorities'
  | 'priorities-picked'
  | 'civic-panel-ask'
  | 'invite'
  | 'invite-first-name'
  | 'invite-another-day'
  | 'invite-day'
  | 'civic-panel-set'
  | 'recap'

// The flag the welcome sits behind. Mirrors SERVE_WARM_WELCOME_FLAG_KEY in
// app/shared/experiments/serveWarmWelcomeFlag.ts.
export const WELCOME_FLAG_KEY = 'serve-warm-welcome'

// What the candidate ran on. Three typed issues give the Priorities screen
// its three cards without the live community issues search.
const TYPED_ISSUES = [
  { title: 'Fix the flooding on Maple', position: 'Clear the storm drains.' },
  { title: 'Safer school crossings', position: 'Add crossing guards.' },
  { title: 'Open the budget books', position: 'Publish spending monthly.' },
]

export interface WelcomeOffice {
  id: string
  campaignId: number | null
  onboardingCompletedAt: string | null
  onboardingStep: string | null
  pledgedAt: string | null
  termStartDate: string | null
  termEndDate: string | null
  briefingTextReminderAt?: string | null
}

export interface WelcomeMeeting {
  meetingDate: string
  meetingTime: string
  source?: 'schedule' | 'official'
}

export interface WelcomeWinner {
  client: AxiosInstance
  office: WelcomeOffice
  // The seeded first meeting's day, on the runner's UTC clock.
  meetingDay: Date
  // When the welcome first opened and asked gp-api to start the search that
  // finds issues and rates the cards (the runner's clock, in ms).
  openedAt: number
  // What showed between "I won" and the welcome, in order, with how long,
  // and the same for the page load that comes back to it.
  handoff: string
  comingBack: string
}

// "Wednesday, December 16", as the welcome writes a day.
export const longDay = (day: Date): string => format(day, 'EEEE, MMMM d')
// "December 16"
export const monthDay = (day: Date): string => format(day, 'MMMM d')
export const isoDay = (day: Date): string => format(day, 'yyyy-MM-dd')

const today = (): Date => {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate())
}

// A meeting far enough out that the day before it is still ahead, and never
// on the 1st, so that day before is in the same month and the date sentence
// can reach it from its Day menu alone.
const seededMeetingDay = (): Date => {
  const day = addDays(today(), 16)
  return day.getDate() === 1 ? addDays(day, 1) : day
}

export const winOffice = async (
  client: AxiosInstance,
): Promise<WelcomeOffice> => {
  const { data } = await withGatewayRetry('GET /v1/elected-office/mine', () =>
    client.get<WelcomeOffice[]>('/v1/elected-office/mine'),
  )
  const office = data.find((each) => each.campaignId !== null)
  if (!office) throw new Error('The win created no elected office')
  return office
}

export const listMeetings = async (
  client: AxiosInstance,
): Promise<WelcomeMeeting[]> => {
  const { data } = await client.get<{ meetings: WelcomeMeeting[] }>(
    '/v1/meetings',
  )
  return data.meetings
}

// What a winner sees from "I won" until the welcome is up, and again when
// they come back to it. A recorder in the page notes it every 30ms and keeps
// it in session storage, which a full page load does not clear. The wait is
// the welcome's own background and nothing else (Olly Farshi, Dec 9: no
// spinner): a spinner, the election result page's grey loading skeleton or
// any other screen's heading fails the test.
const HANDOFF_KEY = 'e2e-welcome-handoff'
const RETURN_KEY = 'e2e-welcome-return'

interface HandoffRun {
  shows: string
  ms: number
}

const recordHandoff = (key: string): void => {
  if (window.top !== window || sessionStorage.getItem(`${key}-over`)) return
  const kept = sessionStorage.getItem(key)
  const runs = kept ? (JSON.parse(kept) as HandoffRun[]) : []
  const shows = (): string => {
    if (document.querySelector('.ww .shell')) return 'welcome'
    const backdrop = document.getElementById('gp-welcome-backdrop')
    if (
      document.querySelector('[data-testid="welcome-wait"]') ||
      (backdrop && Number(getComputedStyle(backdrop).opacity) > 0.98)
    ) {
      return 'background'
    }
    if (document.querySelector('[data-testid="election-result-loading"]')) {
      return 'skeleton'
    }
    if (document.querySelector('.animate-spin')) return 'spinner'
    if (document.querySelector('#election-results-heading')) return 'question'
    const heading = document.querySelector('h1')?.textContent
    return heading ? `heading "${heading.slice(0, 40)}"` : 'blank'
  }
  let current: HandoffRun | null = null
  let since = 0
  const timer = setInterval(() => {
    const now = shows()
    if (current?.shows === now) {
      current.ms = Math.round(performance.now() - since)
    } else {
      since = performance.now()
      current = { shows: now, ms: 0 }
      runs.push(current)
    }
    sessionStorage.setItem(key, JSON.stringify(runs))
    if (now === 'welcome') {
      sessionStorage.setItem(`${key}-over`, '1')
      clearInterval(timer)
    }
  }, 30)
}

// Reads a recording back once the welcome is up, and holds it to what may
// show: `allowed`, the welcome's background, and the welcome.
const readHandoff = async (
  page: Page,
  key: string,
  allowed: string[],
  what: string,
): Promise<string> => {
  await page.waitForFunction(
    (name) => sessionStorage.getItem(`${name}-over`) !== null,
    key,
    { timeout: 30_000 },
  )
  const kept = await page.evaluate((name) => sessionStorage.getItem(name), key)
  const runs = JSON.parse(kept ?? '[]') as HandoffRun[]
  const seen = runs.map((run) => run.shows)
  const expected = [...allowed, 'blank', 'background', 'welcome']
  expect(
    seen.filter((shows) => !expected.includes(shows)),
    `${what}: ${seen.join(' > ')}`,
  ).toEqual([])
  return runs.map((run) => `${run.shows} ${run.ms}ms`).join(' > ')
}

// With the flag on, "I won" is the whole handoff: the office is created and
// the welcome opens on You won. The election result flow's own celebration
// and its "Start preparing to serve" step never show, so nothing else is
// pressed here, and a winner is congratulated once.
const winStraightToWelcome = async (
  page: Page,
  from: 'page' | 'chat',
): Promise<string> => {
  if (from === 'chat') {
    // The chat's and the Home card's "I won" open this address.
    await page.addInitScript(recordHandoff, HANDOFF_KEY)
    await page.goto('/dashboard/election-result?result=won')
  } else {
    await page.goto('/dashboard/election-result')
    const won = page.getByRole('button', { name: 'I won', exact: true })
    await expect(won).toBeVisible({ timeout: 10_000 })
    await page.evaluate(recordHandoff, HANDOFF_KEY)
    await won.click()
  }
  await page.waitForURL('**/serve/onboarding', { timeout: 30_000 })
  await expect(
    page.getByRole('button', { name: 'Start preparing to serve' }),
  ).toHaveCount(0)
  // An answer pressed on the page fades out under the background; one from
  // the chat is already answered, so the question never shows.
  return readHandoff(
    page,
    HANDOFF_KEY,
    from === 'page' ? ['question'] : [],
    'between "I won" and the welcome',
  )
}

// A Pro candidate who has just pressed "I won" and sits on the welcome's
// first screen, with everything the six screens need. `staff` gives the
// winner a staff-shaped email, the only kind of test user gp-api serves the
// Civic Panel to on dev and previews.
export const setupWelcomeWinner = async (
  page: Page,
  { staff, from = 'page' }: { staff: boolean; from?: 'page' | 'chat' },
): Promise<WelcomeWinner> => {
  // Before sign-in, so the first server render already has the flag on.
  await setFlagOverrides(page, { [WELCOME_FLAG_KEY]: 'on' })
  // A preview's gp-api reads real resident comments. These tests' pictures
  // are uploaded as an artifact, which must never carry what a resident
  // said, and the read gives up after four seconds, so a test could not
  // count on the map either way.
  await page.route(/\/api\/v1\/resident-voices(\?|$)/, (route) =>
    route.fulfill({ json: { voices: [], syntheticCount: 0 } }),
  )
  const { client } = await setupProCampaignUser(
    page,
    undefined,
    staff
      ? { email: `qa-${randomUUID()}+clerk_test@goodparty.org` }
      : undefined,
  )
  await withGatewayRetry('PUT /v1/campaigns/mine', () =>
    client.put('/v1/campaigns/mine', {
      details: { customIssues: TYPED_ISSUES },
    }),
  )

  let searchAskedAt: number | null = null
  page.on('request', (request) => {
    if (
      searchAskedAt === null &&
      request.method() === 'POST' &&
      request.url().includes('/v1/community-issues/onboarding')
    ) {
      searchAskedAt = Date.now()
    }
  })
  const handoff = await winStraightToWelcome(page, from)
  await expect(wonHeading(page)).toBeVisible({ timeout: 30_000 })
  const openedAt = searchAskedAt ?? Date.now()

  const office = await winOffice(client)
  client.defaults.headers['x-organization-slug'] = `eo-${office.id}`

  // Seeded after the win, since the office is what the meeting belongs to.
  // The welcome reads its first meeting from GET /v1/meetings, which lists a
  // briefing row like any scheduled meeting.
  const meetingDay = seededMeetingDay()
  await withGatewayRetry('POST /v1/meetings/briefings/seed', () =>
    client.post('/v1/meetings/briefings/seed', {
      meetingDate: isoDay(meetingDay),
      items: [
        {
          title: 'Downtown rezoning ordinance',
          summary: 'Staff recommends approving the mixed-use overlay.',
        },
      ],
    }),
  )
  await page.addInitScript(recordHandoff, RETURN_KEY)
  await page.reload()
  await expect(wonHeading(page)).toBeVisible({ timeout: 30_000 })
  const comingBack = await readHandoff(
    page,
    RETURN_KEY,
    [],
    'coming back to the welcome',
  )

  return { client, office, meetingDay, openedAt, handoff, comingBack }
}

export const wonHeading = (page: Page): Locator =>
  page.getByRole('heading', { level: 1, name: /You won!/ })

export const heading = (page: Page, name: string | RegExp): Locator =>
  page.getByRole('heading', { level: 1, name })

// The footer's buttons for the screen on show. A screen's buttons arrive
// last, after its words, so a press waits for them to finish arriving.
const dock = (page: Page): Locator => page.locator('.ww .foot .acts:not(.gone)')

export const dockButton = (page: Page, name: string): Locator =>
  dock(page).getByRole('button', { name, exact: true })

export const pressDock = async (page: Page, name: string): Promise<void> => {
  const button = dockButton(page, name)
  await expect(button).toBeVisible({ timeout: 30_000 })
  await expect(dock(page)).toHaveCSS('opacity', '1', { timeout: 30_000 })
  await button.click()
}

// Something in the stage that rises in: wait for it to land, then press it.
export const pressWhenIn = async (target: Locator): Promise<void> => {
  await expect(target).toBeVisible({ timeout: 30_000 })
  await expect(target).toHaveCSS('opacity', '1', { timeout: 30_000 })
  await target.click()
}

export const goBack = async (page: Page): Promise<void> => {
  await page
    .locator('.ww .foot')
    .getByRole('button', { name: 'Back', exact: true })
    .click()
}

// Each forward move saves its step id behind the move. A test that is about
// to leave waits for that save, or it would come back a screen early. Where
// the move can land on either of two steps, `step` lists both.
export const untilCheckpoint = async (
  page: Page,
  step: string | string[],
  move: () => Promise<void>,
): Promise<void> => {
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      /\/v1\/elected-office\/[^/]+$/.test(new URL(response.url()).pathname) &&
      [step]
        .flat()
        .some((id) =>
          (response.request().postData() ?? '').includes(
            `"onboardingStep":"${id}"`,
          ),
        ) &&
      response.ok(),
    { timeout: 30_000 },
  )
  await move()
  await saved
}

// Uncaught errors on the welcome's own screens. Console lines are not
// counted: a blocked script or a Civic Panel read that answers 404 logs one
// and breaks nothing.
const ALLOWED_PAGE_ERRORS: RegExp[] = [
  // Chromium reports this when a ResizeObserver callback resizes what it
  // observes; the browser carries on and nothing is lost.
  /ResizeObserver loop/,
]

export const watchPageErrors = (page: Page): { errors: string[] } => {
  const seen = { errors: [] as string[] }
  page.on('pageerror', (error) => {
    if (ALLOWED_PAGE_ERRORS.some((allowed) => allowed.test(error.message))) {
      return
    }
    const { pathname } = new URL(page.url())
    if (!pathname.startsWith('/serve/onboarding')) return
    seen.errors.push(`${pathname}: ${error.message}`)
  })
  return seen
}

// Pictures of the welcome go to their own folder, which CI uploads as a
// GitHub artifact. They are kept out of the Playwright report on purpose: the
// report is published to an address anyone with the link can open.
const PICTURES_DIR = resolve(__dirname, '../../warm-welcome-pictures')

export const takePicture = async (
  page: Page,
  set: string,
  name: string,
): Promise<void> => {
  const folder = resolve(PICTURES_DIR, set)
  mkdirSync(folder, { recursive: true })
  // Map tiles and web fonts land a moment after the words do.
  await page.waitForTimeout(600)
  await page.screenshot({ path: resolve(folder, `${name}.png`) })
}

// What was on screen at one moment after Done: how see-through each part
// is, the stage's gradient coming up over the whole frame (`wash`; the
// gradient only, the stage's drifting tints are not part of it), whether
// any other cover is drawn, and the frame's two bars.
interface DoneSample {
  ms: number
  ending: boolean
  step: number
  header: number
  footer: number
  confetti: number
  wash: number
  washFillsTheScreen: boolean
  washIsTheStageGradient: boolean
  covers: number
  stageKeepsItsBackground: boolean
  headerHeight: number
  footerHeight: number
}

interface DoneRecord {
  pressed: number
  faded: number
  left: number
  samples: DoneSample[]
}

const DONE_RECORD_KEY = 'e2e-welcome-done'
const FADED = { step: 0, header: 0, footer: 0, confetti: 0, wash: 1 }

export interface DoneTiming {
  // From the press on Done, in ms.
  fadedMs: number
  welcomeLeftMs: number
  // How long the save was held back, how long it then took, and whether the
  // picture of the faded frame was taken before home was asked for.
  saveHeldMs: number
  saveMs: number
  fadedPictureBeforeHome: boolean
  // From home's page being asked for, in ms.
  homeAnsweredMs: number
  homePaintedMs: number | null
  homeShownMs: number
}

// Done fades the screen out where it is and loads home, with no page in
// between. `watch` runs it with motion on: it holds the save back for
// `holdMs`, which is the empty frame a winner sees when things are slow and
// how that frame gets its picture, and it times each part.
//
// The welcome watches itself leave: a recorder in the page notes what is on
// screen every 50ms from the press until the page goes, and keeps it in
// session storage, which home can read. Playwright cannot be the one
// reading, or taking a picture, once home is asked for: it holds its checks
// and its screenshots back while a page is on its way. That is why the hold
// is on the save and not on home's page.
export const doneToHome = async (
  page: Page,
  watch?: { pictures: string; holdMs: number },
): Promise<DoneTiming | null> => {
  const visited: string[] = []
  const note = (frame: Frame): void => {
    if (frame === page.mainFrame()) visited.push(new URL(frame.url()).pathname)
  }
  page.on('framenavigated', note)
  const arrive = async (): Promise<void> => {
    await page.waitForURL('**/dashboard/chief-of-staff**', {
      timeout: 60_000,
      waitUntil: 'commit',
    })
    page.off('framenavigated', note)
    expect(visited, 'no page between the welcome and home').toEqual([
      '/dashboard/chief-of-staff',
    ])
  }

  if (!watch) {
    await pressDock(page, 'Done')
    await arrive()
    return null
  }

  const SAVE = '**/v1/elected-office/*'
  let saveHeldAt = 0
  let saveSentAt = 0
  let savedAt = 0
  let askedAt = 0
  await page.route(SAVE, async (route) => {
    const request = route.request()
    if (
      request.method() !== 'PUT' ||
      !request.postData()?.includes('onboardingCompletedAt')
    ) {
      await route.fallback()
      return
    }
    saveHeldAt = Date.now()
    await new Promise((resolve) => setTimeout(resolve, watch.holdMs))
    saveSentAt = Date.now()
    await route.fallback()
  })
  const onFinished = (request: Request): void => {
    if (
      request.method() === 'PUT' &&
      request.postData()?.includes('onboardingCompletedAt')
    ) {
      savedAt = Date.now()
    }
  }
  const onRequest = (request: Request): void => {
    if (
      request.isNavigationRequest() &&
      new URL(request.url()).pathname === '/dashboard/chief-of-staff'
    ) {
      askedAt = Date.now()
    }
  }
  page.on('requestfinished', onFinished)
  page.on('request', onRequest)
  await page.evaluate((key) => {
    const record: DoneRecord = { pressed: 0, faded: 0, left: 0, samples: [] }
    const keep = (): void => sessionStorage.setItem(key, JSON.stringify(record))
    const opacity = (selector: string): number => {
      const element = document.querySelector(selector)
      return element ? Number(getComputedStyle(element).opacity) : -1
    }
    const height = (selector: string): number =>
      document.querySelector(selector)?.getBoundingClientRect().height ?? -1
    const sample = (): void => {
      const stage = document.querySelector('.ww .stage')
      const wash = document.querySelector('.ww .wash')
      const washBox = wash?.getBoundingClientRect()
      record.samples.push({
        ms: Date.now() - record.pressed,
        ending:
          document.querySelector('.ww .shell')?.classList.contains('ending') ??
          false,
        step: opacity('.ww .step'),
        header: opacity('.ww .topbar > *'),
        footer: opacity('.ww .foot > div'),
        confetti: opacity('.ww .confetti'),
        wash: opacity('.ww .wash'),
        washFillsTheScreen: washBox
          ? washBox.left <= 0 &&
            washBox.top <= 0 &&
            washBox.right >= window.innerWidth &&
            washBox.bottom >= window.innerHeight
          : false,
        washIsTheStageGradient:
          wash && stage
            ? getComputedStyle(wash).backgroundImage ===
              getComputedStyle(stage).backgroundImage
            : false,
        covers: document.querySelectorAll('.ww .exit').length,
        stageKeepsItsBackground: stage
          ? getComputedStyle(stage).backgroundImage.includes('gradient')
          : false,
        headerHeight: height('.ww .topbar'),
        footerHeight: height('.ww .foot'),
      })
      keep()
    }
    // The first sample is the screen as Done was pressed, before it changes.
    document.addEventListener(
      'click',
      () => {
        if (record.pressed) return
        record.pressed = Date.now()
        sample()
        const timer = setInterval(() => {
          if (record.samples.length >= 400) clearInterval(timer)
          else sample()
        }, 50)
      },
      true,
    )
    document.addEventListener(
      'animationend',
      (event) => {
        if (event.animationName !== 'ww-stepfade') return
        record.faded = Date.now()
        keep()
      },
      true,
    )
    window.addEventListener('pagehide', () => {
      record.left = Date.now()
      sample()
    })
  }, DONE_RECORD_KEY)

  await pressDock(page, 'Done')
  // Long enough for the fade on a CI runner, which draws a few frames a
  // second, and well inside the hold.
  await page.waitForTimeout(1200)
  await takePicture(page, watch.pictures, 'done-1-faded')
  const fadedPictureBeforeHome = askedAt === 0

  await arrive()
  const answeredAt = Date.now()
  await expect(
    page.getByRole('heading', { name: 'Chief of Staff' }).first(),
  ).toBeVisible({ timeout: 30_000 })
  const shownAt = Date.now()
  page.off('requestfinished', onFinished)
  page.off('request', onRequest)
  await page.unroute(SAVE)
  const { record, paintedAt } = await page.evaluate((key) => {
    const kept = sessionStorage.getItem(key)
    const paint = performance
      .getEntriesByType('paint')
      .find((entry) => entry.name === 'first-contentful-paint')
    return {
      record: kept ? (JSON.parse(kept) as DoneRecord) : null,
      paintedAt: paint ? performance.timeOrigin + paint.startTime : null,
    }
  }, DONE_RECORD_KEY)
  await takePicture(page, watch.pictures, 'done-2-home-arriving')
  await page.waitForTimeout(3000)
  await takePicture(page, watch.pictures, 'done-3-home')

  expect(record, 'the welcome was watched leaving').not.toBeNull()
  if (!record) return null
  const [atPress, ...after] = record.samples
  expect(atPress, 'the screen at the press').toBeDefined()
  expect(after.length, 'the screen after the press').toBeGreaterThan(0)
  if (!atPress) return null
  expect(
    after.filter((each) => !each.ending),
    'the fade starts on the press',
  ).toEqual([])
  expect(
    after.filter((each) => each.covers > 0 || !each.stageKeepsItsBackground),
    'no other cover is drawn, and the stage keeps its own background',
  ).toEqual([])
  expect(
    after.filter(
      (each) => !each.washFillsTheScreen || !each.washIsTheStageGradient,
    ),
    'the gradient that comes up is the stage’s, from edge to edge',
  ).toEqual([])
  expect(
    after.filter(
      (each, at) => each.wash < (after[at - 1] ?? atPress).wash - 0.01,
    ),
    'the gradient only comes up',
  ).toEqual([])
  expect(
    after.filter(
      (each) =>
        each.headerHeight !== atPress.headerHeight ||
        each.footerHeight !== atPress.footerHeight,
    ),
    'the frame keeps its size: nothing slides',
  ).toEqual([])
  const parts = ['step', 'header', 'footer', 'confetti'] as const
  expect(
    after.filter((each, at) => {
      const earlier = after[at - 1] ?? atPress
      return parts.some((part) => each[part] > earlier[part] + 0.01)
    }),
    'everything only fades out',
  ).toEqual([])
  // With the save held back the welcome is up for seconds, so the last thing
  // it showed, as home took over, was the empty frame.
  const welcomeLeftMs = record.left - record.pressed
  if (welcomeLeftMs >= 2000) {
    expect(after.at(-1), 'the empty frame stays until home').toMatchObject(
      FADED,
    )
  }

  return {
    fadedMs:
      after.find(
        (each) => each.wash === 1 && parts.every((part) => each[part] === 0),
      )?.ms ?? -1,
    welcomeLeftMs,
    saveHeldMs: saveSentAt - saveHeldAt,
    saveMs: savedAt - saveSentAt,
    fadedPictureBeforeHome,
    homeAnsweredMs: answeredAt - askedAt,
    homePaintedMs: paintedAt === null ? null : Math.round(paintedAt - askedAt),
    homeShownMs: shownAt - askedAt,
  }
}

// The Priorities cards get their two facts from a live search that starts
// when the welcome opens. This reads gp-api every two seconds, beside the
// test, and notes when every card was rated and when the search ended. It
// only reads, so it changes nothing the welcome does.
export interface RatingReading {
  // Since the welcome opened: when all the cards had both facts, and when
  // gp-api first said the search was over. Null while neither has happened.
  ratedAfterMs: number | null
  searchOverAfterMs: number | null
  cards: number
  ratedCards: number
  reads: number
  failedReads: number
  watchedForMs: number
}

export interface RatingWatch {
  reading: RatingReading
  // Settles when every card is rated, the search has ended without that, or
  // the limit is reached.
  settled: Promise<RatingReading>
  stop: () => void
}

const RATING_READ_EVERY_MS = 2000

export const watchRating = (
  client: AxiosInstance,
  openedAt: number,
  limitMs: number,
): RatingWatch => {
  const reading: RatingReading = {
    ratedAfterMs: null,
    searchOverAfterMs: null,
    cards: 0,
    ratedCards: 0,
    reads: 0,
    failedReads: 0,
    watchedForMs: 0,
  }
  let stopped = false
  let overInARow = 0
  const settled = (async (): Promise<RatingReading> => {
    while (!stopped && Date.now() - openedAt < limitMs) {
      const { status, data } = await client
        .get<{
          searchPending: boolean
          options: {
            residentInterest: string | null
            firstWin: string | null
          }[]
        }>('/v1/priorities/onboarding/focus', { validateStatus: () => true })
        .catch(() => ({
          status: 0,
          data: { searchPending: true, options: [] },
        }))
      reading.reads += 1
      if (status === 200) {
        const rated = data.options.filter(
          (option) =>
            option.residentInterest !== null && option.firstWin !== null,
        ).length
        reading.cards = data.options.length
        reading.ratedCards = rated
        const after = Date.now() - openedAt
        if (!data.searchPending) {
          overInARow += 1
          reading.searchOverAfterMs ??= after
        } else {
          overInARow = 0
          reading.searchOverAfterMs = null
        }
        if (data.options.length > 0 && rated === data.options.length) {
          reading.ratedAfterMs = after
          break
        }
        // Over, three reads running, and still unrated: it is not coming.
        if (overInARow >= 3) break
      } else {
        reading.failedReads += 1
      }
      await new Promise((resolve) => setTimeout(resolve, RATING_READ_EVERY_MS))
    }
    reading.watchedForMs = Date.now() - openedAt
    return reading
  })()
  return {
    reading,
    settled,
    stop: () => {
      stopped = true
    },
  }
}

// A timing a welcome test measured, kept three ways: on the test in the
// report, in the shard's log, and as a file beside the welcome's pictures.
export const recordTiming = (
  testInfo: TestInfo,
  name: string,
  timing: Record<string, string | number | boolean | null>,
): void => {
  const line = JSON.stringify({ name, retry: testInfo.retry, ...timing })
  testInfo.annotations.push({ type: 'welcome-timing', description: line })
  console.log(`welcome-timing ${line}`)
  const folder = resolve(PICTURES_DIR, 'timings')
  mkdirSync(folder, { recursive: true })
  writeFileSync(resolve(folder, `${name}-try-${testInfo.retry + 1}.json`), line)
}

// The design's type ladder (warmWelcome.css, the --t-* sizes) at each width.
const LADDER = {
  desktop: [11, 12, 14, 15, 16, 17, 22, 28, 44, 55, 68, 132],
  phone: [11, 12, 14, 16, 20, 28, 36, 76],
}

export interface OffLadderText {
  size: number
  text: string
  selector: string
}

// Every size of text on the screen that is not on the ladder. Three things
// are sized from what is around them and left out: the small "th" and "pm"
// that hang off a date word (.sfx, .ap), the name handwritten on the
// briefing folder, which is scaled to fit its tag, and the You won number
// once it has been shrunk to leave room in its card (it carries its own
// font size then; at the design's size it is still checked).
export const offLadderText = (
  page: Page,
  width: keyof typeof LADDER,
): Promise<OffLadderText[]> =>
  page.evaluate((ladder) => {
    const root = document.querySelector('.ww')
    if (!root) return []
    const found = new Map<string, OffLadderText>()
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.textContent ?? '').trim()
      const element = node.parentElement
      if (!text || !element) continue
      if (
        element.closest(
          '.sfx, .ap, .sticker, .maplibregl-map, .bignum[style*="font-size"]',
        )
      ) {
        continue
      }
      const style = getComputedStyle(element)
      const box = element.getBoundingClientRect()
      if (
        style.visibility === 'hidden' ||
        style.display === 'none' ||
        box.width === 0 ||
        box.height === 0
      ) {
        continue
      }
      const size = Math.round(parseFloat(style.fontSize) * 10) / 10
      if (ladder.includes(size)) continue
      const selector = `${element.tagName.toLowerCase()}${
        element.className && typeof element.className === 'string'
          ? `.${element.className.trim().split(/\s+/).join('.')}`
          : ''
      }`
      found.set(`${size}:${selector}`, {
        size,
        text: text.slice(0, 40),
        selector,
      })
    }
    return [...found.values()]
  }, LADDER[width])

// One Priorities card as it is on screen. A card has its two facts or it has
// none: the welcome never shows a rating that does not exist, and the search
// that rates the cards is live on a preview, so either is honest.
export interface CardShape {
  height: number
  // How many labels and values the card shows: 2 and 2, or 0 and 0.
  labels: number
  values: number
  // Where each label and each value starts, from the card's own left edge.
  labelLefts: number[]
  valueLefts: number[]
  // How many lines each label and value takes.
  lines: number[]
}

export const cardShapes = (page: Page): Promise<CardShape[]> =>
  page.evaluate(() => {
    const round = (value: number): number => Math.round(value * 2) / 2
    const lineCount = (element: Element): number => {
      const style = getComputedStyle(element)
      const lineHeight =
        parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.3
      return Math.round(element.getBoundingClientRect().height / lineHeight)
    }
    return [...document.querySelectorAll('.ww .picks .pk')].map((card) => {
      const left = card.getBoundingClientRect().left
      const labels = [...card.querySelectorAll('.facts .k')]
      const values = [...card.querySelectorAll('.facts b')]
      const fromLeft = (element: Element): number =>
        round(element.getBoundingClientRect().left - left)
      return {
        height: round(card.getBoundingClientRect().height),
        labels: labels.length,
        values: values.length,
        labelLefts: labels.map(fromLeft),
        valueLefts: values.map(fromLeft),
        lines: [...labels, ...values].map(lineCount),
      }
    })
  })

export interface Fit {
  // The page is wider than the screen, so it scrolls sideways.
  scrollsSideways: boolean
  // Footer buttons that are not wholly on screen, by name.
  cutOffButtons: string[]
}

export const fitOnScreen = (page: Page): Promise<Fit> =>
  page.evaluate(() => {
    const width = window.innerWidth
    const height = window.innerHeight
    const buttons = [
      ...document.querySelectorAll<HTMLElement>(
        '.ww .foot .acts:not(.gone) button, .ww .foot .back',
      ),
    ]
    return {
      scrollsSideways:
        document.documentElement.scrollWidth > width ||
        document.body.scrollWidth > width,
      cutOffButtons: buttons
        .filter((button) => {
          const box = button.getBoundingClientRect()
          if (box.width === 0 || box.height === 0) return false
          return (
            box.left < 0 ||
            box.top < 0 ||
            box.right > width + 0.5 ||
            box.bottom > height + 0.5
          )
        })
        .map((button) => (button.textContent ?? '').trim() || 'Back'),
    }
  })
