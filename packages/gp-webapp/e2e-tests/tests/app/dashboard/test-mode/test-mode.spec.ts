import { randomUUID } from 'crypto'
import { expect, test, type Page } from 'src/fixtures/test'
import type { AxiosInstance } from 'axios'
import { createTestUser, mintActorTicket } from '@goodparty_org/test-users'
import { authenticateTestUser } from 'tests/utils/api-registration'

// Staff Test mode (ENG-11230). The sidebar item renders only for
// @goodparty.org emails, so the staff specs sign in a
// qa-<uuid>+clerk_test@goodparty.org
// user: the shape gp-api's isTestUser matches (stubbed vendors, swept by
// sweepTestUsers) and gp-api's TestModeGuard admits as internal.

type TestModeState = {
  organizations: { slug: string; name: string; type: string }[]
  active: {
    slug: string
    families: Record<string, { current: string | null } | undefined>
  } | null
}

// The office dropdown lists general races only. Charlotte's city general (Nov
// 2027) is the `28202-city-council` reference in real-world-references.json;
// picking it by name keeps the same office on either side of an earlier
// election day.
const OFFICE = { zip: '28202', name: /^Charlotte City Council/ }

const staffEmail = () => `qa-${randomUUID()}+clerk_test@goodparty.org`

const getTestMode = async (client: AxiosInstance, organizationSlug?: string) =>
  (
    await client.get<TestModeState>('/v1/test-mode', {
      headers: organizationSlug
        ? { 'X-Organization-Slug': organizationSlug }
        : {},
    })
  ).data

const gotoDashboard = async (page: Page) => {
  await page.goto('/dashboard')
  await expect(page.getByTestId('user-menu-name')).toBeVisible({
    timeout: 60_000,
  })
}

const openTestMode = async (page: Page) => {
  const sheet = page.getByRole('dialog', { name: 'Test mode' })
  if (!(await sheet.isVisible())) {
    await page.getByRole('button', { name: 'Test mode' }).click()
  }
  await expect(sheet).toBeVisible()
  return sheet
}

const pickOption = async (
  page: Page,
  trigger: ReturnType<Page['locator']>,
  name: string,
) => {
  await trigger.click()
  await page.getByRole('option', { name, exact: true }).click()
}

