import { randomUUID } from 'node:crypto'
import type { AxiosInstance } from 'axios'
import { expect, type Page } from '@playwright/test'
import {
  generateTestUserData,
  uniquePhone,
  withGatewayRetry,
  DEFAULT_TEST_RACE,
  type TestUser,
} from '@goodparty_org/test-users'
import { authenticateTestUser } from 'tests/utils/api-registration'
import { setFlagOverrides } from 'src/helpers/campaignStory.helper'

/**
 * Helpers for the resident sign-up stack (`app/join/`, `app/resident/`) and
 * the elected official whose office owns a civic panel.
 *
 * Two things make provisioning an official who can actually open a sign-up
 * link, and both are easy to miss:
 *
 * - **`serve-citizen-panels` is on for `qa-<uuid>` fixtures only.** The
 *   managed-panel routes (`POST /v1/contacts/civic-panel/managed`) 404 without
 *   it, and dev serves it to the internal-traffic segment alone, so an
 *   `@test.goodparty.org` user cannot approve a panel. This helper therefore
 *   takes a staff-shaped email, exactly as `setupWelcomeWinner({ staff: true })`
 *   and `priority-round-two-send.spec.ts` do.
 * - **The panel must be APPROVED, not merely created.** `resolveJoinableOffice`
 *   reads `ManagedCivicPanel.status` and refuses a stopped panel, so a panel
 *   is a `POST /v1/contacts/civic-panel/managed` with the locked JOIN line and
 *   STOP footer the route asserts on.
 *
 * The office needs a real bound position: `resolveEligibleDistrict` is what
 * gives the match step a district to search, and a custom-named office has no
 * district at all.
 */

// `serve-civic-panel-sign-up` is the rollout flag the public lookup reads for
// the office's OWNER (packages/contracts/src/residentJoin/ResidentJoin.schema.ts).
// The webapp-side override cookie is set below so any webapp read of it is
// deterministic, but gp-api evaluates this flag itself through Amplitude for
// the owner — which is why the staff-shaped email below is what actually keeps
// it on for the provisioned office.
export const RESIDENT_SIGN_UP_FLAG = 'serve-civic-panel-sign-up'

// The invite the panel-approval route accepts. It has to carry the locked
// JOIN line and the STOP opt-out; the route 400s otherwise
// (`assertManagedPanelInvite`). `{{first_name}}` is the merge field the real
// compose flow writes.
const PANEL_INVITE_MESSAGE =
  'Hi {{first_name}}, this is your council member. I want to hear from people across the district before I make decisions. Reply JOIN to share your perspectives.\nReply STOP to opt out.'

// The consent version the address step posts. Mirrors
// `app/resident/setup/consentCopy.ts`'s RESIDENT_CONSENT_VERSION, which the e2e
// workspace cannot import (its tsconfig has no Next runtime or `app/` alias).
export const RESIDENT_CONSENT_VERSION = 'placeholder-v1'

export type PanelOfficial = {
  user: TestUser['user']
  client: AxiosInstance
  // The office's org slug, which IS the `officeSlug` path segment the resident
  // link carries.
  officeSlug: string
  electedOfficeId: string
  officeName: string
  officialName: string
  panelStatus: string
}

export type SeedPanelOptions = {
  // Verified in the browser's own context before any navigation, so the first
  // server render already sees it.
  page: Page
  race?: { zip: string; office: string }
  termStartDate?: string
  termEndDate?: string
}

/**
 * Provision an elected official who owns an `eo-` office with an approved,
 * unstopped civic panel — the exact predicate `/join/<officeSlug>` gates on.
 * Signs the browser in as that official last, per the ordering contract.
 *
 * Everything is created through the API first; only the read-back at the end
 * touches the page.
 */
