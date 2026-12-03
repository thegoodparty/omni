/**
 * Social and phone banking drafts, Win and Serve.
 *
 * Contract under test:
 *   - POST/PUT /v1/outreach/drafts save a social or phone banking draft for
 *     a campaign, carrying the flow's state in `draftState`. Free campaigns
 *     keep one per type; Pro keeps several.
 *   - POST/PUT/DELETE /v1/outreach/serve/drafts do the same for an elected
 *     official, scoped to their org with no campaign, never capped.
 *   - Saving the finished social post with `sourceDraftOutreachId` removes
 *     the draft it came from, in the same write.
 */

import { HttpStatus } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FeaturesService } from '@/features/services/features.service'
import { useTestService } from '@/test-service'
import {
  OutreachStatus,
  OutreachType,
  SocialAssetKind,
  SocialAssetPlatform,
} from '../../generated/prisma'

const service = useTestService()

const CAMPAIGN_ID = 978

let winOrgSlug: string
let eoOrgSlug: string

beforeEach(async () => {
  winOrgSlug = `campaign-${CAMPAIGN_ID}`
  await service.prisma.organization.create({
    data: { slug: winOrgSlug, ownerId: service.user.id, positionId: 'pos-1' },
  })
  await service.prisma.campaign.create({
    data: {
      id: CAMPAIGN_ID,
      organizationSlug: winOrgSlug,
      userId: service.user.id,
      slug: 'jane-doe',
      isPro: false,
      details: { state: 'TX', zip: '78634' },
      data: {},
    },
  })

  eoOrgSlug = `eo-${Date.now()}-${Math.random().toString(36).slice(2)}`
  await service.prisma.organization.create({
    data: { slug: eoOrgSlug, ownerId: service.user.id },
  })
  await service.prisma.electedOffice.create({
    data: { userId: service.user.id, organizationSlug: eoOrgSlug },
  })
})

const headers = (slug: string) => ({
  headers: { 'x-organization-slug': slug },
})

const socialDraft = (message = 'Come to the town hall on Friday.') => ({
  outreachType: 'socialMedia',
  name: 'Town hall post',
  draftState: {
    channel: 'social',
    step: 'compose',
    purpose: 'event_invite',
    tone: 'warm',
    message,
    ownWords: true,
    platforms: [],
  },
})

const phoneBankingDraft = (script = 'Hi, this is Jane calling about...') => ({
  outreachType: 'nativePhoneBanking',
  name: 'Saturday calls',
  draftState: {
    channel: 'phoneBanking',
    step: 'script',
    purpose: 'get_out_the_vote',
    tone: 'direct',
    script,
    ownWords: false,
    instructions: '',
    sheetCount: 1,
  },
})

const pollDraft = (question = 'What would make our parks better?') => ({
  outreachType: 'poll',
  name: 'Parks and recreation poll',
  draftState: {
    channel: 'poll',
    step: 'question',
    topic: 'parks_recreation',
    tone: 'Neutral',
    drafted: true,
    question,
    audience: { kind: 'sample', size: 400 },
  },
})

const savedSocialAssets = [
  {
    platform: SocialAssetPlatform.facebook,
    kind: SocialAssetKind.post_copy,
    text: 'Facebook post copy',
  },
]

