import { addDays } from 'date-fns'
import type { AxiosInstance } from 'axios'
import { expect, test, type Page } from 'src/fixtures/test'
import { captureAnalyticsEvents } from 'src/helpers/analyticsEvents.helper'
import { blockSlowScripts } from 'src/helpers/navigation.helper'
import {
  cardShapes,
  dockButton,
  doneToHome,
  fitOnScreen,
  goBack,
  heading,
  isoDay,
  listMeetings,
  longDay,
  monthDay,
  offLadderText,
  pressDock,
  pressWhenIn,
  recordTiming,
  setupWelcomeWinner,
  takePicture,
  untilCheckpoint,
  watchPageErrors,
  watchRating,
  winOffice,
  wonHeading,
  type OffLadderText,
  type WelcomeOffice,
  type WelcomeScreen,
  type WelcomeWinner,
} from 'src/helpers/warmWelcome.helper'

// The Serve warm welcome, end to end on a preview: the six screens a Pro
// candidate walks through right after "I won" (You won, First meeting,
// Meeting Briefing, Residents, Priorities, Recap).
//
// election-result-flow.spec.ts covers the hand-off into the first screen.
// These cover the other five, which a plain test winner never reaches on a
// preview; setupWelcomeWinner says how each is filled in.

declare global {
  interface Window {
    // [ms since the facts arrived, card height] per frame, for the rating test.
    __welcomeFactsFold?: [number, number][]
  }
}

// The welcome is not released. Playwright's own failure screenshots and
// traces go into the report, which is published where anyone with the link
// can open it, so they are off here and a failure's picture is saved with the
// welcome's other pictures instead (a GitHub artifact).
test.use({ timezoneId: 'UTC', screenshot: 'off', trace: 'off' })

const ASK = 'Most officials only hear from the loudest voices.'
const FOCUS = 'Let’s get another win under your belt.'
const BRIEFING =
  'Your first Meeting Briefing should be ready around 2 days before your meeting.'
const BRIEFING_LINE =
  'Your Meeting Briefing will cover everything on the agenda, including constituent research and open questions.'
// The seed route's default meeting time.
const SEEDED_TIME = '6:00 pm'
// The welcome has long holds, and Priorities can wait 20 seconds for its
// cards to be rated, so these run past the suite's two minute default.
const WELCOME_TIMEOUT_MS = 240_000

const meetingAsk = (page: Page, day: Date) =>
  heading(page, new RegExp(`${longDay(day)} at ${SEEDED_TIME}\\.`))

const focusCards = (page: Page) => page.locator('.ww .picks').getByRole('radio')

const cardFacts = (page: Page) => page.locator('.ww .picks .pk .facts')

// When the test got to Priorities, counted from the welcome opening, and
// what the cards showed when they came on show.
interface PrioritiesArrival {
  toPrioritiesMs: number
  cardsOnShowMs: number
  ratedCardsOnShow: number
}

// The cards come on show once they are rated, or without their facts: after
// the screen's own 20 second wait, or at once where Residents came first.
// Either way there are three.
const expectFocusCards = async (
  page: Page,
  openedAt: number,
): Promise<PrioritiesArrival> => {
  await expect(heading(page, FOCUS)).toBeVisible({ timeout: 30_000 })
  const toPrioritiesMs = Date.now() - openedAt
  await expect(focusCards(page)).toHaveCount(3, { timeout: 30_000 })
  return {
    toPrioritiesMs,
    cardsOnShowMs: Date.now() - openedAt,
    ratedCardsOnShow: await cardFacts(page).count(),
  }
}

// Priorities and Residents come in either order. Priorities is first when
// its cards are ready as the winner gets to it. On a preview the search that
// rates them is usually still running then, and Residents goes first, so
// every test takes the order the welcome took.
type WelcomeOrder = 'priorities' | 'residents'

const AFTER_BRIEFING = ['warm-priorities', 'warm-residents']

const stepOnShow = async (page: Page): Promise<WelcomeOrder> => {
  const focus = heading(page, FOCUS)
  await expect(focus.or(heading(page, ASK)).first()).toBeVisible({
    timeout: 30_000,
  })
  return (await focus.isVisible()) ? 'priorities' : 'residents'
}

