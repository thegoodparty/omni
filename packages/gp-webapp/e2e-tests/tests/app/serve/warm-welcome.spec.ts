import { addDays } from 'date-fns'
import type { AxiosInstance } from 'axios'
import { expect, test, type Page } from 'src/fixtures/test'
import { captureAnalyticsEvents } from 'src/helpers/analyticsEvents.helper'
import { blockSlowScripts } from 'src/helpers/navigation.helper'
import {
  cardShapes,
  dockButton,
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
  setupWelcomeWinner,
  takePicture,
  untilCheckpoint,
  watchPageErrors,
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

// The cards come on show once they are rated, or after the screen's own 20
// second wait without their facts. Either way there are three.
const expectFocusCards = async (page: Page): Promise<void> => {
  await expect(heading(page, FOCUS)).toBeVisible({ timeout: 30_000 })
  await expect(focusCards(page)).toHaveCount(3, { timeout: 30_000 })
}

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

// Yes to everything: every screen in order, to Done and the dashboard.
// `onScreen` runs once a screen (or a state inside one) is fully on show.
const yesToEverything = async (
  page: Page,
  { meetingDay }: WelcomeWinner,
  onScreen: (screen: WelcomeScreen) => Promise<void>,
): Promise<void> => {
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

  await expect(heading(page, ASK)).toBeVisible()
  await onScreen('civic-panel-ask')
  await pressDock(page, 'Yes')

  await expect(heading(page, 'Here’s the text we’ll send.')).toBeVisible()
  await expect(
    page.getByRole('textbox', {
      name: 'The part of the invitation you can change',
    }),
  ).toBeVisible()
  await onScreen('invite')
  await pressDock(page, 'Pick a day')

  await expect(
    heading(page, 'When should the first invites go out?'),
  ).toBeVisible()
  await pressWhenIn(
    page
      .getByRole('radiogroup', { name: 'Start day' })
      .getByRole('radio')
      .first(),
  )
  await expect(dockButton(page, 'Set it up')).toBeVisible()
  await onScreen('invite-day')
  await pressDock(page, 'Set it up')

  await expect(heading(page, /All set! We’ll start texting on/)).toBeVisible({
    timeout: 30_000,
  })
  await onScreen('civic-panel-set')
  await pressDock(page, 'Let’s keep going')

  await expectFocusCards(page)
  await onScreen('priorities')
  await pressWhenIn(focusCards(page).first())
  await expect(page.locator('.ww .verdict')).toBeVisible()
  await expect(dockButton(page, 'Start with this')).toBeVisible()
  await onScreen('priorities-picked')
  await pressDock(page, 'Start with this')

  await expect(heading(page, /You’re all set/)).toBeVisible()
  await expect(page.locator('.ww .recap .rline')).toHaveCount(3)
  await expect(dockButton(page, 'Done')).toBeVisible({ timeout: 30_000 })
  await onScreen('recap')
  await pressDock(page, 'Done')
  await page.waitForURL('**/dashboard/chief-of-staff**', { timeout: 60_000 })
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
  }) => {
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
    const before = await winOffice(client)

    const offLadder: Record<string, OffLadderText[]> = {}
    let picture = 0
    await yesToEverything(page, winner, async (screen) => {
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
    const { data: managed } = await client.get<{ panel: object | null }>(
      '/v1/contacts/civic-panel/managed',
    )
    expect(managed.panel).not.toBeNull()
    const { data: focus } = await client.get<{
      saved: { shown: object[] } | null
    }>('/v1/priorities/onboarding/focus')
    expect(focus.saved?.shown).toHaveLength(3)

    // A finished welcome does not start over.
    await page.goto('/serve/onboarding')
    await page.waitForURL('**/dashboard/chief-of-staff**', { timeout: 45_000 })
    await expect(wonHeading(page)).toBeHidden()

    expect(pageErrors.errors).toEqual([])
  })

  test('on a phone: nothing scrolls sideways and the buttons stay on screen', async ({
    page,
  }) => {
    test.setTimeout(WELCOME_TIMEOUT_MS)
    await page.setViewportSize({ width: 375, height: 812 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const pageErrors = watchPageErrors(page)
    const winner = await setupWelcomeWinner(page, { staff: true })

    const offLadder: Record<string, OffLadderText[]> = {}
    let picture = 0
    await yesToEverything(page, winner, async (screen) => {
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

    expect(pageErrors.errors).toEqual([])
  })
})

test('the other answers: a corrected date is kept, no reminder, no panel', async ({
  page,
}) => {
  test.setTimeout(WELCOME_TIMEOUT_MS)
  await page.setViewportSize({ width: 1280, height: 800 })
  const pageErrors = watchPageErrors(page)
  const { client, meetingDay } = await setupWelcomeWinner(page, { staff: true })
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
  await untilCheckpoint(page, 'warm-residents', () =>
    pressDock(page, 'That’s okay'),
  )
  await expect(heading(page, ASK)).toBeVisible()
  expect(
    (await currentOffice(client)).briefingTextReminderAt ?? null,
  ).toBeNull()

  // They leave and come back, and the date they gave is the one asked about.
  // Saying yes to it keeps it.
  await page.reload()
  await expect(heading(page, ASK)).toBeVisible({ timeout: 30_000 })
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
  await expect(heading(page, ASK)).toBeVisible()

  // "Skip for now": no panel, and the Recap offers it again.
  await pressDock(page, 'Skip for now')
  await expectFocusCards(page)
  await pressWhenIn(focusCards(page).first())
  await pressDock(page, 'Start with this')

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

  expect(pageErrors.errors).toEqual([])
})

test('a winner partway through the old onboarding starts at You won, and leaving any screen comes back to it', async ({
  page,
}) => {
  test.setTimeout(WELCOME_TIMEOUT_MS)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const pageErrors = watchPageErrors(page)
  const { client, office, meetingDay } = await setupWelcomeWinner(page, {
    staff: true,
  })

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
  // Residents, and that is where they come back to.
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
  await untilCheckpoint(page, 'warm-residents', () =>
    pressDock(page, 'Keep going'),
  )
  await page.reload()
  await expect(heading(page, ASK)).toBeVisible({ timeout: 30_000 })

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

  await untilCheckpoint(page, 'warm-residents', () =>
    pressDock(page, 'That’s okay'),
  )
  await expect(heading(page, ASK)).toBeVisible()
  await untilCheckpoint(page, 'warm-priorities', () =>
    pressDock(page, 'Skip for now'),
  )
  await page.reload()
  await expectFocusCards(page)

  await pressWhenIn(focusCards(page).first())
  await untilCheckpoint(page, 'warm-recap', () =>
    pressDock(page, 'Start with this'),
  )
  await page.reload()
  await expect(heading(page, /You’re all set/)).toBeVisible({ timeout: 30_000 })

  await pressDock(page, 'Done')
  await page.waitForURL('**/dashboard/chief-of-staff**', { timeout: 60_000 })

  // The term they entered in the stepper is still theirs.
  const finished = await winOffice(client)
  expect(finished.onboardingCompletedAt).not.toBeNull()
  expect(finished.termStartDate).toContain(termStartDate)
  expect(finished.termEndDate).toContain(termEndDate)

  expect(pageErrors.errors).toEqual([])
})
