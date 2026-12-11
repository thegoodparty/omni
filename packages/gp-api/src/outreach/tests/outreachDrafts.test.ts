/**
 * Outreach drafts: create + delete.
 *
 * Contract under test:
 *   - POST /v1/outreach/drafts persists a `draft` spine for a candidate who
 *     cannot send yet — no date, no phone list, no payment — and returns the
 *     OutreachDetail shape the history drawer reads.
 *   - A p2p draft arrives as multipart with its image; a robocall draft may
 *     arrive as multipart (no file) or as JSON, and reuses the create-time
 *     compliance + ETag gate.
 *   - One active draft per type per campaign: a second attempt 409s carrying
 *     the existing id so the client can resume instead.
 *   - DELETE /v1/outreach/:id removes a draft (S3 objects first, then the
 *     row), 409s any non-draft status, and 404s another campaign's row.
 *   - Neither route is Pro-gated and neither sits under
 *     OutreachNotificationInterceptor: a draft is not a send attempt.
 */

import { WIN_SMS_HOLD_BILLING_FLAG } from '@/shared/util/winSmsHold.util'
import { randomUUID } from 'node:crypto'
import { HttpStatus } from '@nestjs/common'
import FormData from 'form-data'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import { FeaturesService } from '@/features/services/features.service'
import { AreaCodeFromZipService } from '@/ai/util/areaCodeFromZip.util'
import { CampaignTcrComplianceService } from '@/campaigns/tcrCompliance/services/campaignTcrCompliance.service'
import { OutreachRobocallHoldFailureService } from '../services/outreachRobocallHoldFailure.service'
import { ContactsService } from '@/contacts/services/contacts.service'
import { PeopleListResponse } from '@/contacts/schemas/person.schema'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { SlackService } from '@/vendors/slack/services/slack.service'
import { ASSET_DOMAIN } from '@/shared/util/appEnvironment.util'
import {
  calcRobocallTotalInCents,
  ROBOCALL_NUMBER_FEE_CENTS,
} from '@/shared/util/robocallPricing.util'
import { firstOrThrow } from '@/shared/test-utils/arrays.util'
import { OutreachDraftService } from '../services/outreachDraft.service'
import {
  OutreachStatus,
  OutreachType,
  Prisma,
  PrismaClient,
  RobocallSettleState,
} from '../../generated/prisma'

const service = useTestService()

const CAMPAIGN_ID = 977
const AUDIO_ETAG = '"etag-draft-clip"'
const AUDIO_KEY = `robocall/${CAMPAIGN_ID}/draft-clip.webm`
const IMAGE_KEY = 'scheduled-campaign/jane-doe/p2p/draft/image.png'

const uploadFile = vi.fn()
const deleteObject = vi.fn()
const tcrFindFirstOrThrow = vi.fn()
const findContactsForFilter = vi.fn()

const peopleListWithTotal = (totalResults: number): PeopleListResponse => ({
  people: [],
  pagination: {
    totalResults,
    currentPage: 1,
    pageSize: 1,
    totalPages: totalResults > 0 ? 1 : 0,
    hasNextPage: false,
    hasPreviousPage: false,
  },
})

let orgSlug: string
let filterId: number

beforeEach(async () => {
  const s3 = service.app.get(S3Service)
  uploadFile.mockResolvedValue(`https://${ASSET_DOMAIN}/${IMAGE_KEY}`)
  deleteObject.mockResolvedValue(undefined)
  vi.spyOn(s3, 'uploadFile').mockImplementation(uploadFile)
  vi.spyOn(s3, 'deleteObject').mockImplementation(deleteObject)
  vi.spyOn(s3, 'headObject').mockResolvedValue({
    contentLength: 1,
    etag: AUDIO_ETAG,
  })
  // A refused /v1/outreach posts its failure notice to Slack, which would
  // otherwise wait on a real webhook.
  vi.spyOn(service.app.get(SlackService), 'message').mockResolvedValue(
    undefined,
  )

  orgSlug = `campaign-${CAMPAIGN_ID}`

  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id, positionId: 'pos-1' },
  })

  // A free candidate: drafts are exactly what this candidate can do, so
  // nothing here may depend on Pro.
  await service.prisma.campaign.create({
    data: {
      id: CAMPAIGN_ID,
      organizationSlug: orgSlug,
      userId: service.user.id,
      slug: 'jane-doe',
      isPro: false,
      details: { state: 'TX', zip: '78634' },
      data: {},
    },
  })

  // The resume's phoneListId has to name a list this campaign uploaded.
  await service.prisma.peerlyPhoneList.create({
    data: {
      organizationSlug: orgSlug,
      campaignId: CAMPAIGN_ID,
      token: 'phone-list-token',
      peerlyListId: 3180213,
    },
  })

  const filter = await service.prisma.voterFileFilter.create({
    data: { organizationSlug: orgSlug, name: 'saved list' },
  })
  filterId = filter.id

  await service.prisma.robocallComplianceResult.create({
    data: {
      audioKey: AUDIO_KEY,
      passed: true,
      checkedAt: new Date(),
      audioEtag: AUDIO_ETAG,
    },
  })
})

const orgHeaders = () => ({ headers: { 'x-organization-slug': orgSlug } })

const postForm = (form: FormData) =>
  service.client.post('/v1/outreach/drafts', form, {
    headers: { ...orgHeaders().headers, ...form.getHeaders() },
  })

const createP2pDraft = (
  name = 'Weekend texts',
  { proposalKey, listId = filterId, plannedRecipientCount } = {} as {
    proposalKey?: string
    listId?: number
    plannedRecipientCount?: number
  },
) => {
  const form = new FormData()
  form.append('outreachType', 'p2p')
  form.append('name', name)
  form.append('voterFileFilterId', String(listId))
  if (proposalKey) form.append('proposalKey', proposalKey)
  if (plannedRecipientCount !== undefined) {
    form.append('plannedRecipientCount', String(plannedRecipientCount))
  }
  form.append('script', 'Hi {first_name}, this is Jane. Reply STOP to opt out.')
  form.append('file', Buffer.from('fake-image-bytes'), {
    filename: 'image.png',
    contentType: 'image/png',
  })
  return postForm(form)
}

const robocallDraftBody = () => ({
  outreachType: 'robocall',
  name: 'Robocall draft',
  voterFileFilterId: filterId,
  script: 'This is Jane, candidate for city council. Paid for by Jane.',
  audioKey: AUDIO_KEY,
  callbackNumber: '+15125550123',
})