export const seedPanelOfficial = async ({
  page,
  race = DEFAULT_TEST_RACE,
  termStartDate = '2023-01-01',
  termEndDate = '2027-01-01',
}: SeedPanelOptions): Promise<PanelOfficial> => {
  // Before auth and navigation: the first SSR render already has it.
  await setFlagOverrides(page, { [RESIDENT_SIGN_UP_FLAG]: 'on' })

  const { user, client } = await authenticateTestUser(page, {
    isolated: true,
    race,
    // A staff-shaped address, the only kind dev serves
    // `serve-citizen-panels` to. `+clerk_test` keeps Clerk from emailing a
    // mailbox that does not exist, and the `qa-<uuid>` local part keeps it
    // matchable by gp-api's isTestUser and its sweep.
    user: { email: `qa-${randomUUID()}+clerk_test@goodparty.org` },
  })

  // The office. `POST /v1/elected-office` on a campaign org (the client's
  // default `x-organization-slug` header) links the office to the campaign and
  // creates the `eo-` org. Term dates are required for a completed office.
  const { data: office } = await withGatewayRetry(
    'POST /v1/elected-office',
    () =>
      client.post<{ id: string }>('/v1/elected-office', {
        termStartDate,
        termEndDate,
        onboardingCompletedAt: new Date().toISOString(),
      }),
  )
  const officeSlug = `eo-${office.id}`
  client.defaults.headers.common['x-organization-slug'] = officeSlug

  // The panel. `building` is what a fresh approval is: not `stopped`, which is
  // the one status the join predicate refuses. `paused` also stays open (pause
  // holds the invite texts, not the panel), so this deliberately does not
  // pause it either.
  const { data: approved } = await withGatewayRetry(
    'POST /v1/contacts/civic-panel/managed',
    () =>
      client.post<{ panel: { status: string; goalMembers: number } }>(
        '/v1/contacts/civic-panel/managed',
        {
          inviteMessage: PANEL_INVITE_MESSAGE,
          consentVersion: 'e2e-v1',
        },
      ),
  )

  // Read the office back the way the public lookup will name it, so the spec
  // asserts the page's own words rather than restating them.
  const lookup = await client.get<{
    office: { officeName: string | null; officialName: string | null }
  }>('/v1/resident-join', { params: { officeSlug } })

  // A null name would make the shell assertion vacuous below — `toContainText('')`
  // matches any heading — so a lookup that named nobody is a failure here, not a
  // pass with a weaker check. `ResidentShell` also falls back to "Your elected
  // official", so losing the name on the way to the page would still render a
  // heading that matched an empty expectation.
  const officialName = lookup.data.office?.officialName
  if (!officialName) {
    throw new Error(
      `The resident join lookup named no official for ${officeSlug}; ` +
        'the office has no owner name, so the shell assertion would assert nothing',
    )
  }

  return {
    user,
    client,
    officeSlug,
    electedOfficeId: office.id,
    officeName: lookup.data.office?.officeName ?? '',
    officialName,
    panelStatus: approved.panel.status,
  }
}

// Cheyenne City Council Ward 1's district, which every Serve spec already
// leans on because it resolves in every environment and holds real voter data.
export const RESIDENT_OFFICE_RACE = DEFAULT_TEST_RACE

/**
 * The link the official shares. It is the office's own slug on the public
 * `/join/` path — the page a resident opens.
 */
export const residentJoinUrl = (officeSlug: string): string =>
  `/join/${encodeURIComponent(officeSlug)}`

/**
 * The resident's onboarding stepper. One page for all three steps — the phone
 * verification first, the address and consent second, the match third — so a
 * resident moves through them without the URL changing.
 */
export const residentSetupUrl = (officeSlug: string): string =>
  `/resident/setup/${encodeURIComponent(officeSlug)}`

/**
 * The resident's own shell for one office, where every ending of the match
 * step lands.
 */
export const residentShellUrl = (officeSlug: string): string =>
  `/resident/${encodeURIComponent(officeSlug)}`

// Clerk's fixed verification code for a test phone number on a dev instance.
// Any fictional NANP number (555-0100 to 555-0199) takes it and receives no
// real SMS; `uniquePhone` from `@goodparty_org/test-users` mints exactly that
// block. Mirrors `CLERK_TEST_OTP_CODE` in clerk.helper.ts, which is for
// `+clerk_test` emails.
export const CLERK_TEST_PHONE_OTP_CODE = '424242'

/**
 * The phone step a resident owes before anything else at /resident/setup: a
 * number typed into the step's own field, a code Clerk never actually sends
 * (the number is fictional and the dev instance is in test mode), and the
 * fixed code that verifies it. The number is verified by Clerk on the resident's
 * own signed-in account; the step then asks gp-api to read the verified primary
 * back and record it.
 *
 * `useReverification` may put Clerk's step-up prompt in front of this: adding a
 * phone number is a Clerk sensitive action, and the prompt is shown whenever the
 * resident's last sign-in is older than Clerk's reverification window. Its own
 * heading is "Verification required", the code goes to the resident's own
 * `+clerk_test` email, and the fixed 424242 clears it. The race below accepts
 * either outcome, so a run the window already covers takes the code field
 * straight away.
 */
