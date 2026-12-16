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
  gotoCrmContacts,
  openPersonViaTypeahead,
} from 'src/helpers/crm-contacts-e2e'
import { blockSlowScripts } from 'src/helpers/navigation.helper'
import { setupProCampaignUser } from 'src/helpers/organizations'
import { uniqueToken } from 'src/helpers/testIdentifiers.helper'

// The Win agent's people read joins the org's imported contacts through the
// same federated join over dev's Postgres that the CRM read uses. A PR preview
// writes its imports to its own database, which Databricks cannot reach. So
// this runs only against dev, where this test's rows are the rows the join
// reads — the same reason import-contacts-people-reads.spec.ts carries the tag.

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

test('a Win campaign reads its imported contacts in the CRM and its people scope @dev-only', async ({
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
  const jordanEmail = `agent-reads-jordan-${token}@example.com`
  const caseyEmail = `agent-reads-casey-${token}@example.com`
  const voterEmail = `agent-reads-voter-${token}@example.com`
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
      fileName: 'agent-reads.csv',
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
    // new-contact subset the Win agent is told to subtract.
    expect(await count({ source: ['imported'] })).toMatchObject({
      count: 2,
      newContactsCount: 2,
    })
    const { data: stats } =
      await client.get<ContactsStats>('/v1/contacts/stats')
    expect(stats.newContactsCount).toBe(2)

    // The browser reads it the same way: the typeahead finds the imported
    // person and the record says they are not in the voter file.
    await gotoCrmContacts(page)
    const jordan = added.find((person) => person.email === jordanEmail)!
    const panel = await openPersonViaTypeahead(page, jordan)
    await expect(panel.getByText('Not in your voter file').first()).toBeVisible(
      { timeout: 15_000 },
    )
  } finally {
    await client.delete(`/v1/contact-uploads/${presign.uploadId}`, {
      validateStatus: () => true,
    })
  }
})
