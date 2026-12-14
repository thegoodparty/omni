import { expect, type Page, test } from 'src/fixtures/test'
import { setupClerkTestingToken } from '@clerk/testing/playwright'
import {
  blockSlowScripts,
  NavigationHelper,
} from '../../../src/helpers/navigation.helper'
import { fillClerkSignUpForm } from '../../../src/helpers/clerk.helper'
import { clickOnboardingContinue } from '../../../src/helpers/onboarding.helper'

// Regression for the Win onboarding office picker. election-api returns several
// offices whose Race rows are duplicated for the same election date (a stale +
// fresh BallotReady PositionElection). That broke the picker three ways: role
// pills stopped filtering, selecting one row lit up a different one, and rows
// collided. This drives the real dev data end to end and asserts the two
// user-visible behaviors — pills filter, and a selection highlights exactly one
// row. Both hold whether or not the duplicates are still present, so this stays
// green after the data team prunes them upstream.
//
// Zip 28202 (Charlotte, NC) has that shape on its Nov 2027 municipal general:
// two "Charlotte City Mayor" rows and three City Council offices. The picker
// lists only races dated today or later, so the zip has to keep a race that far
// out; real-world-references.json lists both needs for the daily horizon check.
//
// The last test covers the other half of the same picker (ENG-11899): a click
// hydrates from the race row the list came from, and when that read still fails
// the row must stay selected and the step must stay completable.

test.beforeEach(async ({ page }) => {
  await blockSlowScripts(page)
})

const advanceToOfficeSelection = async (page: Page): Promise<void> => {
  await expect(
    page.getByRole('heading', { level: 1, name: /winning campaign plan/i }),
  ).toBeVisible({ timeout: 15000 })
  await clickOnboardingContinue(page)

  await expect(
    page.getByRole('heading', { level: 1, name: /already on the ballot/i }),
  ).toBeVisible()
  await page.getByRole('radio').first().click({ force: true })
  await clickOnboardingContinue(page)

  await expect(
    page.getByRole('heading', { level: 1, name: /party designation/i }),
  ).toBeVisible()
  await page.getByRole('radio').first().click({ force: true })
  await clickOnboardingContinue(page)

  await expect(
    page.getByRole('heading', { level: 1, name: /what office/i }),
  ).toBeVisible()
}

test('office picker filters by role pill and highlights one row for zip 28202', async ({
  page,
}) => {
  await setupClerkTestingToken({ page })

  await page.goto('/sign-up')
  await NavigationHelper.dismissOverlays(page)
  await fillClerkSignUpForm(page)

  await page.waitForURL((url) => url.pathname.startsWith('/onboarding/'), {
    timeout: 15000,
  })
  await NavigationHelper.dismissOverlays(page)

  await advanceToOfficeSelection(page)

  await page.getByLabel(/zip code/i).fill('28202')
  await page.getByRole('button', { name: /search/i }).click()

  const officeGroup = page.getByRole('radiogroup', {
    name: /available offices/i,
  })
  await officeGroup
    .getByRole('radio')
    .first()
    .waitFor({ state: 'visible', timeout: 30000 })

  // Regression 1 — selecting a duplicate row highlights exactly that row, not
  // its twin. 28202 returns two "Charlotte City Mayor" rows (same office + date,
  // different race id); before the fix they shared a radio value and lit up
  // together. Match on the accessible name, which RadioCardItem takes from the
  // office title and the line under it.
  const mayorRows = officeGroup.getByRole('radio', {
    name: /Charlotte City Mayor/i,
  })
  await expect(mayorRows.first()).toBeVisible()
  await mayorRows.first().click()
  await expect(officeGroup.getByRole('radio', { checked: true })).toHaveCount(1)

  // Regression 2 — the role pill actually narrows the list. The pill renders as
  // a radio named "City Council (N)" in a separate group from the office rows;
  // match its leading-paren label so it isn't confused with an office row.
  // After clicking, every remaining office row must be a City Council office
  // (compare the total count with the City-Council-named count).
  await page
    .getByRole('radio', { name: /^City Council \(\s*\d+\s*\)/i })
    .click()

  await expect
    .poll(async () => {
      const total = await officeGroup.getByRole('radio').count()
      const cityCouncil = await officeGroup
        .getByRole('radio', { name: /city council/i })
        .count()
      return total > 0 && total === cityCouncil
    })
    .toBe(true)
})

// ENG-11899 — the picker hydrates the click from the race row the list was
// served from (race-by-id), so a BallotReady race missing upstream no longer
// dead-ends the step. The snapshot read can still miss (the row is replaced
// between the list request and the click). When it does, the selection has to
// stand and the step has to be completable, rather than the old behaviour of
// clearing the selection and asking the candidate to try again — a retry that
// could never succeed.
test('a failed office hydration keeps the row selected and the step completable', async ({
  page,
}) => {
  await setupClerkTestingToken({ page })

  await page.goto('/sign-up')
  await NavigationHelper.dismissOverlays(page)
  await fillClerkSignUpForm(page)

  await page.waitForURL((url) => url.pathname.startsWith('/onboarding/'), {
    timeout: 15000,
  })
  await NavigationHelper.dismissOverlays(page)

  await advanceToOfficeSelection(page)

  await page.getByLabel(/zip code/i).fill('28202')
  await page.getByRole('button', { name: /search/i }).click()

  const officeGroup = page.getByRole('radiogroup', {
    name: /available offices/i,
  })
  const office = officeGroup
    .getByRole('radio', { name: /Charlotte City Council/i })
    .first()
  await office.waitFor({ state: 'visible', timeout: 30000 })

  // Fail both hydrate reads: `race-by-id` the way a replaced snapshot row does,
  // and the older position lookup the app falls back to for a gp-api that has
  // not shipped the new route yet.
  for (const route of [
    '**/api/v1/elections/race-by-id*',
    '**/api/v1/elections/race-by-position*',
  ]) {
    await page.route(route, (r) =>
      r.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Not Found', statusCode: 404 }),
      }),
    )
  }

  await office.click()

  // The optimistic selection survives the failed read...
  await expect(office).toBeChecked()
  // ...and Continue still moves the flow on, so the office is a dead end for
  // nobody: the listed row already carries the office, its date and its id.
  await clickOnboardingContinue(page)
  await expect(officeGroup).toBeHidden()
})