describe('POST /v1/outreach/drafts', () => {
  it('creates a p2p draft for a free campaign with no send state', async () => {
    const res = await createP2pDraft()

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data.status).toBe(OutreachStatus.draft)
    expect(res.data.outreachType).toBe(OutreachType.p2p)
    expect(res.data.imageUrl).toBe(`https://${ASSET_DOMAIN}/${IMAGE_KEY}`)
    expect(res.data.voterFileFilterId).toBe(filterId)
    expect(res.data.date).toBeNull()
    expect(res.data.phoneListId).toBeNull()
    // The robocall block is the robocall satellite's resume fields; a
    // texting row has no satellite, so it must carry none.
    expect(res.data.robocall).toBeUndefined()

    const rows = await service.prisma.outreach.findMany({
      where: { campaignId: CAMPAIGN_ID },
    })
    expect(rows).toHaveLength(1)
    const row = rows[0]
    expect(row?.status).toBe(OutreachStatus.draft)
    expect(row?.organizationSlug).toBe(orgSlug)
    // The wizard writes the script into both columns, the way the send path
    // does, so a resume reads back what the candidate wrote.
    expect(row?.script).toContain('Reply STOP')
    expect(row?.message).toBe(row?.script)
    expect(row?.date).toBeNull()
    expect(row?.phoneListId).toBeNull()

    // The key has no send date to sit under — a draft has no date.
    expect(uploadFile).toHaveBeenCalledWith(
      ASSET_DOMAIN,
      expect.anything(),
      expect.stringMatching(
        /^scheduled-campaign\/jane-doe\/p2p\/draft\/[0-9a-f-]{36}\/image\.png$/,
      ),
      expect.objectContaining({ contentType: 'image/png' }),
    )
  })

  it('409s a second p2p draft with the existing draft id', async () => {
    const first = await createP2pDraft()
    expect(first.status).toBe(HttpStatus.CREATED)

    uploadFile.mockClear()
    deleteObject.mockClear()
    const second = await createP2pDraft('Another attempt')

    expect(second.status).toBe(HttpStatus.CONFLICT)
    expect(second.data.existingId).toBe(first.data.id)
    // preflight caught this one, so there was nothing uploaded to clean up.
    expect(uploadFile).not.toHaveBeenCalled()
    expect(deleteObject).not.toHaveBeenCalled()

    const rows = await service.prisma.outreach.findMany({
      where: { campaignId: CAMPAIGN_ID },
    })
    expect(rows).toHaveLength(1)
  })

  it('creates one row when two p2p creates race', async () => {
    // The cap is only real because the check and the insert share one
    // Serializable transaction: the loser either reads the winner's row or is
    // aborted with P2034, and both surface as the same 409.
    const [first, second] = await Promise.all([
      createP2pDraft('First'),
      createP2pDraft('Second'),
    ])

    const statuses = [first.status, second.status].sort()
    expect(statuses).toEqual([HttpStatus.CREATED, HttpStatus.CONFLICT].sort())

    const rows = await service.prisma.outreach.findMany({
      where: { campaignId: CAMPAIGN_ID },
    })
    expect(rows).toHaveLength(1)
    // The loser can lose in either of two legal places, and which one it hits
    // depends on whether the winner committed before the loser's preflight
    // read. Lose in the transaction and it has already uploaded, so its object
    // needs removing; lose in preflight and it never uploaded, so there is
    // nothing to remove. Asserting one delete unconditionally assumes the
    // first interleaving and fails on the second.
    //
    // The invariant that actually matters either way: every upload except the
    // winner's is cleaned up, so nothing is orphaned in the bucket.
    expect(deleteObject).toHaveBeenCalledTimes(uploadFile.mock.calls.length - 1)
    for (const call of deleteObject.mock.calls) {
      expect(call).toEqual([
        ASSET_DOMAIN,
        expect.stringMatching(/^scheduled-campaign\/jane-doe\/p2p\/draft\//),
      ])
    }
  })

  it('does not upload the image when the cap rejects the create', async () => {
    const first = await createP2pDraft()
    expect(first.status).toBe(HttpStatus.CREATED)
    uploadFile.mockClear()

    const second = await createP2pDraft('Another attempt')

    expect(second.status).toBe(HttpStatus.CONFLICT)
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it('does not upload the image for a voter list the campaign does not own', async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'upload-guard-org',
        ownerId: service.user.id,
        positionId: 'pos-4',
      },
    })
    const foreign = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: 'upload-guard-org', name: 'not yours' },
    })

    const form = new FormData()
    form.append('outreachType', 'p2p')
    form.append('name', 'Weekend texts')
    form.append('voterFileFilterId', String(foreign.id))
    form.append('script', 'Hi {first_name}. Reply STOP to opt out.')
    form.append('file', Buffer.from('fake-image-bytes'), {
      filename: 'image.png',
      contentType: 'image/png',
    })

    const res = await postForm(form)

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    expect(uploadFile).not.toHaveBeenCalled()
    expect(await service.prisma.outreach.count()).toBe(0)
  })

  it('creates a robocall draft with no billing on the satellite', async () => {
    const res = await service.client.post(
      '/v1/outreach/drafts',
      robocallDraftBody(),
      orgHeaders(),
    )

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data.status).toBe(OutreachStatus.draft)
    expect(res.data.outreachType).toBe(OutreachType.robocall)
    expect(res.data.date).toBeNull()
    // The two satellite fields a resume cannot re-derive plus the (still
    // null) priced count: the resume's own create has to send the first two
    // back.
    expect(res.data.robocall).toEqual({
      audioKey: AUDIO_KEY,
      callbackNumber: '+15125550123',
      // Unpriced until the resume's pay step, so the history reads n/a.
      billableCount: null,
      settleState: RobocallSettleState.draft,
    })

    const satellite = await service.prisma.outreachRobocall.findUniqueOrThrow({
      where: { outreachId: res.data.id },
    })
    expect(satellite.settleState).toBe(RobocallSettleState.draft)
    // Billing is derived at resume, not at draft: nothing is priced yet.
    expect(satellite.billableCount).toBeNull()
    expect(satellite.amountInCents).toBeNull()
    expect(satellite.audioKey).toBe(AUDIO_KEY)
    expect(satellite.complianceAudioEtag).toBe(AUDIO_ETAG)
    expect(satellite.compliancePassedAt).not.toBeNull()
  })

  it('keeps the campaign-plan task a robocall draft was started from', async () => {
    const res = await service.client.post(
      '/v1/outreach/drafts',
      { ...robocallDraftBody(), trackerTaskId: 'tracker-task-1' },
      orgHeaders(),
    )

    expect(res.status).toBe(HttpStatus.CREATED)
    // So a later resume that schedules it still closes that task.
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: res.data.id },
    })
    expect(row.trackerTaskId).toBe('tracker-task-1')
  })

  it('accepts a robocall draft sent as multipart with no file', async () => {
    const body = robocallDraftBody()
    const form = new FormData()
    form.append('outreachType', body.outreachType)
    form.append('name', body.name)
    form.append('voterFileFilterId', String(body.voterFileFilterId))
    form.append('script', body.script)
    form.append('audioKey', body.audioKey)
    form.append('callbackNumber', body.callbackNumber)

    const res = await postForm(form)

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data.status).toBe(OutreachStatus.draft)
    expect(uploadFile).not.toHaveBeenCalled()
  })

  it('rejects a robocall draft whose audio never passed compliance', async () => {
    const res = await service.client.post(
      '/v1/outreach/drafts',
      {
        ...robocallDraftBody(),
        audioKey: `robocall/${CAMPAIGN_ID}/other.webm`,
      },
      orgHeaders(),
    )

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(await service.prisma.outreach.count()).toBe(0)
  })

  it('rejects a voter list owned by another organization', async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'other-org',
        ownerId: service.user.id,
        positionId: 'pos-2',
      },
    })
    const foreign = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: 'other-org', name: 'not yours' },
    })

    const res = await service.client.post(
      '/v1/outreach/drafts',
      { ...robocallDraftBody(), voterFileFilterId: foreign.id },
      orgHeaders(),
    )

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    expect(await service.prisma.outreach.count()).toBe(0)
  })
})

