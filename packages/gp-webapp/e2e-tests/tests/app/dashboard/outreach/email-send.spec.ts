import { expect, test, type Page } from 'src/fixtures/test'
import type { AxiosInstance } from 'axios'
import { captureAnalyticsEvents } from 'src/helpers/analyticsEvents.helper'
import { setFlagOverrides } from 'src/helpers/campaignStory.helper'
import {
  blockSlowScripts,
  NavigationHelper,
} from 'src/helpers/navigation.helper'
import { setupProCampaignUser } from 'src/helpers/organizations'
import { uniqueToken } from 'src/helpers/testIdentifiers.helper'
import {
  mockRecords,
  runJob,
  seedEmailAudience,
  timeTravel,
} from 'src/helpers/vendor-mocks.helper'
import { eventually } from 'tests/utils/eventually'
import { withGatewayRetry } from '@goodparty_org/test-users'

// The email send, end to end against the vendor-mock stack: pick a
// voter-file list with the email filter forced on, write the email, pick its
// look, confirm
// with a card Stripe declines at the hold, confirm again with Stripe's 4242
// card (a real test-mode hold), then run the real due, prepare, send and
// settle steps and wait for Sent.
//
// Emails reach the people DB only through imported contacts, read from dev's
// database, which a preview's own database never feeds. So the campaign's
// email audience is a test fixture (gp-api's PeopleEmailFixtureService, mock
// vendors only) holding SES mailbox simulator addresses alone: this spec can
// never email a person. A Win campaign without it has no one to email, which
// the second case asserts.

// The flow shell repeats each step's title in an sr-only drawer title (h2),
// so match the visible step heading (h3) to stay strict-mode safe.
const stepHeading = (page: Page, title: string) =>
  page.getByRole('heading', { level: 3, name: title, exact: true })

const CONFIRM_PATH = /\/v1\/outreach\/email\/(\d+)\/confirm$/

type EmailSendState = { status: string; sentCount: number }

const getSend = async (
  client: AxiosInstance,
  outreachId: number,
): Promise<EmailSendState> => {
  const { data } = await client.get<EmailSendState>(
    `/v1/outreach/email/${outreachId}`,
  )
  return data
}

// 0341 attaches to the customer and then declines every charge, so it fails
// at the hold rather than at the card form (0002 fails at the card form).
const DECLINED_AT_HOLD_CARD = '4000000000000341'
const GOOD_CARD = '4242424242424242'

const fillStripeCard = async (
  page: Page,
  cardNumber: string,
): Promise<void> => {
  const frame = page
    .frameLocator('iframe[title="Secure payment input frame"]')
    .first()
  const cardInput = frame.locator('#payment-numberInput')
  await expect(cardInput).toBeVisible({ timeout: 30_000 })
  await expect(cardInput).toBeEditable({ timeout: 30_000 })
  await page.waitForTimeout(1_000)
  await cardInput.fill(cardNumber)
  await page.waitForTimeout(300)
  const exp = new Date()
  exp.setFullYear(exp.getFullYear() + 2)
  const mm = String(exp.getMonth() + 1).padStart(2, '0')
  const yy = String(exp.getFullYear()).slice(-2)
  await frame.locator('#payment-expiryInput').fill(`${mm}${yy}`)
  await page.waitForTimeout(300)
  await frame.locator('#payment-cvcInput').fill('123')
  await page.waitForTimeout(300)
  // CI runners sometimes geolocate outside the US, which drops the ZIP field
  // until the country is pinned.
  await frame.locator('#payment-countryInput').selectOption('US')
  await page.waitForTimeout(300)
  const postal = frame.locator('#payment-postalCodeInput')
  if ((await postal.count()) > 0) await postal.fill('82001')
  const linkOptIn = frame.locator('#payment-linkOptInInput')
  if ((await linkOptIn.count()) > 0 && (await linkOptIn.isChecked())) {
    await linkOptIn.uncheck()
  }
  await page.waitForTimeout(500)
}

// The AI draft is answered here so the form it fills is known: a model's
// draft varies run to run, and this spec is about the send.
const AI_DRAFT = {
  subject: 'Meet your candidate',
  headline: null,
  body: 'Hi {{first_name}},\n\nI am running to fix our roads.',
  buttonLabel: 'Say hello',
  content: {
    layout: 'personal_letter',
    theme: 'cream_and_forest',
    subject: 'Meet your candidate',
    blocks: [
      { type: 'paragraph', text: 'Hi {{first_name}},' },
      { type: 'paragraph', text: 'I am running to fix our roads.' },
      { type: 'button', label: 'Say hello', url: '' },
    ],
  },
}

