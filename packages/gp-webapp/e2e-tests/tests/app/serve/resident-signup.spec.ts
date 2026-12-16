import { expect, test } from 'src/fixtures/test'
import { blockSlowScripts } from 'src/helpers/navigation.helper'
import {
  RESIDENT_CONSENT_VERSION,
  RESIDENT_OFFICE_RACE,
  residentFormData,
  residentJoinUrl,
  residentSetupUrl,
  residentShellUrl,
  seedPanelOfficial,
  seedResidentAddress,
} from 'src/helpers/resident.helper'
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
 * The title deliberately says *holds their record*, not *sees where they came
 * from*. The office cannot see provenance yet — the resident layer is off — and
 * a title that claimed otherwise would be describing the `test.fixme` at the
 * bottom rather than this test.
 *
 * **What is asserted for real here, and can actually fail:**
 *
 * - the office's link resolves, and opening it joins nobody — the sign-up's own
 *   `POST /v1/resident-join` is held in flight until the resident's seat is
 *   shown to be absent, so the seat is the POST's and not the page's,
 * - Join → Clerk sign-up (with the email-code step handled if it appears) →
 *   `POST /v1/resident-join` → the `/resident/setup/<officeSlug>` stepper: the
 *   address + consent step, then the match step → the resident shell,
 * - the seat the POST writes is a `CivicPanelMembership` on that office's panel
 *   (`GET /v1/resident-join/panels` names the office) and NOT an
 *   organization membership (`GET /v1/organizations` does not),
 * - `PUT /v1/resident-join/profile` stores the address as components and stamps
 *   `consentAcceptedAt` on that panel seat server-side — read back by the
 *   resident's own session,
 * - the shell names this official, which `seedPanelOfficial` refuses to proceed
 *   without,
 * - `source: ['residentSignup']` is a legal filter for this office (never a 400)
 *   and with the layer off it answers `count: 0`, while the Win-only source
 *   values are refused for it,
 * - when the match step asks (a reachable warehouse can really show a
 *   candidate), the resident rejects it and the route records
 *   `residentPersonId`, read back as `settled`. When it does not ask, that
 *   assertion is not made — nothing is asserted about a candidate that was
 *   never shown.
 *
 * **What is NOT asserted, and why:** provenance, in either of its two forms.
 * `PEOPLE_DBX_RESIDENT_LAYER` is `false` in every environment, so
 * `contactOverlayTable` never names the `contact_source` column the
 * `gp_api_contact_overlay` view does not have, and `sourcesFor` will not claim
 * `resident_signup` either (`hasResidentLayer` gates it). Measured: `sources`
 * answers `constituent_file` for the resident, for a real district person, and
 * for an id that exists nowhere — so no assertion available from that endpoint
 * could fail. Both provenance forms flip on that one switch, so both live in the
 * `test.fixme()` at the bottom, which names the exact switch and dbt change.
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
    await residentPage.locator('input[name=password]').fill(form.password)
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

    // --- the onboarding stepper, at the address + consent step -------------
    await residentPage.waitForURL(
      `**${residentSetupUrl(official.officeSlug)}`,
      { timeout: 90_000 },
    )
    await expect(
      residentPage.getByRole('heading', {
        level: 1,
        name: 'Where do you live?',
      }),
    ).toBeVisible({ timeout: 30_000 })
    // One page, two steps: the stepper says the resident is on the first of
    // the two answers this office owes — the address and consent, then the
    // match.
    await expect(
      residentPage.getByRole('progressbar', { name: 'Progress' }),
    ).toHaveAttribute('aria-valuetext', 'Step 1 of 2')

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

    // --- address + consent ------------------------------------------------
    await residentPage
      .locator('#resident-address-line1')
      .fill(voter.address.line1)
    await residentPage.locator('#resident-city').fill(voter.address.city)
    await residentPage.locator('#resident-state').click()
    await residentPage
      .getByRole('option', { name: voter.address.state, exact: true })
      .click()
    await residentPage.locator('#resident-zip').fill(voter.address.zip)
    await residentPage.getByTestId('resident-consent').click()
    await residentPage.getByTestId('resident-address-submit').click()

    // --- the match step ---------------------------------------------------
    // The step is rendered while its match read is in flight, and offers the
    // resident a way on without waiting for it.
    await expect(
      residentPage.getByRole('heading', { level: 1, name: 'Is this you?' }),
    ).toBeVisible({ timeout: 30_000 })
    await expect(
      residentPage.getByRole('progressbar', { name: 'Progress' }),
    ).toHaveAttribute('aria-valuetext', 'Step 2 of 2')
    await expect(
      residentPage.getByRole('link', { name: 'Skip for now' }),
    ).toBeVisible()
    releaseMatchRequest()

    // `verified` and `needs_confirmation` are the two outcomes that STAY on this
    // step: the resident has to answer, and `ResidentMatchStep` only forwards
    // on its own for the other three (`new`, `unavailable`, `settled`). So the
    // step is answered here when it asks, and passes through when it does not.
    // Both branches are real: a run with a reachable warehouse and a resident
    // named after a real voter gets a candidate and waits; a run without one
    // forwards on by itself.
    // Wait for whichever the step really does: forward on by itself, or hold
    // with an enabled answer button. Both waits resolve and their loser is
    // swallowed, so nothing is left armed as an unhandled rejection.
    const rejectButton = residentPage.getByTestId('resident-match-reject')
    const shellReached = residentPage
      .waitForURL(
        (url) => url.pathname === residentShellUrl(official.officeSlug),
        { timeout: 90_000 },
      )
      .then(
        () => 'shell',
        () => 'no',
      )
    const stepAsks = expect(rejectButton)
      .toBeEnabled({ timeout: 90_000 })
      .then(
        () => 'asks',
        () => 'no',
      )
    const stepEnding = await Promise.race([shellReached, stepAsks])
    let rejectedCandidate = false
    if (stepEnding === 'asks') {
      await rejectButton.click()
      rejectedCandidate = true
    }

    // --- the resident shell ----------------------------------------------
    // Every ending lands here: a rejected candidate, nobody found, or a
    // warehouse that did not answer.
    await residentPage.waitForURL(
      (url) => url.pathname === residentShellUrl(official.officeSlug),
      { timeout: 120_000 },
    )
    await expect(residentPage.getByRole('heading', { level: 1 })).toContainText(
      official.officialName,
      { timeout: 30_000 },
    )
    await expect(residentPage.getByRole('link', { name: 'Done' })).toBeVisible()

    // 3. The answers the resident left behind, read back as the resident.
    const profileResponse = await residentApi.get(
      `/api/v1/resident-join/profile?officeSlug=${encodeURIComponent(official.officeSlug)}`,
    )
    expect(profileResponse.ok()).toBe(true)
    const profile = (await profileResponse.json()) as {
      profile: ResidentProfile | null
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
      // What the flag-off behaviour actually is, stated rather than assumed:
      // this office has no imported contacts, so it has no overlay, and
      // `buildSourceFilter` compiles `residentSignup` to `FALSE` without one
      // (peopleDb AGENTS.md: "`imported` and `residentSignup` alone are FALSE
      // (nobody, not an error)"). The resident exists in Postgres and the read
      // still returns nobody, because the warehouse has not been told about
      // them yet — exactly what `PEOPLE_DBX_RESIDENT_LAYER` being off means,
      // and it must not change silently. Verified against a preview whose
      // gp-api has a live warehouse: `{ count: 0 }`.
      expect(
        residents.data.count,
        'with the resident layer off, the resident is not in the read yet',
      ).toBe(0)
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
 * The assertion the flow is for, waiting on one thing that is not in this repo.
 *
 * `test.fixme` rather than `test.skip`: it is reported as "skipped (fixme)", so
 * a green run never reads as though this passed, and un-skipping it while the
 * blocker still stands fails loudly instead of quietly passing.
 *
 * **The exact blocker:** the `gp_api_contact_overlay` view
 * (`gp_api_contact_overlay_dev` on dev and previews) has no `contact_source`
 * column. `contactOverlayTable`
 * (`packages/gp-api/src/peopleDb/databricks/databricksVoterSql.util.ts`) reads
 * one only when `district.dataset.residentLayer` is true, and
 * `PeopleDatasetService.hasResidentLayer` returns false unless
 * `PEOPLE_DBX_RESIDENT_LAYER === 'true'` and the office holds a
 * `CivicPanelMembership` whose user carries a `residentPersonId`. That variable
 * is hardcoded `'false'` for every environment in
 * `packages/gp-api/deploy/index.ts`, because naming a column the view lacks
 * fails the whole statement — so the code lands ahead of the view and the
 * switch turns it on.
 *
 * **What turns it on:** gp-data-platform lands the resident layer on that view
 * — union the office's `civic_panel_membership` rows in by the panel's
 * `managed_civic_panel.organization_slug` and `user.resident_person_id`, set
 * `contact_source = 'resident_signup'` for them, keep `is_new` false for a
 * resident, and fold several residents of one office into one row per `id` —
 * and then `PEOPLE_DBX_RESIDENT_LAYER` flips to `'true'` for that environment.
 * The shape is spelled out in
 * `docs/adr/2026-12-12-residents-join-the-people-read-as-their-own-provenance.md`.
 *
 * **Until then**, the assertions in the test above are the strongest true thing
 * the suite can reach: the panel seat exists (`GET /v1/resident-join/panels`,
 * and no organization membership), the profile read back by the resident's own
 * session matches the address they typed with a server-stamped consent, the
 * shell names the official, the match step both renders and — when it asks —
 * records `residentPersonId` on a reject, and the read's `residentSignup`
 * filter is accepted where the Win-only values are refused and answers
 * `count: 0`.
 *
 * What is missing is provenance in both forms: a warehouse read returning the
 * resident with `ContactSource` `residentSignup`, and `sources` calling their
 * address the sign-up's. Both flip on the same switch, so this one test covers
 * both.
 *
 * This body itself performs no read. It throws, so that removing `fixme` fails
 * at once with the reason rather than passing on an empty function. Writing the
 * real assertion means replacing the throw.
 */
test.fixme('a warehouse read of the office’s people returns the resident with ContactSource residentSignup', async () => {
  // `fixme` means this body does not run today, so it is skipped and reported
  // as "skipped (fixme)". The throw is for the day someone removes `fixme.`:
  // without it this body is two comments, Playwright runs it, and it reports a
  // PASS — which would be a lie, because nothing below asserts anything.
  //
  // So un-skipping this before the blocker clears fails immediately, with the
  // reason and the way out, instead of quietly going green. Deleting the throw
  // is the point at which somebody has written the real assertions.
  throw new Error(
    'Resident provenance is not assertable yet: PEOPLE_DBX_RESIDENT_LAYER is ' +
      'false in every environment and gp_api_contact_overlay has no ' +
      'contact_source column, so both a residentSignup people read and the ' +
      'per-field resident_signup claim would fail at the warehouse. Replace ' +
      'this body with the warehouse assertion when that column lands — see the ' +
      'comment above for the exact dbt shape — rather than removing the throw.',
  )
})
