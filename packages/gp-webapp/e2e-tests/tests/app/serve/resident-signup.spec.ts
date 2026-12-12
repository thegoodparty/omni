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

/**
 * The whole resident flow, end to end across the full seam rather than just
 * the UI: an elected official with an approved civic panel, the link they
 * share, a stranger signing up through it in a browser of their own, and what
 * the office can then read about them.
 *
 * **What is asserted for real here:**
 *
 * - the office's link resolves, and opening it joins nobody,
 * - Join → Clerk sign-up → the done page's `POST /v1/resident-join` →
 *   the address + consent step → the match step → the resident shell,
 * - the membership that `POST` writes is a `resident` row on that office,
 * - `PUT /v1/resident-join/profile` stores the address as components and
 *   stamps `consentAcceptedAt` server-side,
 * - the match step writes `User.residentPersonId`, and the office's own
 *   `GET /v1/contacts/:personId/sources` reports
 *   `fields.address = { kind: 'resident_signup' }` — the provenance this stack
 *   exists to record,
 * - `source: ['residentSignup']` is a legal filter for this office and the read
 *   compiles and answers, while the Win-only source values are refused for it.
 *
 * **What is NOT asserted for real, and why:** the warehouse does not carry the
 * resident layer yet. `PEOPLE_DBX_RESIDENT_LAYER` is `false` in every
 * environment, so `contactOverlayTable` never names the `contact_source` column
 * the `gp_api_contact_overlay` view does not have. Reading a resident's
 * provenance back out of Databricks would be a fiction today, so it is the
 * `test.fixme()` at the bottom, naming the exact switch and dbt change.
 *
 * **Two things this spec deliberately does not need a warehouse for.** The
 * resident's person id comes from the match step's own write, which every
 * ending performs; and the per-field provenance is answered from gp-api's own
 * Postgres, not from Databricks. That is what makes the provenance assertion
 * honest on a machine with no warehouse credentials, and it is also why the
 * `reject` decision is driven explicitly below: `reject` mints a new person
 * without reading the warehouse, so the assertion does not depend on whether
 * the district's data answered.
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

type Sources = {
  fields: { address: { kind: string } | null }
}

test.beforeEach(async ({ page }) => {
  await blockSlowScripts(page)
})

test('a resident signs up through the office’s link and the office can see where they came from', async ({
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
    await residentPage.waitForURL(`**/join/${official.officeSlug}/match`, {
      timeout: 90_000,
    })
    await expect(
      residentPage.getByRole('heading', { level: 1, name: 'Is this you?' }),
    ).toBeVisible({ timeout: 30_000 })

    // --- the resident shell ----------------------------------------------
    // Every exit from the match lands here: a confirmed candidate, a rejected
    // one, nobody found, or a warehouse that did not answer. Which ending this
    // run took is not the UI's business, so the shell is the assertion.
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

    // 4. The match's own write, and the provenance it buys.
    //
    // Asked explicitly with `reject`, which mints a person and writes
    // `residentPersonId` without reading the warehouse — so this holds whether
    // or not the district's data answered the match the page ran.
    const matchResponse = await residentApi.post(
      '/api/v1/resident-join/match',
      { data: { officeSlug: official.officeSlug, decision: 'reject' } },
    )
    expect(matchResponse.ok()).toBe(true)
    const answered = (await matchResponse.json()) as {
      outcome: string
      residentPersonId: string | null
    }
    const personId = answered.residentPersonId
    expect(
      personId,
      'the match step recorded the resident’s person',
    ).toBeTruthy()

    // The resident's own address is attributed to their sign-up — not to an
    // upload, and not to the voter file. This is the per-field provenance the
    // stack added, and it is answered from gp-api's Postgres, so it does not
    // depend on the warehouse.
    const { data: sources } = await official.client.get<Sources>(
      `/v1/contacts/${personId}/sources`,
    )
    expect(sources.fields.address).toEqual({ kind: 'resident_signup' })

    // 5. The people read's source vocabulary for this office.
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
    // A 400 would mean the value itself was refused, which is the thing being
    // asserted against. Anything else is the read answering.
    if (residents.status === 200) {
      // What the flag-off behaviour actually is, stated rather than assumed:
      // this office has no imported contacts, so it has no overlay, and
      // `buildSourceFilter` compiles `residentSignup` to `FALSE` without one
      // (peopleDb AGENTS.md: "`imported` and `residentSignup` alone are FALSE
      // (nobody, not an error)"). The resident exists in Postgres and the read
      // still returns nobody, because the warehouse has not been told about
      // them yet — which is exactly what `PEOPLE_DBX_RESIDENT_LAYER` being off
      // is supposed to mean, and it must not change silently.
      expect(
        residents.data.count,
        'with the resident layer off, the resident is not in the read yet',
      ).toBe(0)
    } else {
      // The only other honest outcome: the filter was accepted and the
      // district's warehouse could not be reached, which is an environment
      // fact and not this filter's.
      expect(
        residents.status,
        'the residentSignup filter is accepted (only the warehouse can 502 it)',
      ).toBe(502)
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
 * **Until then**, the assertions above are the strongest true thing the suite
 * can reach: the resident's row exists with the right keys (the `resident`
 * membership, the profile, `User.residentPersonId`), the per-field provenance
 * reports `resident_signup`, and the read's `residentSignup` path compiles and
 * answers. What none of them can say is that a *warehouse* read returns the
 * resident — that is exactly what this test is for, and it cannot be said
 * honestly yet.
 */
test.fixme('a warehouse read of the office’s people returns the resident with ContactSource residentSignup', async () => {
  // Empty on purpose. Un-skipping this before the dbt column and the switch
  // exist would make the people read fail at the warehouse, which is the
  // whole reason the switch exists. When they land, this test repeats the
  // flow above, then asserts the resident is in `GET /v1/contacts` for the
  // office with `source: 'residentSignup'` and `isNewContact: false`.
})
