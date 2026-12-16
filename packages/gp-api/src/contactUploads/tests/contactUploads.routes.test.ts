import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { HttpStatus } from '@nestjs/common'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest'
import {
  CONTACT_UPLOAD_MAX_BYTES,
  CONTACT_UPLOAD_MAX_ROWS,
  SERVE_IMPORT_CONTACTS_FLAG,
} from '@goodparty_org/contracts'
import { useTestService } from '@/test-service'
import { appEnvOverrides } from '@/shared/test-utils/appEnvOverrides'
import {
  ContactUploadFailureKind,
  ContactUploadMatchMethod,
  ContactUploadMatchOutcome,
  ContactUploadResolution,
  ContactUploadStatus,
} from '@/generated/prisma'
import { FeaturesService } from '@/features/services/features.service'
import { ElectionDistrictService } from '@/peopleDb/services/electionDistrict.service'
import { VoterQueryService } from '@/peopleDb/services/voterQuery.service'
import {
  buildContactUploadMatchSql,
  CONTACT_UPLOAD_MATCH_INPUT_MAX_CHARS,
  type ContactUploadMatchCandidateRow,
  type FirstNameMatch,
} from '@/peopleDb/databricks/contactUploadMatchSql.util'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { JobShutdownError, JobsService } from '@/jobs/jobs.service'
import {
  ContactsService,
  PRO_FEATURE_REQUIRED_MESSAGE,
} from '@/contacts/services/contacts.service'
import { PeopleDbxStatementClient } from '@/peopleDb/databricks/peopleDbxStatement.client'
import { buildVoterSelectSql } from '@/peopleDb/voter.select'
import { AnalyticsService } from '@/analytics/analytics.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { ConstituentActivityType } from '@/contactEngagement/contactEngagement.types'
import {
  ContactUploadProcessJobService,
  MATCH_CHUNK_SIZE,
} from '../services/contactUploadProcessJob.service'
import { ContactUploadStuckService } from '../services/contactUploadStuck.service'

const service = useTestService()

const HEADER = 'x-organization-slug'
const PERSON_A = '0a0a0a0a-0000-4000-8000-00000000000a'
const PERSON_B = '0b0b0b0b-0000-4000-8000-00000000000b'
const PERSON_C = '0c0c0c0c-0000-4000-8000-00000000000c'
const PERSON_D = '0d0d0d0d-0000-4000-8000-00000000000d'
const PERSON_E = '0e0e0e0e-0000-4000-8000-00000000000e'
const PERSON_F = '0f0f0f0f-0000-4000-8000-00000000000f'

const MAPPING = {
  firstName: 'First',
  lastName: 'Last',
  email: 'Email',
  cellPhone: 'Cell',
  landline: null,
  addressLine: 'Address',
  city: null,
  zip: 'Zip',
}
const HEADER_ROW = 'First,Last,Email,Cell,Address,Zip'

let slug: string
let flagOn: boolean
const bucketObjects = new Map<string, Buffer>()
const presignPut = vi.fn()
const track = vi.fn()

const candidate = (
  rowIndex: number,
  personId: string,
  phoneAgrees: boolean,
  addressAgrees: boolean,
  candidateCount: number,
  firstNameMatch: FirstNameMatch = 'exact',
): ContactUploadMatchCandidateRow => ({
  rowIndex,
  personId,
  firstNameMatch,
  phoneAgrees,
  addressAgrees,
  candidateCount,
})

const person = (id: string, firstName: string, lastName: string) => ({
  id,
  firstName,
  lastName,
  age: 40,
  address: { line1: `1 ${lastName} St`, city: 'Lansing', zip: '48933' },
})

const presign = (
  byteSize: number,
  body: Record<string, unknown> = {},
  orgSlug = slug,
) =>
  service.client.post(
    '/v1/contact-uploads/presign',
    {
      byteSize,
      fileName: 'people.csv',
      name: 'Newsletter',
      consentAffirmed: true,
      columnMapping: MAPPING,
      ...body,
    },
    { headers: { [HEADER]: orgSlug }, validateStatus: () => true },
  )

const confirm = (uploadId: string, orgSlug = slug) =>
  service.client.post(
    `/v1/contact-uploads/${uploadId}/uploaded`,
    {},
    { headers: { [HEADER]: orgSlug }, validateStatus: () => true },
  )

// The browser's three steps: presign (which creates the upload), a PUT
// straight to S3 (stood in for by bucketObjects), then the confirm call.
const upload = async (
  csv: string,
  body: Record<string, unknown> = {},
  orgSlug = slug,
) => {
  const file = Buffer.from(csv)
  const { data } = await presign(file.length, body, orgSlug)
  if (data?.uploadId) {
    bucketObjects.set(`${orgSlug}/${data.uploadId}.csv`, file)
  }
  return confirm(data?.uploadId ?? randomUUID(), orgSlug)
}

// Runs as the job the upload names, as the queued job would.
const runJob = async (
  uploadId: string,
  retryCount = 0,
  signal = new AbortController().signal,
) => {
  const upload = await service.prisma.contactUpload.findUnique({
    where: { id: uploadId },
    select: { processJobId: true },
  })
  return service.app.get(ContactUploadProcessJobService).process({
    id: upload?.processJobId ?? randomUUID(),
    data: { uploadId },
    retryCount,
    retryLimit: 5,
    signal,
  })
}

const queuedJobs = () =>
  service.prisma.$queryRaw<Array<{ uploadId: string; groupId: string }>>`
    SELECT data->>'uploadId' AS "uploadId", singleton_key AS "groupId"
    FROM pgboss.job
    WHERE name = 'contactUploadProcess'
    ORDER BY created_on`

const rowsOf = (uploadId: string) =>
  service.prisma.contactUploadMatch.findMany({
    where: { uploadId },
    orderBy: { rowIndex: 'asc' },
  })

const mockMatch = (rows: ContactUploadMatchCandidateRow[]) =>
  vi
    .spyOn(service.app.get(VoterQueryService), 'matchContactUploadRows')
    .mockClear()
    .mockResolvedValue(rows)

// A resident of the office, matched to a civics person and seated on the
// office's managed panel. That seat is a CivicPanelMembership, never an
// OrganizationMembership.
const seatResident = async (orgSlug: string, personId: string) => {
  const panel = await service.prisma.managedCivicPanel.create({
    data: {
      organizationSlug: orgSlug,
      inviteMessage: 'Reply JOIN to hear from me.',
      consentVersion: 'test-v1',
      approvedAt: new Date(),
      goalMembers: 100,
    },
  })
  const user = await service.prisma.user.create({
    data: {
      clerkId: `user_${randomUUID()}`,
      email: `resident-${randomUUID()}@example.com`,
      residentPersonId: personId,
      residentProfile: {
        create: {
          addressLine1: '9 Resident Rd',
          city: 'Lansing',
          state: 'MI',
          zip: '48933',
        },
      },
    },
  })
  await service.prisma.civicPanelMembership.create({
    data: {
      civicPanelId: panel.id,
      userId: user.id,
      consentVersion: 'test-v1',
      consentAcceptedAt: new Date(),
    },
  })
}

beforeEach(async () => {
  flagOn = true
  slug = `eo-import-${randomUUID()}`
  await service.prisma.organization.create({
    data: {
      slug,
      ownerId: service.user.id,
      overrideDistrictId: randomUUID(),
    },
  })
  await service.prisma.electedOffice.create({
    data: { userId: service.user.id, organizationSlug: slug },
  })

  vi.spyOn(
    service.app.get(FeaturesService),
    'isFeatureEnabled',
  ).mockImplementation(
    async ({ feature }) => flagOn && feature === SERVE_IMPORT_CONTACTS_FLAG,
  )
  vi.spyOn(
    service.app.get(ElectionDistrictService),
    'findDistrictById',
  ).mockImplementation(async (id: string) => ({
    id,
    type: 'City',
    name: 'Lansing',
    state: 'MI',
  }))
  bucketObjects.clear()
  presignPut.mockReset().mockResolvedValue('https://s3.example/put?sig=1')
  vi.spyOn(
    service.app.get(S3Service),
    'getSignedUrlForSizedUpload',
  ).mockImplementation(presignPut)
  vi.spyOn(service.app.get(S3Service), 'headObject').mockImplementation(
    async (bucket, key) => {
      const file =
        bucket === process.env.CONTACT_UPLOADS_BUCKET
          ? bucketObjects.get(key)
          : undefined
      return file ? { contentLength: file.length } : null
    },
  )
  vi.spyOn(service.app.get(S3Service), 'getFileStream').mockImplementation(
    async (bucket, key) => {
      const file =
        bucket === process.env.CONTACT_UPLOADS_BUCKET
          ? bucketObjects.get(key)
          : undefined
      return file ? Readable.from([file]) : undefined
    },
  )
  track.mockReset().mockResolvedValue(undefined)
  vi.spyOn(service.app.get(AnalyticsService), 'track').mockImplementation(track)
})

const uploadsListed = async () =>
  (
    await service.client.get('/v1/contact-uploads', {
      headers: { [HEADER]: slug },
    })
  ).data.uploads.map((listed: { id: string }) => listed.id)

const storedUpload = (id: string) =>
  service.prisma.contactUpload.findUniqueOrThrow({ where: { id } })

