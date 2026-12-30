import { expect, test } from 'src/fixtures/test'
import { setFlagOverrides } from 'src/helpers/campaignStory.helper'
import {
  gotoCrmContacts,
  openPersonViaTypeahead,
} from 'src/helpers/crm-contacts-e2e'
import { captureAnalyticsEvents } from 'src/helpers/analyticsEvents.helper'
import { blockSlowScripts } from 'src/helpers/navigation.helper'
import {
  RESIDENT_CONSENT_VERSION,
  RESIDENT_OFFICE_RACE,
  RESIDENT_SIGN_UP_FLAG,
  residentFormData,
  residentJoinUrl,
  residentSetupUrl,
  residentShellUrl,
  seedPanelOfficial,
  seedResidentAddress,
  verifyResidentPhone,
  formattedCellPhone,
  attachVerifiedResidentPhone,
  clerkPhoneIsTaken,
  residentClerkUserId,
} from 'src/helpers/resident.helper'
import { uniqueToken } from 'src/helpers/testIdentifiers.helper'
import { eventually } from 'tests/utils/eventually'
import { setupClerkTestingToken } from '@clerk/testing/playwright'
import { withGatewayRetry } from '@goodparty_org/test-users'

// Clerk's fixed verification code for any `+clerk_test` address on a dev
// instance (src/helpers/clerk.helper.ts holds the same constant for /sign-up).
const CLERK_TEST_OTP_CODE = '424242'

/**
 * The whole resident flow, end to end across the full seam rather than just the
 * UI: an elected official with an approved civic panel, the link they share, a
 * stranger signing up through it in a browser of their own, and the record the
 * office is left holding afterwards.
 *
 * The title deliberately says *holds their record*. Provenance (the people
 * read returning the resident with `ContactSource = 'residentSignup'`) cannot
 * be asserted here: a PR preview writes to its own `gpdb_pr_<n>` database,
 * which Databricks cannot reach, so the resident is never in the preview's
 * read. It runs only on dev, in the `@dev-only` test at the bottom of this
 * file, on the release train's post-merge run.
 *
 * **What is asserted for real here, and can actually fail:**
 *
 * - the office's link resolves, and opening it joins nobody — the sign-up's own
 *   `POST /v1/resident-join` is held in flight until the resident's seat is
 *   shown to be absent, so the seat is the POST's and not the page's,
 * - Join → Clerk sign-up (with the email-code step handled if it appears) →
 *   `POST /v1/resident-join` → the `/resident/setup/<officeSlug>` stepper: the
 *   phone verification step (a fictional 555-0100 number, Clerk's fixed code),
 *   the address + consent step, then the match step → the resident shell,
 * - the seat the POST writes is a `CivicPanelMembership` on that office's panel
 *   (`GET /v1/resident-join/panels` names the office) and NOT an
 *   organization membership (`GET /v1/organizations` does not),
 * - `PUT /v1/resident-join/profile` stores the address as components and stamps
 *   `consentAcceptedAt` on that panel seat server-side — read back by the
 *   resident's own session, with the phone Clerk verified on the account too,
 * - the shell names this official, which `seedPanelOfficial` refuses to proceed
 *   without,
 * - `source: ['residentSignup']` is a legal filter for this office (never a 400)
 *   and the Win-only source values are refused for it,
 * - when the match step asks (a reachable warehouse can really show a
 *   candidate), the resident rejects it and the route records
 *   `residentPersonId`, read back as `settled`. When it does not ask, that
 *   assertion is not made — nothing is asserted about a candidate that was
 *   never shown.
 *
 * **What is NOT asserted, and why:** provenance. This test runs on PR
 * previews, and a preview's database is unreachable by Databricks, so the
 * resident can never be in the preview's people read. `PEOPLE_DBX_RESIDENT_LAYER`
 * is true on dev and false on previews (see `packages/gp-api/deploy/index.ts`),
 * and the assertion lives in the `@dev-only` test below, which runs on the
 * release train against dev and fails loudly if the resident is not visible.
 *
 * **The match step is driven both ways.** A run with a reachable warehouse and
 * a resident named after a real voter gets a candidate and waits for an answer;
 * a run without one forwards on by itself. The spec answers only when it is
 * asked, so it is correct in both environments rather than passing only on the
 * one the author happened to have credentials for.
 */

const TEST_TIMEOUT = 10 * 60 * 1000

type Lookup = {
  office: { officeSlug: string; officialName: string | null } | null
}

type ResidentProfile = {
  addressLine1: string
  addressLine2: string | null
  city: string
  state: string
  zip: string
  consentVersion: string
  consentAcceptedAt: string
}

test.beforeEach(async ({ page }) => {
  await blockSlowScripts(page)
})