// An agent card's Edit and Join Pro to send save the card's text before
// checkout. The candidate may already hold a draft from the hub, and the card's
// draft must neither 409 into it nor replace it: the flow would resume the
// hub's old audience and the card's draft would be lost.
describe('POST /v1/outreach/drafts from a chat card', () => {
  const OLD_IMAGE_URL = `https://${ASSET_DOMAIN}/scheduled-campaign/jane-doe/p2p/draft/old.png`
  const NEW_IMAGE_URL = `https://${ASSET_DOMAIN}/scheduled-campaign/jane-doe/p2p/draft/new.png`
  let otherFilterId: number

  beforeEach(async () => {
    const other = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: orgSlug, name: 'ward 3' },
    })
    otherFilterId = other.id
  })

  it('saves the card draft beside the draft the hub already holds', async () => {
    const hub = await createP2pDraft('Hub draft')
    expect(hub.status).toBe(HttpStatus.CREATED)
    const proposalKey = randomUUID()

    const card = await createP2pDraft('Card draft', {
      proposalKey,
      listId: otherFilterId,
    })

    expect(card.status).toBe(HttpStatus.CREATED)
    expect(card.data.id).not.toBe(hub.data.id)
    expect(card.data.voterFileFilterId).toBe(otherFilterId)
    const rows = await service.prisma.outreach.findMany({
      where: { campaignId: CAMPAIGN_ID, status: OutreachStatus.draft },
      orderBy: { id: 'asc' },
    })
    expect(rows.map((row) => [row.id, row.proposalKey])).toEqual([
      [hub.data.id, null],
      [card.data.id, proposalKey],
    ])
    // The hub's draft is untouched, and so is its image.
    expect(rows[0]?.name).toBe('Hub draft')
    expect(deleteObject).not.toHaveBeenCalled()
  })

  it('still caps the hub at one draft once a card draft exists', async () => {
    await createP2pDraft('Card draft', { proposalKey: randomUUID() })
    const hub = await createP2pDraft('Hub draft')
    expect(hub.status).toBe(HttpStatus.CREATED)

    const again = await createP2pDraft('Hub again')

    expect(again.status).toBe(HttpStatus.CONFLICT)
    expect(again.data.existingId).toBe(hub.data.id)
  })

  it('updates the same row when the card is saved again, dropping the old image', async () => {
    const proposalKey = randomUUID()
    uploadFile.mockResolvedValueOnce(OLD_IMAGE_URL)
    const first = await createP2pDraft('First walk', { proposalKey })
    uploadFile.mockResolvedValueOnce(NEW_IMAGE_URL)

    const second = await createP2pDraft('Second walk', {
      proposalKey,
      listId: otherFilterId,
    })

    expect(second.status).toBe(HttpStatus.CREATED)
    expect(second.data.id).toBe(first.data.id)
    expect(second.data.name).toBe('Second walk')
    expect(second.data.voterFileFilterId).toBe(otherFilterId)
    expect(second.data.imageUrl).toBe(NEW_IMAGE_URL)
    expect(
      await service.prisma.outreach.count({
        where: { campaignId: CAMPAIGN_ID },
      }),
    ).toBe(1)
    expect(deleteObject).toHaveBeenCalledWith(
      ASSET_DOMAIN,
      'scheduled-campaign/jane-doe/p2p/draft/old.png',
    )
  })

  // The retry only runs when a second tap's insert meets the first's row after
  // the key was read as free, so the read is made to miss once.
  it('updates the row that won the key when its own insert loses the race', async () => {
    const proposalKey = randomUUID()
    const { client } = service.app.get(OutreachDraftService) as unknown as {
      client: PrismaClient
    }
    const run = client.$transaction.bind(client) as (
      fn: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ) => Promise<unknown>
    let missed = false
    const spy = vi.spyOn(client, '$transaction').mockImplementation(((
      fn: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ) =>
      run(async (tx) => {
        if (missed) return fn(tx)
        missed = true
        await service.prisma.outreach.create({
          data: {
            campaignId: CAMPAIGN_ID,
            organizationSlug: orgSlug,
            outreachType: OutreachType.p2p,
            status: OutreachStatus.draft,
            name: 'Winner',
            proposalKey,
            title: 'Text message',
          },
        })
        const blind = new Proxy(tx.outreach, {
          get: (target, prop, receiver) =>
            prop === 'findUnique'
              ? async () => null
              : Reflect.get(target, prop, receiver),
        })
        return fn(
          new Proxy(tx, {
            get: (t, p) => (p === 'outreach' ? blind : Reflect.get(t, p)),
          }),
        )
      })) as unknown as typeof client.$transaction)

    const res = await createP2pDraft('Second tap', { proposalKey })
    spy.mockRestore()

    expect(missed).toBe(true)
    expect(res.status).toBe(HttpStatus.CREATED)
    const rows = await service.prisma.outreach.findMany({
      where: { campaignId: CAMPAIGN_ID, proposalKey },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.name).toBe('Second tap')
  })

  it('hands the key to a new draft when the card is saved after its text was canceled', async () => {
    const proposalKey = randomUUID()
    const first = await createP2pDraft('First', { proposalKey })
    await service.prisma.outreach.update({
      where: { id: first.data.id },
      data: { status: OutreachStatus.canceled },
    })

    const second = await createP2pDraft('Second', { proposalKey })

    expect(second.status).toBe(HttpStatus.CREATED)
    expect(second.data.id).not.toBe(first.data.id)
    const old = await service.prisma.outreach.findUnique({
      where: { id: first.data.id },
    })
    expect(old?.proposalKey).toBeNull()
  })

  it('409s a card whose text already went out, leaving the row alone', async () => {
    const proposalKey = randomUUID()
    const first = await createP2pDraft('First', { proposalKey })
    await service.prisma.outreach.update({
      where: { id: first.data.id },
      data: { status: OutreachStatus.pending },
    })
    deleteObject.mockClear()

    const second = await createP2pDraft('Second', { proposalKey })

    expect(second.status).toBe(HttpStatus.CONFLICT)
    // The image the refused create uploaded is removed again.
    expect(deleteObject).toHaveBeenCalledTimes(1)
    const row = await service.prisma.outreach.findUnique({
      where: { id: first.data.id },
    })
    expect(row?.name).toBe('First')
    expect(row?.status).toBe(OutreachStatus.pending)
  })

  it('409s a key another organization holds', async () => {
    const proposalKey = randomUUID()
    const otherOrg = await service.prisma.organization.create({
      data: {
        slug: 'campaign-978',
        ownerId: service.user.id,
        positionId: 'pos-2',
      },
    })
    const otherCampaign = await service.prisma.campaign.create({
      data: {
        id: 978,
        organizationSlug: otherOrg.slug,
        userId: service.user.id,
        slug: 'john-doe',
        isPro: false,
        details: { state: 'TX', zip: '78634' },
        data: {},
      },
    })
    await service.prisma.outreach.create({
      data: {
        campaignId: otherCampaign.id,
        organizationSlug: otherOrg.slug,
        outreachType: OutreachType.p2p,
        status: OutreachStatus.draft,
        proposalKey,
        title: 'Text message',
      },
    })

    const res = await createP2pDraft('Mine', { proposalKey })

    expect(res.status).toBe(HttpStatus.CONFLICT)
    expect(
      await service.prisma.outreach.count({
        where: { campaignId: CAMPAIGN_ID },
      }),
    ).toBe(0)
  })

  it('refuses a key on a robocall draft', async () => {
    const res = await service.client.post(
      '/v1/outreach/drafts',
      { ...robocallDraftBody(), proposalKey: randomUUID() },
      orgHeaders(),
    )

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })
})

describe('GET /v1/outreach', () => {
  it('lists the draft alongside sent outreach', async () => {
    const created = await createP2pDraft()

    const res = await service.client.get('/v1/outreach', orgHeaders())

    expect(res.status).toBe(HttpStatus.OK)
    const ids = res.data.map((row: { id: number }) => row.id)
    expect(ids).toContain(created.data.id)
  })

  it('lists a draft with the people its list reached, and no send counts', async () => {
    const created = await createP2pDraft('Weekend texts', {
      plannedRecipientCount: 31705,
    })

    const res = await service.client.get('/v1/outreach', orgHeaders())

    const listed = res.data.find(
      (row: { id: number }) => row.id === created.data.id,
    )
    expect(listed.plannedRecipientCount).toBe(31705)
    expect(listed.textCount).toBeNull()
    expect(listed.billableTextCount).toBeNull()
  })

  // A declined pay-time hold leaves the robocall pending_payment on the spine
  // but hold_failed on the satellite: a recoverable send the candidate can
  // update their card and resend, so it surfaces (with its settleState) while
  // a plain pending_payment draft stays hidden.
  const createRobocallRow = (
    audioKey: string,
    settleState: RobocallSettleState,
  ) =>
    service.prisma.outreach.create({
      data: {
        campaignId: CAMPAIGN_ID,
        organizationSlug: orgSlug,
        outreachType: OutreachType.robocall,
        status: OutreachStatus.pending_payment,
        name: `robocall ${settleState}`,
        date: new Date(Date.now() + 5 * 86_400_000),
        scheduledLocalDate: '2099-01-01',
        voterFileFilterId: filterId,
        robocall: {
          create: {
            audioKey,
            callbackNumber: '+15125550123',
            billableCount: 300,
            amountInCents: calcRobocallTotalInCents(300),
            settleState,
          },
        },
      },
      include: { robocall: true },
    })

  it('surfaces a hold_failed robocall with its settleState, hiding a plain pending_payment one', async () => {
    const failed = await createRobocallRow(
      `robocall/${CAMPAIGN_ID}/failed.webm`,
      RobocallSettleState.hold_failed,
    )
    const pending = await createRobocallRow(
      `robocall/${CAMPAIGN_ID}/pending.webm`,
      RobocallSettleState.pending_payment,
    )

    const res = await service.client.get('/v1/outreach', orgHeaders())

    expect(res.status).toBe(HttpStatus.OK)
    const ids = res.data.map((row: { id: number }) => row.id)
    expect(ids).toContain(failed.id)
    expect(ids).not.toContain(pending.id)

    const failedRow = res.data.find(
      (row: { id: number }) => row.id === failed.id,
    )
    expect(failedRow.robocall).toEqual({
      audioKey: `robocall/${CAMPAIGN_ID}/failed.webm`,
      callbackNumber: '+15125550123',
      billableCount: 300,
      settleState: RobocallSettleState.hold_failed,
    })
  })
})