describe('Win social and phone banking drafts', () => {
  const postDraft = (body: object) =>
    service.client.post('/v1/outreach/drafts', body, headers(winOrgSlug))

  it('saves a social draft with its flow state and no send state', async () => {
    const res = await postDraft(socialDraft())

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toMatchObject({
      outreachType: OutreachType.socialMedia,
      status: OutreachStatus.draft,
      name: 'Town hall post',
      date: null,
      draftState: { channel: 'social', message: expect.any(String) },
    })
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: res.data.id },
    })
    expect(row.campaignId).toBe(CAMPAIGN_ID)
    expect(row.voterFileFilterId).toBeNull()
  })

  it('saves a phone banking draft with its script', async () => {
    const res = await postDraft(phoneBankingDraft())

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data.outreachType).toBe(OutreachType.nativePhoneBanking)
    expect(res.data.draftState).toMatchObject({
      channel: 'phoneBanking',
      script: 'Hi, this is Jane calling about...',
    })
  })

  it('updates the draft in place', async () => {
    const created = await postDraft(socialDraft())
    const res = await service.client.put(
      `/v1/outreach/drafts/${created.data.id}`,
      socialDraft('A new message.'),
      headers(winOrgSlug),
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.id).toBe(created.data.id)
    expect(res.data.draftState.message).toBe('A new message.')
    expect(await service.prisma.outreach.count()).toBe(1)
  })

  it('refuses a state for the wrong channel', async () => {
    const res = await postDraft({
      ...socialDraft(),
      draftState: phoneBankingDraft().draftState,
    })

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('refuses a proposal key on a social draft', async () => {
    const res = await postDraft({ ...socialDraft(), proposalKey: 'abc' })

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('409s a second social draft on a free campaign', async () => {
    const first = await postDraft(socialDraft())
    const second = await postDraft(socialDraft())

    expect(second.status).toBe(HttpStatus.CONFLICT)
    expect(second.data.existingId).toBe(first.data.id)
  })

  it('keeps one draft per type, so social and phone banking coexist', async () => {
    expect((await postDraft(socialDraft())).status).toBe(HttpStatus.CREATED)
    expect((await postDraft(phoneBankingDraft())).status).toBe(
      HttpStatus.CREATED,
    )
  })

  it('saves several social drafts for a Pro campaign', async () => {
    await service.prisma.campaign.update({
      where: { id: CAMPAIGN_ID },
      data: { isPro: true },
    })

    expect((await postDraft(socialDraft())).status).toBe(HttpStatus.CREATED)
    expect((await postDraft(socialDraft())).status).toBe(HttpStatus.CREATED)
  })

  it('deletes a social draft', async () => {
    const created = await postDraft(socialDraft())
    const res = await service.client.delete(
      `/v1/outreach/${created.data.id}`,
      headers(winOrgSlug),
    )

    expect(res.status).toBe(HttpStatus.NO_CONTENT)
    expect(await service.prisma.outreach.count()).toBe(0)
  })

  it('removes the draft once the finished post is saved', async () => {
    const draft = await postDraft(socialDraft())
    const res = await service.client.post(
      '/v1/outreach/social',
      {
        name: 'Town hall post',
        purpose: 'event_invite',
        draftMessage: 'Come to the town hall on Friday.',
        assets: savedSocialAssets,
        sourceDraftOutreachId: draft.data.id,
      },
      headers(winOrgSlug),
    )

    expect(res.status).toBe(HttpStatus.CREATED)
    const rows = await service.prisma.outreach.findMany()
    expect(rows.map((row) => row.status)).toEqual([OutreachStatus.completed])
  })

  it('reads the draft back with its state', async () => {
    const created = await postDraft(phoneBankingDraft())
    const res = await service.client.get(
      `/v1/outreach/${created.data.id}`,
      headers(winOrgSlug),
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.draftState.channel).toBe('phoneBanking')
  })
})

describe('Serve social and phone banking drafts', () => {
  const postDraft = (body: object, slug = eoOrgSlug) =>
    service.client.post('/v1/outreach/serve/drafts', body, headers(slug))

  it('saves a draft on the org with no campaign', async () => {
    const res = await postDraft(socialDraft())

    expect(res.status).toBe(HttpStatus.CREATED)
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: res.data.id },
    })
    expect(row).toMatchObject({
      organizationSlug: eoOrgSlug,
      campaignId: null,
      status: OutreachStatus.draft,
    })
  })

  it('never caps drafts', async () => {
    for (let i = 0; i < 3; i++) {
      expect((await postDraft(phoneBankingDraft())).status).toBe(
        HttpStatus.CREATED,
      )
    }
  })

  it('updates and deletes its own draft', async () => {
    const created = await postDraft(socialDraft())
    const updated = await service.client.put(
      `/v1/outreach/serve/drafts/${created.data.id}`,
      socialDraft('Updated.'),
      headers(eoOrgSlug),
    )
    expect(updated.status).toBe(HttpStatus.OK)
    expect(updated.data.draftState.message).toBe('Updated.')

    const removed = await service.client.delete(
      `/v1/outreach/serve/drafts/${created.data.id}`,
      headers(eoOrgSlug),
    )
    expect(removed.status).toBe(HttpStatus.NO_CONTENT)
    expect(await service.prisma.outreach.count()).toBe(0)
  })

  it('refuses text and robocall drafts', async () => {
    const res = await postDraft({
      outreachType: 'robocall',
      name: 'Calls',
      voterFileFilterId: 1,
      script: 'Hello',
      audioKey: 'robocall/1/a.webm',
      callbackNumber: '+15125550123',
    })

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('refuses a campaign-plan task', async () => {
    const res = await postDraft({ ...socialDraft(), trackerTaskId: 'task-1' })

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
  })

  it('404s a Win draft on the Serve routes', async () => {
    const win = await service.client.post(
      '/v1/outreach/drafts',
      socialDraft(),
      headers(winOrgSlug),
    )
    const res = await service.client.delete(
      `/v1/outreach/serve/drafts/${win.data.id}`,
      headers(eoOrgSlug),
    )

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    expect(await service.prisma.outreach.count()).toBe(1)
  })

  it('404s a Serve draft on the Win routes', async () => {
    const serve = await postDraft(socialDraft())
    const res = await service.client.delete(
      `/v1/outreach/${serve.data.id}`,
      headers(winOrgSlug),
    )

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
    expect(await service.prisma.outreach.count()).toBe(1)
  })

  it('removes the draft once the finished post is saved', async () => {
    const draft = await postDraft(socialDraft())
    const res = await service.client.post(
      '/v1/outreach/serve/social',
      {
        name: 'Town hall post',
        purpose: 'event_invite',
        draftMessage: 'Come to the town hall on Friday.',
        assets: savedSocialAssets,
        sourceDraftOutreachId: draft.data.id,
      },
      headers(eoOrgSlug),
    )

    expect(res.status).toBe(HttpStatus.CREATED)
    const rows = await service.prisma.outreach.findMany()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.status).not.toBe(OutreachStatus.draft)
  })

  it("leaves another org's draft when a post names it", async () => {
    const other = `eo-other-${Date.now()}`
    await service.prisma.organization.create({
      data: { slug: other, ownerId: service.user.id },
    })
    await service.prisma.electedOffice.create({
      data: { userId: service.user.id, organizationSlug: other },
    })
    const foreign = await postDraft(socialDraft(), other)

    await service.client.post(
      '/v1/outreach/serve/social',
      {
        name: 'Town hall post',
        purpose: 'event_invite',
        draftMessage: 'Come to the town hall on Friday.',
        assets: savedSocialAssets,
        sourceDraftOutreachId: foreign.data.id,
      },
      headers(eoOrgSlug),
    )

    expect(
      await service.prisma.outreach.count({ where: { id: foreign.data.id } }),
    ).toBe(1)
  })
})