test('a resident signs up through the office’s link, and the office holds their record', async ({
  page,
  browser,
}) => {
  test.setTimeout(TEST_TIMEOUT)

  // 1. The official. An approved, unstopped civic panel on a real `eo-` office
  //    whose owner is served `serve-citizen-panels` — the whole predicate the
  //    public lookup gates on.
  const official = await seedPanelOfficial({ page })
  expect(official.panelStatus).toBe('building')

  const { data: lookup } = await withGatewayRetry('resident join lookup', () =>
    official.client.get<Lookup>('/v1/resident-join', {
      params: { officeSlug: official.officeSlug },
    }),
  )
  // `officeSlug` IS the path segment the resident's link carries, and it
  // resolves to the office this official owns.
  expect(lookup.office?.officeSlug).toBe(official.officeSlug)

  // The person the resident signs up as. A real voter in the district when the
  // warehouse can be read, a stand-in in the office's own ZIP when it cannot —
  // either way a complete address the form accepts.
  const voter = await seedResidentAddress(official.client, RESIDENT_OFFICE_RACE)
  const form = residentFormData(
    voter.fromDistrict
      ? { firstName: voter.firstName, lastName: voter.lastName }
      : undefined,
  )

  // 2. The resident's own browser context. No session: this is a stranger
  //    opening a shared link. The Vercel bypass storage state does not inherit
  //    onto a hand-built context, so it is passed explicitly.
  const baseURL = test.info().project.use.baseURL
  if (!baseURL) throw new Error('BASE_URL is not set')
  const residentContext = await browser.newContext({
    storageState: test.info().project.use.storageState,
    baseURL,
    userAgent: test.info().project.use.userAgent,
    serviceWorkers: 'block',
  })
  // The resident's own authenticated reads go through the webapp's `/api`
  // proxy, whose middleware attaches the Clerk session this context now holds,
  // so no API token has to be minted for an account that did not exist yet.
  const residentApi = residentContext.request
  const residentPage = await residentContext.newPage()
  const analytics = await captureAnalyticsEvents(residentPage)

  // Hold the one POST that writes the seat until the resident's own panel list
  // has been read, so "signing up through the link joins nobody until the app's
  // own POST runs" is checked rather than assumed.
  let releaseJoinRequest: () => void = () => undefined
  const joinRequestGate = new Promise<void>((resolve) => {
    releaseJoinRequest = resolve
  })
  let joinRequestSeen: () => void = () => undefined
  const joinRequestSent = new Promise<void>((resolve) => {
    joinRequestSeen = resolve
  })
  await residentContext.route('**/api/v1/resident-join', async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    joinRequestSeen()
    await Promise.race([
      joinRequestGate,
      new Promise((resolve) => setTimeout(resolve, 30_000)),
    ])
    await route.continue()
  })

  // Hold the match step's own read until the step has been asserted on screen,
  // so the step's render is observed rather than raced.
  let releaseMatchRequest: () => void = () => undefined
  const matchRequestGate = new Promise<void>((resolve) => {
    releaseMatchRequest = resolve
  })
  await residentContext.route(
    '**/api/v1/resident-join/match',
    async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      const body = route.request().postData() ?? ''
      if (!body.includes('"decision"')) {
        await Promise.race([
          matchRequestGate,
          new Promise((resolve) => setTimeout(resolve, 30_000)),
        ])
      }
      await route.continue()
    },
  )

  try {
    // Before any Clerk call, and so bot protection never blocks the form's own
    // `signUp.create` on a `+clerk_test` address.
    await setupClerkTestingToken({ page: residentPage })
    await residentContext.addCookies([
      { name: 'cookiesAccepted', value: 'true', url: baseURL },
    ])

    // --- the landing page -------------------------------------------------
    await residentPage.goto(residentJoinUrl(official.officeSlug))
    await expect(
      residentPage.getByRole('heading', {
        level: 1,
        name: 'Share what matters to you',
      }),
    ).toBeVisible({ timeout: 30_000 })

    // --- Join → the sign-up form, on this same URL -------------------------
    // Joining is deliberately not a URL: pressing Join only reveals the form,
    // so nothing can join a visitor who was sent a link.
    await residentPage.getByTestId('join-start').click()
    await expect(residentPage.getByTestId('join-form')).toBeVisible()
    expect(new URL(residentPage.url()).pathname).toBe(
      residentJoinUrl(official.officeSlug),
    )

    await residentPage.locator('input[name=firstName]').fill(form.firstName)
    await residentPage.locator('input[name=lastName]').fill(form.lastName)
    await residentPage.locator('input[name=emailAddress]').fill(form.email)
    await residentPage.getByTestId('join-terms').click()
    await residentPage.getByTestId('join-submit').click()

    // Clerk completes a `+clerk_test` sign-up on `create()` when the instance
    // requires no email verification, which is what the dev instance does
    // today — this spec has never seen the code step. It is still handled,
    // because the flow's own form renders it whenever `create()` returns
    // anything but `complete` (`JoinForm.handleSubmit`), and an instance
    // change would otherwise turn this into an unexplained 90s timeout. The
    // code is Clerk's fixed dev-instance value for a test address.
    const codeInput = residentPage.getByTestId('join-otp-input')
    const askedForCode = await codeInput
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(() => true)
      .catch(() => false)
    if (askedForCode) {
      await codeInput.fill(CLERK_TEST_OTP_CODE)
      await residentPage.getByTestId('join-verify-submit').click()
    }

    // The browser now holds a Clerk session and the app's own join POST has
    // fired — held here. Until it runs, signing up holds no seat.
    const joinSent = await Promise.race([
      joinRequestSent.then(() => true),
      new Promise<boolean>((resolve) =>
        setTimeout(() => resolve(false), 90_000),
      ),
    ])
    expect(joinSent, 'sign-up fired POST /v1/resident-join').toBe(true)
    const beforeJoin = await residentApi.get('/api/v1/resident-join/panels')
    expect(beforeJoin.ok()).toBe(true)
    const { panels: panelsBeforeJoin } = (await beforeJoin.json()) as {
      panels: { officeSlug: string }[]
    }
    expect(
      panelsBeforeJoin.some(
        (panel) => panel.officeSlug === official.officeSlug,
      ),
      'a signed-in stranger holds no seat until POST /v1/resident-join runs',
    ).toBe(false)

    releaseJoinRequest()

    // --- the onboarding stepper, at the phone step -------------------------
    await residentPage.waitForURL(
      `**${residentSetupUrl(official.officeSlug)}`,
      { timeout: 90_000 },
    )
    await expect(
      residentPage.getByRole('heading', {
        level: 1,
        name: 'What’s your mobile number?',
      }),
    ).toBeVisible({ timeout: 30_000 })
    // One page, three steps: the stepper says the resident is on the first of
    // the three answers this office owes — the phone, then the address and
    // consent, then the match.
    await expect(
      residentPage.getByRole('progressbar', { name: 'Progress' }),
    ).toHaveAttribute('aria-valuetext', 'Step 1 of 3')

    // The seat exists, and it is a CivicPanelMembership on this office's panel
    // — not an organization membership. A resident holds no org row at all.
    const panelsResponse = await residentApi.get('/api/v1/resident-join/panels')
    expect(panelsResponse.ok()).toBe(true)
    const { panels } = (await panelsResponse.json()) as {
      panels: { officeSlug: string }[]
    }
    expect(
      panels.some((panel) => panel.officeSlug === official.officeSlug),
      'the join wrote a civic panel seat on this office',
    ).toBe(true)

    const residentOrgs = await residentApi.get('/api/v1/organizations')
    expect(residentOrgs.ok()).toBe(true)
    const { organizations } = (await residentOrgs.json()) as {
      organizations: { slug: string; role: string }[]
    }
    expect(
      organizations.find((org) => org.slug === official.officeSlug),
      'a resident is not an organization member',
    ).toBeUndefined()

    // --- phone verification -----------------------------------------------
    // Clerk verifies the number on the resident's own account; the step then
    // asks gp-api to record Clerk's verified primary. The test number is in
    // the fictional 555-0100 block and Clerk's code is the fixed 424242.
    await verifyResidentPhone(residentPage)

    // --- address + consent ------------------------------------------------
    await expect(
      residentPage.getByRole('heading', {
        level: 1,
        name: 'Where do you live?',
      }),
    ).toBeVisible({ timeout: 30_000 })
    await expect(
      residentPage.getByRole('progressbar', { name: 'Progress' }),
    ).toHaveAttribute('aria-valuetext', 'Step 2 of 3')
    await residentPage
      .locator('#resident-address-line1')
      .fill(voter.address.line1)
    await residentPage.locator('#resident-city').fill(voter.address.city)
    await residentPage.locator('#resident-state').click()
    await residentPage
      .getByRole('option', { name: voter.address.state, exact: true })
      .click()
    await residentPage.locator('#resident-zip').fill(voter.address.zip)
    // Consent was ticked on the join form, so this step asks only for the
    // address.
    await expect(residentPage.getByTestId('resident-consent')).toHaveCount(0)
    await residentPage.getByTestId('resident-address-submit').click()

    // --- the match step ---------------------------------------------------
    // The step is rendered while its match read is in flight. There is no way
    // past it but an answer, or the step moving on by itself.
    await expect(
      residentPage.getByRole('heading', { level: 1, name: 'Is this you?' }),
    ).toBeVisible({ timeout: 30_000 })
    await expect(
      residentPage.getByRole('progressbar', { name: 'Progress' }),
    ).toHaveAttribute('aria-valuetext', 'Step 3 of 3')
    await expect(
      residentPage.getByRole('link', { name: 'Skip for now' }),
    ).toHaveCount(0)
    releaseMatchRequest()

    // The step asks when the read finds a candidate worth showing; nobody to
    // show, or a read that did not finish, moves on by itself to the
    // thank-you screen. Wait for whichever the step really does. Both waits resolve
    // and their loser is swallowed, so nothing is left armed as an unhandled
    // rejection.
    const doneHeading = residentPage.getByRole('heading', {
      level: 1,
      name: 'You’re signed up',
    })
    const rejectButton = residentPage.getByTestId('resident-match-reject')
    const doneReached = expect(doneHeading)
      .toBeVisible({ timeout: 90_000 })
      .then(
        () => 'done',
        () => 'no',
      )
    const stepAsks = expect(rejectButton)
      .toBeEnabled({ timeout: 90_000 })
      .then(
        () => 'asks',
        () => 'no',
      )
    const stepEnding = await Promise.race([doneReached, stepAsks])
    let rejectedCandidate = false
    if (stepEnding === 'asks') {
      await rejectButton.click()
      rejectedCandidate = true
    }

    // --- the thank-you screen ---------------------------------------------
    // Every ending lands here: an answer, nobody found, or a warehouse that
    // did not answer.
    await expect(doneHeading).toBeVisible({ timeout: 120_000 })
    await expect(
      residentPage.getByTestId('resident-done-summary'),
    ).toContainText(voter.address.line1)
    await expect(residentPage.getByTestId('resident-done-share')).toBeVisible()
    for (const step of ['phone', 'address', 'match', 'done']) {
      await analytics.expectEvent('Civic Panel - Sign-up Step Viewed', {
        step,
        officeSlug: official.officeSlug,
      })
    }
    await analytics.expectEvent('Civic Panel - Sign-up Step Completed', {
      step: 'match',
      officeSlug: official.officeSlug,
      matchAnswer: expect.any(String),
    })

    // --- the resident shell ----------------------------------------------
    await residentPage.getByRole('link', { name: 'Done' }).click()
    await residentPage.waitForURL(
      (url) => url.pathname === residentShellUrl(official.officeSlug),
      { timeout: 60_000 },
    )
    await expect(residentPage.getByRole('heading', { level: 1 })).toContainText(
      `signed up with ${official.officialName}`,
      { timeout: 30_000 },
    )
    await expect(residentPage.getByTestId('resident-official')).toHaveText(
      official.officialName,
    )

    // 3. The answers the resident left behind, read back as the resident.
    const profileResponse = await residentApi.get(
      `/api/v1/resident-join/profile?officeSlug=${encodeURIComponent(official.officeSlug)}`,
    )
    expect(profileResponse.ok()).toBe(true)
    const profile = (await profileResponse.json()) as {
      profile: ResidentProfile | null
      phone: { number: string; verifiedAt: string } | null
    }
    expect(profile.profile).toMatchObject({
      addressLine1: voter.address.line1,
      city: voter.address.city,
      state: voter.address.state,
      zip: voter.address.zip,
      consentVersion: RESIDENT_CONSENT_VERSION,
      addressLine2: null,
    })
    // Stamped server-side on this office's panel seat: a client cannot supply
    // its own consent time.
    expect(profile.profile?.consentAcceptedAt).toBeTruthy()
    // The phone Clerk verified is on the account. A number typed at sign-up
    // would have no verified stamp and would read back as null here.
    expect(profile.phone?.number).toMatch(/^\+1[2-9]\d{9}$/)
    expect(profile.phone?.verifiedAt).toBeTruthy()

    // 4. The match's own write, only where the step really asked.
    //
    // Clicking "That's not me" is the only answer that records
    // `residentPersonId`, and it needs a candidate to have been shown — so this
    // runs only on the branch where the warehouse produced one. On an
    // unreachable warehouse the step forwards on without ever asking, and no
    // assertion about a candidate is made. Where it does ask, the read-back has
    // to say `settled` with an id, which fails if the answer never reached the
    // route.
    if (rejectedCandidate) {
      const settledResponse = await residentApi.post(
        '/api/v1/resident-join/match',
        { data: { officeSlug: official.officeSlug } },
      )
      expect(settledResponse.ok()).toBe(true)
      const settled = (await settledResponse.json()) as {
        outcome: string
        residentPersonId: string | null
      }
      expect(
        settled.outcome,
        'the rejected candidate settled the resident',
      ).toBe('settled')
      expect(
        settled.residentPersonId,
        'the reject recorded a person for the resident',
      ).toBeTruthy()
    }

    // 5. NOT asserted: `sources` provenance.
    //
    // `sourcesFor` never 404s — it reads the person's upload rows, finds none,
    // and answers the no-rows fallback — so with the resident layer off it says
    // `constituent_file` for the resident, for a random real person, AND for an
    // id that exists nowhere. Measured, not assumed: a fabricated uuidv7
    // answered `200 { kind: 'constituent_file' }` on a local stack and on a
    // preview with a live warehouse, and so did a real district person.
    //
    // That makes every assertion available here unable to fail: the resident's
    // own answer is a constant, and comparing it against a fabricated id's
    // answer compares two constants. Asserting either would look like coverage
    // while proving nothing, so neither is here. The provenance claim waits on
    // `hasResidentLayer`, so it lives in the fixme below with the warehouse
    // read that flips on the same switch.

    // 6. The people read's source vocabulary for this office.
    //
    // `residentSignup` is the one source value Serve may filter on: the filter
    // is accepted where the Win-only values are refused. The refusal is the
    // assertion that holds everywhere, because it is decided before any read.
    const imported = await official.client.post(
      '/v1/contacts/count',
      { source: ['imported'] },
      { validateStatus: () => true },
    )
    expect(imported.status, 'Serve is refused the Win-only source values').toBe(
      400,
    )

    const residents = await official.client.post(
      '/v1/contacts/count',
      { source: ['residentSignup'] },
      { validateStatus: () => true },
    )
    // `POST /v1/contacts/count` has no `@HttpCode`, so success is Nest's 201.
    // The one status that must never appear is 400: that is the guard refusing
    // the value itself, which is Win's answer for `imported` above and not
    // Serve's for its own value.
    expect(
      residents.status,
      'Serve accepts its own source value; only the warehouse can fail the read',
    ).not.toBe(400)

    if (residents.status >= 200 && residents.status < 300) {
      // What the count is depends on whether this environment's read can see
      // the resident at all. A PR preview's database is unreachable by
      // Databricks and `PEOPLE_DBX_RESIDENT_LAYER` is off there, so the read
      // returns nobody (`{ count: 0 }`); dev has the layer on and a reachable
      // warehouse, so the resident is counted. The dev-only test below owns
      // the positive assertion; here keep the flag-off answer a real one, so a
      // preview that somehow claimed the resident it cannot see fails.
      const host = new URL(test.info().project.use.baseURL ?? '').hostname
      if (host === 'dev.goodparty.org') {
        expect(typeof residents.data.count).toBe('number')
      } else {
        expect(
          residents.data.count,
          'a preview cannot see its own resident in the read',
        ).toBe(0)
      }
    } else {
      // The only other honest outcome: the filter was accepted and this
      // environment's warehouse could not be reached (a local box with no
      // Databricks credentials). That is an environment fact, not a refusal of
      // the value — which the `not.toBe(400)` above already separated.
      expect(
        residents.status,
        'accepted, but the read could not reach a warehouse',
      ).toBe(502)
      expect(residents.data?.errorCode).toBe('VOTER_DATA_UNREACHABLE')
    }
  } finally {
    releaseJoinRequest()
    releaseMatchRequest()
    await residentContext.close()
  }
})