describe('GET /v1/outreach/:id', () => {
  it('reads a robocall draft back with its resume fields', async () => {
    const created = await service.client.post(
      '/v1/outreach/drafts',
      robocallDraftBody(),
      orgHeaders(),
    )
    expect(created.status).toBe(HttpStatus.CREATED)

    const res = await service.client.get(
      `/v1/outreach/${created.data.id}`,
      orgHeaders(),
    )

    expect(res.status).toBe(HttpStatus.OK)
    // The resume seeds audioKey and callbackNumber off this block; without
    // them its own create cannot be built.
    expect(res.data.robocall).toEqual({
      audioKey: AUDIO_KEY,
      callbackNumber: '+15125550123',
      // Unpriced until the resume's pay step, so the history reads n/a.
      billableCount: null,
      settleState: RobocallSettleState.draft,
    })
  })

  it('returns no robocall block for a texting draft', async () => {
    const created = await createP2pDraft()

    const res = await service.client.get(
      `/v1/outreach/${created.data.id}`,
      orgHeaders(),
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.robocall).toBeUndefined()
  })
})

describe('DELETE /v1/outreach/:id', () => {
  it('deletes the draft and its stored image', async () => {
    const created = await createP2pDraft()

    const res = await service.client.delete(
      `/v1/outreach/${created.data.id}`,
      orgHeaders(),
    )

    expect(res.status).toBe(HttpStatus.NO_CONTENT)
    expect(deleteObject).toHaveBeenCalledWith(ASSET_DOMAIN, IMAGE_KEY)
    expect(
      await service.prisma.outreach.findUnique({
        where: { id: created.data.id },
      }),
    ).toBeNull()
  })

  it('deletes a robocall draft, its audio, and its compliance verdict', async () => {
    const created = await service.client.post(
      '/v1/outreach/drafts',
      robocallDraftBody(),
      orgHeaders(),
    )

    const res = await service.client.delete(
      `/v1/outreach/${created.data.id}`,
      orgHeaders(),
    )

    expect(res.status).toBe(HttpStatus.NO_CONTENT)
    expect(deleteObject).toHaveBeenCalledWith(
      process.env.ROBOCALL_AUDIO_BUCKET,
      AUDIO_KEY,
    )
    expect(
      await service.prisma.outreachRobocall.findUnique({
        where: { outreachId: created.data.id },
      }),
    ).toBeNull()
    expect(
      await service.prisma.robocallComplianceResult.findUnique({
        where: { audioKey: AUDIO_KEY },
      }),
    ).toBeNull()
  })

  it('leaves an image that is not on the asset domain alone', async () => {
    const created = await createP2pDraft()
    // The expiry job runs this teardown over every draft row, including one
    // whose image this route did not write.
    await service.prisma.outreach.update({
      where: { id: created.data.id },
      data: { imageUrl: 'https://elsewhere.example/legacy/image.png' },
    })

    const res = await service.client.delete(
      `/v1/outreach/${created.data.id}`,
      orgHeaders(),
    )

    expect(res.status).toBe(HttpStatus.NO_CONTENT)
    expect(deleteObject).not.toHaveBeenCalled()
    expect(
      await service.prisma.outreach.findUnique({
        where: { id: created.data.id },
      }),
    ).toBeNull()
  })

  it('409s a row that is not a draft', async () => {
    const pending = await service.prisma.outreach.create({
      data: {
        campaignId: CAMPAIGN_ID,
        organizationSlug: orgSlug,
        outreachType: OutreachType.p2p,
        status: OutreachStatus.pending,
        name: 'Already scheduled',
      },
    })

    const res = await service.client.delete(
      `/v1/outreach/${pending.id}`,
      orgHeaders(),
    )

    expect(res.status).toBe(HttpStatus.CONFLICT)
    expect(deleteObject).not.toHaveBeenCalled()
    expect(
      await service.prisma.outreach.findUnique({ where: { id: pending.id } }),
    ).not.toBeNull()
  })

  it("404s another campaign's draft", async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'other-campaign-org',
        ownerId: service.user.id,
        positionId: 'pos-3',
      },
    })
    const otherCampaign = await service.prisma.campaign.create({
      data: {
        id: CAMPAIGN_ID + 1,
        organizationSlug: 'other-campaign-org',
        userId: service.user.id,
        slug: 'john-roe',
        details: {},
        data: {},
      },
    })
    const foreignDraft = await service.prisma.outreach.create({
      data: {
        campaignId: otherCampaign.id,
        organizationSlug: 'other-campaign-org',
        outreachType: OutreachType.p2p,
        status: OutreachStatus.draft,
        name: 'Not yours',
      },
    })

    const res = await service.client.delete(
      `/v1/outreach/${foreignDraft.id}`,
      orgHeaders(),
    )

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    expect(
      await service.prisma.outreach.findUnique({
        where: { id: foreignDraft.id },
      }),
    ).not.toBeNull()
  })
})

/**
 * Resume: the candidate saved a draft while they could not send, then became
 * Pro (and, for texting, cleared). Scheduling it converts THAT row —
 * `draft → pending_payment` — instead of inserting a second one, so the image,
 * script, and audience they saved are what gets sent.
 */