// The photo letter's draft: its subject and first message, nothing else.
const LETTER_DRAFT = {
  subject: 'A note from your neighbor',
  headline: null,
  body: 'Hi {{first_name}},\n\nI am running to fix our roads.',
  buttonLabel: null,
  content: {
    layout: 'photo_letter',
    theme: 'cyan',
    subject: 'A note from your neighbor',
    blocks: [
      {
        type: 'paragraph',
        text: 'Hi {{first_name}},\n\nI am running to fix our roads.',
      },
    ],
  },
}

const mockAiDraft = (page: Page, draft: object = AI_DRAFT) =>
  page.route('**/v1/outreach/email/draft', (route) =>
    route.fulfill({ json: draft }),
  )

// Write, then look: the draft fills a personal letter, a title is added, the
// short layout is picked on the look step and the drafted button's link is
// filled in there.
const composeEmail = async (page: Page) => {
  await expect(page.locator('#email-subject')).toHaveValue(
    'Meet your candidate',
    { timeout: 30_000 },
  )
  await page.locator('#email-title').fill('Fixing our roads')
  await page.getByRole('button', { name: /^Continue/ }).click()

  await expect(stepHeading(page, 'How should it look?')).toBeVisible({
    timeout: 30_000,
  })
  await page.getByRole('radio', { name: 'Short' }).click()
  await page.locator('#email-button-url').fill('https://goodparty.org')
  await page.getByRole('button', { name: /^Continue/ }).click()
}

// A Pro Win campaign whose email audience is three SES mailbox simulator
// addresses, on the email page, with the photo letter editor forced on or off.
const openEmailFlow = async (
  page: Page,
  { letterEditor }: { letterEditor: boolean },
) => {
  await setFlagOverrides(page, {
    'win-email-outreach': 'on',
    'win-email-photo-letter-editor': letterEditor ? 'on' : 'off',
  })
  const { client } = await setupProCampaignUser(page)
  const { data: mine } = await client.get<{ id: number }>('/v1/campaigns/mine')
  const { vendorMode } = await mockRecords(client, mine.id)
  test.skip(
    vendorMode !== 'mock',
    'The email pipeline runs against the SES mock (skipped when VENDOR_MODE=live)',
  )

  const label = uniqueToken()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
  const addresses = ['success', 'success', 'success'].map(
    (kind, i) => `${kind}+e2e${label}n${i}@simulator.amazonses.com`,
  )
  await seedEmailAudience(client, {
    campaignId: mine.id,
    people: addresses.map((email, i) => ({ email, firstName: `Sim${i}` })),
  })

  await page.goto('/dashboard/outreach/email', {
    waitUntil: 'domcontentloaded',
  })
  await NavigationHelper.dismissOverlays(page)
  return { client, addresses }
}

// The goal, then everyone with an email (the default audience), to the write
// step.
const toWriteStep = async (page: Page, goal: string, people: number) => {
  await expect(stepHeading(page, 'What do you want to do?')).toBeVisible({
    timeout: 30_000,
  })
  await page.getByRole('button', { name: goal }).click()

  await expect(stepHeading(page, 'Who do you want to reach?')).toBeVisible({
    timeout: 30_000,
  })
  await expect(page.getByText('Everyone with an email')).toBeVisible({
    timeout: 30_000,
  })
  await expect(
    page.getByText(`${people} people with an email address`).first(),
  ).toBeVisible({ timeout: 60_000 })
  await page.getByRole('button', { name: /^Continue/ }).click()

  await expect(stepHeading(page, 'What do you want to say?')).toBeVisible({
    timeout: 30_000,
  })
}

// Today and "As soon as it's paid" (the default), then Review.
const scheduleNowToReview = async (page: Page) => {
  await expect(stepHeading(page, 'When should it go out?')).toBeVisible({
    timeout: 30_000,
  })
  await expect(page.getByRole('combobox', { name: 'Send time' })).toContainText(
    "As soon as it's paid",
  )
  await page.getByRole('button', { name: /^Continue/ }).click()
  await expect(stepHeading(page, 'Ready to send?')).toBeVisible({
    timeout: 30_000,
  })
}