/**
 * The assertion the flow is for: once a resident is signed up for an office and
 * the match step's explicit reject writes `residentPersonId`, the people read
 * returns them with `ContactSource = 'residentSignup'` and `isNewContact` true.
 *
 * The minted id is what makes those two the same fact: `source` says where the
 * record was created (`l2` is the voter file, `imported` a contact upload,
 * `residentSignup` a panel sign-up) and `isNewContact` is derived from it — a
 * person the file does not hold. A resident the file DOES hold would read `l2`
 * and `isNewContact` false.
 *
 * The matched case (a confirm) is its own `@dev-only` test below: confirming
 * binds the real voter when the candidate is the unique name match and the
 * resident's Clerk-verified phone agrees with the file's number for them, and
 * reject mints a fresh uuid rather than binding to the candidate.
 *
 * `@dev-only` because a PR preview writes its data to its own `gpdb_pr_<n>`
 * database, which Databricks cannot reach, so a preview's read can never see
 * the resident it just created. The release train's post-merge run against
 * dev (and this spec run locally against dev) is the only place the resident
 * is visible in the read.
 *
 * It fails loudly if the resident is not visible: the positive assertion is
 * the point, not a skipped branch.
 */
test('a warehouse read of the office’s people returns the resident as a new contact they signed up themselves @dev-only', async ({
  page,
  browser,
}) => {
  test.setTimeout(10 * 60 * 1000)

  // A resident who exists as an L2 voter in the office's district, so the
  // match step can show a candidate; rejecting it writes `residentPersonId`.
  const official = await seedPanelOfficial({ page })
  const voter = await seedResidentAddress(official.client, RESIDENT_OFFICE_RACE)
  if (!voter.fromDistrict) {
    throw new Error(
      'The people read could not be read for this district, so the resident ' +
        'cannot be matched and the provenance assertion cannot run.',
    )
  }
  const form = residentFormData({
    firstName: voter.firstName,
    lastName: voter.lastName,
  })

  const baseURL = test.info().project.use.baseURL
  if (!baseURL) throw new Error('BASE_URL is not set')
  const residentContext = await browser.newContext({
    storageState: test.info().project.use.storageState,
    baseURL,
    userAgent: test.info().project.use.userAgent,
    serviceWorkers: 'block',
  })
  const residentApi = residentContext.request
  const residentPage = await residentContext.newPage()

  try {
    await setupClerkTestingToken({ page: residentPage })
    await residentContext.addCookies([
      { name: 'cookiesAccepted', value: 'true', url: baseURL },
    ])

    await residentPage.goto(residentJoinUrl(official.officeSlug))
    await residentPage.getByTestId('join-start').click()
    await residentPage.getByTestId('join-form').waitFor()
    await residentPage.locator('input[name=firstName]').fill(form.firstName)
    await residentPage.locator('input[name=lastName]').fill(form.lastName)
    await residentPage.locator('input[name=emailAddress]').fill(form.email)
    await residentPage.getByTestId('join-terms').click()
    await residentPage.getByTestId('join-submit').click()

    const codeInput = residentPage.getByTestId('join-otp-input')
    const askedForCode = await codeInput
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(() => true)
      .catch(() => false)
    if (askedForCode) {
      await codeInput.fill('424242')
      await residentPage.getByTestId('join-verify-submit').click()
    }

    await residentPage.waitForURL(
      `**${residentSetupUrl(official.officeSlug)}`,
      {
        timeout: 90_000,
      },
    )

    // The phone step is the one answer this test cannot make over the API:
    // Clerk owns the verification, and the only way to prove the number is the
    // resident's is to verify it on their signed-in Clerk account. So the step
    // runs through the UI; everything after it stays API-driven.
    const phone = await verifyResidentPhone(residentPage)

    const profileResponse = await residentApi.put(
      '/api/v1/resident-join/profile',
      {
        data: {
          officeSlug: official.officeSlug,
          addressLine1: voter.address.line1,
          addressLine2: null,
          city: voter.address.city,
          state: voter.address.state,
          zip: voter.address.zip,
          consentVersion: RESIDENT_CONSENT_VERSION,
        },
      },
    )
    expect(profileResponse.ok()).toBe(true)

    // Run the match, then reject the candidate it shows so `residentPersonId`
    // is recorded. No candidate means no id was ever written and the resident
    // cannot appear in the read, so that is a failure here, not a quiet pass.
    const match = await residentApi.post('/api/v1/resident-join/match', {
      data: { officeSlug: official.officeSlug },
    })
    expect(match.ok()).toBe(true)
    const matchBody = (await match.json()) as { outcome: string }
    if (
      matchBody.outcome !== 'verified' &&
      matchBody.outcome !== 'needs_confirmation'
    ) {
      throw new Error(
        `Resident match ended ${matchBody.outcome} with no candidate to ` +
          'reject, so residentPersonId was never recorded and the provenance ' +
          'assertion cannot run.',
      )
    }
    const rejected = await residentApi.post('/api/v1/resident-join/match', {
      data: { officeSlug: official.officeSlug, decision: 'reject' },
    })
    expect(rejected.ok()).toBe(true)
    const rejectedBody = (await rejected.json()) as {
      outcome: string
      residentPersonId: string | null
    }
    // A FIRST reject mints the id and answers `new`; `settled` is the repeat
    // answer, once the column is already set.
    expect(rejectedBody.outcome).toBe('new')
    expect(rejectedBody.residentPersonId).toBeTruthy()

    // Asking again is the idempotent read: the same id, and the step is done.
    const again = await residentApi.post('/api/v1/resident-join/match', {
      data: { officeSlug: official.officeSlug, decision: 'reject' },
    })
    expect(again.ok()).toBe(true)
    const againBody = (await again.json()) as {
      outcome: string
      residentPersonId: string | null
    }
    expect(againBody.outcome).toBe('settled')
    expect(againBody.residentPersonId).toBe(rejectedBody.residentPersonId)

    // The people read for the office, under the residentSignup source filter,
    // counts the resident, and reads them back by the id the match just
    // recorded. Wrapped in `eventually` because the federated read can lag the
    // Postgres write the sign-up just committed behind it.
    const residentName = `${voter.firstName} ${voter.lastName}`
    const residentPersonId = rejectedBody.residentPersonId!
    await eventually(
      { that: 'the office’s people read returns the resident', retries: 10 },
      async () => {
        const countResponse = await official.client.post<{ count: number }>(
          '/v1/contacts/count',
          { source: ['residentSignup'] },
          { validateStatus: () => true },
        )
        expect(countResponse.status).toBe(201)
        expect(
          countResponse.data.count,
          'the resident is visible to the office’s residentSignup source filter',
        ).toBeGreaterThanOrEqual(1)

        // Not by a surname search: the voter is whichever district voter the
        // seed found, a common surname's rows can land past the first page,
        // and a flake here gates the release train. The id is the one thing
        // that cannot miss.
        //
        // `isNewContact` is derived from the source, so the person the file
        // does not hold is a new contact.
        const residentRead = await official.client.get<{
          source?: string
          firstName?: string | null
          isNewContact?: boolean
          cellPhone?: string | null
        }>(`/v1/contacts/${residentPersonId}`, {
          validateStatus: () => true,
        })
        expect(residentRead.status).toBe(200)
        expect(
          residentRead.data.source,
          'the resident appears in the people read with ContactSource residentSignup',
        ).toBe('residentSignup')
        expect(
          residentRead.data.isNewContact,
          'a resident we minted the id for is a new contact',
        ).toBe(true)
        expect(residentRead.data.firstName).toBe(voter.firstName)
        // The phone Clerk verified is folded into the unified view as the
        // resident's cell, at top precedence. This is the assertion a preview
        // cannot make: its database is unreachable by Databricks, so the read
        // only ever sees a resident on dev.
        expect(
          residentRead.data.cellPhone,
          'the resident’s verified phone is their cell in the unified view',
        ).toBe(formattedCellPhone(phone))
      },
    )

    // Once the API can see them, the official's own UI must find the resident
    // and show the record the sign-up produced. Contacts is org-scoped through
    // the cookie, and `seedPanelOfficial` leaves the campaign org selected, so
    // the browser is pointed at the office's org first.
    await page.context().addCookies([
      {
        name: 'organization-slug',
        value: official.officeSlug,
        domain: new URL(baseURL).hostname,
        path: '/',
        sameSite: 'Lax',
      },
    ])
    await setFlagOverrides(page, {
      [RESIDENT_SIGN_UP_FLAG]: 'on',
      'serve-citizen-panels': 'on',
    })
    await gotoCrmContacts(page)
    // The minted id is what the typeahead disambiguates on, so a namesake can
    // never satisfy the search for the resident.
    const panel = await openPersonViaTypeahead(page, {
      id: residentPersonId,
      firstName: voter.firstName,
      lastName: voter.lastName,
      nameSuffix: null,
      age: null,
      gender: null,
      homeowner: null,
      cellPhone: null,
    })
    await expect(
      panel.getByRole('heading', { name: residentName, exact: true }),
    ).toBeVisible()
    // `RESIDENT_SIGNUP_LABEL` in importContactsCopy.ts, on the record because
    // `source === 'residentSignup'`.
    await expect(
      panel.getByText('Signed up themselves', { exact: true }),
    ).toBeVisible()
    // `CivicPanelRow` renders only for a Serve org with the flag on, and it is
    // ON: the match minted the resident's person id and seeded the panel
    // status on the server. Without that the record reads `left` from
    // `contact_current_status` and the switch is unchecked.
    const panelSwitch = panel.getByRole('switch', {
      name: 'On your civic panel',
    })
    await expect(panelSwitch).toBeVisible()
    await expect(panelSwitch).toHaveAttribute('aria-checked', 'true')
  } finally {
    await residentContext.close()
  }
})