describe('resuming a draft', () => {
  const resumeScript =
    'Hello {first_name}, this is Johnny Goodparty. Vote for me. ' +
    'Paid for by Friends of Johnny. Reply STOP to opt out.'

  const sendAt = new Date(Date.now() + 7 * 86_400_000).toISOString()

  beforeEach(async () => {
    // The whole point of a resume: the candidate is Pro by now.
    await service.prisma.campaign.update({
      where: { id: CAMPAIGN_ID },
      data: { isPro: true },
    })

    const tcr = service.app.get(CampaignTcrComplianceService)
    vi.spyOn(tcr, 'findFirstOrThrow').mockImplementation(tcrFindFirstOrThrow)
    tcrFindFirstOrThrow.mockResolvedValue({ peerlyIdentityId: '11538886' })

    const areaCodes = service.app.get(AreaCodeFromZipService)
    vi.spyOn(areaCodes, 'getAreaCodeFromZip').mockResolvedValue(['512'])

    const contacts = service.app.get(ContactsService)
    vi.spyOn(contacts, 'findContactsForFilter').mockImplementation(
      findContactsForFilter,
    )
    findContactsForFilter.mockResolvedValue(peopleListWithTotal(400))
  })

  // The body the webapp's review step sends on a resume: today's create body
  // plus draftOutreachId, and no file. `phoneListId` omitted on `null` (a
  // default PARAMETER value only applies when the caller's argument is
  // `undefined`, so `null` — not `undefined` — is the explicit "omit it"
  // sentinel here) so a build-mode resume — no list yet, pay-before-build —
  // round-trips faithfully.
  const resumeP2p = (
    draftOutreachId: number,
    phoneListId: string | null = '3180213',
  ) => {
    const form = new FormData()
    form.append('campaignId', String(CAMPAIGN_ID))
    form.append('outreachType', 'p2p')
    form.append('script', resumeScript)
    if (phoneListId !== null) form.append('phoneListId', phoneListId)
    form.append('voterFileFilterId', String(filterId))
    form.append('date', sendAt)
    form.append('scheduledLocalTime', '18:00')
    form.append('textCount', '5200')
    form.append('billableTextCount', '200')
    form.append('campaignPlanDueDate', '2026-04-19')
    form.append('draft', 'true')
    form.append('draftOutreachId', String(draftOutreachId))
    return service.client.post('/v1/outreach', form, {
      headers: { ...orgHeaders().headers, ...form.getHeaders() },
    })
  }

  const postRobocall = (body: object) =>
    service.client.post('/v1/outreach/robocall', body, orgHeaders())

  const robocallCreateBody = () => ({
    voterFileFilterId: filterId,
    audioKey: AUDIO_KEY,
    callbackNumber: '+15125550123',
    scheduledAt: sendAt.replace('Z', '+00:00'),
    script: 'This is Jane, candidate for city council. Paid for by Jane.',
  })

  const createRobocallDraft = () =>
    service.client.post(
      '/v1/outreach/drafts',
      robocallDraftBody(),
      orgHeaders(),
    )

  it('converts the p2p draft in place, with no file and no second row', async () => {
    const draft = await createP2pDraft()
    expect(draft.status).toBe(HttpStatus.CREATED)
    uploadFile.mockClear()

    const res = await resumeP2p(draft.data.id)

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data.id).toBe(draft.data.id)
    expect(res.data.status).toBe(OutreachStatus.pending_payment)
    // The draft's saved image is the one that sends; nothing re-uploads.
    expect(res.data.imageUrl).toBe(`https://${ASSET_DOMAIN}/${IMAGE_KEY}`)
    expect(uploadFile).not.toHaveBeenCalled()

    const rows = await service.prisma.outreach.findMany({
      where: { campaignId: CAMPAIGN_ID },
    })
    expect(rows).toHaveLength(1)
    const row = firstOrThrow(rows)
    expect(row.status).toBe(OutreachStatus.pending_payment)
    expect(row.phoneListId).toBe(3180213)
    expect(row.identityId).toBe('11538886')
    expect(row.date).not.toBeNull()
    expect(row.scheduledLocalDate).toBe(sendAt.slice(0, 10))
    expect(row.scheduledLocalTime).toBe('18:00')
    expect(row.textCount).toBe(5200)
    expect(row.billableTextCount).toBe(200)
    expect(row.campaignPlanDueDate).toBe('2026-04-19')
    expect(row.script).toBe(resumeScript)
    expect(row.message).toBe(resumeScript)
  })

  it('refuses a resume naming a phone list this campaign never uploaded, leaving the draft as it was', async () => {
    const draft = await createP2pDraft()

    const res = await resumeP2p(draft.data.id, '999999')

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: draft.data.id },
    })
    expect(row.status).toBe(OutreachStatus.draft)
    expect(row.phoneListId).toBeNull()
  })

  // Win SMS hold pay-before-build, RESUME SIDE (ENG money-safety): the
  // win_sms_hold_billing flag is per-user and evaluated fresh at every
  // entry, so it can differ at resume/pay time from what it was when the
  // draft was first created. A draft created under the flag may carry no
  // phoneListId (pay-before-build); resuming it must re-check the CURRENT
  // flag, never trust the earlier decision — a resume that would otherwise
  // take the immediate-charge path (flag now off) and has no phoneListId
  // must be refused BEFORE payment, since submitDraftToPeerly cannot send it
  // and the candidate would be charged for a send that never goes out.
  describe('build-mode draft (no phoneListId) resumed with the flag evaluated fresh', () => {
    it('flag OFF: refuses the resume before any charge — not left pending_payment', async () => {
      vi.spyOn(
        service.app.get(FeaturesService),
        'isFeatureEnabled',
      ).mockResolvedValue(false)
      const draft = await createP2pDraft()

      const res = await resumeP2p(draft.data.id, null)

      expect(res.status).toBe(HttpStatus.BAD_REQUEST)
      const row = await service.prisma.outreach.findUniqueOrThrow({
        where: { id: draft.data.id },
      })
      expect(row.status).toBe(OutreachStatus.draft)
      expect(row.phoneListId).toBeNull()
    })

    it('flag ON: the pay-before-build resume proceeds with no phoneListId', async () => {
      vi.spyOn(
        service.app.get(FeaturesService),
        'isFeatureEnabled',
      ).mockResolvedValue(true)
      const draft = await createP2pDraft()

      const res = await resumeP2p(draft.data.id, null)

      expect(res.status).toBe(HttpStatus.CREATED)
      const row = await service.prisma.outreach.findUniqueOrThrow({
        where: { id: draft.data.id },
      })
      expect(row.status).toBe(OutreachStatus.pending_payment)
      expect(row.phoneListId).toBeNull()
    })

    it('a draft resumed WITH a phoneListId is unaffected by the flag (never evaluated)', async () => {
      const isFeatureEnabled = vi.spyOn(
        service.app.get(FeaturesService),
        'isFeatureEnabled',
      )
      const draft = await createP2pDraft()

      const res = await resumeP2p(draft.data.id, '3180213')

      expect(res.status).toBe(HttpStatus.CREATED)
      expect(isFeatureEnabled).not.toHaveBeenCalledWith(
        expect.objectContaining({ feature: WIN_SMS_HOLD_BILLING_FLAG }),
      )
    })
  })

  it('409s a p2p row that is no longer a draft', async () => {
    const pending = await service.prisma.outreach.create({
      data: {
        campaignId: CAMPAIGN_ID,
        organizationSlug: orgSlug,
        outreachType: OutreachType.p2p,
        status: OutreachStatus.pending_payment,
        name: 'Already scheduled',
      },
    })

    const res = await resumeP2p(pending.id)

    expect(res.status).toBe(HttpStatus.CONFLICT)
    expect(await service.prisma.outreach.count()).toBe(1)
  })

  it("404s another campaign's p2p draft", async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'resume-other-org',
        ownerId: service.user.id,
        positionId: 'pos-9',
      },
    })
    const other = await service.prisma.campaign.create({
      data: {
        id: CAMPAIGN_ID + 2,
        organizationSlug: 'resume-other-org',
        userId: service.user.id,
        slug: 'john-roe',
        details: {},
        data: {},
      },
    })
    const foreignDraft = await service.prisma.outreach.create({
      data: {
        campaignId: other.id,
        organizationSlug: 'resume-other-org',
        outreachType: OutreachType.p2p,
        status: OutreachStatus.draft,
        name: 'Not yours',
      },
    })

    const res = await resumeP2p(foreignDraft.id)

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    const untouched = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: foreignDraft.id },
    })
    expect(untouched.status).toBe(OutreachStatus.draft)
  })

  it('converts the robocall draft in place and fills its billing', async () => {
    const draft = await createRobocallDraft()
    expect(draft.status).toBe(HttpStatus.CREATED)

    const res = await postRobocall({
      ...robocallCreateBody(),
      draftOutreachId: draft.data.id,
    })

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({
      outreachId: draft.data.id,
      billableCount: 400,
      amountInCents: calcRobocallTotalInCents(400),
      numberFeeInCents: ROBOCALL_NUMBER_FEE_CENTS,
      // A conversion prices the draft for the first time: no code yet, so
      // the whole estimate is due.
      promoCode: null,
      promoDiscountInCents: 0,
      amountDueInCents: calcRobocallTotalInCents(400),
      coversTotal: false,
    })

    expect(await service.prisma.outreach.count()).toBe(1)
    const spine = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: draft.data.id },
    })
    expect(spine.status).toBe(OutreachStatus.pending_payment)
    expect(spine.date).not.toBeNull()
    expect(spine.scheduledLocalDate).toBe(sendAt.slice(0, 10))

    const satellite = await service.prisma.outreachRobocall.findUniqueOrThrow({
      where: { outreachId: draft.data.id },
    })
    expect(satellite.settleState).toBe(RobocallSettleState.pending_payment)
    expect(satellite.billableCount).toBe(400)
    expect(satellite.amountInCents).toBe(calcRobocallTotalInCents(400))
    expect(satellite.audioKey).toBe(AUDIO_KEY)
    expect(satellite.complianceAudioEtag).toBe(AUDIO_ETAG)
    expect(satellite.compliancePassedAt).not.toBeNull()
  })

  it('409s a robocall create that reuses a draft recording without resuming it', async () => {
    const draft = await createRobocallDraft()
    expect(draft.status).toBe(HttpStatus.CREATED)

    const res = await postRobocall(robocallCreateBody())

    expect(res.status).toBe(HttpStatus.CONFLICT)
    const spine = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: draft.data.id },
    })
    expect(spine.status).toBe(OutreachStatus.draft)
    expect(await service.prisma.outreach.count()).toBe(1)
  })

  it('409s a robocall row that is no longer a draft', async () => {
    const draft = await createRobocallDraft()
    await service.prisma.outreach.update({
      where: { id: draft.data.id },
      data: { status: OutreachStatus.pending },
    })

    const res = await postRobocall({
      ...robocallCreateBody(),
      draftOutreachId: draft.data.id,
    })

    expect(res.status).toBe(HttpStatus.CONFLICT)
  })

  it("404s another campaign's robocall draft", async () => {
    const draft = await createRobocallDraft()
    await service.prisma.organization.create({
      data: {
        slug: 'resume-robocall-org',
        ownerId: service.user.id,
        positionId: 'pos-10',
      },
    })
    const other = await service.prisma.campaign.create({
      data: {
        id: CAMPAIGN_ID + 3,
        organizationSlug: 'resume-robocall-org',
        userId: service.user.id,
        slug: 'jane-roe',
        isPro: true,
        details: {},
        data: {},
      },
    })
    // The audio prefix check is campaign-scoped, so the foreign caller sends
    // its own key; the draft it names still belongs to someone else.
    const foreignAudioKey = `robocall/${other.id}/clip.webm`
    await service.prisma.robocallComplianceResult.create({
      data: {
        audioKey: foreignAudioKey,
        passed: true,
        checkedAt: new Date(),
        audioEtag: AUDIO_ETAG,
      },
    })
    const foreignFilter = await service.prisma.voterFileFilter.create({
      data: { organizationSlug: 'resume-robocall-org', name: 'their list' },
    })

    const res = await service.client.post(
      '/v1/outreach/robocall',
      {
        ...robocallCreateBody(),
        voterFileFilterId: foreignFilter.id,
        audioKey: foreignAudioKey,
        draftOutreachId: draft.data.id,
      },
      { headers: { 'x-organization-slug': 'resume-robocall-org' } },
    )

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    const spine = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: draft.data.id },
    })
    expect(spine.status).toBe(OutreachStatus.draft)
    const satellite = await service.prisma.outreachRobocall.findUniqueOrThrow({
      where: { outreachId: draft.data.id },
    })
    expect(satellite.settleState).toBe(RobocallSettleState.draft)
    expect(satellite.billableCount).toBeNull()
  })

  it('409s the second of two concurrent p2p resumes, converting once', async () => {
    const draft = await createP2pDraft()
    expect(draft.status).toBe(HttpStatus.CREATED)

    // Both requests clear the status read, so only the `draft`-guarded write
    // keeps one of them from silently overwriting the other.
    const [first, second] = await Promise.all([
      resumeP2p(draft.data.id),
      resumeP2p(draft.data.id),
    ])

    const statuses = [first.status, second.status].sort()
    expect(statuses).toEqual([HttpStatus.CREATED, HttpStatus.CONFLICT].sort())
    expect(await service.prisma.outreach.count()).toBe(1)
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: draft.data.id },
    })
    expect(row.status).toBe(OutreachStatus.pending_payment)
  })

  it('409s a second robocall resume of the same draft', async () => {
    const draft = await createRobocallDraft()
    const body = { ...robocallCreateBody(), draftOutreachId: draft.data.id }

    const first = await postRobocall(body)
    expect(first.status).toBe(HttpStatus.CREATED)

    const second = await postRobocall(body)

    expect(second.status).toBe(HttpStatus.CONFLICT)
    const satellite = await service.prisma.outreachRobocall.findUniqueOrThrow({
      where: { outreachId: draft.data.id },
    })
    expect(satellite.settleState).toBe(RobocallSettleState.pending_payment)
  })

  describe('leaving checkout unpaid', () => {
    const returnToDraft = (id: number) =>
      service.client.post(
        `/v1/outreach/robocall/${id}/return-to-draft`,
        {},
        orgHeaders(),
      )

    const reachCheckout = async () => {
      const draft = await createRobocallDraft()
      const res = await postRobocall({
        ...robocallCreateBody(),
        draftOutreachId: draft.data.id,
      })
      expect(res.status).toBe(HttpStatus.CREATED)
      return draft.data.id as number
    }

    it('puts the robocall back in drafts, planned for the day it was headed', async () => {
      const id = await reachCheckout()

      const res = await returnToDraft(id)

      expect(res.data).toEqual({ returned: true })
      const row = await service.prisma.outreach.findUniqueOrThrow({
        where: { id },
        include: { robocall: true },
      })
      expect(row.status).toBe(OutreachStatus.draft)
      expect(row.date).toBeNull()
      expect(row.plannedSendAt?.toISOString()).toBe(sendAt)
      expect(row.robocall?.settleState).toBe(RobocallSettleState.draft)

      const list = await service.client.get('/v1/outreach', orgHeaders())
      expect(list.data.map((o: { id: number }) => o.id)).toContain(id)
    })

    it('can be taken to checkout again once it is back', async () => {
      const id = await reachCheckout()
      await returnToDraft(id)

      const again = await postRobocall({
        ...robocallCreateBody(),
        draftOutreachId: id,
      })

      expect(again.status).toBe(HttpStatus.CREATED)
    })

    it('leaves a robocall that has a card on it at checkout', async () => {
      const id = await reachCheckout()
      await service.prisma.outreachRobocall.update({
        where: { outreachId: id },
        data: { paymentMethodId: 'pm_saved' },
      })

      const res = await returnToDraft(id)

      expect(res.data).toEqual({ returned: false })
      const row = await service.prisma.outreach.findUniqueOrThrow({
        where: { id },
      })
      expect(row.status).toBe(OutreachStatus.pending_payment)
    })

    it("does not touch another campaign's robocall", async () => {
      const id = await reachCheckout()
      const otherSlug = `campaign-${CAMPAIGN_ID}-other`
      await service.prisma.organization.create({
        data: { slug: otherSlug, ownerId: service.user.id },
      })
      await service.prisma.campaign.create({
        data: {
          organizationSlug: otherSlug,
          userId: service.user.id,
          slug: otherSlug,
          isPro: true,
          details: {},
          data: {},
        },
      })

      const res = await service.client.post(
        `/v1/outreach/robocall/${id}/return-to-draft`,
        {},
        { headers: { 'x-organization-slug': otherSlug } },
      )

      expect(res.data).toEqual({ returned: false })
      const row = await service.prisma.outreach.findUniqueOrThrow({
        where: { id },
      })
      expect(row.status).toBe(OutreachStatus.pending_payment)
    })

    it('refuses a card on a robocall that went back to drafts', async () => {
      const id = await reachCheckout()
      await returnToDraft(id)

      const res = await service.client.post(
        `/v1/outreach/robocall/${id}/authorize`,
        { paymentMethodId: 'pm_late' },
        orgHeaders(),
      )

      expect(res.status).toBeGreaterThanOrEqual(HttpStatus.BAD_REQUEST)
      const satellite = await service.prisma.outreachRobocall.findUniqueOrThrow(
        {
          where: { outreachId: id },
        },
      )
      expect(satellite.settleState).toBe(RobocallSettleState.draft)
      expect(satellite.authorizationIntentId).toBeNull()
    })
  })

  // A declined pay-time hold leaves the row pending_payment + hold_failed. The
  // self-serve resend re-enters this SAME convert path with a fresh future
  // date and re-derived billing, but the satellite STAYS hold_failed until a
  // hold lands, so a resend abandoned on the pay step still shows in history.
  const seedHoldFailed = async (sendDate: Date) => {
    const created = await postRobocall(robocallCreateBody())
    expect(created.status).toBe(HttpStatus.CREATED)
    await service.prisma.outreachRobocall.update({
      where: { outreachId: created.data.outreachId },
      data: { settleState: RobocallSettleState.hold_failed },
    })
    await service.prisma.outreach.update({
      where: { id: created.data.outreachId },
      data: { date: sendDate },
    })
    return created.data.outreachId as number
  }

  const resendAt = new Date(Date.now() + 12 * 86_400_000)
    .toISOString()
    .replace('Z', '+00:00')

  it('resumes a hold_failed robocall, re-deriving billing onto a new date', async () => {
    const outreachId = await seedHoldFailed(new Date(Date.now() + 86_400_000))

    const res = await postRobocall({
      ...robocallCreateBody(),
      scheduledAt: resendAt,
      draftOutreachId: outreachId,
    })

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({
      outreachId,
      billableCount: 400,
      amountInCents: calcRobocallTotalInCents(400),
      numberFeeInCents: ROBOCALL_NUMBER_FEE_CENTS,
      promoCode: null,
      promoDiscountInCents: 0,
      amountDueInCents: calcRobocallTotalInCents(400),
      coversTotal: false,
    })

    // Converted in place — no second row — onto the re-picked date and the
    // freshly derived count, still flagged hold_failed until a hold lands.
    expect(await service.prisma.outreach.count()).toBe(1)
    const spine = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: outreachId },
    })
    expect(spine.status).toBe(OutreachStatus.pending_payment)
    expect(spine.scheduledLocalDate).toBe(resendAt.slice(0, 10))
    const satellite = await service.prisma.outreachRobocall.findUniqueOrThrow({
      where: { outreachId },
    })
    expect(satellite.settleState).toBe(RobocallSettleState.hold_failed)
    expect(satellite.billableCount).toBe(400)
    expect(satellite.amountInCents).toBe(calcRobocallTotalInCents(400))
  })

  it('leaves a resumed hold_failed robocall out of the deadline cancel sweep', async () => {
    // The hold failed and its original date has already passed — the cancel
    // sweep would normally cancel it.
    const outreachId = await seedHoldFailed(new Date(Date.now() - 86_400_000))

    const res = await postRobocall({
      ...robocallCreateBody(),
      scheduledAt: resendAt,
      draftOutreachId: outreachId,
    })
    expect(res.status).toBe(HttpStatus.CREATED)

    // The resend moved the row onto a future date, so the sweep's past-date
    // read no longer selects it.
    await service.app
      .get(OutreachRobocallHoldFailureService)
      .cancelExpiredHoldFailure(outreachId)

    const satellite = await service.prisma.outreachRobocall.findUniqueOrThrow({
      where: { outreachId },
    })
    expect(satellite.settleState).toBe(RobocallSettleState.hold_failed)
    const spine = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: outreachId },
    })
    expect(spine.status).toBe(OutreachStatus.pending_payment)
  })

  // The candidate reached the pay step and left without paying. The row must
  // stay listed as a failed payment and accept another resend, rather than
  // vanish into a hidden pending_payment row.
  it('keeps an abandoned hold_failed resend in history and resendable', async () => {
    const outreachId = await seedHoldFailed(new Date(Date.now() + 86_400_000))
    const body = {
      ...robocallCreateBody(),
      scheduledAt: resendAt,
      draftOutreachId: outreachId,
    }

    expect((await postRobocall(body)).status).toBe(HttpStatus.CREATED)

    const list = await service.client.get('/v1/outreach', orgHeaders())
    expect(list.status).toBe(HttpStatus.OK)
    expect(
      list.data.find((row: { id: number }) => row.id === outreachId)?.robocall
        ?.settleState,
    ).toBe(RobocallSettleState.hold_failed)

    expect((await postRobocall(body)).status).toBe(HttpStatus.CREATED)
  })

  // A stale past-date read must not cancel a row a resend has just moved
  // forward: the sweep's CAS is pinned to the row it read.
  it('does not cancel a hold_failed row a resend updated after the sweep read it', async () => {
    const outreachId = await seedHoldFailed(new Date(Date.now() - 86_400_000))
    const sweep = service.app.get(OutreachRobocallHoldFailureService)
    const stale = await sweep.findFirst({
      where: { outreachId },
      include: { outreach: { include: { campaign: true } } },
    })
    const resend = await postRobocall({
      ...robocallCreateBody(),
      scheduledAt: resendAt,
      draftOutreachId: outreachId,
    })
    expect(resend.status).toBe(HttpStatus.CREATED)
    vi.spyOn(sweep, 'findFirst').mockResolvedValueOnce(stale)

    await sweep.cancelExpiredHoldFailure(outreachId)

    const satellite = await service.prisma.outreachRobocall.findUniqueOrThrow({
      where: { outreachId },
    })
    expect(satellite.settleState).toBe(RobocallSettleState.hold_failed)
  })

  it('403s a p2p resume for a campaign that is not Pro', async () => {
    const draft = await createP2pDraft()
    expect(draft.status).toBe(HttpStatus.CREATED)
    // Pro is what a resume is waiting on, and the body need not carry a saved
    // list — so the gate cannot hang off the list's own Pro check.
    await service.prisma.campaign.update({
      where: { id: CAMPAIGN_ID },
      data: { isPro: false },
    })

    const form = new FormData()
    form.append('campaignId', String(CAMPAIGN_ID))
    form.append('outreachType', 'p2p')
    form.append('script', resumeScript)
    form.append('phoneListId', '3180213')
    form.append('date', sendAt)
    form.append('draft', 'true')
    form.append('draftOutreachId', String(draft.data.id))

    const res = await service.client.post('/v1/outreach', form, {
      headers: { ...orgHeaders().headers, ...form.getHeaders() },
    })

    expect(res.status).toBe(HttpStatus.FORBIDDEN)
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: draft.data.id },
    })
    expect(row.status).toBe(OutreachStatus.draft)
    expect(row.phoneListId).toBeNull()
    expect(row.date).toBeNull()
  })
})

