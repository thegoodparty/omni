import { expect, test } from 'src/fixtures/test'
import { blockSlowScripts } from 'src/helpers/navigation.helper'
import {
  RESIDENT_CONSENT_VERSION,
  RESIDENT_OFFICE_RACE,
  residentFormData,
  residentJoinUrl,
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
 * - the office's link resolves, and opening it joins nobody,
 * - Join → Clerk sign-up (with the email-code step handled if it appears) →
 *   the done page's `POST /v1/resident-join` → the address + consent step →
 *   the match step → the resident shell,
 * - the membership that `POST` writes is a `resident` row on that office,
 * - `PUT /v1/resident-join/profile` stores the address as components and stamps
 *   `consentAcceptedAt` server-side — read back by the resident's own session,
 * - the shell names this official, which `seedPanelOfficial` refuses to proceed
 *   without,
 * - the match step wrote a person for the resident's own session (the route
 *   derives it from the session, never from the body),
 * - `source: ['residentSignup']` is a legal filter for this office (never a 400)
 *   and with the layer off it answers `count: 0`, while the Win-only source
 *   values are refused for it.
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
 * **The one thing this spec needs no warehouse for is the person id.** The match
 * step writes it on every ending, and `reject` mints one without reading the
 * warehouse at all — which is why the spec drives `reject` when the step left
 * the answer unset. That keeps `expect(personId).toBeTruthy()` honest on a
 * machine with no warehouse credentials. It does NOT make any provenance
 * assertion honest: provenance is not asserted here at all, see above.
 *
 * **The match step is driven both ways.** A run with a reachable warehouse and
 * a resident named after a real voter gets a candidate and waits for an answer;
 * a run without one moves on by itself. The spec answers only when it is asked,
 * so it is correct in both environments rather than passing only on the one the
 * author happened to have credentials for.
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
  const residentContext = await browser.newContext({
    storageState: test.info().project.use.storageState,
    baseURL: test.info().project.use.baseURL,
    userAgent: test.info().project.use.userAgent,
    serviceWorkers: 'block',
  })
  // The resident's own authenticated reads go through the webapp's `/api`
  // proxy, whose middleware attaches the Clerk session this context now holds,
  // so no API token has to be minted for an account that did not exist yet.
  const residentApi = residentContext.request
  const residentPage = await residentContext.newPage()

  try {
    // --- the landing page -------------------------------------------------
    await residentPage.goto(residentJoinUrl(official.officeSlug))
    await expect(
      residentPage.getByRole('heading', {
        level: 1,
        name: 'Share what matters to you',
      }),
    ).toBeVisible({ timeout: 30_000 })

    // --- Join → the sign-up form -----------------------------------------
    await residentPage.getByTestId('join-start').click()
    await residentPage.waitForURL(`**/join/${official.officeSlug}/start`)
    await expect(residentPage.getByTestId('join-form')).toBeVisible()

    await setupClerkTestingToken({ page: residentPage })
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

    // --- the done page writes the membership, then the address step -------
    await residentPage.waitForURL(`**/join/${official.officeSlug}/address`, {
      timeout: 90_000,
    })
    await expect(
      residentPage.getByRole('heading', {
        level: 1,
        name: 'Where do you live?',
      }),
    ).toBeVisible({ timeout: 30_000 })

    // The membership exists, and it is the `resident` role the whole access
    // model turns on.
    const residentOrgs = await residentApi.get('/api/v1/organizations')
    expect(residentOrgs.ok()).toBe(true)
    const { organizations } = (await residentOrgs.json()) as {
      organizations: { slug: string; role: string }[]
    }
    expect(
      organizations.find((org) => org.slug === official.officeSlug)?.role,
    ).toBe('resident')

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
    //
    // `verified` and `needs_confirmation` are the two outcomes that STAY on this
    // page: the resident has to answer, and `ResidentMatchStep` only navigates
    // on its own for the other three (`new`, `unavailable`, `settled`). So the
    // step is answered here when it asks, and passes through when it does not.
    //
    // Both branches have to be driven, because which one happens is a fact
    // about the environment: a run with a reachable warehouse and a resident
    // named after a real voter gets a candidate and waits; a run without one
    // moves on by itself. Answering unconditionally would be wrong the other
    // way round — the buttons do not exist when nobody was found.
    await residentPage.waitForURL(`**/join/${official.officeSlug}/match`, {
      timeout: 90_000,
    })
    await expect(
      residentPage.getByRole('heading', { level: 1, name: 'Is this you?' }),
    ).toBeVisible({ timeout: 30_000 })

    // `ResidentMatchStep` renders both answer buttons from the first paint and
    // only enables them once a candidate arrives, so the button existing means
    // nothing. What decides the branch is whether it ever becomes ENABLED: that
    // is the step asking a question. Otherwise it is looking, and then it
    // navigates on its own. Polling beats `waitForURL(...).catch(...)`, which
    // leaves the losing promise armed and fires the click after the shell has
    // already loaded.
    // `ResidentMatchStep` shows "Looking you up…" until its request resolves,
    // and only a `verified`/`needs_confirmation` answer replaces it with a
    // question; every other outcome navigates on. So the spinner going away is
    // the precise moment to decide, and it costs nothing on the no-warehouse
    // path: the step navigates, and the URL is what changes.
    const looking = residentPage.getByText('Looking you up')
    const asks = await looking
      .waitFor({ state: 'hidden', timeout: 30_000 })
      .then(() => true)
      .catch(() => false)
    // The buttons render disabled until a candidate arrives, so they are not a
    // signal on their own; only an enabled one is the step asking a question.
    const notMe = residentPage.getByTestId('resident-match-reject')
    if (asks && (await notMe.isEnabled().catch(() => false))) {
      // "That's not me" rather than "Yes, that's me": the candidate is a real
      // district voter this spec has no claim on. Either answer records
      // `residentPersonId` (rejecting mints one), which is what step 4 asserts a
      // non-null value of.
      await notMe.click()
    }

    // --- the resident shell ----------------------------------------------
    // Every ending lands here: a confirmed candidate, a rejected one, nobody
    // found, or a warehouse that did not answer.
    await residentPage.waitForURL(
      (url) => url.pathname === `/resident/${official.officeSlug}`,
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
    // Stamped server-side: a client cannot supply its own consent time.
    expect(profile.profile?.consentAcceptedAt).toBeTruthy()

    // 4. The match's own write: a person, recorded for this session.
    //
    // The UI step recorded this already — it either answered its own question
    // or minted — so this reads the answer back rather than forcing a second
    // one. A `reject` here is only needed when the UI run left the step
    // unanswered (`unavailable`, which writes nothing, or a resident who
    // skipped). `settled` is the outcome that says it is already recorded.
    let personId: string | null = null
    const settled = await residentApi.post('/api/v1/resident-join/match', {
      data: { officeSlug: official.officeSlug },
    })
    expect(settled.ok()).toBe(true)
    const current = (await settled.json()) as {
      outcome: string
      residentPersonId: string | null
    }
    if (current.residentPersonId) {
      personId = current.residentPersonId
    } else {
      // Nothing recorded yet (an unreadable warehouse, which is
      // `unavailable` and writes nothing). `reject` mints a person and writes
      // `residentPersonId` without reading the warehouse, which is the one
      // ending that works in every environment.
      const matchResponse = await residentApi.post(
        '/api/v1/resident-join/match',
        { data: { officeSlug: official.officeSlug, decision: 'reject' } },
      )
      expect(matchResponse.ok()).toBe(true)
      const answered = (await matchResponse.json()) as {
        outcome: string
        residentPersonId: string | null
      }
      personId = answered.residentPersonId
    }

    // The one thing about the match that can be asserted from here: it recorded
    // a person for the resident's own session, and the route derives that from
    // the session rather than the body, so nothing a caller sends chooses it.
    //
    // Deliberately NOT re-read: once `residentPersonId` is set, every later call
    // returns it from the early return in `ResidentMatchService.match`, so a
    // second read compares that column with itself and can never fail.
    expect(
      personId,
      'the match step recorded the resident’s person',
    ).toBeTruthy()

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
    //
    // `sourcesFor` answering 200 for an id that exists nowhere is recorded as an
    // open question on the PR: it is a property of the endpoint, and this PR is
    // a test, so it is reported rather than changed.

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
 * `PEOPLE_DBX_RESIDENT_LAYER === 'true'`. That variable is hardcoded `'false'`
 * for every environment in `packages/gp-api/deploy/index.ts`, because naming a
 * column the view lacks fails the whole statement — so the code lands ahead of
 * the view and the switch turns it on.
 *
 * **What turns it on:** gp-data-platform lands the resident layer on that view
 * — union the office's `organization_membership` (role `resident`) rows in by
 * `user.resident_person_id`, set `contact_source = 'resident_signup'` for them,
 * keep `is_new` false for a resident, and fold several residents of one office
 * into one row per `id` — and then `PEOPLE_DBX_RESIDENT_LAYER` flips to `'true'`
 * for that environment. The shape is spelled out in
 * `docs/adr/2026-12-12-residents-join-the-people-read-as-their-own-provenance.md`
 * and in PR #4506's body.
 *
 * **Until then**, the assertions in the test above are the strongest true thing
 * the suite can reach: the resident's row exists with the right keys (the
 * `resident` membership, the profile read back by the resident's own session,
 * `User.residentPersonId`), the shell names the official, and the read's
 * `residentSignup` filter is accepted where the Win-only values are refused and
 * answers `count: 0`.
 *
 * What is missing is provenance in both forms: a warehouse read returning the
 * resident, and `sources` calling their address the sign-up's. Both flip on the
 * same switch, so this one test covers both.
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