/**
 * The resident confirms their own voter-file match, and the office's contacts
 * reads show the voter's record with the resident's answers folded in.
 *
 * This is the assertion the whole resident sign-up is for. A reject (the test
 * above) mints a fresh id and makes the resident a net-new contact; a confirm
 * binds the REAL voter's person id, so the person the office already has in
 * its voter file is the one they reach — with the email and the phone the
 * resident supplied layered on top. That only happens when the candidate is
 * the unique name match and the resident's Clerk-verified phone AGREES with the
 * file's number for that voter.
 *
 * The fictional `555-01xx` number a sign-up states use can never equal a real
 * voter's, and a real number would send a real SMS. So the test attaches the
 * voter's own L2 number to the resident's Clerk account through the Backend
 * API, which accepts it already verified with no code handshake, and then
 * posts the app's own phone route — the same path a resident's verified number
 * takes.
 *
 * `@dev-only` for the same reason as the other read-side tests: the people read
 * reaches dev's Postgres through the federated join, which a PR preview's own
 * database cannot feed.
 *
 * The `finally` frees the resident, and with it the claimed `@unique`
 * `residentPersonId`. A failed run that left it bound would collide with the
 * next run's seed of the same voter.
 */
test('a resident who confirms their match is bound to the real voter, and the office’s contacts read shows their record @dev-only', async ({
  page,
  browser,
}) => {
  test.setTimeout(10 * 60 * 1000)

  const official = await seedPanelOfficial({ page })
  // A voter WITH a cell phone in the L2 shape: the confirm gate needs the
  // resident's verified phone to agree with this exact string.
  const voter = await seedResidentAddress(
    official.client,
    RESIDENT_OFFICE_RACE,
    {
      requireCellPhone: true,
      phoneTaken: clerkPhoneIsTaken,
    },
  )
  if (!voter.fromDistrict || !voter.cellPhone) {
    throw new Error(
      'The people read returned no voter with a cell phone in this district, ' +
        'so the resident cannot be confirmed and the assertion cannot run.',
    )
  }
  const form = residentFormData({
    firstName: voter.firstName,
    lastName: voter.lastName,
  })

  const baseURL = test.info().project.use.baseURL
  if (!baseURL) throw new Error('BASE_URL is not set')
  const residentContext = await browser.newContext({
    storageState: test.info().project.use.storageState,
    baseURL,
    userAgent: test.info().project.use.userAgent,
    serviceWorkers: 'block',
  })
  const residentApi = residentContext.request
  const residentPage = await residentContext.newPage()

  try {
    await setupClerkTestingToken({ page: residentPage })
    await residentContext.addCookies([
      { name: 'cookiesAccepted', value: 'true', url: baseURL },
    ])

    // The resident signs up through the office's own link, named after the
    // voter so the match has somebody to offer.
    await residentPage.goto(residentJoinUrl(official.officeSlug))
    await residentPage.getByTestId('join-start').click()
    await residentPage.getByTestId('join-form').waitFor()
    await residentPage.locator('input[name=firstName]').fill(form.firstName)
    await residentPage.locator('input[name=lastName]').fill(form.lastName)
    await residentPage.locator('input[name=emailAddress]').fill(form.email)
    await residentPage.getByTestId('join-terms').click()
    await residentPage.getByTestId('join-submit').click()

    const codeInput = residentPage.getByTestId('join-otp-input')
    const askedForCode = await codeInput
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(() => true)
      .catch(() => false)
    if (askedForCode) {
      await codeInput.fill(CLERK_TEST_OTP_CODE)
      await residentPage.getByTestId('join-verify-submit').click()
    }

    // The seat, the phone, the address+consent and the match are all done over
    // the app's own routes; the confirm itself is then driven through the UI so
    // the button the resident actually sees is what is exercised.
    await residentPage.waitForURL(
      `**${residentSetupUrl(official.officeSlug)}`,
      { timeout: 90_000 },
    )

    // The resident's Clerk account gets the VOTER'S number, already verified.
    await attachVerifiedResidentPhone(
      residentApi,
      await residentClerkUserId(residentPage),
      official.officeSlug,
      voter.cellPhone,
    )

    const profileResponse = await residentApi.put(
      '/api/v1/resident-join/profile',
      {
        data: {
          officeSlug: official.officeSlug,
          addressLine1: voter.address.line1,
          addressLine2: null,
          city: voter.address.city,
          state: voter.address.state,
          zip: voter.address.zip,
          consentVersion: RESIDENT_CONSENT_VERSION,
        },
      },
    )
    expect(profileResponse.ok()).toBe(true)

    // The phone is verified and consent is given, so the setup page starts at
    // the match step. "Yes, that's me" is offered only if the match marked the
    // candidate confirmable — i.e. the phone AGREED with the file's number.
    await residentPage.goto(residentSetupUrl(official.officeSlug))
    const confirmButton = residentPage.getByTestId('resident-match-confirm')
    await expect(
      confirmButton,
      'the verified phone agreeing made the candidate confirmable',
    ).toBeVisible({ timeout: 60_000 })
    await expect(confirmButton).toBeEnabled()
    await confirmButton.click()
    await expect(
      residentPage.getByRole('heading', { level: 1, name: 'You’re signed up' }),
    ).toBeVisible({ timeout: 90_000 })

    // The match is now settled on the real voter: the resident's own session
    // answers `settled` with the voter's id, not a minted uuid.
    const settled = await residentApi.post('/api/v1/resident-join/match', {
      data: { officeSlug: official.officeSlug },
    })
    expect(settled.ok()).toBe(true)
    const settledBody = (await settled.json()) as {
      outcome: string
      residentPersonId: string | null
    }
    expect(settledBody.outcome).toBe('settled')
    expect(
      settledBody.residentPersonId,
      'confirming bound the resident to the real voter, not to a new person',
    ).toBe(voter.id)

    // The office's own contacts read now returns that SAME person, as the voter
    // they were (not a net-new residentSignedUp contact), with the resident's
    // email and verified phone folded in on top. Wrapped in `eventually`
    // because the federated read lags the Postgres write behind it.
    await eventually(
      {
        that: 'the office’s contacts read returns the matched voter with the resident’s answers',
        retries: 10,
      },
      async () => {
        const read = await official.client.get<{
          source?: string
          firstName?: string | null
          isNewContact?: boolean
          email?: string | null
          cellPhone?: string | null
        }>(`/v1/contacts/${voter.id}`, { validateStatus: () => true })
        expect(read.status).toBe(200)
        expect(
          read.data.source,
          'a confirmed resident is the voter the file already held, so ContactSource is l2',
        ).toBe('l2')
        expect(
          read.data.isNewContact,
          'the matched voter is not a new contact',
        ).toBe(false)
        expect(
          read.data.email,
          'the resident’s sign-up email is folded onto the voter’s record',
        ).toBe(form.email.toLowerCase())
        expect(
          read.data.cellPhone,
          'the resident’s verified phone is folded onto the voter’s record',
        ).toBe(formattedCellPhone(voter.cellPhone!))
      },
    )

    // The typeahead the official actually uses finds the voter: the CRM’s own
    // "first last" search, kept to 8 hits.
    const searched = await official.client.get<{
      people: Array<{ id: string }>
    }>('/v1/contacts', {
      params: {
        search: `${voter.firstName} ${voter.lastName}`,
        resultsPerPage: 8,
      },
    })
    expect(
      searched.data.people.some((person) => person.id === voter.id),
      'the confirmed voter shows up in the official’s typeahead search',
    ).toBe(true)
  } finally {
    // Free the claimed voter id before the context goes away: the resident row
    // is a test user, but its `residentPersonId` is a REAL voter id and is
    // `@unique`, so a leftover would collide with the next run.
    await official.client
      .delete('/v1/test-fixtures/users', {
        data: { emails: [form.email] },
      })
      .catch(() => undefined)
    await residentContext.close()
  }
})

