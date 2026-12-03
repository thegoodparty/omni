import { randomUUID } from 'node:crypto'
import { HttpStatus } from '@nestjs/common'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  OfficeLevel,
  OutreachStatus,
  OutreachType,
} from '../../generated/prisma'
import { ContactsService } from '@/contacts/services/contacts.service'
import { PersonsService } from '@/electionDb/persons/persons.service'
import { EmailService } from '@/email/email.service'
import { appEnvOverrides } from '@/shared/test-utils/appEnvOverrides'
import { useTestService } from '@/test-service'
import { EmailDomainCheckService } from '../services/emailDomainCheck.service'

const service = useTestService()

const sendEmail = vi.fn()
const findUndeliverableDomains = vi.fn()

let winSlug: string
let officeSlug: string
let campaignId: number

const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`

const winHeaders = () => ({ 'x-organization-slug': winSlug })
const serveHeaders = () => ({ 'x-organization-slug': officeSlug })

beforeEach(async () => {
  sendEmail.mockReset().mockResolvedValue(undefined)
  findUndeliverableDomains.mockReset().mockResolvedValue(new Set<string>())
  vi.spyOn(service.app.get(EmailService), 'sendEmail').mockImplementation(
    sendEmail,
  )
  vi.spyOn(
    service.app.get(EmailDomainCheckService),
    'findUndeliverableDomains',
  ).mockImplementation(findUndeliverableDomains)

  const suffix = unique()
  winSlug = `campaign-${suffix}`
  officeSlug = `eo-${suffix}`
  campaignId = Math.floor(Math.random() * 1_000_000) + 1000

  await service.prisma.organization.create({
    data: { slug: winSlug, ownerId: service.user.id },
  })
  await service.prisma.campaign.create({
    data: {
      id: campaignId,
      organizationSlug: winSlug,
      userId: service.user.id,
      slug: `jane-${suffix}`,
      isPro: true,
      details: { state: 'TX', zip: '78634' },
      data: {},
    },
  })
  await service.prisma.organization.create({
    data: { slug: officeSlug, ownerId: service.user.id },
  })
  await service.prisma.electedOffice.create({
    data: {
      userId: service.user.id,
      organizationSlug: officeSlug,
      campaignId,
    },
  })
})

const draftBody = (overrides: object = {}) => ({
  goal: 'Invite neighbors to the town hall',
  layout: 'newsletter',
  theme: 'classic_blue',
  subject: 'Town hall on Thursday',
  body: 'Join us at 7pm.',
  ...overrides,
})

const saveWin = (body: object) =>
  service.client.post('/v1/outreach/email', body, {
    headers: winHeaders(),
    validateStatus: () => true,
  })

const saveServe = (body: object) =>
  service.client.post('/v1/outreach/serve/email', body, {
    headers: serveHeaders(),
    validateStatus: () => true,
  })

describe('POST /v1/outreach/email (Win draft)', () => {
  it('creates a draft with the sender, then updates it in place', async () => {
    const created = await saveWin(draftBody())
    expect(created.status).toBe(HttpStatus.CREATED)
    expect(created.data).toMatchObject({
      status: 'draft',
      layout: 'newsletter',
      subject: 'Town hall on Thursday',
      recipientCount: 0,
    })

    const updated = await saveWin(
      draftBody({ id: created.data.id, subject: 'Moved to Friday' }),
    )
    expect(updated.data).toMatchObject({
      id: created.data.id,
      subject: 'Moved to Friday',
    })
    expect(await service.prisma.outreach.count()).toBe(1)

    const fetched = await service.client.get(
      `/v1/outreach/email/${created.data.id}`,
      { headers: winHeaders() },
    )
    expect(fetched.data.subject).toBe('Moved to Friday')

    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: created.data.id },
    })
    expect(row).toMatchObject({
      outreachType: OutreachType.email,
      status: OutreachStatus.draft,
      campaignId,
      organizationSlug: winSlug,
    })
  })

  it('reads the paid-for-by text from the committee, like SMS', async () => {
    await service.prisma.tcrCompliance.create({
      data: {
        campaignId,
        committeeName: 'Jane for Texas',
        ein: '12-3456789',
        postalAddress: '123 Main St',
        websiteDomain: 'example.com',
        filingUrl: 'https://example.com/filing',
        phone: '5551234567',
        email: 'test@example.com',
        officeLevel: OfficeLevel.state,
      },
    })
    const res = await saveWin(draftBody())
    expect(res.data.paidForBy).toBe('Jane for Texas')
  })

  it('requires a button on call to action', async () => {
    const res = await saveWin(draftBody({ layout: 'call_to_action' }))
    expect(res.status).toBe(HttpStatus.BAD_REQUEST)

    const ok = await saveWin(
      draftBody({
        layout: 'call_to_action',
        buttonLabel: 'RSVP',
        buttonUrl: 'https://example.com/rsvp',
      }),
    )
    expect(ok.status).toBe(HttpStatus.CREATED)
    expect(ok.data).toMatchObject({ buttonLabel: 'RSVP' })
  })

  it('rejects links that are not https, and unknown layouts or themes', async () => {
    const link = { buttonLabel: 'RSVP', buttonUrl: 'http://example.com' }
    expect((await saveWin(draftBody(link))).status).toBe(HttpStatus.BAD_REQUEST)
    expect((await saveWin(draftBody({ layout: 'poster' }))).status).toBe(
      HttpStatus.BAD_REQUEST,
    )
    expect((await saveWin(draftBody({ theme: 'neon' }))).status).toBe(
      HttpStatus.BAD_REQUEST,
    )
  })

  it('refuses edits once the send has left draft', async () => {
    const created = await saveWin(draftBody())
    await service.prisma.outreach.update({
      where: { id: created.data.id },
      data: { status: OutreachStatus.pending },
    })
    const res = await saveWin(draftBody({ id: created.data.id }))
    expect(res.status).toBe(HttpStatus.CONFLICT)
  })

  it('keeps a saved send time editable after it passes', async () => {
    const date = new Date(Date.now() + 3600_000).toISOString()
    const created = await saveWin(draftBody({ date }))
    await service.prisma.outreach.update({
      where: { id: created.data.id },
      data: { date: new Date(Date.now() - 3600_000) },
    })
    const past = (
      await service.prisma.outreach.findUniqueOrThrow({
        where: { id: created.data.id },
      })
    ).date?.toISOString()
    const res = await saveWin(
      draftBody({ id: created.data.id, date: past, subject: 'New' }),
    )
    expect(res.status).toBe(HttpStatus.CREATED)
  })

  it('refuses a send time more than 30 days out', async () => {
    const date = new Date(Date.now() + 31 * 24 * 3600 * 1000).toISOString()
    const res = await saveWin(draftBody({ date }))
    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })
})

describe('Serve routes', () => {
  it('creates an office-scoped draft with no campaign on the row', async () => {
    const res = await saveServe(draftBody())
    expect(res.status).toBe(HttpStatus.CREATED)
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: res.data.id },
    })
    expect(row).toMatchObject({
      campaignId: null,
      organizationSlug: officeSlug,
    })
  })

  it("never serves one product's draft to the other", async () => {
    const win = await saveWin(draftBody())
    const serve = await saveServe(draftBody())

    const winFromServe = await service.client.get(
      `/v1/outreach/serve/email/${win.data.id}`,
      { headers: serveHeaders(), validateStatus: () => true },
    )
    const serveFromWin = await service.client.get(
      `/v1/outreach/email/${serve.data.id}`,
      { headers: winHeaders(), validateStatus: () => true },
    )
    expect(winFromServe.status).toBe(HttpStatus.NOT_FOUND)
    expect(serveFromWin.status).toBe(HttpStatus.NOT_FOUND)
  })

  it('deletes an office draft, and only its own drafts', async () => {
    const win = await saveWin(draftBody())
    const serve = await saveServe(draftBody())
    const del = (id: number) =>
      service.client.delete(`/v1/outreach/serve/email/${id}`, {
        headers: serveHeaders(),
        validateStatus: () => true,
      })

    expect((await del(win.data.id)).status).toBe(HttpStatus.NOT_FOUND)
    expect((await del(serve.data.id)).status).toBe(HttpStatus.NO_CONTENT)
    expect(
      await service.prisma.outreach.findUnique({
        where: { id: serve.data.id },
      }),
    ).toBeNull()
    expect(
      await service.prisma.outreach.findUnique({ where: { id: win.data.id } }),
    ).not.toBeNull()
  })

  it('refuses to delete an office email that is no longer a draft', async () => {
    const serve = await saveServe(draftBody())
    await service.prisma.outreach.update({
      where: { id: serve.data.id },
      data: { status: OutreachStatus.pending },
    })
    const res = await service.client.delete(
      `/v1/outreach/serve/email/${serve.data.id}`,
      { headers: serveHeaders(), validateStatus: () => true },
    )
    expect(res.status).toBe(HttpStatus.CONFLICT)
  })
})

describe('sender', () => {
  it('is created on first use from the owner name, forwarding to the login email', async () => {
    const res = await service.client.get('/v1/outreach/email/sender', {
      headers: winHeaders(),
    })
    expect(res.data).toMatchObject({
      localPart: 'johnny.goodparty',
      displayName: 'Johnny Goodparty',
      forwardToEmail: 'tests@goodparty.org',
      pendingForwardToEmail: null,
      warmingStep: 0,
      availableCap: 1000,
      profileUrl: null,
    })
    expect(res.data.address).toMatch(/^johnny\.goodparty@outreachmail/)
  })

  it('prefers the campaign email for forwarding', async () => {
    await service.prisma.campaign.update({
      where: { id: campaignId },
      data: { campaignEmail: 'team@jane.example' },
    })
    const res = await service.client.get('/v1/outreach/email/sender', {
      headers: winHeaders(),
    })
    expect(res.data.forwardToEmail).toBe('team@jane.example')
  })

  describe('profileUrl', () => {
    const slug = 'jane-doe-1a2b3c4d'
    const senderPaths = [
      ['Win', '/v1/outreach/email/sender', winHeaders],
      ['Serve', '/v1/outreach/serve/email/sender', serveHeaders],
    ] as const

    const publishProfile = () =>
      service.prisma.personProfile.create({
        data: {
          personId: randomUUID(),
          userId: service.user.id,
          publishedAt: new Date(),
        },
      })

    beforeEach(() => {
      appEnvOverrides.WEBAPP_ROOT = 'https://dev.goodparty.org'
    })

    it.each(senderPaths)(
      'is the %s owner’s live public profile',
      async (_mode, path, headers) => {
        const { personId } = await publishProfile()
        vi.spyOn(
          service.app.get(PersonsService),
          'getPersons',
        ).mockResolvedValue([{ id: personId, slug }] as Awaited<
          ReturnType<PersonsService['getPersons']>
        >)
        const res = await service.client.get(path, { headers: headers() })
        expect(res.data.profileUrl).toBe(
          `https://dev.goodparty.org/people/${slug}`,
        )
      },
    )

    it.each(senderPaths)(
      'is null on %s without a published profile',
      async (_mode, path, headers) => {
        await service.prisma.personProfile.create({
          data: { personId: randomUUID(), userId: service.user.id },
        })
        const res = await service.client.get(path, { headers: headers() })
        expect(res.status).toBe(HttpStatus.OK)
        expect(res.data.profileUrl).toBeNull()
      },
    )

    it.each(senderPaths)(
      'is null on %s while election-api is down, without failing the read',
      async (_mode, path, headers) => {
        await publishProfile()
        vi.spyOn(
          service.app.get(PersonsService),
          'getPersons',
        ).mockRejectedValue(new Error('election-api down'))
        const res = await service.client.get(path, { headers: headers() })
        expect(res.status).toBe(HttpStatus.OK)
        expect(res.data).toMatchObject({
          localPart: expect.any(String),
          profileUrl: null,
        })
      },
    )

    it.each(senderPaths)(
      'is null on %s once the lookup outlasts its bound',
      async (_mode, path, headers) => {
        appEnvOverrides.SENDER_PROFILE_TIMEOUT_MS = 50
        await publishProfile()
        vi.spyOn(service.app.get(PersonsService), 'getPersons').mockReturnValue(
          new Promise((resolve) => onTestFinished(() => resolve([]))),
        )
        const startedAt = Date.now()
        const res = await service.client.get(path, { headers: headers() })
        expect(Date.now() - startedAt).toBeLessThan(1500)
        expect(res.status).toBe(HttpStatus.OK)
        expect(res.data).toMatchObject({
          localPart: expect.any(String),
          profileUrl: null,
        })
      },
    )
  })

  it('numbers the local part when another organization has it', async () => {
    await service.client.get('/v1/outreach/email/sender', {
      headers: winHeaders(),
    })
    const office = await service.client.get('/v1/outreach/serve/email/sender', {
      headers: serveHeaders(),
    })
    expect(office.data.localPart).toBe('johnny.goodparty2')
  })

  it('starts a confirmation instead of changing the forward-to address', async () => {
    const res = await service.client.patch(
      '/v1/outreach/email/sender',
      { forwardToEmail: 'New@Jane.example' },
      { headers: winHeaders() },
    )
    expect(res.data).toMatchObject({
      forwardToEmail: 'tests@goodparty.org',
      pendingForwardToEmail: 'new@jane.example',
    })
    const row = await service.prisma.outreachEmailSender.findUniqueOrThrow({
      where: { organizationSlug: winSlug },
    })
    expect(row.pendingForwardTokenHash).toHaveLength(64)
    expect(row.pendingForwardExpiresAt).not.toBeNull()
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(sendEmail.mock.calls[0]?.[0]).toMatchObject({
      to: 'new@jane.example',
    })
    expect(JSON.stringify(sendEmail.mock.calls[0]?.[0])).toContain(
      '/email/forward-confirm/',
    )
  })

  it('refuses a confirmation email on Win without Pro', async () => {
    await service.prisma.campaign.update({
      where: { id: campaignId },
      data: { isPro: false },
    })
    const res = await service.client.patch(
      '/v1/outreach/email/sender',
      { forwardToEmail: 'new@jane.example' },
      { headers: winHeaders(), validateStatus: () => true },
    )
    expect(res.status).toBe(HttpStatus.FORBIDDEN)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  const changeTo = (path: string, headers: object, n: number) =>
    service.client.patch(
      path,
      { forwardToEmail: `new${n}@jane.example` },
      { headers, validateStatus: () => true },
    )

  it('sends 5 confirmation emails a day, then refuses the 6th', async () => {
    for (let n = 1; n <= 5; n++) {
      const ok = await changeTo('/v1/outreach/email/sender', winHeaders(), n)
      expect(ok.status).toBe(HttpStatus.OK)
    }
    const sixth = await changeTo('/v1/outreach/email/sender', winHeaders(), 6)
    expect(sixth.status).toBe(HttpStatus.TOO_MANY_REQUESTS)
    expect(sixth.data.message).toBe(
      "You've changed your reply address too many times today. Try again tomorrow.",
    )
    expect(sendEmail).toHaveBeenCalledTimes(5)
  })

  it('gives the slot back when the confirmation email fails', async () => {
    sendEmail.mockRejectedValue(new Error('down'))
    for (let n = 1; n <= 6; n++) {
      const res = await changeTo('/v1/outreach/email/sender', winHeaders(), n)
      expect(res.status).toBe(HttpStatus.BAD_GATEWAY)
    }
  })

  it('counts each organization separately and only the last 24 hours', async () => {
    for (let n = 1; n <= 5; n++) {
      await changeTo('/v1/outreach/email/sender', winHeaders(), n)
    }
    const office = await changeTo(
      '/v1/outreach/serve/email/sender',
      serveHeaders(),
      1,
    )
    expect(office.status).toBe(HttpStatus.OK)

    await service.prisma.outreachEmailForwardConfirmation.updateMany({
      where: { sender: { organizationSlug: winSlug } },
      data: { createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    })
    const again = await changeTo('/v1/outreach/email/sender', winHeaders(), 7)
    expect(again.status).toBe(HttpStatus.OK)
  })

  it('frees one slot when only one send is older than 24 hours', async () => {
    for (let n = 1; n <= 5; n++) {
      await changeTo('/v1/outreach/email/sender', winHeaders(), n)
    }
    const oldest =
      await service.prisma.outreachEmailForwardConfirmation.findFirstOrThrow({
        where: { sender: { organizationSlug: winSlug } },
        orderBy: { id: 'asc' },
      })
    await service.prisma.outreachEmailForwardConfirmation.update({
      where: { id: oldest.id },
      data: { createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    })
    const freed = await changeTo('/v1/outreach/email/sender', winHeaders(), 6)
    expect(freed.status).toBe(HttpStatus.OK)
    const next = await changeTo('/v1/outreach/email/sender', winHeaders(), 7)
    expect(next.status).toBe(HttpStatus.TOO_MANY_REQUESTS)
  })

  it('clears a pending change when the current address is requested again', async () => {
    await service.client.patch(
      '/v1/outreach/email/sender',
      { forwardToEmail: 'new@jane.example' },
      { headers: winHeaders() },
    )
    const res = await service.client.patch(
      '/v1/outreach/email/sender',
      { forwardToEmail: 'tests@goodparty.org' },
      { headers: winHeaders() },
    )
    expect(res.data.pendingForwardToEmail).toBeNull()
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })
})

const listFor = (organizationSlug: string) =>
  service.prisma.voterFileFilter.create({
    data: { organizationSlug, name: `Supporters ${unique()}` },
  })

const estimateOf = async (path: string, id: number, slug: string) =>
  (
    await service.client.get(`/v1/outreach/${path}/${id}`, {
      headers: { 'x-organization-slug': slug },
    })
  ).data.estimate

const countPage = (totalResults: number) => ({
  people: [],
  pagination: {
    totalResults,
    currentPage: 1,
    pageSize: 1,
    totalPages: 1,
    hasNextPage: false,
    hasPreviousPage: false,
  },
})

describe('the audience', () => {
  it('saves the list and prices the send from the email count', async () => {
    const count = vi
      .spyOn(service.app.get(ContactsService), 'findContactsForFilter')
      .mockResolvedValue(countPage(4800))
    const list = await listFor(winSlug)

    const res = await saveWin(draftBody({ voterFileFilterId: list.id }))

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data.voterFileFilterId).toBe(list.id)
    expect(count).not.toHaveBeenCalled()
    expect(await estimateOf('email', res.data.id, winSlug)).toEqual({
      audienceCount: 4800,
      warmingCap: 1000,
      recipientCap: 1000,
      priceCents: 1000,
    })
    expect(count).toHaveBeenCalledWith(
      expect.objectContaining({ id: list.id, hasEmail: true }),
      { resultsPerPage: 1, page: 1 },
      expect.objectContaining({ slug: winSlug }),
    )
  })

  it('has no estimate until a list is picked', async () => {
    const count = vi.spyOn(
      service.app.get(ContactsService),
      'findContactsForFilter',
    )
    const res = await saveWin(draftBody())
    expect(res.data.voterFileFilterId).toBeNull()
    expect(await estimateOf('email', res.data.id, winSlug)).toBeNull()
    expect(count).not.toHaveBeenCalled()
  })

  it('refuses a list another organization saved', async () => {
    const officeList = await listFor(officeSlug)
    const res = await saveWin(draftBody({ voterFileFilterId: officeList.id }))
    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('counts an office send against the office list', async () => {
    const count = vi
      .spyOn(service.app.get(ContactsService), 'findContactsForFilter')
      .mockResolvedValue(countPage(12))
    const list = await listFor(officeSlug)

    const res = await saveServe(draftBody({ voterFileFilterId: list.id }))

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(
      await estimateOf('serve/email', res.data.id, officeSlug),
    ).toMatchObject({
      audienceCount: 12,
      recipientCap: 12,
    })
    expect(count).toHaveBeenCalledWith(
      expect.objectContaining({ id: list.id, hasEmail: true }),
      expect.anything(),
      expect.objectContaining({ slug: officeSlug }),
    )
    const winList = await listFor(winSlug)
    const crossed = await saveServe(
      draftBody({ voterFileFilterId: winList.id }),
    )
    expect(crossed.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('reads no voter data for a Win draft without Pro', async () => {
    await service.prisma.campaign.update({
      where: { id: campaignId },
      data: { isPro: false },
    })
    const count = vi.spyOn(
      service.app.get(ContactsService),
      'findContactsForFilter',
    )
    const list = await listFor(winSlug)
    const res = await saveWin(draftBody({ voterFileFilterId: list.id }))
    expect(res.status).toBe(HttpStatus.CREATED)
    expect(await estimateOf('email', res.data.id, winSlug)).toBeNull()
    expect(count).not.toHaveBeenCalled()
  })

  it('still saves a draft that carries the old consent field', async () => {
    const list = await listFor(winSlug)
    const res = await saveWin(
      draftBody({ voterFileFilterId: list.id, consentConfirmed: true }),
    )
    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data.voterFileFilterId).toBe(list.id)
  })
})

const audienceCounts = (path: string, body: object, slug: string) =>
  service.client.post(`/v1/outreach/${path}/audience-counts`, body, {
    headers: { 'x-organization-slug': slug },
  })

const withImportedContacts = () =>
  vi
    .spyOn(service.app.get(ContactsService), 'resolvePeopleDataset')
    .mockImplementation(async (organization) => ({
      base: 'voters',
      overlayOrgSlug: organization.slug,
      overlayDistrictId: 'district',
    }))

// One imported row for the organization: matched to a person, and with an
// email address unless `email` is null.
const importContact = async (
  organizationSlug: string,
  email: string | null = `${unique()}@example.com`,
) => {
  const upload = await service.prisma.contactUpload.create({
    data: {
      organizationSlug,
      name: 'Imported',
      fileName: 'contacts.csv',
      fileKey: `uploads/${unique()}.csv`,
      firstNameColumn: 'First',
      lastNameColumn: 'Last',
      consentAffirmedAt: new Date(),
    },
  })
  await service.prisma.contactUploadMatch.create({
    data: {
      uploadId: upload.id,
      organizationSlug,
      rowIndex: 0,
      email,
      personId: crypto.randomUUID(),
    },
  })
}

const countBatch = () =>
  vi.spyOn(service.app.get(ContactsService), 'countContactsForFilters')

describe('POST /audience-counts', () => {
  it('counts everyone and each asked-for list in one request', async () => {
    withImportedContacts()
    await importContact(winSlug)
    const first = await listFor(winSlug)
    const second = await listFor(winSlug)
    const count = countBatch().mockImplementation(async (filters) =>
      filters.map((filter) =>
        filter.id === first.id ? 3 : filter.id === second.id ? 0 : 40,
      ),
    )

    const res = await audienceCounts(
      'email',
      { everyone: true, listIds: [first.id, second.id] },
      winSlug,
    )

    expect(res.data).toEqual({
      anyoneWithEmail: true,
      everyone: 40,
      lists: expect.arrayContaining([
        { id: first.id, count: 3 },
        { id: second.id, count: 0 },
      ]),
      uploads: [],
    })
    expect(count).toHaveBeenCalledTimes(1)
    const [filters, organization, options] = count.mock.calls[0] ?? []
    expect(filters).toEqual([
      { hasEmail: true },
      expect.objectContaining({ id: first.id, hasEmail: true }),
      expect.objectContaining({ id: second.id, hasEmail: true }),
    ])
    expect(organization).toEqual(expect.objectContaining({ slug: winSlug }))
    expect(options).toEqual({
      sharedFilters: { hasEmail: true },
      concurrency: 3,
      dataset: expect.objectContaining({ overlayOrgSlug: winSlug }),
    })
  })

  it('reads no warehouse for an organization that imported no one', async () => {
    vi.spyOn(
      service.app.get(ContactsService),
      'resolvePeopleDataset',
    ).mockResolvedValue({ base: 'voters' })
    const list = await listFor(winSlug)
    const count = countBatch()

    const res = await audienceCounts(
      'email',
      { everyone: true, listIds: [list.id] },
      winSlug,
    )

    expect(res.data).toEqual({
      anyoneWithEmail: false,
      everyone: 0,
      lists: [{ id: list.id, count: 0 }],
      uploads: [],
    })
    expect(count).not.toHaveBeenCalled()
  })

  it('says whether anyone has an email without counting anyone', async () => {
    withImportedContacts()
    const count = countBatch()

    const before = await audienceCounts(
      'email',
      { everyone: false, listIds: [] },
      winSlug,
    )
    await importContact(winSlug, null)
    const withoutEmail = await audienceCounts(
      'email',
      { everyone: false, listIds: [] },
      winSlug,
    )
    await importContact(winSlug)
    const withEmail = await audienceCounts(
      'email',
      { everyone: false, listIds: [] },
      winSlug,
    )

    expect(before.data).toEqual({
      anyoneWithEmail: false,
      everyone: null,
      lists: [],
      uploads: [],
    })
    expect(withoutEmail.data.anyoneWithEmail).toBe(false)
    expect(withEmail.data).toEqual({
      anyoneWithEmail: true,
      everyone: null,
      lists: [],
      uploads: [],
    })
    expect(count).not.toHaveBeenCalled()
  })

  it('leaves out lists that are not the organization’s', async () => {
    withImportedContacts()
    const officeList = await listFor(officeSlug)
    const count = countBatch().mockImplementation(async (filters) =>
      filters.map(() => 7),
    )

    const res = await audienceCounts(
      'email',
      { everyone: false, listIds: [officeList.id] },
      winSlug,
    )

    expect(res.data).toEqual({
      anyoneWithEmail: false,
      everyone: null,
      lists: [],
      uploads: [],
    })
    expect(count).not.toHaveBeenCalled()

    const serve = await audienceCounts(
      'serve/email',
      { everyone: false, listIds: [officeList.id] },
      officeSlug,
    )
    expect(serve.data).toEqual({
      anyoneWithEmail: false,
      everyone: null,
      lists: [{ id: officeList.id, count: 7 }],
      uploads: [],
    })
  })

  it('fails the request when the counts fail', async () => {
    withImportedContacts()
    await importContact(winSlug)
    const list = await listFor(winSlug)
    countBatch().mockRejectedValue(new Error('no district'))

    const res = await audienceCounts(
      'email',
      { everyone: true, listIds: [list.id] },
      winSlug,
    )

    expect(res.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR)
  })

  it('passes on a null count for a list whose statement failed', async () => {
    withImportedContacts()
    const list = await listFor(winSlug)
    countBatch().mockResolvedValue([12, null])

    const res = await audienceCounts(
      'email',
      { everyone: true, listIds: [list.id] },
      winSlug,
    )

    expect(res.data).toEqual({
      anyoneWithEmail: false,
      everyone: 12,
      lists: [{ id: list.id, count: null }],
      uploads: [],
    })
  })

  it('reads no voter data for a Win campaign without Pro', async () => {
    await service.prisma.campaign.update({
      where: { id: campaignId },
      data: { isPro: false },
    })
    const count = countBatch()
    const list = await listFor(winSlug)

    const res = await audienceCounts(
      'email',
      { everyone: true, listIds: [list.id] },
      winSlug,
    )

    expect(res.data).toEqual({
      anyoneWithEmail: false,
      everyone: null,
      lists: [],
      uploads: [],
    })
    expect(count).not.toHaveBeenCalled()
  })

  it('counts the people with an email each asked-for import holds', async () => {
    withImportedContacts()
    await importContact(winSlug)
    const [upload] = await service.prisma.contactUpload.findMany({
      where: { organizationSlug: winSlug },
    })
    const list = await listFor(winSlug)
    const count = countBatch().mockResolvedValue([40, 3, 2])

    const res = await audienceCounts(
      'email',
      { everyone: true, listIds: [list.id], uploadIds: [upload!.id] },
      winSlug,
    )

    expect(res.data).toEqual({
      anyoneWithEmail: true,
      everyone: 40,
      lists: [{ id: list.id, count: 3 }],
      uploads: [{ id: upload!.id, count: 2 }],
    })
    expect(count.mock.calls[0]?.[0]).toEqual([
      { hasEmail: true },
      expect.objectContaining({ id: list.id, hasEmail: true }),
      { contactUploadIds: [upload!.id], hasEmail: true },
    ])
  })

  it('refuses more lists than one request counts', async () => {
    const res = await audienceCounts(
      'email',
      {
        everyone: false,
        listIds: Array.from({ length: 101 }, (_, i) => i + 1),
      },
      winSlug,
    )
    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })
})