describe('POST /v1/contact-uploads/presign', () => {
  it('creates the upload waiting for its file and signs a PUT for exactly its size', async () => {
    const res = await presign(5_500_000)

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toEqual({
      uploadId: expect.any(String),
      uploadUrl: 'https://s3.example/put?sig=1',
      expiresAt: expect.any(String),
    })
    const id: string = res.data.uploadId
    expect(presignPut).toHaveBeenCalledWith(
      process.env.CONTACT_UPLOADS_BUCKET,
      `${slug}/${id}.csv`,
      { expiresIn: 900, contentType: 'text/csv', contentLength: 5_500_000 },
    )
    expect(await storedUpload(id)).toMatchObject({
      organizationSlug: slug,
      userId: service.user.id,
      name: 'Newsletter',
      fileName: 'people.csv',
      fileKey: `${slug}/${id}.csv`,
      emailColumn: 'Email',
      landlineColumn: null,
      status: ContactUploadStatus.awaiting_file,
      rowCount: null,
      ingestedAt: null,
    })
    expect(await queuedJobs()).toEqual([])
  })

  it('hides an upload still waiting for its file', async () => {
    const { data } = await presign(100)

    const detail = await service.client.get(
      `/v1/contact-uploads/${data.uploadId}`,
      { headers: { [HEADER]: slug }, validateStatus: () => true },
    )

    expect(await uploadsListed()).toEqual([])
    expect(detail.status).toBe(HttpStatus.NOT_FOUND)
  })

  it('400s and creates nothing for a file over 25 MB or without consent', async () => {
    const tooBig = await presign(CONTACT_UPLOAD_MAX_BYTES + 1)
    const noConsent = await presign(100, { consentAffirmed: false })

    expect(tooBig.status).toBe(HttpStatus.BAD_REQUEST)
    expect(noConsent.status).toBe(HttpStatus.BAD_REQUEST)
    expect(presignPut).not.toHaveBeenCalled()
    expect(
      await service.prisma.contactUpload.count({
        where: { organizationSlug: slug },
      }),
    ).toBe(0)
  })

  it('503s when the bucket is not configured', async () => {
    vi.stubEnv('CONTACT_UPLOADS_BUCKET', '')
    try {
      const res = await presign(100)

      expect(res.status).toBe(HttpStatus.SERVICE_UNAVAILABLE)
      expect(presignPut).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('404s when the flag is off for the org owner', async () => {
    flagOn = false

    const res = await presign(100)
    const list = await service.client.get('/v1/contact-uploads', {
      headers: { [HEADER]: slug },
      validateStatus: () => true,
    })

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    expect(list.status).toBe(HttpStatus.NOT_FOUND)
    expect(presignPut).not.toHaveBeenCalled()
  })
})

describe('POST /v1/contact-uploads/:id/uploaded', () => {
  it('queues the process job without reading the file', async () => {
    const res = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toMatchObject({
      name: 'Newsletter',
      fileName: 'people.csv',
      status: 'processing',
      rowCount: null,
      columnMapping: MAPPING,
      uploadedBy: { id: service.user.id },
    })
    const id: string = res.data.id
    expect(await queuedJobs()).toEqual([{ uploadId: id, groupId: slug }])
    expect(service.app.get(S3Service).getFileStream).not.toHaveBeenCalled()
    expect(await rowsOf(id)).toEqual([])
    expect(await uploadsListed()).toEqual([id])
  })

  it('400s and keeps waiting when the file never reached S3', async () => {
    const { data } = await presign(100)

    const res = await confirm(data.uploadId)

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(res.data.message).toBe('upload_not_received')
    expect((await storedUpload(data.uploadId)).status).toBe(
      ContactUploadStatus.awaiting_file,
    )
    expect(await queuedJobs()).toEqual([])
  })

  it('400s when the stored file is over 25 MB', async () => {
    const { data } = await presign(100)
    bucketObjects.set(
      `${slug}/${data.uploadId}.csv`,
      Buffer.alloc(CONTACT_UPLOAD_MAX_BYTES + 1),
    )

    const res = await confirm(data.uploadId)

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(res.data.message).toBe('upload_too_large')
    expect(await queuedJobs()).toEqual([])
  })

  it('returns an upload already confirmed without queueing it again', async () => {
    const first = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)

    const res = await confirm(first.data.id)

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toMatchObject({ id: first.data.id, status: 'processing' })
    expect(await queuedJobs()).toEqual([
      { uploadId: first.data.id, groupId: slug },
    ])
  })

  it('queues once when two confirms overlap', async () => {
    const file = Buffer.from(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    const { data } = await presign(file.length)
    bucketObjects.set(`${slug}/${data.uploadId}.csv`, file)
    let heads = 0
    const { promise: bothHeaded, resolve: releaseHeads } =
      Promise.withResolvers<void>()
    vi.spyOn(service.app.get(S3Service), 'headObject').mockImplementation(
      async () => {
        heads++
        if (heads === 2) releaseHeads()
        await bothHeaded
        return { contentLength: file.length }
      },
    )

    const [first, second] = await Promise.all([
      confirm(data.uploadId),
      confirm(data.uploadId),
    ])

    expect(heads).toBe(2)
    expect([first.status, second.status]).toEqual([
      HttpStatus.OK,
      HttpStatus.OK,
    ])
    expect(await queuedJobs()).toEqual([
      { uploadId: data.uploadId, groupId: slug },
    ])
    expect((await storedUpload(data.uploadId)).status).toBe(
      ContactUploadStatus.processing,
    )
  })

  it('502s and keeps waiting for the file when the job cannot be queued', async () => {
    vi.spyOn(service.app.get(JobsService), 'send').mockRejectedValueOnce(
      new Error('queue down'),
    )
    const { data } = await presign(100)
    bucketObjects.set(`${slug}/${data.uploadId}.csv`, Buffer.from('x'))

    const res = await confirm(data.uploadId)

    expect(res.status).toBe(HttpStatus.BAD_GATEWAY)
    expect(res.data.message).toBe('Could not start this upload')
    expect(await storedUpload(data.uploadId)).toMatchObject({
      status: ContactUploadStatus.awaiting_file,
      failureReason: null,
      failureKind: null,
    })
    expect(await queuedJobs()).toEqual([])
    expect(track).not.toHaveBeenCalled()
  })

  it("404s another org's upload, and when the flag is off", async () => {
    const otherSlug = `eo-import-${randomUUID()}`
    await service.prisma.organization.create({
      data: { slug: otherSlug, ownerId: service.user.id },
    })
    const { data } = await presign(100, {}, otherSlug)
    bucketObjects.set(`${otherSlug}/${data.uploadId}.csv`, Buffer.from('x'))

    expect((await confirm(data.uploadId)).status).toBe(HttpStatus.NOT_FOUND)
    flagOn = false
    expect((await confirm(data.uploadId, otherSlug)).status).toBe(
      HttpStatus.NOT_FOUND,
    )
    expect(await queuedJobs()).toEqual([])
  })
})

describe('progress while processing', () => {
  it('counts the rows settled so far, and is null once the job is done', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    expect(data.progress).toEqual({ added: 0, needsInput: 0 })
    const outcomes = [
      ContactUploadMatchOutcome.matched,
      ContactUploadMatchOutcome.new,
      ContactUploadMatchOutcome.new,
      ContactUploadMatchOutcome.needs_input,
      ContactUploadMatchOutcome.invalid,
      ContactUploadMatchOutcome.pending,
    ]
    await service.prisma.contactUploadMatch.createMany({
      data: outcomes.map((outcome, index) => ({
        uploadId: data.id,
        organizationSlug: slug,
        rowIndex: index + 1,
        firstName: 'Kai',
        lastName: 'Baker',
        outcome,
      })),
    })
    const read = () =>
      service.client.get(`/v1/contact-uploads/${data.id}`, {
        headers: { [HEADER]: slug },
      })
    const listed = async () =>
      (
        await service.client.get('/v1/contact-uploads', {
          headers: { [HEADER]: slug },
        })
      ).data.uploads[0].progress

    expect((await read()).data).toMatchObject({
      status: 'processing',
      newCount: 0,
      progress: { added: 3, needsInput: 1 },
    })
    expect(await listed()).toEqual({ added: 3, needsInput: 1 })

    await service.prisma.contactUpload.update({
      where: { id: data.id },
      data: { status: ContactUploadStatus.needs_input },
    })
    expect((await read()).data.progress).toBeNull()
    expect(await listed()).toBeNull()
  })
})

describe('an upload whose job pg-boss gave up on', () => {
  const setJobState = async (uploadId: string, state: string) => {
    const { processJobId } = await storedUpload(uploadId)
    await service.prisma.$executeRaw`
      UPDATE pgboss.job SET state = ${state}::pgboss.job_state
      WHERE name = 'contactUploadProcess' AND id = ${processJobId}::uuid`
  }
  const failStuck = (organizationSlug?: string) =>
    service.app.get(ContactUploadStuckService).failStuck(organizationSlug)

  it('records the job it sent, on confirm and on retry', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    const [queued] = await service.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id::text AS id FROM pgboss.job
      WHERE name = 'contactUploadProcess' AND data->>'uploadId' = ${data.id}`
    expect((await storedUpload(data.id)).processJobId).toBe(queued!.id)

    await setJobState(data.id, 'failed')
    await failStuck(slug)
    await service.client.post(
      `/v1/contact-uploads/${data.id}/retry`,
      {},
      { headers: { [HEADER]: slug } },
    )
    const retried = await storedUpload(data.id)
    expect(retried.status).toBe(ContactUploadStatus.processing)
    expect(retried.processJobId).not.toBe(queued!.id)
    expect(await failStuck(slug)).toBe(0)
  })

  it('is marked failed with Try again, and the routes show it', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    await setJobState(data.id, 'failed')

    expect(await failStuck(slug)).toBe(1)

    const listed = await service.client.get('/v1/contact-uploads', {
      headers: { [HEADER]: slug },
    })
    expect(listed.data.uploads[0]).toMatchObject({
      id: data.id,
      status: 'failed',
      failureKind: 'transient',
      failureReason: "This upload didn't finish. Try again.",
      progress: null,
    })
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Contacts.ImportFailed,
      expect.objectContaining({ uploadId: data.id, failureKind: 'transient' }),
    )
    expect(await failStuck(slug)).toBe(0)
  })

  it('stays processing while its job waits, retries or runs', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    for (const state of ['created', 'retry', 'active']) {
      await setJobState(data.id, state)
      expect(await failStuck(slug)).toBe(0)
      expect((await storedUpload(data.id)).status).toBe(
        ContactUploadStatus.processing,
      )
    }
  })

  it('leaves alone an upload from before job ids were recorded', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    await setJobState(data.id, 'failed')
    await service.prisma.contactUpload.update({
      where: { id: data.id },
      data: { processJobId: null },
    })

    expect(await failStuck()).toBe(0)
    expect((await storedUpload(data.id)).status).toBe(
      ContactUploadStatus.processing,
    )
  })
})

describe('the process job, reading the file', () => {
  const MINIMAL_MAPPING = {
    ...MAPPING,
    email: null,
    cellPhone: null,
    addressLine: null,
    zip: null,
  }

  const expectFailedFile = async (uploadId: string, failureReason: string) => {
    const match = mockMatch([])

    await runJob(uploadId)

    expect(await storedUpload(uploadId)).toMatchObject({
      status: ContactUploadStatus.failed,
      failureReason,
      failureKind: ContactUploadFailureKind.file,
      rowCount: null,
      ingestedAt: null,
    })
    expect(await rowsOf(uploadId)).toEqual([])
    expect(match).not.toHaveBeenCalled()
    expect(track).toHaveBeenCalledExactlyOnceWith(
      service.user.id,
      EVENTS.Contacts.ImportFailed,
      {
        uploadId,
        failureKind: ContactUploadFailureKind.file,
        rowCount: null,
        product: 'serve',
      },
    )
  }

  it('reads the file into normalized rows, then matches them', async () => {
    const { data } = await upload(
      `${HEADER_ROW}\n` +
        'Ann,Able,ANN@Example.com,616-555-0101,123 Oak St,49503-1111\n' +
        'Ben,,ben@example.com,,,\n' +
        'Cal,Cole,not-an-email,12,,\n',
    )
    const match = mockMatch([])

    await runJob(data.id)

    expect(match).toHaveBeenCalledTimes(1)
    expect(await storedUpload(data.id)).toMatchObject({
      status: ContactUploadStatus.complete,
      rowCount: 3,
      ingestedAt: expect.any(Date),
      newCount: 2,
      invalidCount: 1,
    })
    expect(
      (await rowsOf(data.id)).map((row) => ({
        rowIndex: row.rowIndex,
        firstName: row.firstName,
        lastName: row.lastName,
        email: row.email,
        cellPhone: row.cellPhone,
        addressLine: row.addressLine,
        zip: row.zip,
        organizationSlug: row.organizationSlug,
      })),
    ).toEqual([
      {
        rowIndex: 0,
        firstName: 'Ann',
        lastName: 'Able',
        email: 'ann@example.com',
        cellPhone: '(616) 555-0101',
        addressLine: '123 Oak St',
        zip: '49503',
        organizationSlug: slug,
      },
      {
        rowIndex: 1,
        firstName: 'Ben',
        lastName: null,
        email: 'ben@example.com',
        cellPhone: null,
        addressLine: null,
        zip: null,
        organizationSlug: slug,
      },
      {
        rowIndex: 2,
        firstName: 'Cal',
        lastName: 'Cole',
        email: null,
        cellPhone: null,
        addressLine: null,
        zip: null,
        organizationSlug: slug,
      },
    ])
  })

  it('resumes after a partial insert without duplicating rows', async () => {
    const { data } = await upload(
      `${HEADER_ROW}\nAnn,Able,,,,\nBen,Baker,,,,\nCal,Cole,,,,\n`,
    )
    await service.prisma.contactUploadMatch.createMany({
      data: [
        { rowIndex: 0, firstName: 'Ann', lastName: 'Able' },
        { rowIndex: 1, firstName: 'Ben', lastName: 'Baker' },
      ].map((row) => ({ ...row, uploadId: data.id, organizationSlug: slug })),
    })
    const earlier = await rowsOf(data.id)
    mockMatch([])

    await runJob(data.id)

    const rows = await rowsOf(data.id)
    expect(rows.map((row) => [row.rowIndex, row.firstName])).toEqual([
      [0, 'Ann'],
      [1, 'Ben'],
      [2, 'Cal'],
    ])
    expect(rows.slice(0, 2).map((row) => row.id)).toEqual(
      earlier.map((row) => row.id),
    )
    expect(await storedUpload(data.id)).toMatchObject({
      status: ContactUploadStatus.complete,
      rowCount: 3,
      newCount: 3,
    })
  })

  it('fails the upload when a mapped column is missing', async () => {
    const { data } = await upload('First,Last\nAnn,Able\n')

    await expectFailedFile(
      data.id,
      'This file has no column named "Email", "Cell", "Address", "Zip". Import it again and pick columns it has.',
    )
  })

  it('fails the upload when the file has more than 100,000 rows', async () => {
    const { data } = await upload(
      `First,Last\n${'Ann,Able\n'.repeat(CONTACT_UPLOAD_MAX_ROWS + 1)}`,
      { columnMapping: MINIMAL_MAPPING },
    )

    await expectFailedFile(
      data.id,
      'This file has more than 100,000 people. Split it into smaller files and import each one.',
    )
  }, 120_000)

  it('fails the upload when the file cannot be read', async () => {
    const { data } = await upload(
      `First,Last\nAnn,"Able${',x'.repeat(40_000)}\n`,
      { columnMapping: MINIMAL_MAPPING },
    )

    await expectFailedFile(
      data.id,
      "We couldn't read this file. Save it as a CSV and import it again.",
    )
  })

  it('fails the upload when the file is gone from the bucket', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    bucketObjects.clear()

    await expectFailedFile(
      data.id,
      "We couldn't find this file. Import it again.",
    )
  })

  // pg-boss aborts the job's signal when an attempt passes its 120-minute
  // timeout, with a reason other than JobShutdownError. A test cannot reach
  // that timeout, so the job is handed such a signal directly.
  it('marks the upload failed when its last attempt times out', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    // A second chunk, so the attempt stops between chunks.
    await service.prisma.contactUploadMatch.createMany({
      data: Array.from({ length: MATCH_CHUNK_SIZE }, (_, index) => ({
        uploadId: data.id,
        organizationSlug: slug,
        rowIndex: index + 1,
        firstName: 'Kai',
        lastName: 'Baker',
      })),
    })
    mockMatch([])

    await expect(
      runJob(data.id, 5, AbortSignal.abort(new Error('job timed out'))),
    ).rejects.toThrow('stopped between chunks')

    expect(await storedUpload(data.id)).toMatchObject({
      status: ContactUploadStatus.failed,
      failureReason: "This upload didn't finish. Try again.",
      failureKind: ContactUploadFailureKind.transient,
    })
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Contacts.ImportFailed,
      expect.objectContaining({ uploadId: data.id }),
    )
  })

  it('leaves the upload processing when its last attempt stops for a shutdown', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    // A second chunk, so the attempt stops between chunks.
    await service.prisma.contactUploadMatch.createMany({
      data: Array.from({ length: MATCH_CHUNK_SIZE }, (_, index) => ({
        uploadId: data.id,
        organizationSlug: slug,
        rowIndex: index + 1,
        firstName: 'Kai',
        lastName: 'Baker',
      })),
    })
    mockMatch([])

    await expect(
      runJob(data.id, 5, AbortSignal.abort(new JobShutdownError())),
    ).rejects.toThrow('stopped between chunks')

    expect((await storedUpload(data.id)).status).toBe(
      ContactUploadStatus.processing,
    )
    expect(track).not.toHaveBeenCalled()
  })

  // After a timeout the stuck sweep can fail the upload and Try again send a
  // new job before the timed-out attempt reaches its error handling.
  it('leaves an upload alone once it names another job', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    // A second chunk, so the attempt stops between chunks.
    await service.prisma.contactUploadMatch.createMany({
      data: Array.from({ length: MATCH_CHUNK_SIZE }, (_, index) => ({
        uploadId: data.id,
        organizationSlug: slug,
        rowIndex: index + 1,
        firstName: 'Kai',
        lastName: 'Baker',
      })),
    })
    mockMatch([])

    await expect(
      service.app.get(ContactUploadProcessJobService).process({
        id: randomUUID(),
        data: { uploadId: data.id },
        retryCount: 5,
        retryLimit: 5,
        signal: AbortSignal.abort(new Error('job timed out')),
      }),
    ).rejects.toThrow('stopped between chunks')

    expect((await storedUpload(data.id)).status).toBe(
      ContactUploadStatus.processing,
    )
    expect(track).not.toHaveBeenCalled()
  })

  it('throws to retry when the bucket cannot be read, and fails on the last attempt', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    vi.spyOn(service.app.get(S3Service), 'getFileStream').mockRejectedValue(
      new Error('s3 down'),
    )

    await expect(runJob(data.id, 4)).rejects.toThrow('s3 down')
    expect((await storedUpload(data.id)).status).toBe(
      ContactUploadStatus.processing,
    )
    expect(track).not.toHaveBeenCalled()

    await expect(runJob(data.id, 5)).rejects.toThrow('s3 down')
    expect(await storedUpload(data.id)).toMatchObject({
      status: ContactUploadStatus.failed,
      failureReason: "This upload didn't finish. Try again.",
      failureKind: ContactUploadFailureKind.transient,
      ingestedAt: null,
    })
    expect(track).toHaveBeenCalledExactlyOnceWith(
      service.user.id,
      EVENTS.Contacts.ImportFailed,
      {
        uploadId: data.id,
        failureKind: ContactUploadFailureKind.transient,
        rowCount: null,
        product: 'serve',
      },
    )
  })
})