// Nobody to show mints the resident their own id, exactly as an explicit
// reject does: the resident gave their name and address, the file holds
// somebody worth offering to nobody, and leaving the column null would leave
// them with no person at all. `@dev-only` for the same reason as the other
// read-side test: the office's people read (and the CRM lookup) reads dev's
// Postgres through the federated join, which a PR preview's own database
// cannot reach.
test('a resident the voter file cannot match still gets a person, and is on the panel @dev-only', async ({
  page,
  browser,
}) => {
  test.setTimeout(10 * 60 * 1000)

  const official = await seedPanelOfficial({ page })

  // A name nobody in the district shares: an invented surname, and a first
  // name with no namesake in the file either. The resident is a real address
  // in the district (so the address predicate matches the district scope),
  // but nobody to show for the name.
  const token = uniqueToken()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
  const coined = token.replace(
    /\d/g,
    (digit) => 'abcdefghij'[Number(digit)] ?? 'a',
  )
  const lastName = `Zzyq${coined}`
  const firstName = `Qx${coined.slice(0, 6)}`
  const form = residentFormData({ firstName, lastName })
  const voter = await seedResidentAddress(official.client, RESIDENT_OFFICE_RACE)
  if (!voter.fromDistrict) {
    throw new Error(
      'The people read could not be read for this district, so the resident ' +
        'cannot be matched and the assertion cannot run.',
    )
  }

  const baseURL = test.info().project.use.baseURL
  if (!baseURL) throw new Error('BASE_URL is not set')
  const residentContext = await browser.newContext({
    storageState: test.info().project.use.storageState,
    baseURL,
    userAgent: test.info().project.use.userAgent,
    serviceWorkers: 'block',
  })
  const residentApi = residentContext.request
  const residentPage = await residentContext.newPage()

  try {
    await setupClerkTestingToken({ page: residentPage })
    await residentContext.addCookies([
      { name: 'cookiesAccepted', value: 'true', url: baseURL },
    ])

    await residentPage.goto(residentJoinUrl(official.officeSlug))
    await residentPage.getByTestId('join-start').click()
    await residentPage.getByTestId('join-form').waitFor()
    await residentPage.locator('input[name=firstName]').fill(form.firstName)
    await residentPage.locator('input[name=lastName]').fill(form.lastName)
    await residentPage.locator('input[name=emailAddress]').fill(form.email)
    await residentPage.getByTestId('join-terms').click()
    await residentPage.getByTestId('join-submit').click()

    const codeInput = residentPage.getByTestId('join-otp-input')
    const askedForCode = await codeInput
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(() => true)
      .catch(() => false)
    if (askedForCode) {
      await codeInput.fill(CLERK_TEST_OTP_CODE)
      await residentPage.getByTestId('join-verify-submit').click()
    }

    await residentPage.waitForURL(
      `**${residentSetupUrl(official.officeSlug)}`,
      { timeout: 90_000 },
    )

    const profileResponse = await residentApi.put(
      '/api/v1/resident-join/profile',
      {
        data: {
          officeSlug: official.officeSlug,
          addressLine1: voter.address.line1,
          addressLine2: null,
          city: voter.address.city,
          state: voter.address.state,
          zip: voter.address.zip,
          consentVersion: RESIDENT_CONSENT_VERSION,
        },
      },
    )
    expect(profileResponse.ok()).toBe(true)

    // The match finds nobody for the coined name, and that is an ending: the
    // route mints the resident their own id rather than leaving them with none.
    const match = await residentApi.post('/api/v1/resident-join/match', {
      data: { officeSlug: official.officeSlug },
    })
    expect(match.ok()).toBe(true)
    const matchBody = (await match.json()) as {
      outcome: string
      residentPersonId: string | null
    }
    expect(matchBody.outcome).toBe('new')
    expect(matchBody.residentPersonId).toBeTruthy()

    // The match itself seeded the resident onto the panel's contact status —
    // the one the official's CRM reads — so no second call is needed and a
    // dropped follow-up cannot leave them off it.
    const residentPersonId = matchBody.residentPersonId!
    const residentName = `${firstName} ${lastName}`
    await eventually(
      {
        that: 'the office’s people read returns the unmatched resident',
        retries: 10,
      },
      async () => {
        const residentRead = await official.client.get<{
          firstName?: string | null
          source?: string
          isNewContact?: boolean
        }>(`/v1/contacts/${residentPersonId}`, {
          validateStatus: () => true,
        })
        expect(residentRead.status).toBe(200)
        expect(residentRead.data.firstName).toBe(firstName)
        expect(residentRead.data.source).toBe('residentSignup')
      },
    )

    // The official's own CRM finds them and the record says they are on the
    // panel, not left.
    await page.context().addCookies([
      {
        name: 'organization-slug',
        value: official.officeSlug,
        domain: new URL(baseURL).hostname,
        path: '/',
        sameSite: 'Lax',
      },
    ])
    await setFlagOverrides(page, {
      [RESIDENT_SIGN_UP_FLAG]: 'on',
      'serve-citizen-panels': 'on',
    })
    await gotoCrmContacts(page)
    const record = await openPersonViaTypeahead(page, {
      id: residentPersonId,
      firstName,
      lastName,
      nameSuffix: null,
      age: null,
      gender: null,
      homeowner: null,
      cellPhone: null,
    })
    await expect(
      record.getByRole('heading', { name: residentName, exact: true }),
    ).toBeVisible()
    await expect(
      record.getByRole('switch', { name: 'On your civic panel' }),
    ).toHaveAttribute('aria-checked', 'true')
  } finally {
    await residentContext.close()
  }
})