/**
 * A paid campaign saves a draft for every send it builds ahead of time, with
 * the day it plans to send it. The planned time is never the send's date: the
 * send and hold sweeps read `date`, and a draft is not a send.
 */
describe('drafts for a paid campaign', () => {
  const PLANNED = '2026-12-15T15:00:00.000Z'

  beforeEach(async () => {
    await service.prisma.campaign.update({
      where: { id: CAMPAIGN_ID },
      data: { isPro: true },
    })
  })

  const createPlannedP2pDraft = (name: string) => {
    const form = new FormData()
    form.append('outreachType', 'p2p')
    form.append('name', name)
    form.append('voterFileFilterId', String(filterId))
    form.append(
      'script',
      'Hi {first_name}, this is Jane. Reply STOP to opt out.',
    )
    form.append('plannedSendAt', PLANNED)
    form.append('file', Buffer.from('fake-image-bytes'), {
      filename: 'image.png',
      contentType: 'image/png',
    })
    return postForm(form)
  }

  it('saves a second texting draft instead of 409ing', async () => {
    const first = await createPlannedP2pDraft('Early vote reminder')
    const second = await createPlannedP2pDraft('Election day reminder')

    expect(first.status).toBe(HttpStatus.CREATED)
    expect(second.status).toBe(HttpStatus.CREATED)
    expect(second.data.id).not.toBe(first.data.id)
    expect(
      await service.prisma.outreach.count({
        where: { campaignId: CAMPAIGN_ID, status: OutreachStatus.draft },
      }),
    ).toBe(2)
  })

  it('keeps the planned send time apart from the send date', async () => {
    const res = await createPlannedP2pDraft('Early vote reminder')

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data.plannedSendAt).toBe(PLANNED)
    expect(res.data.date).toBeNull()
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: res.data.id },
    })
    expect(row.plannedSendAt?.toISOString()).toBe(PLANNED)
    expect(row.date).toBeNull()
  })

  it('409s a second save of the same recording, naming the draft that holds it', async () => {
    const first = await service.client.post(
      '/v1/outreach/drafts',
      robocallDraftBody(),
      orgHeaders(),
    )
    const second = await service.client.post(
      '/v1/outreach/drafts',
      robocallDraftBody(),
      orgHeaders(),
    )

    expect(first.status).toBe(HttpStatus.CREATED)
    expect(second.status).toBe(HttpStatus.CONFLICT)
    expect(second.data.existingId).toBe(first.data.id)
    expect(
      await service.prisma.outreach.count({
        where: { campaignId: CAMPAIGN_ID },
      }),
    ).toBe(1)
  })

  it('keeps the planned send time on a robocall draft', async () => {
    const res = await service.client.post(
      '/v1/outreach/drafts',
      {
        ...robocallDraftBody(),
        plannedSendAt: PLANNED,
        plannedRecipientCount: 1200,
      },
      orgHeaders(),
    )

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data.plannedSendAt).toBe(PLANNED)
    expect(res.data.plannedRecipientCount).toBe(1200)
    expect(res.data.date).toBeNull()
  })
})