describe('the process job, matching', () => {
  it('applies every outcome rule and finishes needing input', async () => {
    const { data } = await upload(
      `${HEADER_ROW}\n` +
        'Ann,Able,ann@example.com,616-555-0101,,\n' +
        'Ben,Baker,,,12 Elm St,48933\n' +
        'Cal,Cole,,616-555-0103,,\n' +
        'Dee,Dunn,,,,\n' +
        'Eve,Eads,,,,\n' +
        'Fay,Fox,fay@example.com,,,\n' +
        'Annie,Able,ann@example.com,,,\n' +
        'Gil,,,,,\n',
    )
    const match = mockMatch([
      candidate(0, PERSON_A, true, false, 1),
      candidate(1, PERSON_B, false, true, 2),
      candidate(2, PERSON_C, true, false, 2),
      candidate(2, PERSON_D, false, true, 2),
      candidate(3, PERSON_D, false, false, 1),
      candidate(4, PERSON_E, false, false, 2),
      candidate(4, PERSON_F, false, false, 2),
    ])

    await runJob(data.id)

    expect(match).toHaveBeenCalledTimes(1)
    const [, , inputs] = match.mock.calls[0]!
    expect(inputs.map((input) => input.rowIndex)).toEqual([0, 1, 2, 3, 4, 5])
    expect(inputs[1]).toEqual({
      rowIndex: 1,
      firstKey: 'ben',
      firstAliases: expect.arrayContaining(['ben', 'benjamin']),
      lastKey: 'baker',
      cell: null,
      landline: null,
      house: '12',
      streetKey: 'elm',
      zip: '48933',
    })

    const rows = await rowsOf(data.id)
    const fay = rows[5]!
    expect(
      rows.map((row) => [
        row.outcome,
        row.method,
        row.personId,
        row.candidatePersonIds,
        row.suggestedPersonId,
      ]),
    ).toEqual([
      [
        ContactUploadMatchOutcome.matched,
        ContactUploadMatchMethod.name_and_phone,
        PERSON_A,
        [],
        null,
      ],
      [
        ContactUploadMatchOutcome.matched,
        ContactUploadMatchMethod.name_and_address,
        PERSON_B,
        [],
        null,
      ],
      [
        ContactUploadMatchOutcome.needs_input,
        null,
        null,
        [PERSON_C, PERSON_D],
        null,
      ],
      [ContactUploadMatchOutcome.needs_input, null, null, [PERSON_D], PERSON_D],
      [
        ContactUploadMatchOutcome.needs_input,
        null,
        null,
        [PERSON_E, PERSON_F],
        null,
      ],
      [ContactUploadMatchOutcome.new, null, fay.personId, [], null],
      [
        ContactUploadMatchOutcome.matched,
        ContactUploadMatchMethod.name_and_phone,
        PERSON_A,
        [],
        null,
      ],
      [ContactUploadMatchOutcome.invalid, null, null, [], null],
    ])
    expect(fay.isNewPerson).toBe(true)
    expect(fay.personId).toMatch(/^[0-9a-f-]{36}$/)
    expect(rows.map((row) => [row.firstNameMatch, row.resolution])).toEqual([
      ['exact', null],
      ['exact', null],
      [null, null],
      [null, null],
      [null, null],
      [null, null],
      ['exact', null],
      [null, null],
    ])

    const finished = await service.prisma.contactUpload.findUniqueOrThrow({
      where: { id: data.id },
    })
    expect(finished).toMatchObject({
      status: ContactUploadStatus.needs_input,
      matchedCount: 3,
      newCount: 1,
      needsInputCount: 3,
      invalidCount: 1,
      updatedCount: 0,
      unchangedCount: 0,
      completedAt: null,
    })
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Contacts.ImportCompleted,
      expect.objectContaining({
        rowCount: 8,
        matchedCount: 3,
        newCount: 1,
        ambiguousCount: 3,
        matchedExactName: 3,
        matchedNickname: 0,
        matchedPrefix: 0,
        emailsGained: 2,
        isReimport: false,
        product: 'serve',
      }),
    )
  })

  it('matches a nickname or prefix on the same phone, and never a typo', async () => {
    const { data } = await upload(
      `${HEADER_ROW}\n` +
        'Bob,Baker,,616-555-0101,,\n' +
        'Joan,Jones,,616-555-0102,,\n' +
        'Jon,Judd,,616-555-0103,,\n',
    )
    const match = mockMatch([
      candidate(0, PERSON_A, true, false, 2, 'alias'),
      candidate(0, PERSON_B, false, false, 2, 'exact'),
      candidate(1, PERSON_C, true, true, 1, 'typo'),
      candidate(2, PERSON_D, true, false, 1, 'prefix'),
    ])

    await runJob(data.id)

    const [, , inputs] = match.mock.calls[0]!
    expect(inputs[0]!.firstAliases).toEqual(
      expect.arrayContaining(['bob', 'robert']),
    )
    expect(
      (await rowsOf(data.id)).map((row) => [
        row.outcome,
        row.method,
        row.firstNameMatch,
        row.personId,
        row.candidatePersonIds,
        row.suggestedPersonId,
      ]),
    ).toEqual([
      [
        ContactUploadMatchOutcome.matched,
        ContactUploadMatchMethod.name_and_phone,
        'alias',
        PERSON_A,
        [],
        null,
      ],
      [
        ContactUploadMatchOutcome.needs_input,
        null,
        null,
        null,
        [PERSON_C],
        null,
      ],
      [
        ContactUploadMatchOutcome.matched,
        ContactUploadMatchMethod.name_and_phone,
        'prefix',
        PERSON_D,
        [],
        null,
      ],
    ])
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Contacts.ImportCompleted,
      expect.objectContaining({
        matchedCount: 2,
        matchedExactName: 0,
        matchedNickname: 1,
        matchedPrefix: 1,
      }),
    )
  })

  it('completes an upload with no valid rows without asking the warehouse', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,,,,,\n`)
    const match = mockMatch([])

    await runJob(data.id)

    expect(match).not.toHaveBeenCalled()
    expect(
      await service.prisma.contactUpload.findUniqueOrThrow({
        where: { id: data.id },
      }),
    ).toMatchObject({
      status: ContactUploadStatus.complete,
      invalidCount: 1,
      completedAt: expect.any(Date),
    })
  })

  it('matches the org’s earlier uploads first and records what a re-import changed', async () => {
    const first = await upload(
      `${HEADER_ROW}\n` +
        'Ann,Able,ann@example.com,616-555-0101,,\n' +
        'Ben,Baker,,616-555-0102,12 Elm St,48933\n' +
        'Cal,Cole,,,7 Pine Rd,48933\n',
    )
    mockMatch([])
    await runJob(first.data.id)
    const firstRows = await rowsOf(first.data.id)

    const second = await upload(
      `${HEADER_ROW}\n` +
        'Ann,Able,ANN@example.com,616-555-0199,,\n' +
        'Ben,Baker,,616-555-0102,,\n' +
        'Cal,Cole,,,7 Pine Road,\n',
    )
    const match = mockMatch([])
    await runJob(second.data.id)

    expect(match).not.toHaveBeenCalled()
    const rows = await rowsOf(second.data.id)
    expect(rows.map((row) => row.firstNameMatch)).toEqual([null, null, null])
    expect(
      rows.map((row) => [
        row.outcome,
        row.method,
        row.personId,
        row.isNewPerson,
        row.changedFields,
      ]),
    ).toEqual([
      [
        ContactUploadMatchOutcome.matched,
        ContactUploadMatchMethod.prior_upload,
        firstRows[0]!.personId,
        true,
        ['cellPhone'],
      ],
      [
        ContactUploadMatchOutcome.matched,
        ContactUploadMatchMethod.prior_upload,
        firstRows[1]!.personId,
        true,
        [],
      ],
      [
        ContactUploadMatchOutcome.matched,
        ContactUploadMatchMethod.prior_upload,
        firstRows[2]!.personId,
        true,
        ['addressLine'],
      ],
    ])
    const finished = await service.prisma.contactUpload.findUniqueOrThrow({
      where: { id: second.data.id },
    })
    expect(finished).toMatchObject({
      status: ContactUploadStatus.complete,
      matchedCount: 3,
      updatedCount: 2,
      unchangedCount: 1,
    })
    expect(track).toHaveBeenLastCalledWith(
      service.user.id,
      EVENTS.Contacts.ImportCompleted,
      expect.objectContaining({ isReimport: true, emailsGained: 0 }),
    )

    await service.prisma.contactUpload.update({
      where: { id: second.data.id },
      data: { status: ContactUploadStatus.processing },
    })
    await runJob(second.data.id)
    expect(
      await service.prisma.contactUpload.findUniqueOrThrow({
        where: { id: second.data.id },
      }),
    ).toMatchObject({
      status: ContactUploadStatus.complete,
      matchedCount: 3,
      newCount: 0,
      updatedCount: 2,
      unchangedCount: 1,
    })
  })

  it('matches chunk after chunk until no rows are pending', async () => {
    const { data } = await upload(`${HEADER_ROW}
Ann,Able,,,,
`)
    await service.prisma.contactUploadMatch.createMany({
      data: Array.from({ length: MATCH_CHUNK_SIZE }, (_, index) => ({
        uploadId: data.id,
        organizationSlug: slug,
        rowIndex: index + 1,
        firstName: 'Kai',
        lastName: 'Baker',
      })),
    })
    const match = mockMatch([])

    await runJob(data.id)

    expect(match).toHaveBeenCalledTimes(2)
    expect(match.mock.calls[0]![2]).toHaveLength(MATCH_CHUNK_SIZE)
    expect(match.mock.calls[1]![2].map((input) => input.rowIndex)).toEqual([
      MATCH_CHUNK_SIZE,
    ])
    expect(
      await service.prisma.contactUpload.findUniqueOrThrow({
        where: { id: data.id },
      }),
    ).toMatchObject({
      status: ContactUploadStatus.complete,
      newCount: MATCH_CHUNK_SIZE + 1,
    })
  })

  it('sizes a chunk of long rows to fit one Databricks parameter', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    await service.prisma.contactUploadMatch.createMany({
      data: Array.from({ length: MATCH_CHUNK_SIZE }, (_, index) => ({
        uploadId: data.id,
        organizationSlug: slug,
        rowIndex: index + 1,
        firstName: 'A'.repeat(60),
        lastName: 'B'.repeat(60),
        cellPhone: `(616) 555-${String(index).padStart(4, '0')}`,
        landline: `(517) 555-${String(index).padStart(4, '0')}`,
        addressLine: `123456 ${'C'.repeat(40)} St`,
        zip: '49503',
      })),
    })
    const match = mockMatch([])

    await runJob(data.id)

    const [, , inputs] = match.mock.calls[0]!
    const { params } = buildContactUploadMatchSql({
      district: {
        districtId: randomUUID(),
        state: 'MI',
        districtType: 'City',
        districtName: 'Lansing',
        useVoterOnlyPath: false,
        dataset: { base: 'constituents' },
        table: '',
      },
      rows: inputs,
    })
    expect(inputs.length).toBeLessThan(MATCH_CHUNK_SIZE)
    expect(params[0]?.value?.length).toBeLessThanOrEqual(
      CONTACT_UPLOAD_MATCH_INPUT_MAX_CHARS,
    )
    expect(CONTACT_UPLOAD_MATCH_INPUT_MAX_CHARS).toBeLessThan(1_048_576)
    expect((await storedUpload(data.id)).status).toBe(
      ContactUploadStatus.complete,
    )
  })

  it('reuses the person a name-only row was resolved to by hand', async () => {
    const first = await upload(
      `${HEADER_ROW}\n` +
        'Dee,Dunn,,,,\n' +
        'Dee,Dunn,,,,\n' +
        'Eve,Eads,,,,\n' +
        'Hal,Hart,,,,\n' +
        'Ivy,Ives,,,,\n' +
        'Ivy,Ives,,,,\n' +
        'Jo,Jones,,616-555-0105,,\n',
    )
    mockMatch(
      [0, 1, 2, 3, 4, 5, 6].flatMap((rowIndex) =>
        [PERSON_A, PERSON_B, PERSON_C, PERSON_D].map((personId) =>
          candidate(rowIndex, personId, false, false, 4),
        ),
      ),
    )
    await runJob(first.data.id)
    const firstRows = await rowsOf(first.data.id)
    const resolutions: [number, object][] = [
      [0, { personId: PERSON_D }],
      [1, { personId: PERSON_D }],
      [2, { skip: true }],
      [3, { newPerson: true }],
      [4, { personId: PERSON_A }],
      [5, { personId: PERSON_B }],
      [6, { personId: PERSON_C }],
    ]
    for (const [rowIndex, body] of resolutions) {
      const res = await service.client.put(
        `/v1/contact-uploads/${first.data.id}/rows/${firstRows[rowIndex]!.id}/match`,
        body,
        { headers: { [HEADER]: slug } },
      )
      expect(res.status).toBe(HttpStatus.OK)
    }
    const hal = (await rowsOf(first.data.id))[3]!

    const second = await upload(
      `${HEADER_ROW}\n` +
        'DEE,dunn,,,,\n' +
        'Eve,Eads,,,,\n' +
        'Hal,Hart,,,,\n' +
        'Ivy,Ives,,,,\n' +
        'Jo,Jones,,,,\n' +
        'Dee,Dunn,,,,48933\n',
    )
    const match = mockMatch([])
    await runJob(second.data.id)

    expect(match.mock.calls[0]![2].map((input) => input.rowIndex)).toEqual([
      1, 3, 4, 5,
    ])
    const rows = await rowsOf(second.data.id)
    expect(
      [rows[0]!, rows[2]!].map((row) => [
        row.outcome,
        row.method,
        row.personId,
        row.isNewPerson,
      ]),
    ).toEqual([
      [
        ContactUploadMatchOutcome.matched,
        ContactUploadMatchMethod.prior_upload,
        PERSON_D,
        false,
      ],
      [
        ContactUploadMatchOutcome.matched,
        ContactUploadMatchMethod.prior_upload,
        hal.personId,
        true,
      ],
    ])
  })

  it('stops between chunks once aborted, and a later attempt finishes the rest', async () => {
    const { data } = await upload(`${HEADER_ROW}
Ann,Able,,,,
`)
    await service.prisma.contactUploadMatch.createMany({
      data: Array.from({ length: MATCH_CHUNK_SIZE }, (_, index) => ({
        uploadId: data.id,
        organizationSlug: slug,
        rowIndex: index + 1,
        firstName: 'Kai',
        lastName: 'Baker',
      })),
    })
    const controller = new AbortController()
    const match = mockMatch([]).mockImplementationOnce(async () => {
      controller.abort()
      return []
    })

    await expect(runJob(data.id, 0, controller.signal)).rejects.toThrow(
      'stopped between chunks',
    )

    expect(match).toHaveBeenCalledTimes(1)
    expect(
      await service.prisma.contactUploadMatch.count({
        where: {
          uploadId: data.id,
          outcome: ContactUploadMatchOutcome.pending,
        },
      }),
    ).toBe(1)
    expect(
      (
        await service.prisma.contactUpload.findUniqueOrThrow({
          where: { id: data.id },
        })
      ).status,
    ).toBe(ContactUploadStatus.processing)

    await runJob(data.id)

    expect(match).toHaveBeenCalledTimes(2)
    expect(match.mock.calls[1]![2].map((input) => input.rowIndex)).toEqual([
      MATCH_CHUNK_SIZE,
    ])
    expect(await storedUpload(data.id)).toMatchObject({
      status: ContactUploadStatus.complete,
      newCount: MATCH_CHUNK_SIZE + 1,
    })
  })

  it('throws to retry a failure, and marks the upload failed on the last attempt', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    vi.spyOn(
      service.app.get(VoterQueryService),
      'matchContactUploadRows',
    ).mockRejectedValue(new Error('warehouse down'))

    await expect(runJob(data.id, 4)).rejects.toThrow('warehouse down')
    expect(track).not.toHaveBeenCalled()
    expect(
      (
        await service.prisma.contactUpload.findUniqueOrThrow({
          where: { id: data.id },
        })
      ).status,
    ).toBe(ContactUploadStatus.processing)

    await expect(runJob(data.id, 5)).rejects.toThrow('warehouse down')
    expect(
      await service.prisma.contactUpload.findUniqueOrThrow({
        where: { id: data.id },
      }),
    ).toMatchObject({
      status: ContactUploadStatus.failed,
      failureReason: "This upload didn't finish. Try again.",
      failureKind: ContactUploadFailureKind.transient,
    })
    expect(track).toHaveBeenCalledExactlyOnceWith(
      service.user.id,
      EVENTS.Contacts.ImportFailed,
      {
        uploadId: data.id,
        failureKind: ContactUploadFailureKind.transient,
        rowCount: 1,
        product: 'serve',
      },
    )
  })

  it('leaves an upload that already finished untouched', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    mockMatch([])
    await runJob(data.id)
    const match = mockMatch([])

    await runJob(data.id)
    expect(match).not.toHaveBeenCalled()
  })
})

describe('review', () => {
  const uploadNeedingInput = async () => {
    const { data } = await upload(
      `${HEADER_ROW}\n` +
        'Cal,Cole,cal@example.com,,,\n' +
        'Dee,Dunn,,,,\n' +
        'Ann,Able,,616-555-0101,,\n',
    )
    mockMatch([
      candidate(0, PERSON_C, false, false, 2),
      candidate(0, PERSON_D, false, false, 2),
      candidate(1, PERSON_D, false, false, 1),
      candidate(2, PERSON_A, true, false, 1),
    ])
    await runJob(data.id)
    return { uploadId: data.id as string, rows: await rowsOf(data.id) }
  }

  it('pages rows needing input with their candidates, and searches by name and email', async () => {
    const { uploadId } = await uploadNeedingInput()
    const findPeople = vi
      .spyOn(service.app.get(VoterQueryService), 'findPeople')
      .mockResolvedValue({
        pagination: {
          totalResults: 0,
          currentPage: 1,
          pageSize: 2,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
        people: [
          person(PERSON_C, 'Cal', 'Cole'),
          person(PERSON_D, 'Dee', 'Dunn'),
        ] as never,
      })

    const res = await service.client.get(
      `/v1/contact-uploads/${uploadId}/rows`,
      {
        params: { outcome: 'needs_input', take: 1 },
        headers: { [HEADER]: slug },
      },
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.total).toBe(2)
    expect(res.data.nextCursor).toBe(0)
    expect(res.data.rows).toHaveLength(1)
    expect(res.data.rows[0]).toMatchObject({
      rowIndex: 0,
      outcome: 'needs_input',
      candidates: [
        {
          personId: PERSON_C,
          firstName: 'Cal',
          lastName: 'Cole',
          addressLine: '1 Cole St',
          city: 'Lansing',
          zip: '48933',
          age: 40,
        },
        { personId: PERSON_D },
      ],
    })
    const [dto] = findPeople.mock.calls[0]!
    expect(dto.filters.filterOperators.id).toMatchObject({
      operator: 'in',
      values: [PERSON_C, PERSON_D],
    })

    const next = await service.client.get(
      `/v1/contact-uploads/${uploadId}/rows`,
      {
        params: { outcome: 'needs_input', cursor: 0 },
        headers: { [HEADER]: slug },
      },
    )
    expect(
      next.data.rows.map((row: { rowIndex: number }) => row.rowIndex),
    ).toEqual([1])

    const search = await service.client.get(
      `/v1/contact-uploads/${uploadId}/rows`,
      {
        params: { outcome: 'needs_input', search: 'CAL@example' },
        headers: { [HEADER]: slug },
      },
    )
    expect(search.data.total).toBe(1)
    expect(search.data.rows[0].rowIndex).toBe(0)

    const processed = await service.client.get(
      `/v1/contact-uploads/${uploadId}/rows`,
      { headers: { [HEADER]: slug } },
    )
    expect(processed.data.rows).toMatchObject([
      { rowIndex: 2, outcome: 'matched', personId: PERSON_A, candidates: [] },
    ])
  })

  it('reads one processed row by id, and none once it is no longer processed', async () => {
    const { uploadId, rows } = await uploadNeedingInput()
    const get = (rowId: string) =>
      service.client.get(`/v1/contact-uploads/${uploadId}/rows`, {
        params: { outcome: 'processed', rowId },
        headers: { [HEADER]: slug },
      })

    const matched = await get(rows[2]!.id)
    expect(matched.status).toBe(HttpStatus.OK)
    expect(matched.data).toMatchObject({
      total: 1,
      rows: [{ id: rows[2]!.id, outcome: 'matched', personId: PERSON_A }],
    })

    expect((await get(rows[0]!.id)).data).toMatchObject({
      total: 0,
      rows: [],
    })

    await service.client.put(
      `/v1/contact-uploads/${uploadId}/rows/${rows[2]!.id}/match`,
      { skip: true },
      { headers: { [HEADER]: slug } },
    )
    expect((await get(rows[2]!.id)).data).toMatchObject({
      total: 0,
      rows: [],
    })
  })

  it('filters processed rows to people in or not in the voter file, with search and paging', async () => {
    const { data } = await upload(
      `${HEADER_ROW}\n` +
        'Ann,Able,,616-555-0101,,\n' +
        'Bo,Bell,,,,\n' +
        'Cal,Cole,,616-555-0103,,\n' +
        'Bea,Bond,,,,\n',
    )
    mockMatch([
      candidate(0, PERSON_A, true, false, 1),
      candidate(2, PERSON_C, true, false, 1),
    ])
    await runJob(data.id)
    const list = (params: Record<string, unknown>) =>
      service.client.get(`/v1/contact-uploads/${data.id}/rows`, {
        params,
        headers: { [HEADER]: slug },
        validateStatus: () => true,
      })
    const rowIndexes = (res: { data: { rows: { rowIndex: number }[] } }) =>
      res.data.rows.map((row) => row.rowIndex)

    const all = await list({})
    expect(all.data.total).toBe(4)

    const inFile = await list({ inVoterFile: 'true' })
    expect(inFile.data.total).toBe(2)
    expect(inFile.data.rows).toMatchObject([
      { rowIndex: 0, personId: PERSON_A, isNewPerson: false },
      { rowIndex: 2, personId: PERSON_C, isNewPerson: false },
    ])

    const notInFile = await list({ inVoterFile: 'false', take: 1 })
    expect(notInFile.data.total).toBe(2)
    expect(notInFile.data.rows).toMatchObject([
      { rowIndex: 1, outcome: 'new', isNewPerson: true },
    ])
    expect(notInFile.data.nextCursor).toBe(1)
    const nextPage = await list({
      inVoterFile: 'false',
      cursor: notInFile.data.nextCursor,
    })
    expect(rowIndexes(nextPage)).toEqual([3])
    expect(nextPage.data.nextCursor).toBeNull()

    const searched = await list({ inVoterFile: 'false', search: 'bond' })
    expect(searched.data.total).toBe(1)
    expect(rowIndexes(searched)).toEqual([3])

    const invalid = await list({ inVoterFile: 'yes' })
    expect(invalid.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('filters a re-import by the voter file, while its counts say who was already on the list', async () => {
    const csv =
      `${HEADER_ROW}\n` +
      'Ann,Able,,616-555-0101,,\n' +
      'Bo,Bell,,616-555-0102,,\n'
    const first = await upload(csv)
    mockMatch([candidate(0, PERSON_A, true, false, 1)])
    await runJob(first.data.id)

    const second = await upload(csv)
    mockMatch([])
    await runJob(second.data.id)
    expect(
      await service.prisma.contactUpload.findUniqueOrThrow({
        where: { id: second.data.id },
      }),
    ).toMatchObject({ matchedCount: 2, newCount: 0 })

    const list = (inVoterFile: string) =>
      service.client.get(`/v1/contact-uploads/${second.data.id}/rows`, {
        params: { inVoterFile },
        headers: { [HEADER]: slug },
      })
    expect((await list('true')).data.rows).toMatchObject([
      { rowIndex: 0, outcome: 'matched', isNewPerson: false },
    ])
    expect((await list('false')).data.rows).toMatchObject([
      { rowIndex: 1, outcome: 'matched', isNewPerson: true },
    ])
  })

  it('resolves rows by candidate, new person or skip, and completes at zero', async () => {
    const { uploadId, rows } = await uploadNeedingInput()
    const put = (rowId: string, body: object) =>
      service.client.put(
        `/v1/contact-uploads/${uploadId}/rows/${rowId}/match`,
        body,
        { headers: { [HEADER]: slug }, validateStatus: () => true },
      )

    const picked = await put(rows[0]!.id, { personId: PERSON_D })
    expect(picked.status).toBe(HttpStatus.OK)
    expect(picked.data).toMatchObject({
      status: 'needs_input',
      needsInputCount: 1,
      matchedCount: 2,
    })

    const created = await put(rows[1]!.id, { newPerson: true })
    expect(created.data).toMatchObject({
      status: 'complete',
      needsInputCount: 0,
      newCount: 1,
      completedAt: expect.any(String),
    })

    const skipped = await put(rows[2]!.id, { skip: true })
    expect(skipped.data).toMatchObject({ matchedCount: 1, skippedCount: 1 })

    const stored = await rowsOf(uploadId)
    expect(
      stored.map((row) => [
        row.outcome,
        row.method,
        row.resolution,
        row.firstNameMatch,
        row.personId === null,
        row.isNewPerson,
        row.resolvedByUserId,
      ]),
    ).toEqual([
      [
        ContactUploadMatchOutcome.resolved,
        ContactUploadMatchMethod.manual,
        ContactUploadResolution.candidate,
        null,
        false,
        false,
        service.user.id,
      ],
      [
        ContactUploadMatchOutcome.resolved,
        ContactUploadMatchMethod.manual,
        ContactUploadResolution.new_person,
        null,
        false,
        true,
        service.user.id,
      ],
      [
        ContactUploadMatchOutcome.skipped,
        ContactUploadMatchMethod.manual,
        ContactUploadResolution.skip,
        'exact',
        true,
        false,
        service.user.id,
      ],
    ])
    expect(stored[0]!.personId).toBe(PERSON_D)
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Contacts.AmbiguousRowResolved,
      { resolution: 'candidate', rowIndex: 0, product: 'serve' },
    )
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Contacts.AmbiguousRowResolved,
      { resolution: 'new_person', rowIndex: 1, product: 'serve' },
    )
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Contacts.MatchChanged,
      { from: 'l2', to: 'none', resolution: 'skip', product: 'serve' },
    )
  })

  it('checks a person outside the candidates is one the org can read', async () => {
    const { uploadId, rows } = await uploadNeedingInput()
    const findPerson = vi
      .spyOn(service.app.get(ContactsService), 'findPerson')
      .mockResolvedValueOnce({} as never)

    const res = await service.client.put(
      `/v1/contact-uploads/${uploadId}/rows/${rows[2]!.id}/match`,
      { personId: PERSON_E },
      { headers: { [HEADER]: slug } },
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(findPerson).toHaveBeenCalledWith(
      PERSON_E,
      expect.objectContaining({ slug }),
    )
    expect((await rowsOf(uploadId))[2]).toMatchObject({
      personId: PERSON_E,
      method: ContactUploadMatchMethod.manual,
      resolution: ContactUploadResolution.search,
      firstNameMatch: 'exact',
    })
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Contacts.MatchChanged,
      { from: 'l2', to: 'l2', resolution: 'search', product: 'serve' },
    )
  })

  it('accepts every lone suggestion in one go', async () => {
    const { uploadId } = await uploadNeedingInput()

    const res = await service.client.post(
      `/v1/contact-uploads/${uploadId}/accept-suggested`,
      {},
      { headers: { [HEADER]: slug } },
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toMatchObject({
      accepted: 1,
      upload: { needsInputCount: 1, matchedCount: 2, status: 'needs_input' },
    })
    const dee = (await rowsOf(uploadId))[1]!
    expect(dee).toMatchObject({
      outcome: ContactUploadMatchOutcome.resolved,
      method: ContactUploadMatchMethod.manual,
      resolution: ContactUploadResolution.suggestion,
      personId: PERSON_D,
      resolvedByUserId: service.user.id,
    })
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Contacts.AmbiguousRowResolved,
      { resolution: 'suggestion', rowCount: 1, product: 'serve' },
    )
  })

  it('404s another org’s upload', async () => {
    const { uploadId } = await uploadNeedingInput()
    const otherSlug = `eo-other-${randomUUID()}`
    await service.prisma.organization.create({
      data: { slug: otherSlug, ownerId: service.user.id },
    })

    const res = await service.client.get(`/v1/contact-uploads/${uploadId}`, {
      headers: { [HEADER]: otherSlug },
      validateStatus: () => true,
    })

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })
})

describe('POST /v1/contact-uploads/:id/retry', () => {
  const failedUpload = async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    await service.prisma.contactUpload.update({
      where: { id: data.id },
      data: {
        status: ContactUploadStatus.failed,
        failureReason: "This upload didn't finish. Try again.",
        failureKind: ContactUploadFailureKind.transient,
      },
    })
    // The job the confirm queued has run its course.
    await service.prisma.$executeRaw`DELETE FROM pgboss.job`
    return data.id as string
  }

  const retry = (uploadId: string, orgSlug = slug) =>
    service.client.post(
      `/v1/contact-uploads/${uploadId}/retry`,
      {},
      { headers: { [HEADER]: orgSlug }, validateStatus: () => true },
    )

  it('puts a failed upload back to processing and queues matching again', async () => {
    const uploadId = await failedUpload()

    const res = await retry(uploadId)

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toMatchObject({
      id: uploadId,
      status: 'processing',
      failureReason: null,
      failureKind: null,
    })
    expect(await queuedJobs()).toEqual([{ uploadId, groupId: slug }])

    mockMatch([])
    await runJob(uploadId)
    expect(
      await service.prisma.contactUpload.findUniqueOrThrow({
        where: { id: uploadId },
      }),
    ).toMatchObject({ status: ContactUploadStatus.complete, newCount: 1 })
  })

  it('409s an upload that has not failed', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)

    const res = await retry(data.id)

    expect(res.status).toBe(HttpStatus.CONFLICT)
    expect(await queuedJobs()).toEqual([{ uploadId: data.id, groupId: slug }])
  })

  it('502s and stays failed when matching cannot be queued', async () => {
    const uploadId = await failedUpload()
    vi.spyOn(service.app.get(JobsService), 'send').mockRejectedValueOnce(
      new Error('queue down'),
    )

    const res = await retry(uploadId)

    expect(res.status).toBe(HttpStatus.BAD_GATEWAY)
    expect(res.data.message).toBe('Could not start this upload')
    expect(
      await service.prisma.contactUpload.findUniqueOrThrow({
        where: { id: uploadId },
      }),
    ).toMatchObject({
      status: ContactUploadStatus.failed,
      failureReason: "This upload didn't finish. Try again.",
      failureKind: ContactUploadFailureKind.transient,
    })
    expect(await queuedJobs()).toEqual([])
    expect(track).not.toHaveBeenCalled()
  })

  it('404s when the flag is off, and for another org’s upload', async () => {
    const uploadId = await failedUpload()
    const otherSlug = `eo-other-${randomUUID()}`
    await service.prisma.organization.create({
      data: { slug: otherSlug, ownerId: service.user.id },
    })

    expect((await retry(uploadId, otherSlug)).status).toBe(HttpStatus.NOT_FOUND)
    flagOn = false
    expect((await retry(uploadId)).status).toBe(HttpStatus.NOT_FOUND)
    expect(await queuedJobs()).toEqual([])
  })
})

describe('undoing an upload', () => {
  let deleteVersions: MockInstance<S3Service['deleteAllObjectVersions']>

  beforeEach(() => {
    deleteVersions = vi
      .spyOn(service.app.get(S3Service), 'deleteAllObjectVersions')
      .mockResolvedValue(1)
  })

  const preview = (uploadId: string, orgSlug = slug) =>
    service.client.get(`/v1/contact-uploads/${uploadId}/undo-preview`, {
      headers: { [HEADER]: orgSlug },
      validateStatus: () => true,
    })

  const undo = (uploadId: string, orgSlug = slug) =>
    service.client.delete(`/v1/contact-uploads/${uploadId}`, {
      headers: { [HEADER]: orgSlug },
      validateStatus: () => true,
    })

  const sourcesOf = async (personId: string) =>
    (
      await service.client.get(`/v1/contacts/${personId}/sources`, {
        headers: { [HEADER]: slug },
      })
    ).data

  it('removes the upload, its rows, its file and the people only it added', async () => {
    const { data } = await upload(
      `${HEADER_ROW}\nAnn,Able,ann@example.com,616-555-0101,,\nDee,Dunn,dee@example.com,,,\n`,
    )
    mockMatch([candidate(0, PERSON_A, true, false, 1)])
    await runJob(data.id)
    const [, dee] = await rowsOf(data.id)
    expect(dee).toMatchObject({ outcome: 'new', isNewPerson: true })

    expect((await preview(data.id)).data).toEqual({
      removedPeopleCount: 1,
      hasActivity: false,
    })
    await service.prisma.contactNote.create({
      data: { organizationSlug: slug, personId: dee!.personId!, body: 'Met' },
    })
    expect((await preview(data.id)).data).toEqual({
      removedPeopleCount: 1,
      hasActivity: true,
    })

    const res = await undo(data.id)

    expect(res.status).toBe(HttpStatus.NO_CONTENT)
    expect(deleteVersions).toHaveBeenCalledExactlyOnceWith(
      process.env.CONTACT_UPLOADS_BUCKET,
      [`${slug}/${data.id}.csv`],
    )
    expect(
      await service.prisma.contactUpload.count({ where: { id: data.id } }),
    ).toBe(0)
    expect(await rowsOf(data.id)).toEqual([])
    expect(await uploadsListed()).toEqual([])
    expect((await preview(data.id)).status).toBe(HttpStatus.NOT_FOUND)
    const ann = await sourcesOf(PERSON_A)
    expect(ann.fields).toEqual({
      email: { kind: 'constituent_file' },
      cellPhone: { kind: 'constituent_file' },
      landline: { kind: 'constituent_file' },
      address: { kind: 'constituent_file' },
    })
    expect(ann.uploadRows).toEqual([])
    expect(
      await service.prisma.contactNote.count({
        where: { personId: dee!.personId! },
      }),
    ).toBe(1)
    expect(track).toHaveBeenLastCalledWith(
      service.user.id,
      EVENTS.Contacts.ImportUndone,
      {
        uploadId: data.id,
        status: ContactUploadStatus.complete,
        rowCount: 2,
        matchedCount: 1,
        newCount: 1,
        removedPeopleCount: 1,
        product: 'serve',
      },
    )
  })

  it('keeps a later upload’s rows and values for a person this one added', async () => {
    mockMatch([])
    const first = await upload(
      `${HEADER_ROW}\nAnn,Able,ann@example.com,616-555-0101,,\n`,
    )
    await runJob(first.data.id)
    const [created] = await rowsOf(first.data.id)
    const second = await upload(
      `${HEADER_ROW}\nAnn,Able,ann@example.com,,12 Elm St,48933\n`,
      { name: 'Ward 3 event' },
    )
    await runJob(second.data.id)
    const [later] = await rowsOf(second.data.id)
    expect(later).toMatchObject({
      personId: created!.personId,
      isNewPerson: true,
      method: ContactUploadMatchMethod.prior_upload,
    })

    expect((await preview(first.data.id)).data).toEqual({
      removedPeopleCount: 0,
      hasActivity: false,
    })
    expect((await undo(first.data.id)).status).toBe(HttpStatus.NO_CONTENT)

    expect(await rowsOf(second.data.id)).toEqual([later])
    expect(await uploadsListed()).toEqual([second.data.id])
    const sources = await sourcesOf(created!.personId!)
    const fromSecond = {
      kind: 'upload',
      uploadId: second.data.id,
      uploadName: 'Ward 3 event',
      uploadedAt: second.data.createdAt,
    }
    expect(sources.fields).toEqual({
      email: fromSecond,
      cellPhone: null,
      landline: null,
      address: fromSecond,
    })
    expect(
      sources.uploadRows.map((row: { rowId: string }) => row.rowId),
    ).toEqual([later!.id])
    const feed = await service.client.get(
      `/v1/contact-engagement/${created!.personId}/activities`,
      { headers: { [HEADER]: slug } },
    )
    expect(feed.data.results).toMatchObject([
      {
        type: ConstituentActivityType.CONTACT_IMPORT,
        data: {
          activityId: later!.id,
          uploadId: second.data.id,
          isNewPerson: true,
          isFirstImport: true,
        },
      },
    ])
    expect(track).toHaveBeenLastCalledWith(
      service.user.id,
      EVENTS.Contacts.ImportUndone,
      expect.objectContaining({ removedPeopleCount: 0 }),
    )
  })

  it('undoes a failed upload and one still waiting for answers', async () => {
    mockMatch([])
    const failed = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    await service.prisma.contactUpload.update({
      where: { id: failed.data.id },
      data: {
        status: ContactUploadStatus.failed,
        failureKind: ContactUploadFailureKind.transient,
      },
    })
    const waiting = await upload(`${HEADER_ROW}\nDee,Dunn,,,,\n`)
    mockMatch([candidate(0, PERSON_B, false, false, 2)])
    await runJob(waiting.data.id)
    expect((await storedUpload(waiting.data.id)).status).toBe(
      ContactUploadStatus.needs_input,
    )

    expect((await undo(failed.data.id)).status).toBe(HttpStatus.NO_CONTENT)
    expect((await undo(waiting.data.id)).status).toBe(HttpStatus.NO_CONTENT)
    expect(await uploadsListed()).toEqual([])
  })

  it('409s while the upload is being matched', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    expect(data.status).toBe('processing')

    expect((await preview(data.id)).status).toBe(HttpStatus.CONFLICT)
    expect((await undo(data.id)).status).toBe(HttpStatus.CONFLICT)
    expect(deleteVersions).not.toHaveBeenCalled()
    expect((await storedUpload(data.id)).status).toBe(
      ContactUploadStatus.processing,
    )
  })

  it('keeps the upload when its file cannot be deleted', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    mockMatch([])
    await runJob(data.id)
    deleteVersions.mockRejectedValue(new Error('s3 down'))

    const res = await undo(data.id)

    expect(res.status).toBeGreaterThanOrEqual(500)
    expect((await storedUpload(data.id)).status).toBe(
      ContactUploadStatus.complete,
    )
    expect(await rowsOf(data.id)).toHaveLength(1)
    expect(track).not.toHaveBeenCalledWith(
      expect.anything(),
      EVENTS.Contacts.ImportUndone,
      expect.anything(),
    )
  })

  it('404s an upload waiting for its file, another org’s, and with the flag off', async () => {
    const { data: waiting } = await presign(10)
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,,,\n`)
    mockMatch([])
    await runJob(data.id)
    const otherSlug = `eo-other-${randomUUID()}`
    await service.prisma.organization.create({
      data: { slug: otherSlug, ownerId: service.user.id },
    })

    expect((await undo(waiting.uploadId)).status).toBe(HttpStatus.NOT_FOUND)
    expect((await undo(data.id, otherSlug)).status).toBe(HttpStatus.NOT_FOUND)
    flagOn = false
    expect((await preview(data.id)).status).toBe(HttpStatus.NOT_FOUND)
    expect((await undo(data.id)).status).toBe(HttpStatus.NOT_FOUND)
    expect(deleteVersions).not.toHaveBeenCalled()
    flagOn = true
    expect(await uploadsListed()).toEqual([data.id])
  })
})