// Pay (a card Stripe declines at the hold, then 4242), then run the real due,
// prepare, send and settle steps and wait for Sent. Answers the send's id.
const payAndSend = async (
  page: Page,
  client: AxiosInstance,
  { subject, sent }: { subject: string; sent: number },
): Promise<number> => {
  // ── Pay: a real Stripe test-mode hold ────────────────────────────────
  await expect(stepHeading(page, 'How do you want to pay?')).toBeVisible({
    timeout: 30_000,
  })
  // A decline at confirm keeps the send a draft on this step.
  await fillStripeCard(page, DECLINED_AT_HOLD_CARD)
  const payButton = page.getByRole('button', { name: 'Pay and send' })
  await expect(payButton).toBeEnabled({ timeout: 15_000 })
  await payButton.scrollIntoViewIfNeeded()
  const declinedConfirm = page.waitForResponse(
    (res) =>
      res.request().method() === 'POST' &&
      CONFIRM_PATH.test(new URL(res.url()).pathname),
  )
  await payButton.click()
  expect((await declinedConfirm).status()).toBe(402)
  await expect(
    page.getByText('Your card was declined. Try another card.'),
  ).toBeVisible({ timeout: 30_000 })
  await expect(stepHeading(page, 'How do you want to pay?')).toBeVisible()
  await page.getByRole('button', { name: 'Use a different card' }).click()

  await fillStripeCard(page, GOOD_CARD)
  await expect(payButton).toBeEnabled({ timeout: 15_000 })
  await payButton.scrollIntoViewIfNeeded()
  const confirmRequest = page.waitForRequest(
    (req) =>
      req.method() === 'POST' && CONFIRM_PATH.test(new URL(req.url()).pathname),
  )
  await payButton.click()
  const outreachId = Number(
    CONFIRM_PATH.exec(new URL((await confirmRequest).url()).pathname)?.[1],
  )
  expect(outreachId).toBeGreaterThan(0)
  await expect(page.getByTestId('email-success')).toContainText(
    /Your email (is sending|was sent)/,
    { timeout: 60_000 },
  )
  const summary = page.getByTestId('email-summary')
  await expect(page.getByTestId('email-preview-subject')).toContainText(subject)
  await expect(summary).toContainText("As soon as it's paid")
  await expect(page.getByTestId('email-price')).toContainText('$0.50')
  await expect(page.getByTitle('Email preview')).toBeVisible({
    timeout: 30_000,
  })

  // ── The pipeline: due → prepare → send → settle, all on pg-boss ──────
  // Each email.* job queues one run of its pg-boss schedule, which also
  // runs every minute; queuing one only saves the wait. It returns before
  // the run finishes, so each step is polled for its outcome.
  await withGatewayRetry('email.send_due_now', () =>
    timeTravel(client, outreachId, 'email.send_due_now'),
  )
  await withGatewayRetry('email.due', () => runJob(client, 'email.due'))
  await eventually(
    {
      that: 'every simulator address is sent',
      minTimeout: 2_000,
      maxTimeout: 10_000,
      retries: 20,
    },
    async () => {
      await withGatewayRetry('email.sweep', () => runJob(client, 'email.sweep'))
      const send = await getSend(client, outreachId)
      expect(send.status).toBe('in_progress')
      expect(send.sentCount).toBe(sent)
    },
  )

  await withGatewayRetry('email.sent_6m_ago', () =>
    timeTravel(client, outreachId, 'email.sent_6m_ago'),
  )
  await eventually(
    {
      that: 'the send is settled and completed',
      minTimeout: 2_000,
      maxTimeout: 10_000,
      retries: 15,
    },
    async () => {
      await withGatewayRetry('email.settle', () =>
        runJob(client, 'email.settle'),
      )
      expect((await getSend(client, outreachId)).status).toBe('completed')
    },
  )

  // ── Sent, as the candidate sees it ───────────────────────────────────
  await page.goto(`/dashboard/outreach/email/${outreachId}`, {
    waitUntil: 'domcontentloaded',
  })
  const status = page.getByTestId('email-status')
  await expect(status).toContainText('Sent.', { timeout: 30_000 })
  await expect(status).toContainText(`${sent} emails went out.`)
  return outreachId
}

