import jwt from 'jsonwebtoken'
import { useTestService } from '@/test-service'
import { Campaign, OrganizationRole } from '../generated/prisma'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { firstOrThrow } from 'src/shared/test-utils/arrays.util'
import { LlmService } from '@/llm/services/llm.service'
import { CampaignStoryService } from './services/campaignStory.service'

const service = useTestService()

const STORY_URL = '/v1/campaigns/mine/story'
const REWRITE_URL = '/v1/campaigns/mine/story/rewrite'
const SAMPLE_BACKGROUND = 'Grew up here, ran a small business'
const REWRITE_TEXT = 'i care about schools'

describe('CampaignStory routes', () => {
  let campaign: Campaign
  let orgSlug: string
  let headers: { 'x-organization-slug': string }

  beforeEach(async () => {
    const suffix = Date.now()
    orgSlug = `campaign-${suffix}`
    headers = { 'x-organization-slug': orgSlug }
    await service.prisma.organization.create({
      data: { slug: orgSlug, ownerId: service.user.id },
    })
    campaign = await service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug: `test-campaign-${suffix}`,
        organizationSlug: orgSlug,
      },
    })
  })

  describe('GET /campaigns/mine/story', () => {
    it('returns null fields when no story exists yet', async () => {
      const result = await service.client.get(STORY_URL, {
        headers,
      })

      expect(result.status).toBe(200)
      expect(result.data).toEqual({
        background: null,
      })
    })

    it('returns the saved story', async () => {
      await service.prisma.campaignStory.create({
        data: { campaignId: campaign.id, background: 'Grew up here' },
      })

      const result = await service.client.get(STORY_URL, {
        headers,
      })

      expect(result.data.background).toBe('Grew up here')
    })
  })

  describe('PUT /campaigns/mine/story', () => {
    it('creates the story on first write', async () => {
      const result = await service.client.put(
        STORY_URL,
        { background: SAMPLE_BACKGROUND },
        { headers },
      )

      expect(result.status).toBe(200)
      expect(result.data.background).toBe(SAMPLE_BACKGROUND)

      const row = await service.prisma.campaignStory.findUnique({
        where: { campaignId: campaign.id },
      })
      expect(row?.background).toBe(SAMPLE_BACKGROUND)
    })

    it('updates the background on an existing story', async () => {
      await service.prisma.campaignStory.create({
        data: { campaignId: campaign.id, background: 'Original background' },
      })

      const result = await service.client.put(
        STORY_URL,
        { background: 'Grew up here' },
        { headers },
      )

      expect(result.data.background).toBe('Grew up here')
    })

    it('strips unknown keys from the body', async () => {
      const result = await service.client.put(
        STORY_URL,
        { background: 'kept', sneaky: 'dropped' },
        { headers },
      )

      expect(result.data).toEqual({
        background: 'kept',
      })
    })

    it('rejects an empty body', async () => {
      const result = await service.client.put(STORY_URL, {}, { headers })

      expect(result.status).toBe(400)
    })

    it('trims whitespace-only input so it reads as empty', async () => {
      const result = await service.client.put(
        STORY_URL,
        { background: '   ' },
        { headers },
      )

      expect(result.data.background).toBe('')
    })
  })

  // The rewrite reaches a real model, so every case here answers the LLM at
  // the LlmService seam and exercises the full HTTP pipeline (validation,
  // controller name derivation, the lifetime-cap ledger, ZodResponseInterceptor)
  // without a live call.
  describe('POST /campaigns/mine/story/rewrite', () => {
    const mockRewrite = (rewrite = 'Polished text.') => {
      const spy = vi
        .spyOn(service.app.get(LlmService), 'jsonCompletion')
        .mockResolvedValue({
          object: { rewrite },
          tokens: 1,
          inputTokens: 1,
          outputTokens: 1,
          model: 'bedrock.anthropic.claude-sonnet-5-5',
        })
      onTestFinished(() => spy.mockRestore())
      return spy
    }

    it('returns the rewritten text on a valid request', async () => {
      const llm = mockRewrite()

      const result = await service.client.post(
        REWRITE_URL,
        { field: 'why', text: REWRITE_TEXT },
        { headers },
      )

      expect(result.status).toBe(201)
      expect(result.data).toEqual({ rewrite: 'Polished text.' })
      expect(llm).toHaveBeenCalledWith(
        expect.objectContaining({
          models: ['bedrock.anthropic.claude-sonnet-5-5'],
        }),
      )
      const [options] = firstOrThrow(llm.mock.calls)
      const prompt = JSON.stringify(options.messages)
      expect(prompt).toContain('Johnny Goodparty')
      expect(prompt).toContain(REWRITE_TEXT)
    })

    it('passes the policy title and draft to the model', async () => {
      const llm = mockRewrite()
      const title = 'Infrastructure'

      const result = await service.client.post(
        REWRITE_URL,
        { field: 'issue', text: REWRITE_TEXT, title },
        { headers },
      )

      expect(result.status).toBe(201)
      const [options] = firstOrThrow(llm.mock.calls)
      const prompt = JSON.stringify(options.messages)
      expect(prompt).toContain(title)
      expect(prompt).toContain(REWRITE_TEXT)
    })

    it('sends different guidance for different story fields', async () => {
      const llm = mockRewrite()

      for (const field of ['why', 'background'] as const) {
        const result = await service.client.post(
          REWRITE_URL,
          { field, text: REWRITE_TEXT },
          { headers },
        )
        expect(result.status).toBe(201)
      }

      const first = llm.mock.calls[0]?.[0].messages
      const second = llm.mock.calls[1]?.[0].messages
      expect(llm).toHaveBeenCalledTimes(2)
      expect(first).not.toEqual(second)
    })

    // The story is the OWNER's voice — a Campaign Manager's "Improve with
    // AI" must not re-voice it as the manager (ENG-11139).
    it('voices the rewrite as the campaign owner for a manager requester', async () => {
      const manager = await service.prisma.user.create({
        data: {
          email: `manager-${Date.now()}@example.com`,
          // SessionGuard's resolveUser only accepts Clerk-shaped ids.
          clerkId: `user_manager_${Date.now()}`,
          firstName: 'Mandy',
          lastName: 'Manager',
        },
      })
      await service.prisma.organizationMembership.create({
        data: {
          organizationSlug: orgSlug,
          userId: manager.id,
          role: OrganizationRole.campaignAdmin,
        },
      })
      const llm = mockRewrite()

      const result = await service.client.post(
        REWRITE_URL,
        { field: 'why', text: REWRITE_TEXT },
        {
          headers: {
            ...headers,
            Authorization: `Bearer ${jwt.sign(
              { sub: manager.clerkId },
              process.env.TRANSCRIPTION_SECRET!,
              { expiresIn: '1h' },
            )}`,
          },
        },
      )

      expect(result.status).toBe(201)
      expect(llm).toHaveBeenCalledTimes(1)
      const [options] = firstOrThrow(llm.mock.calls)
      expect(JSON.stringify(options.messages)).toContain('Johnny Goodparty')
    })

    it('returns 403 once the lifetime rewrite limit is reached', async () => {
      const llm = mockRewrite()
      await service.prisma.campaignStory.create({
        data: { campaignId: campaign.id, rewriteCount: 200 },
      })

      const result = await service.client.post(
        REWRITE_URL,
        { field: 'why', text: REWRITE_TEXT },
        { headers },
      )

      expect(result.status).toBe(403)
      expect(llm).not.toHaveBeenCalled()
    })

    it('returns 502 and refunds the attempt when the model call fails', async () => {
      await service.prisma.campaignStory.create({
        data: { campaignId: campaign.id, rewriteCount: 3 },
      })
      const llm = vi
        .spyOn(service.app.get(LlmService), 'jsonCompletion')
        .mockRejectedValue(new Error('model unavailable'))
      onTestFinished(() => llm.mockRestore())

      const result = await service.client.post(
        REWRITE_URL,
        { field: 'why', text: REWRITE_TEXT },
        { headers },
      )

      expect(result.status).toBe(502)
      const row = await service.prisma.campaignStory.findUnique({
        where: { campaignId: campaign.id },
      })
      expect(row?.rewriteCount).toBe(3)
    })

    it('rejects an unknown field', async () => {
      const result = await service.client.post(
        REWRITE_URL,
        { field: 'slogan', text: 'something' },
        { headers },
      )

      expect(result.status).toBe(400)
    })

    it('rejects a missing field', async () => {
      const result = await service.client.post(
        REWRITE_URL,
        { text: 'something' },
        { headers },
      )

      expect(result.status).toBe(400)
    })

    it('rejects whitespace-only text', async () => {
      const result = await service.client.post(
        REWRITE_URL,
        { field: 'why', text: '   ' },
        { headers },
      )

      expect(result.status).toBe(400)
    })
  })

  // Exercises the real upsert + atomic increment (the rewrite happy path
  // answers the model, so this is the only coverage of admitRewriteAttempt's
  // lazy row-create branch).
  describe('admitRewriteAttempt', () => {
    it('creates the story row and counts the first attempt', async () => {
      const stories = service.app.get(CampaignStoryService)

      const admitted = await stories.admitRewriteAttempt(campaign.id)

      expect(admitted).toBe(true)
      const row = await service.prisma.campaignStory.findUnique({
        where: { campaignId: campaign.id },
      })
      expect(row?.rewriteCount).toBe(1)
    })

    it('stops admitting once the lifetime cap is reached', async () => {
      await service.prisma.campaignStory.create({
        data: { campaignId: campaign.id, rewriteCount: 200 },
      })
      const stories = service.app.get(CampaignStoryService)

      expect(await stories.admitRewriteAttempt(campaign.id)).toBe(false)
    })
  })
})