// How long gp-api is read for its ratings beside a test, from the welcome
// opening. Past the 120 seconds the welcome itself asks for.
const RATING_WATCH_MS = 200_000

const currentOffice = async (client: AxiosInstance): Promise<WelcomeOffice> => {
  const { data } = await client.get<WelcomeOffice>('/v1/elected-office/current')
  return data
}

const statedMeeting = async (
  client: AxiosInstance,
): Promise<{ meetingDate: string; meetingTime: string } | null> => {
  const stated = (await listMeetings(client)).find(
    (meeting) => meeting.source === 'official',
  )
  return stated
    ? { meetingDate: stated.meetingDate, meetingTime: stated.meetingTime }
    : null
}

test.beforeEach(async ({ page }) => {
  await blockSlowScripts(page)
})

test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return
  await takePicture(
    page,
    'failures',
    `${testInfo.title.replace(/[^a-z0-9]+/gi, '-').slice(0, 60)}-try-${testInfo.retry + 1}`,
  ).catch(() => undefined)
})

// The focus as the save answered it, which is what the next screen names.
interface SavedFocus {
  title: string
  recapLine: string
}

const savedFocus = async (
  page: Page,
  save: () => Promise<void>,
): Promise<SavedFocus> => {
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      new URL(response.url()).pathname.endsWith(
        '/v1/priorities/onboarding/focus',
      ) &&
      response.ok(),
    { timeout: 30_000 },
  )
  await save()
  return (await (await saved).json()) as SavedFocus
}

// The Civic Panel ask names the focus by its phrase. gp-api answers the
// title for a card with no phrase, as on a preview whose search has not
// rated the cards yet, and then the ask leaves the sentence out. So does an
// ask that comes before Priorities, where nothing is picked yet.
const expectAskNames = async (
  page: Page,
  focus: SavedFocus | null,
): Promise<void> => {
  const lede = page.locator('.ww .stage .step:not(.leave) .lede')
  await (focus && focus.recapLine !== focus.title
    ? expect(lede).toContainText(
        `Your first one could be about ${focus.recapLine}. Want to set that up?`,
      )
    : expect(lede).not.toContainText('Your first one could be about'))
}

// One click inside the invite, on the blank line between its two paragraphs,
// starts editing. Only the letters used to take the click, so a click there
// did nothing and the next one, on a word, worked.
const startEditingFromBlankLine = async (page: Page): Promise<void> => {
  const bubble = page.locator('.ww .bubble')
  const position = await bubble.evaluate((element) => {
    const box = element.getBoundingClientRect()
    const lines = [...(element.querySelector('.chunk')?.getClientRects() ?? [])]
    const blank = lines.find((line) => line.width === 0) ?? lines[0]
    return {
      x: box.width / 2,
      y: blank ? blank.top + blank.height / 2 - box.top : box.height / 2,
    }
  })
  await bubble.click({ position })
  await expect(dockButton(page, 'Done editing')).toBeVisible()
  await expect(
    page.getByRole('textbox', {
      name: 'The part of the invitation you can change',
    }),
  ).toBeFocused()
}

// Priorities: the cards, a pick, its verdict, and the save.
const pickFocus = async (
  page: Page,
  openedAt: number,
  onScreen: (screen: WelcomeScreen) => Promise<void>,
): Promise<{ arrival: PrioritiesArrival; focus: SavedFocus }> => {
  const arrival = await expectFocusCards(page, openedAt)
  await onScreen('priorities')
  await pressWhenIn(focusCards(page).first())
  await expect(page.locator('.ww .verdict')).toBeVisible()
  await expect(dockButton(page, 'Start with this')).toBeVisible()
  await onScreen('priorities-picked')
  const focus = await savedFocus(page, () => pressDock(page, 'Start with this'))
  return { arrival, focus }
}

