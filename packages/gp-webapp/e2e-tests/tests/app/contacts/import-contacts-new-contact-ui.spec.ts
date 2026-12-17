import { expect, test } from 'src/fixtures/test'
import type {
  ContactUpload,
  ContactUploadColumnMapping,
  ContactsStats,
  ListContactUploadRowsResponse,
  PeopleListResponse,
  Person,
  PresignContactUploadFileResponse,
} from '@goodparty_org/contracts'
import {
  closePersonPanel,
  gotoCrmContacts,
  openPersonViaTypeahead,
} from 'src/helpers/crm-contacts-e2e'
import { blockSlowScripts } from 'src/helpers/navigation.helper'
import { setupProCampaignUser } from 'src/helpers/organizations'
import { uniqueToken } from 'src/helpers/testIdentifiers.helper'

// A Win campaign's imported contacts reach its CRM people read, its counts and
// its person record in the browser — the read-side half of what a Win import
// does. The federated join reads dev's Postgres, which a PR preview's own
// database cannot reach, so this runs only against dev: the same reason
// import-contacts-people-reads.spec.ts carries the tag.
//
// It does NOT cover the Win agent's people_data scope: there is no
// deterministic HTTP surface for an agent's query_people_data (the Win chat
// scope is a live LLM turn, and the background Win agents either use fixed
// signals or refuse test-owned orgs). resolveAgentScope and the SQL join are
// pinned by unit tests instead — peopleDataset.service.test.ts and
// peopleDataQuery.test.ts.

const COLUMN_MAPPING: ContactUploadColumnMapping = {
  firstName: 'First',
  lastName: 'Last',
  email: 'Email',
  cellPhone: 'Phone',
  landline: null,
  addressLine: null,
  city: null,
  zip: null,
}

const nameKey = (value: string | null) =>
  (value ?? '').toLowerCase().replace(/[^a-z]/g, '')

const phoneOf = (person: Person) =>
  [person.cellPhone, person.landline].find((phone) =>
    /^\(\d{3}\) \d{3}-\d{4}$/.test(phone ?? ''),
  ) ?? null