test.describe('Email send — mock pipeline', () => {
  test.beforeEach(async ({ page }) => {
    await blockSlowScripts(page)
  })

  test('everyone with an email, write, look, a declined card, pay with 4242, and the send goes out', async ({
    page,
  }) => {
    test.setTimeout(6 * 60 * 1000)

    const analytics = await captureAnalyticsEvents(page)
    await mockAiDraft(page)
    const { client, addresses } = await openEmailFlow(page, {
      letterEditor: false,
    })
    await toWriteStep(page, 'Introduce myself to voters', addresses.length)

    // ── Write, then look ─────────────────────────────────────────────────
    await composeEmail(page)

    // ── Schedule, then Review ────────────────────────────────────────────
    await scheduleNowToReview(page)
    await expect(page.getByText("As soon as it's paid")).toBeVisible()
    await expect(page.getByTestId('email-price')).toContainText('$0.50')
    await page.getByRole('button', { name: 'Continue to payment' }).click()

    await payAndSend(page, client, {
      subject: 'Meet your candidate',
      sent: addresses.length,
    })

    // The goal picked on "What do you want to do?" rides on both events:
    // Created on the look step's first save, Completed once confirm took the
    // card. They count the send toward Win activation.
    const choice = { medium: 'email', purpose: 'introduce_myself' }
    await analytics.expectEvent('Outreach - Campaign Created', choice)
    await analytics.expectEvent('Outreach - Campaign Completed', choice)
  })

  // The photo letter editor: the email is typed in place and the write step's
  // Continue is its first save (no look step). Review sends a test to the
  // author, then the same payment and pipeline as the original layouts.
  test('a photo letter: typed in place, a test send, pay with 4242, and the send goes out', async ({
    page,
  }) => {
    test.setTimeout(6 * 60 * 1000)

    const analytics = await captureAnalyticsEvents(page)
    await mockAiDraft(page, LETTER_DRAFT)
    const { client, addresses } = await openEmailFlow(page, {
      letterEditor: true,
    })
    await toWriteStep(page, 'Introduce myself to voters', addresses.length)

    // ── Write: the letter itself, drafted, then typed into in place ──────
    await expect(page.getByTestId('email-letter-sheet')).toBeVisible()
    const message = page.getByRole('textbox', { name: 'Message' })
    await expect(message).toContainText('I am running to fix our roads.', {
      timeout: 30_000,
    })
    await message.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' Say hello any time.')
    await expect(message).toContainText('Say hello any time.')
    await page.getByRole('button', { name: /^Continue/ }).click()

    // ── Schedule, then Review ────────────────────────────────────────────
    await scheduleNowToReview(page)
    await expect(
      page.getByRole('button', { name: "Change when: As soon as it's paid" }),
    ).toBeVisible()
    await expect(page.getByTestId('email-price')).toContainText('$0.50')

    // ── A test send to the author, through the SES mock ──────────────────
    const testSend = page.getByTestId('email-test-send')
    await testSend
      .getByRole('button', { name: 'Send a test to myself' })
      .click()
    await expect(testSend).toContainText('Sent to', { timeout: 30_000 })

    await page.getByRole('button', { name: 'Continue to payment' }).click()
    await payAndSend(page, client, {
      subject: 'A note from your neighbor',
      sent: addresses.length,
    })

    const choice = { medium: 'email', purpose: 'introduce_myself' }
    await analytics.expectEvent('Outreach - Campaign Created', choice)
    await analytics.expectEvent('Outreach - Campaign Completed', choice)
  })

  test('a Win campaign with no one to email says so and stops', async ({
    page,
  }) => {
    test.setTimeout(3 * 60 * 1000)

    await setFlagOverrides(page, {
      'win-email-outreach': 'on',
      'win-email-photo-letter-editor': 'off',
    })
    await setupProCampaignUser(page)

    await page.goto('/dashboard/outreach/email', {
      waitUntil: 'domcontentloaded',
    })
    await NavigationHelper.dismissOverlays(page)

    await expect(stepHeading(page, 'What do you want to do?')).toBeVisible({
      timeout: 30_000,
    })
    await page
      .getByRole('button', { name: 'Introduce myself to voters' })
      .click()

    await expect(stepHeading(page, 'Who do you want to reach?')).toBeVisible({
      timeout: 30_000,
    })
    await expect(page.getByText('Everyone with an email')).toBeVisible({
      timeout: 30_000,
    })
    await expect(page.getByTestId('email-audience-empty')).toContainText(
      'None of your contacts has an email address yet.',
      { timeout: 60_000 },
    )
    await expect(page.getByRole('button', { name: /^Continue/ })).toBeDisabled()
  })
})