// Residents: yes to the Civic Panel, through to "All set". `focus` is the
// pick the ask can name, or null where the ask came before Priorities.
const setUpPanel = async (
  page: Page,
  focus: SavedFocus | null,
  onScreen: (screen: WelcomeScreen) => Promise<void>,
): Promise<void> => {
  await expect(heading(page, ASK)).toBeVisible()
  await expectAskNames(page, focus)
  await onScreen('civic-panel-ask')
  await pressDock(page, 'Yes')

  await expect(heading(page, 'Here’s the text we’ll send.')).toBeVisible()
  await expect(
    page.getByRole('textbox', {
      name: 'The part of the invitation you can change',
    }),
  ).toBeVisible()
  // The text is the Civic Panel page's own, and the resident's first name
  // is a pill that says what it is without starting an edit.
  await expect(page.locator('.ww .bubble')).toContainText(
    'I want to hear from people across',
  )
  await expect(page.locator('.ww .bubble')).toContainText(
    'Replies only come to me.',
  )
  await onScreen('invite')
  const firstName = page.getByRole('button', { name: 'First name' })
  await firstName.click()
  await expect(firstName).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('tooltip')).toHaveText(
    'Each resident sees their own first name.',
  )
  await expect(dockButton(page, 'Edit message')).toBeVisible()
  await onScreen('invite-first-name')
  await page.keyboard.press('Escape')
  await expect(firstName).toHaveAttribute('aria-expanded', 'false')
  await startEditingFromBlankLine(page)
  await pressDock(page, 'Done editing')
  await pressDock(page, 'Pick a day')

  await expect(
    heading(page, 'When should the first invites go out?'),
  ).toBeVisible()
  // "Another day" is one date with two arrows, and a day is showing as soon
  // as it is picked.
  const days = page.getByRole('radiogroup', { name: 'Start day' })
  const anotherDay = days.getByRole('radio', { name: /Another day/ })
  await pressWhenIn(anotherDay)
  await expect(dockButton(page, 'Set it up')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Earlier day' })).toBeVisible()
  await page.getByRole('button', { name: 'Later day' }).click()
  await expect(anotherDay).not.toContainText('Any weekday')
  await expect(page.locator('.ww input[type="date"]')).toHaveCount(0)
  await onScreen('invite-another-day')
  await pressWhenIn(days.getByRole('radio').first())
  await expect(anotherDay).toContainText('Any weekday at 11 am')
  await expect(dockButton(page, 'Set it up')).toBeVisible()
  await onScreen('invite-day')
  await pressDock(page, 'Set it up')

  await expect(heading(page, /All set\. We’ll start texting on/)).toBeVisible({
    timeout: 30_000,
  })
  await onScreen('civic-panel-set')
  await pressDock(page, 'Let’s keep going')
}

// Yes to everything: every screen in order, to Done and the dashboard.
// `onScreen` runs once a screen (or a state inside one) is fully on show.
const yesToEverything = async (
  page: Page,
  { meetingDay, openedAt }: WelcomeWinner,
  onScreen: (screen: WelcomeScreen) => Promise<void>,
): Promise<PrioritiesArrival> => {
  await expect(dockButton(page, 'Let’s get ready')).toBeVisible({
    timeout: 30_000,
  })
  await onScreen('you-won')
  await pressDock(page, 'Let’s get ready')

  await expect(meetingAsk(page, meetingDay)).toBeVisible()
  await expect(page.getByText('Does that sound right?')).toBeVisible()
  await onScreen('first-meeting')
  await pressDock(page, 'Yes, that’s it')

  await expect(heading(page, `${longDay(meetingDay)} it is.`)).toBeVisible()
  await expect(page.locator('.ww .calcard').getByRole('link')).toHaveCount(6)
  await onScreen('calendar')
  await pressDock(page, 'Let’s keep going')

  await expect(heading(page, BRIEFING)).toBeVisible()
  await expect(
    page.locator('.ww .stage').getByText(BRIEFING_LINE),
  ).toBeVisible()
  await onScreen('meeting-briefing')
  await pressDock(page, 'Remind me')
  await expect(
    page.locator('.ww .foot').getByRole('button', { name: 'You got it' }),
  ).toBeVisible()

  // Priorities and the Civic Panel, in the order the welcome took.
  let arrival: PrioritiesArrival
  if ((await stepOnShow(page)) === 'priorities') {
    const picked = await pickFocus(page, openedAt, onScreen)
    arrival = picked.arrival
    await setUpPanel(page, picked.focus, onScreen)
  } else {
    await setUpPanel(page, null, onScreen)
    arrival = (await pickFocus(page, openedAt, onScreen)).arrival
  }

  await expect(heading(page, /You’re all set/)).toBeVisible()
  await expect(page.locator('.ww .recap .rline')).toHaveCount(3)
  await expect(dockButton(page, 'Done')).toBeVisible({ timeout: 30_000 })
  await onScreen('recap')
  await doneToHome(page)
  return arrival
}