describe('Serve poll drafts', () => {
  const isFeatureEnabled = vi.fn()
  const postServeDraft = (body: object) =>
    service.client.post('/v1/outreach/serve/drafts', body, headers(eoOrgSlug))

  beforeEach(() => {
    isFeatureEnabled.mockReset().mockResolvedValue(true)
    vi.spyOn(
      service.app.get(FeaturesService),
      'isFeatureEnabled',
    ).mockImplementation(isFeatureEnabled)
  })

  it('404s with self-serve polls off', async () => {
    isFeatureEnabled.mockResolvedValue(false)

    const res = await postServeDraft(pollDraft())

    expect(res.status).toBe(HttpStatus.NOT_FOUND)
  })

  it('saves a poll draft on the org with its question', async () => {
    const res = await postServeDraft(pollDraft())

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toMatchObject({
      outreachType: OutreachType.poll,
      status: OutreachStatus.draft,
      campaignId: null,
      script: 'What would make our parks better?',
      draftState: { channel: 'poll', topic: 'parks_recreation' },
    })
  })

  it('keeps the planned send day for the history row', async () => {
    const plannedSendAt = '2026-12-15T19:00:00.000Z'
    const res = await postServeDraft({ ...pollDraft(), plannedSendAt })

    expect(res.status).toBe(HttpStatus.CREATED)
    const row = await service.prisma.outreach.findUniqueOrThrow({
      where: { id: res.data.id },
    })
    expect(row.plannedSendAt?.toISOString()).toBe(plannedSendAt)
  })

  it('keeps a question still being written', async () => {
    const res = await postServeDraft(pollDraft('Parks?'))

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data.draftState).toMatchObject({ question: 'Parks?' })
  })

  it('updates the draft in place', async () => {
    const created = await postServeDraft(pollDraft())
    const res = await service.client.put(
      `/v1/outreach/serve/drafts/${created.data.id}`,
      pollDraft('What should the city fix first in our parks?'),
      headers(eoOrgSlug),
    )

    expect(res.status).toBe(HttpStatus.OK)
    expect(res.data.id).toBe(created.data.id)
    expect(res.data.script).toBe('What should the city fix first in our parks?')
  })

  it('refuses a poll draft on the Win route', async () => {
    const res = await service.client.post(
      '/v1/outreach/drafts',
      pollDraft(),
      headers(winOrgSlug),
    )

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(JSON.stringify(res.data)).toContain(
      'Poll drafts are saved on the Serve route',
    )
  })
})