describe('a list filtered to "Imported in"', () => {
  beforeEach(() => {
    vi.spyOn(
      service.app.get(S3Service),
      'deleteAllObjectVersions',
    ).mockResolvedValue(1)
  })

  const stubPeople = () =>
    vi
      .spyOn(service.app.get(VoterQueryService), 'findPeople')
      .mockClear()
      .mockResolvedValue({
        people: [],
        pagination: {
          totalResults: 0,
          currentPage: 1,
          pageSize: 10,
          totalPages: 0,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      } as never)

  const idsAsked = (findPeople: ReturnType<typeof stubPeople>) =>
    [
      ...(findPeople.mock.calls[0]?.[0]?.filters?.filterOperators?.id?.values ??
        []),
    ].sort()

  const saveList = (body: Record<string, unknown>) =>
    service.client.post('/v1/voters/voter-file/filter', body, {
      headers: { [HEADER]: slug },
    })

  const readList = (listId: number) =>
    service.client.get('/v1/contacts', {
      params: { segment: String(listId), page: 1, resultsPerPage: 10 },
      headers: { [HEADER]: slug },
    })

  it('holds the people any of the named imports point at, and nothing is saved per upload', async () => {
    const first = await upload(
      `${HEADER_ROW}\nAnn,Able,ann@example.com,616-555-0101,,\nDee,Dunn,dee@example.com,,,\n`,
    )
    mockMatch([candidate(0, PERSON_A, true, false, 1)])
    await runJob(first.data.id)
    const [, dee] = await rowsOf(first.data.id)
    const second = await upload(`${HEADER_ROW}\nBo,Best,,616-555-0102,,\n`, {
      name: 'Ward 3 event',
    })
    mockMatch([candidate(0, PERSON_B, true, false, 1)])
    await runJob(second.data.id)
    expect(
      await service.prisma.voterFileFilter.count({
        where: { organizationSlug: slug },
      }),
    ).toBe(0)

    const one = await saveList({
      name: 'Newsletter',
      contactUploadIds: [first.data.id],
    })
    const both = await saveList({
      name: 'Everyone imported',
      contactUploadIds: [first.data.id, second.data.id],
    })
    expect(one.data).toMatchObject({ contactUploadIds: [first.data.id] })

    let findPeople = stubPeople()
    await readList(one.data.id)
    expect(idsAsked(findPeople)).toEqual([PERSON_A, dee!.personId!].sort())
    findPeople = stubPeople()
    await readList(both.data.id)
    expect(idsAsked(findPeople)).toEqual(
      [PERSON_A, PERSON_B, dee!.personId!].sort(),
    )
  })

  it('counts the builder’s unsaved selection the same way', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,616-555-0101,,\n`)
    mockMatch([candidate(0, PERSON_A, true, false, 1)])
    await runJob(data.id)
    const findPeople = stubPeople()

    const res = await service.client.post(
      '/v1/contacts/count',
      { contactUploadIds: [data.id] },
      { headers: { [HEADER]: slug } },
    )

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(idsAsked(findPeople)).toEqual([PERSON_A])
  })

  it('refuses imports holding more people than one id set carries', async () => {
    const { data } = await upload(
      `${HEADER_ROW}\nAnn,Able,,,,\nBo,Best,,,,\nCy,Cole,,,,\n`,
    )
    mockMatch([])
    await runJob(data.id)
    appEnvOverrides.MAX_RESOLVED_ID_SET_SIZE = 2
    const findPeople = stubPeople()

    const res = await service.client.post(
      '/v1/contacts/count',
      { contactUploadIds: [data.id] },
      { headers: { [HEADER]: slug }, validateStatus: () => true },
    )

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(res.data.message).toBe(
      'These imports hold too many people to use together. Pick fewer.',
    )
    expect(findPeople).not.toHaveBeenCalled()
  })

  it('holds nobody once its only import is undone', async () => {
    const { data } = await upload(`${HEADER_ROW}\nAnn,Able,,616-555-0101,,\n`)
    mockMatch([candidate(0, PERSON_A, true, false, 1)])
    await runJob(data.id)
    const list = await saveList({
      name: 'Newsletter',
      contactUploadIds: [data.id],
    })
    await service.client.delete(`/v1/contact-uploads/${data.id}`, {
      headers: { [HEADER]: slug },
    })

    const findPeople = stubPeople()
    const res = await readList(list.data.id)
    expect(res.status).toBe(HttpStatus.OK)
    expect(findPeople).not.toHaveBeenCalled()
  })

  it("never reads another org's import, even one with matched people", async () => {
    const otherSlug = `eo-other-${randomUUID()}`
    await service.prisma.organization.create({
      data: { slug: otherSlug, ownerId: service.user.id },
    })
    const theirs = await service.prisma.contactUpload.create({
      data: {
        organizationSlug: otherSlug,
        name: 'Theirs',
        fileName: 'theirs.csv',
        fileKey: `${otherSlug}/theirs.csv`,
        firstNameColumn: 'First',
        lastNameColumn: 'Last',
        consentAffirmedAt: new Date(),
        status: ContactUploadStatus.complete,
      },
    })
    await service.prisma.contactUploadMatch.create({
      data: {
        uploadId: theirs.id,
        organizationSlug: otherSlug,
        rowIndex: 0,
        firstName: 'Bo',
        lastName: 'Best',
        personId: PERSON_B,
        outcome: ContactUploadMatchOutcome.matched,
      },
    })
    const list = await saveList({
      name: 'Not ours',
      contactUploadIds: [theirs.id],
    })

    const findPeople = stubPeople()
    const res = await readList(list.data.id)
    expect(res.status).toBe(HttpStatus.OK)
    expect(findPeople).not.toHaveBeenCalled()
  })
})

describe('GET /v1/contacts/:personId/sources', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('names the latest upload per field and falls back to the constituent file', async () => {
    const first = await upload(
      `${HEADER_ROW}\nAnn,Able,ann@example.com,616-555-0101,,\n`,
    )
    mockMatch([candidate(0, PERSON_A, true, false, 1)])
    await runJob(first.data.id)
    const second = await upload(`${HEADER_ROW}\nAnn,Able,,616-555-0101,,\n`, {
      name: 'Ward 3 event',
    })
    await runJob(second.data.id)

    const res = await service.client.get(`/v1/contacts/${PERSON_A}/sources`, {
      headers: { [HEADER]: slug },
    })

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.fields).toEqual({
      email: {
        kind: 'upload',
        uploadId: first.data.id,
        uploadName: 'Newsletter',
        uploadedAt: first.data.createdAt,
      },
      cellPhone: {
        kind: 'upload',
        uploadId: second.data.id,
        uploadName: 'Ward 3 event',
        uploadedAt: second.data.createdAt,
      },
      landline: { kind: 'constituent_file' },
      address: { kind: 'constituent_file' },
    })
    expect(
      res.data.uploadRows.map((row: { uploadId: string }) => row.uploadId),
    ).toEqual([second.data.id, first.data.id])
    expect(res.data.hasActivity).toBe(false)

    await service.prisma.contactNote.create({
      data: { organizationSlug: slug, personId: PERSON_A, body: 'Called' },
    })
    const withNote = await service.client.get(
      `/v1/contacts/${PERSON_A}/sources`,
      { headers: { [HEADER]: slug } },
    )
    expect(withNote.data.hasActivity).toBe(true)
  })

  it('404s when the flag is off', async () => {
    flagOn = false

    const res = await service.client.get(`/v1/contacts/${PERSON_A}/sources`, {
      headers: { [HEADER]: slug },
      validateStatus: () => true,
    })

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })

  it('says a resident typed the address themselves', async () => {
    vi.stubEnv('PEOPLE_DBX_RESIDENT_LAYER', 'true')
    // A resident of this office, matched to PERSON_A, who gave an address on
    // their own sign-up. No upload ever ran for them.
    await seatResident(slug, PERSON_A)

    const res = await service.client.get(`/v1/contacts/${PERSON_A}/sources`, {
      headers: { [HEADER]: slug },
    })

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.fields).toEqual({
      email: { kind: 'constituent_file' },
      cellPhone: { kind: 'constituent_file' },
      landline: { kind: 'constituent_file' },
      // The one field a sign-up supplies. Its address is the newest thing we
      // know about them, so neither an upload nor the file behind it.
      address: { kind: 'resident_signup' },
    })
    expect(res.data.uploadRows).toEqual([])
  })

  it('says nothing for a seat on an office the resident never consented to', async () => {
    vi.stubEnv('PEOPLE_DBX_RESIDENT_LAYER', 'true')
    // The resident consented to another office (consent is per panel) and the
    // id is global, so their seat here has no consent of its own.
    const otherSlug = `eo-import-${randomUUID()}`
    await service.prisma.organization.create({
      data: { slug: otherSlug, ownerId: service.user.id },
    })
    await seatResident(otherSlug, PERSON_A)
    const otherPanel = await service.prisma.managedCivicPanel.findUniqueOrThrow(
      {
        where: { organizationSlug: otherSlug },
      },
    )
    const otherSeat =
      await service.prisma.civicPanelMembership.findFirstOrThrow({
        where: { civicPanelId: otherPanel.id },
      })
    const panel = await service.prisma.managedCivicPanel.create({
      data: {
        organizationSlug: slug,
        inviteMessage: 'Reply JOIN to hear from me.',
        consentVersion: 'test-v1',
        approvedAt: new Date(),
        goalMembers: 100,
      },
    })
    await service.prisma.civicPanelMembership.create({
      data: {
        civicPanelId: panel.id,
        userId: otherSeat.userId,
        consentAcceptedAt: null,
        consentVersion: null,
      },
    })

    const res = await service.client.get(`/v1/contacts/${PERSON_A}/sources`, {
      headers: { [HEADER]: slug },
    })

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.fields.address).toEqual({ kind: 'constituent_file' })
  })

  it('says nothing when the switch is off, because the read cannot honour it', async () => {
    // The layer is off, so the read still returns L2's address: claiming the
    // sign-up supplied it would label a value we never read.
    vi.stubEnv('PEOPLE_DBX_RESIDENT_LAYER', 'false')
    await seatResident(slug, PERSON_A)

    const res = await service.client.get(`/v1/contacts/${PERSON_A}/sources`, {
      headers: { [HEADER]: slug },
    })

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.fields.address).toEqual({ kind: 'constituent_file' })
  })

  it("leaves the address on the upload when the resident is another office's", async () => {
    vi.stubEnv('PEOPLE_DBX_RESIDENT_LAYER', 'true')
    const otherSlug = `eo-import-${randomUUID()}`
    await service.prisma.organization.create({
      data: { slug: otherSlug, ownerId: service.user.id },
    })
    await seatResident(otherSlug, PERSON_A)

    const res = await service.client.get(`/v1/contacts/${PERSON_A}/sources`, {
      headers: { [HEADER]: slug },
    })

    // One office's resident is not another's: the affiliation never crosses.
    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.fields.address).toEqual({ kind: 'constituent_file' })
  })
})

describe('the person activity feed', () => {
  it('lists the upload rows pointing at the person', async () => {
    const { data } = await upload(
      `${HEADER_ROW}\nAnn,Able,ann@example.com,616-555-0101,,\nDee,Dunn,,,,\n`,
    )
    mockMatch([
      candidate(0, PERSON_A, true, false, 1),
      candidate(1, PERSON_A, false, false, 1),
    ])
    await runJob(data.id)
    const rows = await rowsOf(data.id)
    await service.client.put(
      `/v1/contact-uploads/${data.id}/rows/${rows[1]!.id}/match`,
      { personId: PERSON_A },
      { headers: { [HEADER]: slug } },
    )

    const res = await service.client.get(
      `/v1/contact-engagement/${PERSON_A}/activities`,
      { headers: { [HEADER]: slug } },
    )

    expect(res.status).toBe(HttpStatus.OK)
    const imports = res.data.results.filter(
      (item: { type: string }) =>
        item.type === ConstituentActivityType.CONTACT_IMPORT,
    )
    expect(imports).toHaveLength(2)
    expect(imports[0].data).toMatchObject({
      activityId: rows[1]!.id,
      uploadName: 'Newsletter',
      isNewPerson: false,
      isFirstImport: false,
      suppliedFields: ['firstName', 'lastName'],
      manual: true,
      actorUserId: service.user.id,
    })
    expect(imports[1]).toMatchObject({
      date: data.createdAt,
      data: {
        activityId: rows[0]!.id,
        uploadId: data.id,
        isFirstImport: true,
        suppliedFields: ['firstName', 'lastName', 'email', 'cellPhone'],
        changedFields: [],
        manual: false,
        actorName: null,
      },
    })

    const page = await service.client.get(
      `/v1/contact-engagement/${PERSON_A}/activities`,
      { params: { take: 1 }, headers: { [HEADER]: slug } },
    )
    expect(page.data.results).toHaveLength(1)
    const rest = await service.client.get(
      `/v1/contact-engagement/${PERSON_A}/activities`,
      {
        params: { take: 1, after: page.data.nextCursor },
        headers: { [HEADER]: slug },
      },
    )
    expect(rest.data.results[0].data.activityId).toBe(rows[0]!.id)
  })

  it('marks only the upload that created a new person as its first import', async () => {
    mockMatch([])
    const first = await upload(`${HEADER_ROW}\nAnn,Able,ann@example.com,,,\n`)
    await runJob(first.data.id)
    const [created] = await rowsOf(first.data.id)
    const second = await upload(
      `${HEADER_ROW}\nAnn,Able,ann@example.com,,,\n`,
      { name: 'Ward 3 event' },
    )
    expect(second.status).toBe(HttpStatus.OK)
    await runJob(second.data.id)
    const [later] = await rowsOf(second.data.id)
    expect(later).toMatchObject({
      personId: created!.personId,
      isNewPerson: true,
      changedFields: [],
    })

    const res = await service.client.get(
      `/v1/contact-engagement/${created!.personId}/activities`,
      { headers: { [HEADER]: slug } },
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(
      res.data.results.map(
        (item: { data: { activityId: string; isFirstImport: boolean } }) => ({
          activityId: item.data.activityId,
          isFirstImport: item.data.isFirstImport,
        }),
      ),
    ).toEqual([
      { activityId: later!.id, isFirstImport: false },
      { activityId: created!.id, isFirstImport: true },
    ])
  })
})

describe('Win campaigns', () => {
  const createWinOrg = async (isPro: boolean) => {
    const winSlug = `campaign-import-${randomUUID()}`
    const districtId = randomUUID()
    await service.prisma.organization.create({
      data: {
        slug: winSlug,
        ownerId: service.user.id,
        overrideDistrictId: districtId,
      },
    })
    await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: `${winSlug}-campaign`,
        organizationSlug: winSlug,
        isPro,
      },
    })
    return { winSlug, districtId }
  }

  // One matched upload row, so the read joins the org's overlay: an org that
  // has imported nobody reads the plain people table.
  const seedImportedContact = async (winSlug: string) => {
    const upload = await service.prisma.contactUpload.create({
      data: {
        organizationSlug: winSlug,
        name: 'Newsletter',
        fileName: 'people.csv',
        fileKey: `${winSlug}/people.csv`,
        firstNameColumn: 'First',
        lastNameColumn: 'Last',
        consentAffirmedAt: new Date(),
      },
    })
    await service.prisma.contactUploadMatch.create({
      data: {
        uploadId: upload.id,
        organizationSlug: winSlug,
        rowIndex: 0,
        outcome: 'new',
        personId: randomUUID(),
        isNewPerson: true,
      },
    })
  }

  it('lets a Pro campaign with the flag upload, match against voters and read its rows', async () => {
    const { winSlug, districtId } = await createWinOrg(true)
    const { data } = await upload(
      `${HEADER_ROW}\nAnn,Able,ann@example.com,616-555-0101,,\nDee,Dunn,,,,\n`,
      {},
      winSlug,
    )
    expect(data.status).toBe('processing')
    const match = mockMatch([candidate(0, PERSON_A, true, false, 1)])

    await runJob(data.id)

    // A first import has matched nobody yet, so the dataset carries no
    // overlay; matching reads the plain people table either way.
    expect(match).toHaveBeenCalledWith(
      districtId,
      { base: 'voters' },
      expect.any(Array),
    )
    expect(await storedUpload(data.id)).toMatchObject({
      organizationSlug: winSlug,
      status: ContactUploadStatus.complete,
      matchedCount: 1,
      newCount: 1,
    })
    expect(track).toHaveBeenCalledWith(
      service.user.id,
      EVENTS.Contacts.ImportCompleted,
      expect.objectContaining({ uploadId: data.id, product: 'win' }),
    )
    const headers = { [HEADER]: winSlug }
    const rows = await service.client.get(
      `/v1/contact-uploads/${data.id}/rows`,
      { headers },
    )
    expect(rows.status).toBe(HttpStatus.OK)
    expect(
      rows.data.rows.map((row: { outcome: string }) => row.outcome),
    ).toEqual(['matched', 'new'])
    const sources = await service.client.get(
      `/v1/contacts/${PERSON_A}/sources`,
      { headers },
    )
    expect(sources.status).toBe(HttpStatus.OK)
    expect(sources.data.fields.email).toMatchObject({
      kind: 'upload',
      uploadId: data.id,
    })
    const feed = await service.client.get(
      `/v1/contact-engagement/${PERSON_A}/activities`,
      { headers },
    )
    expect(feed.status).toBe(HttpStatus.OK)
    expect(feed.data.results).toMatchObject([
      {
        type: ConstituentActivityType.CONTACT_IMPORT,
        data: { uploadId: data.id, isFirstImport: true },
      },
    ])
  })

  it('reads a new person over voters with no voter-file values as unknown', async () => {
    const { winSlug } = await createWinOrg(true)
    await seedImportedContact(winSlug)
    const personId = randomUUID()
    const { columnNames } = buildVoterSelectSql()
    const values: Record<string, string> = {
      id: personId,
      FirstName: 'Dee',
      LastName: 'Dunn',
      State: 'MI',
      Email: 'dee@example.com',
      ContactIsNew: 'true',
    }
    const query = vi
      .spyOn(service.app.get(PeopleDbxStatementClient), 'query')
      .mockResolvedValue({
        columns: [],
        rows: [[...columnNames.map((column) => values[column] ?? null), null]],
      })

    const res = await service.client.get(`/v1/contacts/${personId}`, {
      headers: { [HEADER]: winSlug },
    })

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toMatchObject({
      id: personId,
      email: 'dee@example.com',
      isNewContact: true,
      politicalParty: null,
      registeredVoter: null,
      voterStatus: null,
      voterLikelihood: 'unknown',
      supportStatus: 'unknown',
      voted: false,
    })
    const sql = query.mock.calls[0]?.[0].sql
    expect(sql).toContain(
      'FROM (SELECT * FROM goodparty_data_catalog.mart_gp_api.gp_api_voters',
    )
    expect(sql).toContain(`matches.organization_slug = '${winSlug}'`)
    expect(sql).toContain(`uploads.organization_slug = '${winSlug}'`)
  })

  it('still reads a voter-file person with no party as Other', async () => {
    const { winSlug } = await createWinOrg(true)
    const { columnNames } = buildVoterSelectSql()
    const values: Record<string, string> = {
      id: PERSON_A,
      FirstName: 'Ann',
      LastName: 'Avery',
      State: 'MI',
      ContactIsNew: 'false',
    }
    vi.spyOn(
      service.app.get(PeopleDbxStatementClient),
      'query',
    ).mockResolvedValue({
      columns: [],
      rows: [[...columnNames.map((column) => values[column] ?? null), null]],
    })

    const res = await service.client.get(`/v1/contacts/${PERSON_A}`, {
      headers: { [HEADER]: winSlug },
    })

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data).toMatchObject({
      id: PERSON_A,
      isNewContact: false,
      politicalParty: 'Other',
    })
  })

  it('counts the Other party without the people only an import added', async () => {
    const { winSlug } = await createWinOrg(true)
    await seedImportedContact(winSlug)
    vi.spyOn(service.app.get(VoterQueryService), 'findPeople').mockRestore()
    const countSql = async () => {
      const query = vi
        .spyOn(service.app.get(PeopleDbxStatementClient), 'query')
        .mockClear()
        .mockResolvedValue({ columns: ['voter_count'], rows: [['7']] })
      const res = await service.client.post(
        '/v1/contacts/count',
        { partyOther: true },
        { headers: { [HEADER]: winSlug } },
      )
      expect(res.status).toBe(HttpStatus.CREATED)
      expect(res.data.count).toBe(7)
      return query.mock.calls.map(([statement]) => statement.sql).join('\n')
    }

    const withImports = await countSql()
    expect(withImports).toContain(`matches.organization_slug = '${winSlug}'`)
    expect(withImports).toContain(`uploads.organization_slug = '${winSlug}'`)
    expect(withImports).toContain(
      '(v.`Parties_Description` IS NULL OR v.`Parties_Description` NOT IN',
    )
    expect(withImports).toContain('AND NOT v.`ContactIsNew`)')

    flagOn = false
    const withoutImports = await countSql()
    expect(withoutImports).toContain(
      '(v.`Parties_Description` IS NULL OR v.`Parties_Description` NOT IN',
    )
    expect(withoutImports).not.toContain('NOT v.`ContactIsNew`')
  })

  it('403s a campaign without Pro, the same as opening a contact', async () => {
    const { winSlug } = await createWinOrg(false)

    const res = await presign(100, {}, winSlug)
    const list = await service.client.get('/v1/contact-uploads', {
      headers: { [HEADER]: winSlug },
      validateStatus: () => true,
    })
    const sources = await service.client.get(
      `/v1/contacts/${PERSON_A}/sources`,
      { headers: { [HEADER]: winSlug }, validateStatus: () => true },
    )
    const undone = await service.client.delete(
      `/v1/contact-uploads/${randomUUID()}`,
      { headers: { [HEADER]: winSlug }, validateStatus: () => true },
    )

    for (const response of [res, list, sources, undone]) {
      expect(response.status).toBe(HttpStatus.FORBIDDEN)
      expect(response.data.message).toBe(PRO_FEATURE_REQUIRED_MESSAGE)
    }
    expect(presignPut).not.toHaveBeenCalled()
  })

  it('404s a Pro campaign when the flag is off', async () => {
    const { winSlug } = await createWinOrg(true)
    flagOn = false

    const res = await presign(100, {}, winSlug)
    const sources = await service.client.get(
      `/v1/contacts/${PERSON_A}/sources`,
      { headers: { [HEADER]: winSlug }, validateStatus: () => true },
    )

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    expect(sources.status).toBe(HttpStatus.NOT_FOUND)
  })
})