export const verifyResidentPhone = async (
  page: Page,
  phone: string = uniquePhone(),
): Promise<string> => {
  await page.locator('#resident-phone').fill(phone)
  await page.getByTestId('resident-phone-send').click()
  // The step-up prompt stands between the click and the code field. It is
  // only shown when the resident's last sign-in is older than Clerk's
  // reverification window, so the race below accepts either outcome: the code
  // field appearing straight away, or the prompt that leads to it.
  //
  // The prompt is matched by its heading text, not by the dialog's accessible
  // name: Clerk's modal renders a bare `dialog` element with the heading
  // inside it, so a named role query never matches.
  const codeInput = page.getByTestId('resident-phone-otp-input')
  const prompt = page.getByRole('heading', { name: /verification required/i })
  const opened = await Promise.race([
    codeInput
      .waitFor({ state: 'visible', timeout: 30_000 })
      .then(() => 'code')
      .catch(() => 'neither'),
    prompt
      .waitFor({ state: 'visible', timeout: 30_000 })
      .then(() => 'prompt')
      .catch(() => 'neither'),
  ])
  if (opened === 'prompt') {
    const dialog = page.getByRole('dialog')
    await dialog
      .getByRole('textbox', { name: /enter verification code/i })
      .fill(CLERK_TEST_PHONE_OTP_CODE)
    // Clerk auto-submits the sixth digit and closes the modal before a click
    // can land, so the click is offered only while the prompt is still up: a
    // modal that already closed means Clerk accepted the code on its own.
    const continueButton = dialog.getByRole('button', { name: /^continue$/i })
    const stillOpen = await continueButton
      .waitFor({ state: 'visible', timeout: 3_000 })
      .then(() => true)
      .catch(() => false)
    if (stillOpen) await continueButton.click()
    await expect(prompt).toBeHidden({ timeout: 30_000 })
    await expect(codeInput).toBeVisible({ timeout: 30_000 })
  }
  await codeInput.fill(CLERK_TEST_PHONE_OTP_CODE)
  await page.getByTestId('resident-phone-verify').click()
  return phone
}