// On Priorities the cards are built to be compared at a glance: the same
// height, every label and value starting at the same place on each, and
// nothing wrapping onto a second line.
//
// The two facts are a live search's rating. A card shows both or neither,
// and which it is on a preview depends on whether that search has finished,
// so both are accepted and the alignment is checked on the cards with facts.
const expectCardsLineUp = async (page: Page): Promise<void> => {
  const cards = await cardShapes(page)
  expect(cards).toHaveLength(3)
  for (const card of cards) {
    expect
      .soft([card.labels, card.values], 'both facts or none')
      .toEqual(card.labels === 0 ? [0, 0] : [2, 2])
  }
  for (const group of [
    cards.filter((card) => card.labels > 0),
    cards.filter((card) => card.labels === 0),
  ]) {
    const [first] = group
    if (!first) continue
    for (const card of group) {
      expect.soft(card.height, 'cards share one height').toBe(first.height)
      expect.soft(card.labelLefts, 'labels line up').toEqual(first.labelLefts)
      expect.soft(card.valueLefts, 'values line up').toEqual(first.valueLefts)
      expect
        .soft(
          card.lines.every((count) => count === 1),
          'one line each',
        )
        .toBe(true)
    }
  }
}

test.describe('the warm welcome, yes to everything', () => {
  test('on a desktop: every screen in order, to Done and the dashboard', async ({
    page,
  }, testInfo) => {
    test.setTimeout(WELCOME_TIMEOUT_MS)
    await page.setViewportSize({ width: 1280, height: 800 })
    // The welcome's motion is timed; with it reduced every screen shows its
    // end state at once, so the pictures are sharp. The other answers below
    // run with motion on.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const pageErrors = watchPageErrors(page)
    const analytics = await captureAnalyticsEvents(page)
    const winner = await setupWelcomeWinner(page, { staff: true })
    const { client } = winner
    const rating = watchRating(client, winner.openedAt, RATING_WATCH_MS)
    const before = await winOffice(client)

    const offLadder: Record<string, OffLadderText[]> = {}
    let picture = 0
    const arrival = await yesToEverything(page, winner, async (screen) => {
      picture += 1
      await takePicture(
        page,
        'm1-desktop-1280',
        `${String(picture).padStart(2, '0')}-${screen}`,
      )
      const off = await offLadderText(page, 'desktop')
      if (off.length > 0) offLadder[screen] = off
      if (screen === 'priorities') await expectCardsLineUp(page)
    })
    expect.soft(offLadder, 'type sizes off the design’s ladder').toEqual({})

    await analytics.expectEvent('Serve Onboarding - You Won Viewed', {
      electedOfficeId: expect.any(String),
    })
    await analytics.expectEvent('Serve Onboarding - You Won Completed', {
      hasPopulation: expect.any(Boolean),
      hasVotes: expect.any(Boolean),
    })
    await analytics.expectEvent('Serve Onboarding - First Meeting Completed', {
      meetingAnswer: 'confirmed',
    })
    await analytics.expectEvent(
      'Serve Onboarding - Meeting Briefing Completed',
      { textReminder: true },
    )
    await analytics.expectEvent('Serve Onboarding - Residents Completed', {
      civicPanel: 'set_up',
      firstSendChoice: expect.any(String),
    })
    await analytics.expectEvent('Serve Onboarding - First Focus Completed', {
      shown: 3,
      focusKind: expect.any(String),
    })
    await analytics.expectEvent('Serve Onboarding - Recap Completed', {
      electedOfficeId: expect.any(String),
    })
    // One literal call each: the analytics guard reads the event names here.
    const viewed = { electedOfficeId: expect.any(String) }
    await analytics.expectEvent(
      'Serve Onboarding - First Meeting Viewed',
      viewed,
    )
    await analytics.expectEvent(
      'Serve Onboarding - Meeting Briefing Viewed',
      viewed,
    )
    await analytics.expectEvent('Serve Onboarding - Residents Viewed', viewed)
    await analytics.expectEvent('Serve Onboarding - First Focus Viewed', viewed)
    await analytics.expectEvent('Serve Onboarding - Recap Viewed', viewed)

    // Done finishes the office and nothing else: no pledge, and the welcome
    // never sets a term.
    const after = await winOffice(client)
    expect(after.onboardingCompletedAt).not.toBeNull()
    expect(after.pledgedAt).toBeNull()
    expect(after.termStartDate).toBe(before.termStartDate)
    expect(after.termEndDate).toBe(before.termEndDate)
    expect((await currentOffice(client)).briefingTextReminderAt).toEqual(
      expect.any(String),
    )
    const { data: managed } = await client.get<{
      panel: { inviteMessage: string } | null
    }>('/v1/contacts/civic-panel/managed')
    // What was shown is what is saved: the first name is the merge field,
    // never one of the sample names on screen.
    expect(managed.panel?.inviteMessage).toMatch(
      /^Hi \{\{first_name\}\}, this is .+ I want to hear from people across /,
    )
    expect(managed.panel?.inviteMessage).toMatch(
      /Replies only come to me\.\n\nReply JOIN to share your perspectives\.\nReply STOP to opt out\.$/,
    )
    const { data: focus } = await client.get<{
      saved: { shown: object[] } | null
    }>('/v1/priorities/onboarding/focus')
    expect(focus.saved?.shown).toHaveLength(3)

    // A finished welcome does not start over.
    await page.goto('/serve/onboarding')
    await page.waitForURL('**/dashboard/chief-of-staff**', { timeout: 45_000 })
    await expect(wonHeading(page)).toBeHidden()

    rating.stop()
    recordTiming(testInfo, 'yes-desktop', {
      ...arrival,
      ...rating.reading,
      handoff: winner.handoff,
      comingBack: winner.comingBack,
    })
    expect(pageErrors.errors).toEqual([])
  })

  test('on a phone: nothing scrolls sideways and the buttons stay on screen', async ({
    page,
  }, testInfo) => {
    test.setTimeout(WELCOME_TIMEOUT_MS)
    await page.setViewportSize({ width: 375, height: 812 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const pageErrors = watchPageErrors(page)
    const winner = await setupWelcomeWinner(page, { staff: true })
    const rating = watchRating(winner.client, winner.openedAt, RATING_WATCH_MS)

    const offLadder: Record<string, OffLadderText[]> = {}
    let picture = 0
    const arrival = await yesToEverything(page, winner, async (screen) => {
      picture += 1
      await takePicture(
        page,
        'm2-phone-375',
        `${String(picture).padStart(2, '0')}-${screen}`,
      )
      const fit = await fitOnScreen(page)
      expect.soft(fit, `${screen} fits a 375px screen`).toEqual({
        scrollsSideways: false,
        cutOffButtons: [],
      })
      const off = await offLadderText(page, 'phone')
      if (off.length > 0) offLadder[screen] = off
      if (screen === 'priorities') await expectCardsLineUp(page)
    })
    expect.soft(offLadder, 'type sizes off the design’s ladder').toEqual({})

    rating.stop()
    recordTiming(testInfo, 'yes-phone', { ...arrival, ...rating.reading })
    expect(pageErrors.errors).toEqual([])
  })
})

test('the other answers: a corrected date is kept, no reminder, no panel', async ({
  page,
}, testInfo) => {
  test.setTimeout(WELCOME_TIMEOUT_MS)
  await page.setViewportSize({ width: 1280, height: 800 })
  const pageErrors = watchPageErrors(page)
  // This winner answered in the campaign manager chat, not on the page.
  const { client, meetingDay, openedAt, handoff, comingBack } =
    await setupWelcomeWinner(page, { staff: true, from: 'chat' })
  const rating = watchRating(client, openedAt, RATING_WATCH_MS)
  const corrected = addDays(meetingDay, -1)
  const savedDate = { meetingDate: isoDay(corrected), meetingTime: '18:00' }
  const cleared: string[] = []
  page.on('request', (request) => {
    if (
      request.method() === 'DELETE' &&
      request.url().includes('/v1/meetings/first-meeting')
    ) {
      cleared.push(request.url())
    }
  })

  await pressDock(page, 'Let’s get ready')
  await expect(meetingAsk(page, meetingDay)).toBeVisible()

  // The date is wrong: they give another, and it is theirs from then on.
  await pressDock(page, 'That’s not right')
  await expect(heading(page, 'No problem. When is it?')).toBeVisible()
  await page.getByRole('button', { name: 'Day', exact: true }).click()
  await page
    .getByRole('group', { name: 'Days' })
    .getByRole('button', { name: String(corrected.getDate()), exact: true })
    .click()
  await pressDock(page, 'Use this date')
  await expect(heading(page, `${longDay(corrected)} it is.`)).toBeVisible()
  await expect.poll(() => statedMeeting(client)).toEqual(savedDate)

  await pressDock(page, 'Let’s keep going')
  await expect(heading(page, BRIEFING)).toBeVisible()

  // "That's okay": no reminder is saved.
  await untilCheckpoint(page, AFTER_BRIEFING, () =>
    pressDock(page, 'That’s okay'),
  )
  await stepOnShow(page)
  expect(
    (await currentOffice(client)).briefingTextReminderAt ?? null,
  ).toBeNull()

  // They leave and come back, and the date they gave is the one asked about.
  // Saying yes to it keeps it.
  await page.reload()
  await stepOnShow(page)
  await goBack(page)
  await expect(heading(page, BRIEFING)).toBeVisible()
  await goBack(page)
  await expect(meetingAsk(page, corrected)).toBeVisible()
  await pressDock(page, 'Yes, that’s it')
  await expect(heading(page, `${longDay(corrected)} it is.`)).toBeVisible()
  expect(cleared).toEqual([])
  expect(await statedMeeting(client)).toEqual(savedDate)

  await pressDock(page, 'Let’s keep going')
  await expect(heading(page, BRIEFING)).toBeVisible()
  await pressDock(page, 'That’s okay')

  // "One last thing" opens whichever of the two steps comes last. "Skip for
  // now": no panel, and the Recap offers it again.
  const order = await stepOnShow(page)
  let arrival: PrioritiesArrival
  if (order === 'priorities') {
    arrival = await expectFocusCards(page, openedAt)
    await pressWhenIn(focusCards(page).first())
    const focus = await savedFocus(page, () =>
      pressDock(page, 'Start with this'),
    )
    await expect(heading(page, 'One last thing')).toBeVisible()
    await expect(heading(page, ASK)).toBeVisible()
    await expectAskNames(page, focus)
    await pressDock(page, 'Skip for now')
  } else {
    await expectAskNames(page, null)
    await pressDock(page, 'Skip for now')
    await expect(heading(page, 'One last thing')).toBeVisible()
    arrival = await expectFocusCards(page, openedAt)
    await pressWhenIn(focusCards(page).first())
    await savedFocus(page, () => pressDock(page, 'Start with this'))
  }

  await expect(heading(page, /You’re all set/)).toBeVisible()
  const recap = page.locator('.ww .recap')
  await expect(recap).toContainText(
    `Your Meeting Briefing for ${monthDay(corrected)} should be ready`,
  )
  await expect(recap.locator('.rline').last()).toHaveCSS('opacity', '1', {
    timeout: 30_000,
  })
  expect(await statedMeeting(client)).toEqual(savedDate)
  const { data: managed } = await client.get<{ panel: object | null }>(
    '/v1/contacts/civic-panel/managed',
  )
  expect(managed.panel).toBeNull()
  const { data: planned } = await client.get<{ plan: object | null }>(
    '/v1/contacts/civic-panel/managed/plan',
  )
  expect(planned.plan).toBeNull()

  await recap
    .getByRole('button', { name: 'See how the Civic Panel works' })
    .click()
  await expect(heading(page, ASK)).toBeVisible()

  // On to Done with motion on. Everything on screen fades out where it is,
  // nothing covers the stage, and home is the next page: the welcome's empty
  // frame stays up until home takes over.
  await pressDock(page, 'Skip for now')
  await expect(heading(page, /You’re all set/)).toBeVisible()
  await expect(recap.locator('.rline').last()).toHaveCSS('opacity', '1', {
    timeout: 30_000,
  })
  const done = await doneToHome(page, { pictures: 'done', holdMs: 3500 })
  recordTiming(testInfo, 'done-to-home', { ...done })

  rating.stop()
  recordTiming(testInfo, 'other-answers', {
    ...arrival,
    order,
    ...rating.reading,
    handoff,
    comingBack,
  })
  expect(pageErrors.errors).toEqual([])
})

test('a winner partway through the old onboarding starts at You won, and leaving any screen comes back to it', async ({
  page,
}, testInfo) => {
  test.setTimeout(WELCOME_TIMEOUT_MS)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const pageErrors = watchPageErrors(page)
  const { client, office, meetingDay, openedAt } = await setupWelcomeWinner(
    page,
    { staff: true },
  )
  const rating = watchRating(client, openedAt, RATING_WATCH_MS)

  // The office as the stepper leaves it partway: the term they typed in and
  // a checkpoint the welcome does not have. The term starts today so the
  // seeded meeting still falls inside it.
  const termStartDate = isoDay(new Date())
  const termEndDate = isoDay(addDays(new Date(), 4 * 365))
  await client.put(`/v1/elected-office/${office.id}`, {
    termStartDate,
    termEndDate,
    onboardingStep: 'pledge',
  })
  await page.goto('/serve/onboarding')
  await expect(wonHeading(page)).toBeVisible({ timeout: 30_000 })

  await untilCheckpoint(page, 'warm-meeting', () =>
    pressDock(page, 'Let’s get ready'),
  )
  await page.reload()
  await expect(meetingAsk(page, meetingDay)).toBeVisible({ timeout: 30_000 })

  // "I don't know yet" leaves Meeting Briefing out, so the next screen is
  // Priorities or Residents, and that is where they come back to.
  await pressDock(page, 'That’s not right')
  await expect(heading(page, 'No problem. When is it?')).toBeVisible()

  // This screen has the footer's two longest buttons side by side. On the
  // narrowest phones they still sit whole inside the screen.
  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 640 })
    await expect(dockButton(page, 'Use this date')).toBeVisible()
    expect
      .soft(await fitOnScreen(page), `the date screen fits ${width}px`)
      .toEqual({ scrollsSideways: false, cutOffButtons: [] })
  }
  await page.setViewportSize({ width: 1280, height: 800 })

  await pressDock(page, 'I don’t know yet')
  await expect(
    heading(page, 'That’s okay. We’ll find it and let you know.'),
  ).toBeVisible()
  await untilCheckpoint(page, AFTER_BRIEFING, () =>
    pressDock(page, 'Keep going'),
  )
  await page.reload()
  await stepOnShow(page)

  // Back to the meeting, this time a yes, to reach Meeting Briefing by a
  // forward move: only those save where they are.
  await goBack(page)
  await expect(heading(page, BRIEFING)).toBeVisible()
  await goBack(page)
  await expect(meetingAsk(page, meetingDay)).toBeVisible()
  await pressDock(page, 'Yes, that’s it')
  await untilCheckpoint(page, 'warm-briefing', () =>
    pressDock(page, 'Let’s keep going'),
  )
  await page.reload()
  await expect(heading(page, BRIEFING)).toBeVisible({ timeout: 30_000 })

  await untilCheckpoint(page, AFTER_BRIEFING, () =>
    pressDock(page, 'That’s okay'),
  )
  const order = await stepOnShow(page)
  let arrival: PrioritiesArrival
  if (order === 'priorities') {
    arrival = await expectFocusCards(page, openedAt)
    await pressWhenIn(focusCards(page).first())
    await untilCheckpoint(page, 'warm-residents', () =>
      pressDock(page, 'Start with this'),
    )
    await page.reload()
    await expect(heading(page, ASK)).toBeVisible({ timeout: 30_000 })
    await untilCheckpoint(page, 'warm-recap', () =>
      pressDock(page, 'Skip for now'),
    )
  } else {
    // A reload keeps the order the visit took: Residents, then Priorities.
    await page.reload()
    await expect(heading(page, ASK)).toBeVisible({ timeout: 30_000 })
    await untilCheckpoint(page, 'warm-priorities', () =>
      pressDock(page, 'Skip for now'),
    )
    await page.reload()
    arrival = await expectFocusCards(page, openedAt)
    await pressWhenIn(focusCards(page).first())
    await untilCheckpoint(page, 'warm-recap', () =>
      pressDock(page, 'Start with this'),
    )
  }
  await page.reload()
  await expect(heading(page, /You’re all set/)).toBeVisible({ timeout: 30_000 })

  await doneToHome(page)

  // The term they entered in the stepper is still theirs.
  const finished = await winOffice(client)
  expect(finished.onboardingCompletedAt).not.toBeNull()
  expect(finished.termStartDate).toContain(termStartDate)
  expect(finished.termEndDate).toContain(termEndDate)

  rating.stop()
  recordTiming(testInfo, 'returning-winner', {
    ...arrival,
    order,
    ...rating.reading,
  })
  expect(pageErrors.errors).toEqual([])
})