test('a Win campaign’s imported contacts reach its CRM reads and the person record @dev-only', async ({
  page,
}) => {
  test.setTimeout(8 * 60 * 1000)
  await blockSlowScripts(page)
  const { client } = await setupProCampaignUser(page)

  const search = async (term: string) =>
    (
      await client.get<PeopleListResponse>('/v1/contacts', {
        params: { search: term, resultsPerPage: 100 },
      })
    ).data.people
  const count = async (body: Record<string, unknown>) =>
    (
      await client.post<{ count: number; newContactsCount?: number }>(
        '/v1/contacts/count',
        body,
      )
    ).data

  // A voter with a phone whose first and last name nobody else in the
  // district shares, so the row matches them and nobody else.
  const { data: sample } = await client.get<PeopleListResponse>(
    '/v1/contacts',
    { params: { resultsPerPage: 100 } },
  )
  let voter: Person | undefined
  for (const person of sample.people
    .filter((candidate) => phoneOf(candidate))
    .filter((candidate) => /^[A-Za-z]+$/.test(candidate.firstName ?? ''))
    .filter((candidate) => /^[A-Za-z]+$/.test(candidate.lastName ?? ''))
    .slice(0, 10)) {
    const namesakes = (await search(person.lastName ?? '')).filter(
      (other) =>
        nameKey(other.lastName) === nameKey(person.lastName) &&
        nameKey(other.firstName) === nameKey(person.firstName),
    )
    if (namesakes.length === 1) {
      voter = person
      break
    }
  }
  expect(voter, 'a voter with a phone and a name of their own').toBeDefined()
  const voterPhone = phoneOf(voter!) ?? ''

  const token = uniqueToken()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
  const lastName = `Zzyq${token.replace(/\d/g, (digit) => 'abcdefghij'[Number(digit)] ?? 'a')}`
  const jordanEmail = `new-contact-ui-jordan-${token}@example.com`
  const caseyEmail = `new-contact-ui-casey-${token}@example.com`
  const voterEmail = `new-contact-ui-voter-${token}@example.com`
  const csv = [
    'First,Last,Email,Phone',
    `Jordan,${lastName},${jordanEmail},`,
    `Casey,${lastName},${caseyEmail},`,
    `${voter!.firstName},${voter!.lastName},${voterEmail},"${voterPhone}"`,
  ].join('\n')

  const { data: presign } = await client.post<PresignContactUploadFileResponse>(
    '/v1/contact-uploads/presign',
    {
      byteSize: Buffer.byteLength(csv),
      fileName: 'new-contact-ui.csv',
      name: `Agent Reads E2E ${token.slice(-6)}`,
      consentAffirmed: true,
      columnMapping: COLUMN_MAPPING,
    },
  )
  try {
    const put = await fetch(presign.uploadUrl, {
      method: 'PUT',
      body: csv,
      headers: { 'Content-Type': 'text/csv' },
    })
    expect(put.status).toBe(200)
    await client.post(`/v1/contact-uploads/${presign.uploadId}/uploaded`)

    await expect
      .poll(
        async () =>
          (
            await client.get<ContactUpload>(
              `/v1/contact-uploads/${presign.uploadId}`,
            )
          ).data.status,
        { timeout: 4 * 60 * 1000, intervals: [3000] },
      )
      .toBe('complete')
    const { data: upload } = await client.get<ContactUpload>(
      `/v1/contact-uploads/${presign.uploadId}`,
    )
    expect(upload).toMatchObject({ newCount: 2, matchedCount: 1 })

    const { data: processed } = await client.get<ListContactUploadRowsResponse>(
      `/v1/contact-uploads/${presign.uploadId}/rows`,
      { params: { outcome: 'processed' } },
    )
    const newIds = processed.rows
      .filter((row) => row.isNewPerson)
      .map((row) => row.personId)
    expect(newIds).toHaveLength(2)
    // The matched row points at the district voter it already knew, so the
    // import gave an existing person a new field instead of a new person.
    const matchedRow = processed.rows.find((row) => row.email === voterEmail)
    expect(matchedRow?.personId).toBe(voter!.id)
    expect(matchedRow?.isNewPerson).toBe(false)

    // The Win CRM people read sees the import: both new contacts come back
    // under the unique surname, flagged as new contacts.
    const added = await search(lastName)
    expect(added.map((person) => person.email).sort()).toEqual(
      [jordanEmail, caseyEmail].sort(),
    )
    for (const person of added) {
      expect(newIds).toContain(person.id)
      expect(person).toMatchObject({
        lastName,
        isNewContact: true,
        registeredVoter: null,
        politicalParty: null,
        lalVoterId: null,
      })
    }

    // The same overlay the Win people scope joins (`contactOverlayTable`):
    // counts split voters from new contacts, and the district stats carry the
    // new-contact subset the Win agent is told to subtract from a voter count.
    expect(await count({ source: ['imported'] })).toMatchObject({
      count: 2,
      newContactsCount: 2,
    })
    const { data: stats } =
      await client.get<ContactsStats>('/v1/contacts/stats')
    expect(stats.newContactsCount).toBe(2)

    // The browser reads it the same way. The Voter Data page itself shows the
    // import: the stat card gains its "New contacts added" row, and the
    // all-contacts card says "All voters and contacts".
    await gotoCrmContacts(page)
    await expect(page.getByRole('heading', { name: 'Voter Data' })).toBeVisible(
      { timeout: 20_000 },
    )
    await expect(
      page.getByText('New contacts added', { exact: true }).first(),
    ).toBeVisible({ timeout: 30_000 })
    await expect(
      page.getByRole('heading', { name: 'All voters and contacts' }).first(),
    ).toBeVisible({ timeout: 30_000 })

    // The typeahead finds the imported person, and the record says they are
    // not in the voter file.
    const jordan = added.find((person) => person.email === jordanEmail)!
    const panel = await openPersonViaTypeahead(page, jordan)
    await expect(panel.getByText('Not in your voter file').first()).toBeVisible(
      { timeout: 15_000 },
    )
    await closePersonPanel(panel)

    // And the matched voter: the record is the voter file's own person, with
    // the email the import supplied in place of the file's blank.
    const matchedPanel = await openPersonViaTypeahead(page, {
      id: voter!.id,
      firstName: voter!.firstName,
      lastName: voter!.lastName,
      nameSuffix: voter!.nameSuffix ?? null,
      age: voter!.age,
      gender: voter!.gender,
      homeowner: voter!.homeowner,
      cellPhone: voter!.cellPhone,
    })
    await expect(
      matchedPanel.getByText(voterEmail, { exact: true }).first(),
    ).toBeVisible({ timeout: 15_000 })
    // A matched person is in the voter file, so the new-contact badge is not
    // on their record.
    await expect(
      matchedPanel.getByText('Not in your voter file', { exact: true }),
    ).toHaveCount(0)
  } finally {
    await client.delete(`/v1/contact-uploads/${presign.uploadId}`, {
      validateStatus: () => true,
    })
  }
})