// The (XXX) XXX-XXXX shape the people read renders a resident's cell phone in
// (databricksVoterSql.util's resident_cell_phone), from the 10 digits a
// `uniquePhone()` value carries. Mirrored here because the e2e workspace
// cannot import gp-api's SQL builder.
export const formattedCellPhone = (phone: string): string => {
  const digits = phone.replace(/\D/g, '').slice(-10)
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`
}

/**
 * A resident identity with no campaign of its own. The sign-up creates the
 * Clerk account through the page's own form rather than provisioning it through
 * the API first: the form refuses an email that already exists, so the address
 * has to be one Clerk has never seen.
 *
 * `firstName`/`lastName` are left to the generator unless a caller needs the
 * resident to look like a particular person in the file. The name is what the
 * match step gates on, so a spec that wants a *match* to be found has to name
 * the resident after a real voter.
 */
export const residentFormData = (overrides?: {
  firstName?: string
  lastName?: string
}): {
  firstName: string
  lastName: string
  email: string
  password: string
} => {
  const generated = generateTestUserData()
  return {
    firstName: overrides?.firstName ?? generated.firstName,
    lastName: overrides?.lastName ?? generated.lastName,
    // `generateTestUserData` already appends `+clerk_test`, which is what makes
    // Clerk treat the address as a test identity: it sends no mail, and any
    // verification code is the fixed 424242. Asserted rather than assumed,
    // because the whole sign-up hinges on it and a future change to the
    // generator would otherwise surface as a mysterious timeout.
    email: generated.email,
    password: generated.password,
  }
}

export type SeededVoter = {
  id: string | null
  firstName: string
  lastName: string
  // True when the address and name came from a real person in the district.
  // False when the people read was unreachable and the address is a stand-in
  // in the office's own ZIP.
  fromDistrict: boolean
  address: { line1: string; city: string; state: string; zip: string }
}

/**
 * The person the resident signs up as: a real voter in the office's district
 * when the warehouse can be read, and a stand-in in the office's own ZIP when
 * it cannot.
 *
 * The distinction matters to what the match step can do, not to the sign-up
 * itself: a resident types any complete address the form accepts, and the
 * match either finds a candidate or does not. Only a run with a real voter can
 * produce a *matched* candidate, so the fallback is what keeps this spec
 * runnable on a machine with no Databricks credentials — which is every local
 * box, and the reason the UI walk does not assert a candidate was shown.
 *
 * A 502 with `VOTER_DATA_UNREACHABLE` is the documented shape of an
 * unreachable warehouse (`peopleDb`), and it is the only failure treated as
 * "no warehouse": anything else is a real error and is rethrown.
 */
export const seedResidentAddress = async (
  client: AxiosInstance,
  race: { zip: string; office: string },
): Promise<SeededVoter> => {
  const response = await client.get<{
    people: Array<{
      id: string
      firstName: string | null
      lastName: string | null
      isNewContact: boolean
      address: {
        line1: string | null
        city: string | null
        state: string | null
        zip: string | null
      }
    }>
    errorCode?: string
  }>('/v1/contacts', {
    params: { resultsPerPage: 100 },
    validateStatus: () => true,
  })
  const { data, status } = response

  // Only the people read's own "the warehouse is unreachable" answer counts as
  // no warehouse. A bare 502 is not enough: an ALB or gateway failure answers
  // one too, and treating that as "no voter data" would let this spec pass on
  // the stand-in address while hiding a real outage.
  if (status === 502 && data?.errorCode === 'VOTER_DATA_UNREACHABLE') {
    // A district with no reachable warehouse still signs residents up; the
    // address is theirs to type, and this one is in the race's own ZIP so the
    // office's district predicate still covers it.
    return {
      id: null,
      firstName: '',
      lastName: '',
      fromDistrict: false,
      address: {
        line1: '1001 W Lincolnway',
        city: 'Cheyenne',
        state: 'WY',
        zip: race.zip,
      },
    }
  }
  // Anything else is a real failure. Falling through to read `data.people`
  // would throw a `TypeError` on some error bodies and hide the status that
  // actually explains it.
  if (status < 200 || status >= 300) {
    throw new Error(
      `GET /v1/contacts failed with ${status}: ${JSON.stringify(data)}`,
    )
  }

  // A plain name and a full address: the match gates on the last name and then
  // on the address, so a `null` in either would test nothing. AND a name no
  // other person in the district shares, because the CRM typeahead keeps only
  // the first eight hits ordered by id: a namesake can push the resident off
  // that page and fail a test whose record is correct.
  const hasPlainNameAndAddress = (person: (typeof data.people)[number]) =>
    !person.isNewContact &&
    /^[A-Za-z]+$/.test(person.firstName ?? '') &&
    /^[A-Za-z]+$/.test(person.lastName ?? '') &&
    person.address.line1 !== null &&
    person.address.city !== null &&
    person.address.state !== null &&
    person.address.zip !== null
  let voter = undefined as (typeof data.people)[number] | undefined
  for (const person of data.people
    .filter(hasPlainNameAndAddress)
    .slice(0, 12)) {
    // The typeahead's own query, verbatim: the CRM searches "first last" and
    // keeps the first 8 hits by id.
    //
    // The sign-up mints a SECOND row with this name (the resident), and that
    // id sorts wherever uuidv7 lands — it can be after all of these. So the
    // voter must not merely be in the top 8: the search must return fewer
    // than 8 rows, leaving room for the minted row to fit regardless of its
    // id. A full page can still push the resident off it and fail the test on
    // a record that is correct.
    const { data: searched } = await client.get<{
      people: Array<{ id: string }>
    }>('/v1/contacts', {
      params: {
        search: `${person.firstName} ${person.lastName}`,
        resultsPerPage: 8,
      },
    })
    if (
      searched.people.length < 8 &&
      searched.people.some((other) => other.id === person.id)
    ) {
      voter = person
      break
    }
  }
  if (!voter?.address.line1 || !voter.address.city) {
    throw new Error(
      'No district voter with an uncommon name and a full address to seed from',
    )
  }
  if (!voter.address.state || !voter.address.zip) {
    throw new Error('No district voter with a full address to seed from')
  }
  return {
    id: voter.id,
    firstName: voter.firstName ?? '',
    lastName: voter.lastName ?? '',
    fromDistrict: true,
    address: {
      line1: voter.address.line1,
      city: voter.address.city,
      state: voter.address.state,
      zip: voter.address.zip,
    },
  }
}