// The cards' two facts come from a live search (Gemini) that starts when the
// welcome opens, so no other test can count on them. This one waits for
// them: it gets to Priorities with the welcome's real motion, then stays
// until gp-api has rated every card and checks the screen shows the facts
// on the cards already there. Where the search does not finish in time on a
// preview, it says so and is skipped, never passed.
test('the Priorities rating lands, and its two facts show on the cards', async ({
  page,
}, testInfo) => {
  test.setTimeout(360_000)
  await page.setViewportSize({ width: 1280, height: 800 })
  const pageErrors = watchPageErrors(page)
  // No Civic Panel for an ordinary test user, so Residents is not in the
  // flow.
  const { client, meetingDay, openedAt } = await setupWelcomeWinner(page, {
    staff: false,
  })
  const rating = watchRating(client, openedAt, RATING_WATCH_MS)

  await pressDock(page, 'Let’s get ready')
  await expect(meetingAsk(page, meetingDay)).toBeVisible()
  await pressDock(page, 'Yes, that’s it')
  await pressDock(page, 'Let’s keep going')
  await expect(heading(page, BRIEFING)).toBeVisible()
  await pressDock(page, 'That’s okay')
  const arrival = await expectFocusCards(page, openedAt)

  // The first card as it came on show, to tell facts folding into it from a
  // card drawn again, and its height from the frame the facts arrive in.
  await focusCards(page)
    .first()
    .evaluate((card) => {
      card.setAttribute('data-e2e-first-seen', 'true')
      const heights: [number, number][] = []
      let factsAt: number | null = null
      const sample = (): void => {
        if (factsAt === null && card.querySelector('.facts')) {
          factsAt = performance.now()
        }
        if (factsAt !== null) {
          heights.push([
            Math.round(performance.now() - factsAt),
            Math.round(card.getBoundingClientRect().height),
          ])
          if (performance.now() - factsAt > 900) return
        }
        requestAnimationFrame(sample)
      }
      window.__welcomeFactsFold = heights
      sample()
    })

  const reading = await rating.settled
  if (reading.ratedAfterMs === null) {
    recordTiming(testInfo, 'rating', {
      ...arrival,
      ...reading,
      outcome: 'not rated in time',
    })
    test.skip(
      true,
      `The cards were not rated ${Math.round(reading.watchedForMs / 1000)} seconds after the welcome opened (${reading.ratedCards} of ${reading.cards} rated, search ${reading.searchOverAfterMs === null ? 'still running' : 'over'}), so the facts could not be checked on screen.`,
    )
  }

  // While Priorities is on show the welcome reads the cards every two
  // seconds for as long as the search runs.
  await expect(cardFacts(page)).toHaveCount(3, { timeout: 20_000 })
  const factsOnScreenMs = Date.now() - openedAt
  await expect(page.locator('.ww .picks .pk[data-e2e-first-seen]')).toHaveCount(
    1,
  )
  await page.waitForTimeout(1000)
  const fold = await page.evaluate(() => window.__welcomeFactsFold ?? [])
  await takePicture(page, 'rating', 'priorities-rated')

  recordTiming(testInfo, 'rating', {
    ...arrival,
    ...reading,
    factsOnScreenMs,
    foldedIntoCardsOnShow: arrival.ratedCardsOnShow < 3,
    foldHeights: JSON.stringify(fold.filter((_, at) => at % 6 === 0)),
    outcome: 'rated',
  })

  await page.setViewportSize({ width: 375, height: 812 })
  await expect(cardFacts(page)).toHaveCount(3)
  await focusCards(page).first().scrollIntoViewIfNeeded()
  await takePicture(page, 'rating', 'priorities-rated-phone')
  expect(pageErrors.errors).toEqual([])
})