test.describe('staff test mode', () => {
  test('is not offered to a non-staff account', async ({ page }) => {
    await authenticateTestUser(page)
    await gotoDashboard(page)

    await expect(page.getByRole('button', { name: 'Test mode' })).toHaveCount(0)
  })

  test('creates, rewrites and deletes a test elected office', async ({
    page,
  }) => {
    test.setTimeout(4 * 60 * 1000)
    const { client } = await authenticateTestUser(page, {
      isolated: true,
      user: { email: staffEmail() },
    })
    await gotoDashboard(page)

    const sheet = await openTestMode(page)
    await pickOption(
      page,
      sheet.getByRole('combobox').first(),
      'Elected Office',
    )
    await sheet.getByPlaceholder('12345').fill(OFFICE.zip)
    await sheet.getByRole('button', { name: 'Search' }).click()
    const office = sheet
      .getByRole('combobox')
      .filter({ hasText: 'Select office' })
    await expect(office).toBeVisible({ timeout: 30_000 })
    await office.click()
    await page.getByRole('option', { name: OFFICE.name }).first().click()
    await sheet.getByRole('button', { name: 'Create' }).click()

    await expect
      .poll(async () => (await getTestMode(client)).organizations.length, {
        timeout: 60_000,
      })
      .toBe(1)
    const [created] = (await getTestMode(client)).organizations
    expect(created?.type).toBe('elected_office')
    const slug = created?.slug ?? ''

    // post-auth-redirect hops through /dashboard before the elected-office
    // home; opening the sheet mid-hop loses it to the remount.
    await page.waitForURL(/\/dashboard\/chief-of-staff/, { timeout: 60_000 })
    await expect(page.getByTestId('user-menu-name')).toBeVisible({
      timeout: 60_000,
    })

    const reopened = await openTestMode(page)
    const row = reopened.getByTestId(`test-mode-org-${slug}`)
    const term = row.getByTestId('test-mode-family-term')
    await expect(
      term.getByRole('button', { name: 'active', exact: true }),
    ).toBeDisabled({ timeout: 30_000 })
    await term.getByRole('button', { name: 'ending_soon' }).click()
    // Every preset button is disabled while the apply is in flight, so
    // ending_soon reads as disabled before the server has written anything.
    // `active` coming back enabled is what proves the apply finished.
    await expect(
      term.getByRole('button', { name: 'active', exact: true }),
    ).toBeEnabled({ timeout: 30_000 })
    await expect(
      term.getByRole('button', { name: 'ending_soon' }),
    ).toBeDisabled()
    await expect
      .poll(
        async () =>
          (await getTestMode(client, slug)).active?.families.term?.current,
        { timeout: 30_000 },
      )
      .toBe('ending_soon')

    await row.getByRole('button', { name: 'Delete' }).click()
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Delete' })
      .click()

    await expect
      .poll(async () => (await getTestMode(client)).organizations.length, {
        timeout: 60_000,
      })
      .toBe(0)
  })

  test('creates a test campaign on a real race in the chosen bundle', async ({
    page,
  }) => {
    test.setTimeout(4 * 60 * 1000)
    const { client } = await authenticateTestUser(page, {
      isolated: true,
      user: { email: staffEmail() },
    })
    await gotoDashboard(page)

    const sheet = await openTestMode(page)
    await sheet.getByPlaceholder('12345').fill(OFFICE.zip)
    await sheet.getByRole('button', { name: 'Search' }).click()

    const office = sheet
      .getByRole('combobox')
      .filter({ hasText: 'Select office' })
    await expect(office).toBeVisible({ timeout: 30_000 })
    await office.click()
    await page.getByRole('option', { name: OFFICE.name }).first().click()

    // Comboboxes after the office pick: Type, Office, Onboarding, Pro, ...
    await pickOption(page, sheet.getByRole('combobox').nth(3), 'on')
    await sheet.getByRole('button', { name: 'Create' }).click()

    await expect
      .poll(async () => (await getTestMode(client)).organizations.length, {
        timeout: 90_000,
      })
      .toBe(1)
    const [created] = (await getTestMode(client)).organizations
    expect(created?.type).toBe('campaign')
    const slug = created?.slug ?? ''

    const active = (await getTestMode(client, slug)).active
    expect(active?.families.pro?.current).toBe('on')
    expect(active?.families.onboarding?.current).toBe('complete')
    expect(active?.families.election?.current).toBe('in_8_weeks')

    await client.delete(`/v1/test-mode/organizations/${slug}`)
  })

  test('is hidden while impersonating a staff account', async ({ page }) => {
    // The actor needs a gp-api row of its own: SessionGuard resolves the
    // token's `act.sub` to a user before it marks the request as an
    // impersonation, so an unprovisioned actor would land as a plain session.
    const actor = await createTestUser({
      product: 'win',
      email: staffEmail(),
      skipCampaignCreation: true,
    })
    const subject = await createTestUser({
      product: 'win',
      email: staffEmail(),
    })

    // The item is hidden because gp-api's own access check refuses an
    // impersonation, so the sheet never mounts and its state read is never
    // sent. The access probe is expected — it is how the webapp learns the
    // answer.
    const stateReads: string[] = []
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.endsWith('/v1/test-mode')) {
        stateReads.push(request.url())
      }
    })

    const ticket = await mintActorTicket(actor.clerkUserId, subject.clerkUserId)
    await page.goto(`/impersonate?__clerk_ticket=${encodeURIComponent(ticket)}`)
    await expect(page.getByTestId('user-menu-name')).toBeVisible({
      timeout: 60_000,
    })

    await expect(page.getByRole('button', { name: 'Test mode' })).toHaveCount(0)
    expect(stateReads).toEqual([])
  })

  test('refuses to rewrite a real organization', async ({ page }) => {
    const { client } = await authenticateTestUser(page, {
      isolated: true,
      user: { email: staffEmail() },
    })
    const { data } = await client.get<{ organizations: { slug: string }[] }>(
      '/v1/organizations',
    )
    const realSlug = data.organizations.find((o) =>
      o.slug.startsWith('campaign-'),
    )?.slug
    expect(realSlug).toBeTruthy()

    const response = await client.post(
      '/v1/test-mode/apply',
      { family: 'pro', preset: 'on' },
      {
        headers: { 'X-Organization-Slug': realSlug },
        validateStatus: () => true,
      },
    )
    expect(response.status).toBe(409)
  })
})