describe('PUT /v1/outreach/drafts/:id', () => {
  const NEW_IMAGE_KEY = 'scheduled-campaign/jane-doe/p2p/draft/new-image.png'

  const putForm = (id: number, form: FormData) =>
    service.client.put(`/v1/outreach/drafts/${id}`, form, {
      headers: { ...orgHeaders().headers, ...form.getHeaders() },
    })

  const p2pUpdateForm = (withImage: boolean) => {
    const form = new FormData()
    form.append('outreachType', 'p2p')
    form.append('name', 'Renamed texts')
    form.append('voterFileFilterId', String(filterId))
    form.append('script', 'Hi {first_name}, Jane again. Reply STOP to opt out.')
    form.append('plannedSendAt', '2026-12-15T15:00:00.000Z')
    form.append('plannedRecipientCount', '842')
    if (withImage) {
      form.append('file', Buffer.from('new-image-bytes'), {
        filename: 'new-image.png',
        contentType: 'image/png',
      })
    }
    return form
  }

  it('refuses a proposal key on an update, leaving the draft as it was', async () => {
    const created = await createP2pDraft()
    const form = p2pUpdateForm(false)
    form.append('proposalKey', '9b2f6a52-3c4d-4e5f-8a9b-0c1d2e3f4a5b')

    const res = await putForm(created.data.id, form)

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: created.data.id },
    })
    expect(row.name).toBe('Weekend texts')
    expect(row.proposalKey).toBeNull()
  })

  it('replaces what the candidate built and keeps the image', async () => {
    const created = await createP2pDraft()
    uploadFile.mockClear()

    const res = await putForm(created.data.id, p2pUpdateForm(false))

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.name).toBe('Renamed texts')
    expect(res.data.script).toContain('Jane again')
    expect(res.data.plannedSendAt).toBe('2026-12-15T15:00:00.000Z')
    expect(res.data.plannedRecipientCount).toBe(842)
    expect(res.data.imageUrl).toBe(`https://${ASSET_DOMAIN}/${IMAGE_KEY}`)
    expect(res.data.status).toBe(OutreachStatus.draft)
    expect(uploadFile).not.toHaveBeenCalled()
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: created.data.id },
    })
    expect(row.message).toBe(row.script)
    expect(row.date).toBeNull()
  })

  it('swaps in a new image and deletes the old one', async () => {
    const created = await createP2pDraft()
    uploadFile.mockResolvedValueOnce(`https://${ASSET_DOMAIN}/${NEW_IMAGE_KEY}`)
    deleteObject.mockClear()

    const res = await putForm(created.data.id, p2pUpdateForm(true))

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.imageUrl).toBe(`https://${ASSET_DOMAIN}/${NEW_IMAGE_KEY}`)
    expect(deleteObject).toHaveBeenCalledWith(ASSET_DOMAIN, IMAGE_KEY)
  })

  it('409s a draft that is already being sent, deleting the image it uploaded', async () => {
    const created = await createP2pDraft()
    await service.prisma.outreach.update({
      where: { id: created.data.id },
      data: { status: OutreachStatus.pending_payment },
    })
    uploadFile.mockResolvedValueOnce(`https://${ASSET_DOMAIN}/${NEW_IMAGE_KEY}`)
    deleteObject.mockClear()

    const res = await putForm(created.data.id, p2pUpdateForm(true))

    expect(res.status).toBe(HttpStatus.CONFLICT)
    expect(deleteObject).toHaveBeenCalledWith(
      ASSET_DOMAIN,
      expect.stringMatching(/new-image\.png$/),
    )
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: created.data.id },
    })
    expect(row.name).toBe('Weekend texts')
  })

  it("404s another campaign's draft", async () => {
    await service.prisma.organization.create({
      data: {
        slug: 'other-campaign-org',
        ownerId: service.user.id,
        positionId: 'pos-3',
      },
    })
    const otherCampaign = await service.prisma.campaign.create({
      data: {
        id: CAMPAIGN_ID + 1,
        organizationSlug: 'other-campaign-org',
        userId: service.user.id,
        slug: 'john-roe',
        details: {},
        data: {},
      },
    })
    const foreignDraft = await service.prisma.outreach.create({
      data: {
        campaignId: otherCampaign.id,
        organizationSlug: 'other-campaign-org',
        outreachType: OutreachType.p2p,
        status: OutreachStatus.draft,
        name: 'Not yours',
      },
    })

    const res = await putForm(foreignDraft.id, p2pUpdateForm(false))

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: foreignDraft.id },
    })
    expect(row.name).toBe('Not yours')
  })

  it('updates a robocall draft and keeps its recording', async () => {
    const created = await service.client.post(
      '/v1/outreach/drafts',
      robocallDraftBody(),
      orgHeaders(),
    )
    deleteObject.mockClear()

    const res = await service.client.put(
      `/v1/outreach/drafts/${created.data.id}`,
      {
        ...robocallDraftBody(),
        name: 'Renamed robocall',
        callbackNumber: '+15125550199',
        plannedRecipientCount: 640,
      },
      orgHeaders(),
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.name).toBe('Renamed robocall')
    expect(res.data.plannedRecipientCount).toBe(640)
    expect(res.data.robocall?.audioKey).toBe(AUDIO_KEY)
    expect(res.data.robocall?.callbackNumber).toBe('+15125550199')
    expect(deleteObject).not.toHaveBeenCalled()
  })

  it('swaps in a new robocall recording once it passed compliance, deleting the old one', async () => {
    const newAudioKey = `robocall/${CAMPAIGN_ID}/second-clip.webm`
    await service.prisma.robocallComplianceResult.create({
      data: {
        audioKey: newAudioKey,
        passed: true,
        checkedAt: new Date(),
        audioEtag: AUDIO_ETAG,
      },
    })
    const created = await service.client.post(
      '/v1/outreach/drafts',
      robocallDraftBody(),
      orgHeaders(),
    )
    deleteObject.mockClear()

    const res = await service.client.put(
      `/v1/outreach/drafts/${created.data.id}`,
      { ...robocallDraftBody(), audioKey: newAudioKey },
      orgHeaders(),
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.robocall?.audioKey).toBe(newAudioKey)
    expect(deleteObject).toHaveBeenCalledWith(expect.any(String), AUDIO_KEY)
    expect(
      await service.prisma.robocallComplianceResult.findUnique({
        where: { audioKey: AUDIO_KEY },
      }),
    ).toBeNull()
  })

  it('refuses a robocall recording that never passed compliance', async () => {
    const created = await service.client.post(
      '/v1/outreach/drafts',
      robocallDraftBody(),
      orgHeaders(),
    )

    const res = await service.client.put(
      `/v1/outreach/drafts/${created.data.id}`,
      {
        ...robocallDraftBody(),
        audioKey: `robocall/${CAMPAIGN_ID}/never-checked.webm`,
      },
      orgHeaders(),
    )

    expect(res.status).toBeGreaterThanOrEqual(400)
    const satellite = await service.prisma.outreachRobocall.findUniqueOrThrow({
      where: { outreachId: created.data.id },
    })
    expect(satellite.audioKey).toBe(AUDIO_KEY)
  })
})
