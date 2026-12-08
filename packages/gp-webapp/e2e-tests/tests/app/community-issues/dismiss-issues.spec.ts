import { expect, test, type Page } from 'src/fixtures/test'
import { captureAnalyticsEvents } from 'src/helpers/analyticsEvents.helper'
import { setupElectedOfficeUser } from '../../../src/helpers/organizations'
import { NavigationHelper } from '../../../src/helpers/navigation.helper'
import { WaitHelper } from '../../../src/helpers/wait.helper'
import { setFlagOverrides } from '../../../src/helpers/campaignStory.helper'

// Dismissing a community issue from each place it is offered: a Community
// Issues row, the issue's detail page and the Priorities page's seed lane.
// Seeds through the preview/dev-only POST /v1/community-issues/seed, like
// community-issues.spec.ts.

const DISMISSED_EVENT = 'Community Issues - Issue Dismissed'

const pothole = 'Pothole repair on Main'
const library = 'Library weekend hours'
const crosswalk = 'Crosswalk near the school'
const busStop = 'Bus stop shelters'
const TITLES = [pothole, library, crosswalk, busStop]

const seedBody = () => ({
  issues: TITLES.map((title, index) => ({
    list: 'top_community' as const,
    category: 'infrastructure_and_transportation',
    priority: 'medium' as const,
    title,
    summary: `${title} keeps coming up.`,
    rank: index + 1,
    detail: {
      sources: [
        {
          id: 's1',
          name: 'City Herald',
          retrieved_at: '2026-06-01',
          retrieved_text_or_snapshot: 'snapshot',
          source_type: 'news' as const,
        },
      ],
      overview: { source_ids: ['s1'], summary: `${title} overview.` },
    },
  })),
})

const waitForDismiss = (page: Page, issueId: string) =>
  page.waitForResponse(
    (r) =>
      r.url().includes(`/v1/community-issues/${issueId}/dismiss`) &&
      r.request().method() === 'POST',
  )

test('Community Issues: dismiss from a row, the detail page and Priorities', async ({
  page,
}) => {
  test.setTimeout(180_000)

  const analytics = await captureAnalyticsEvents(page)
  await setFlagOverrides(page, { 'serve-priorities': 'on' })
  const { client } = await setupElectedOfficeUser(page)

  const { data: seeded } = await client.post<{
    issues: { id: string; title: string }[]
  }>('/v1/community-issues/seed', seedBody())
  const idOf = (title: string) => {
    const id = seeded.issues.find((i) => i.title === title)?.id
    expect(id).toBeTruthy()
    return id ?? ''
  }

  // --- From a row on the list ------------------------------------------------
  await page.goto('/dashboard/community-issues', {
    waitUntil: 'domcontentloaded',
  })
  await NavigationHelper.dismissOverlays(page)
  await WaitHelper.waitForPageReady(page)

  const rowDismissed = waitForDismiss(page, idOf(pothole))
  await page.getByRole('button', { name: `Dismiss ${pothole}` }).click()
  expect((await rowDismissed).ok()).toBeTruthy()

  await expect(
    page.getByRole('link', { name: new RegExp(pothole) }),
  ).toHaveCount(0)
  // The list re-reads, so the next issue takes the first rank.
  await expect(
    page.getByRole('link', { name: new RegExp(library) }),
  ).toContainText('1')
  await analytics.expectEvent(DISMISSED_EVENT, {
    communityIssueId: idOf(pothole),
    source: 'issue_list',
  })

  // --- From the detail page --------------------------------------------------
  await page.goto(`/dashboard/community-issues/${idOf(library)}`, {
    waitUntil: 'domcontentloaded',
  })
  await NavigationHelper.dismissOverlays(page)
  await WaitHelper.waitForPageReady(page)

  const detailDismissed = waitForDismiss(page, idOf(library))
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click()
  expect((await detailDismissed).ok()).toBeTruthy()
  await page.waitForURL(/\/dashboard\/community-issues$/)
  await expect(
    page.getByRole('link', { name: new RegExp(library) }),
  ).toHaveCount(0)
  await expect(
    page.getByRole('link', { name: new RegExp(crosswalk) }),
  ).toContainText('1')
  await analytics.expectEvent(DISMISSED_EVENT, {
    communityIssueId: idOf(library),
    source: 'issue_detail',
  })

  // --- From the Priorities seed lane -----------------------------------------
  await page.goto('/dashboard/priorities', { waitUntil: 'domcontentloaded' })
  await NavigationHelper.dismissOverlays(page)
  await WaitHelper.waitForPageReady(page)

  await expect(
    page.getByRole('heading', { name: 'What your community is raising' }),
  ).toBeVisible()
  await expect(page.getByText(pothole, { exact: true })).toHaveCount(0)
  await expect(page.getByText(library, { exact: true })).toHaveCount(0)
  await expect(page.getByText(busStop, { exact: true })).toBeVisible()

  const laneDismissed = waitForDismiss(page, idOf(crosswalk))
  await page.getByRole('button', { name: `Dismiss ${crosswalk}` }).click()
  expect((await laneDismissed).ok()).toBeTruthy()
  await expect(page.getByText(crosswalk, { exact: true })).toHaveCount(0)
  await expect(page.getByText(busStop, { exact: true })).toBeVisible()
  await analytics.expectEvent(DISMISSED_EVENT, {
    communityIssueId: idOf(crosswalk),
    source: 'priorities',
  })

  // Server truth: the three stay dismissed, the fourth does not.
  const { data: list } = await client.get<{
    issues: { id: string; dismissed: boolean }[]
  }>('/v1/community-issues', { params: { list: 'top_community' } })
  const dismissedById = new Map(list.issues.map((i) => [i.id, i.dismissed]))
  expect(dismissedById.get(idOf(pothole))).toBe(true)
  expect(dismissedById.get(idOf(library))).toBe(true)
  expect(dismissedById.get(idOf(crosswalk))).toBe(true)
  expect(dismissedById.get(idOf(busStop))).toBe(false)
})
