import { HttpStatus } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import { LlmService } from '@/llm/services/llm.service'
import { WIN_SMS_VOICE } from '../services/outreachSmsGeneration.service'

const service = useTestService()

const jsonCompletion = vi.fn()

let orgSlug: string

beforeEach(async () => {
  const llmSvc = service.app.get(LlmService)
  vi.spyOn(llmSvc, 'jsonCompletion').mockImplementation(jsonCompletion)
  // A fresh draft picks its template at random; 0 is the Candidate Success
  // structure, which these tests assert on.
  vi.spyOn(Math, 'random').mockReturnValue(0)

  const campaignId = 998
  orgSlug = `campaign-${campaignId}`

  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id, positionId: 'pos-1' },
  })

  await service.prisma.campaign.create({
    data: {
      id: campaignId,
      organizationSlug: orgSlug,
      userId: service.user.id,
      slug: 'jane-doe-sms',
      details: { state: 'TX', zip: '78634', normalizedOffice: 'City Council' },
      data: {},
    },
  })
})

const postDraft = (body: object) =>
  service.client.post('/v1/outreach/sms/draft', body, {
    headers: { 'x-organization-slug': orgSlug },
  })

const llmDraft = (draft: string) => ({
  object: { draft },
  tokens: 50,
  inputTokens: 25,
  outputTokens: 25,
  model: 'claude-test',
})

describe('POST /v1/outreach/sms/draft', () => {
  it('returns the generated body and prompts with purpose, tone, office', async () => {
    jsonCompletion.mockResolvedValue(
      llmDraft('A short note asking neighbors for their vote.'),
    )

    const res = await postDraft({ purpose: 'introduce_myself', tone: 'warm' })

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({
      draft: 'A short note asking neighbors for their vote.',
      template: 'standard',
    })

    expect(jsonCompletion).toHaveBeenCalledTimes(1)
    const call = jsonCompletion.mock.calls[0]?.[0]
    expect(call.temperature).toBe(0.8)
    const userPrompt = call.messages.find(
      (m: { role: string }) => m.role === 'user',
    )?.content
    expect(userPrompt).toContain(WIN_SMS_VOICE.purposeGoals.introduce_myself)
    expect(userPrompt).toContain(
      WIN_SMS_VOICE.purposeStructures.introduce_myself,
    )
    expect(userPrompt).toContain('Warm:')
    expect(userPrompt).toContain('City Council')
  })

  it('includes the campaign website in the prompt when on file', async () => {
    await service.prisma.campaign.update({
      where: { id: 998 },
      data: {
        details: {
          state: 'TX',
          zip: '78634',
          normalizedOffice: 'City Council',
          website: 'https://janedoe.com',
        },
      },
    })
    jsonCompletion.mockResolvedValue(llmDraft('A note.'))

    const res = await postDraft({ purpose: 'introduce_myself', tone: 'warm' })

    expect(res.status).toBe(HttpStatus.CREATED)
    const call = jsonCompletion.mock.calls[0]?.[0]
    const userPrompt = call.messages.find(
      (m: { role: string }) => m.role === 'user',
    )?.content
    expect(userPrompt).toContain("The campaign's website: https://janedoe.com")
  })

  it('feeds campaign story, issues, and plan sections into the prompt', async () => {
    const campaign = await service.prisma.campaign.findFirstOrThrow({
      where: { organizationSlug: orgSlug },
    })
    await service.prisma.campaignStory.create({
      data: {
        campaignId: campaign.id,
        background: 'I grew up here and coach little league on weekends.',
      },
    })
    await service.prisma.campaignStrategy.create({
      data: {
        campaignId: campaign.id,
        opportunities: {
          create: [{ order: 1, content: 'High turnout among young renters' }],
        },
        challenges: {
          create: [{ order: 1, content: 'Low name recognition downtown' }],
        },
      },
    })
    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: {
        details: {
          ...campaign.details,
          customIssues: [
            { title: 'Housing', position: 'Build more affordable units' },
          ],
        },
      },
    })

    jsonCompletion.mockResolvedValue(llmDraft('A grounded SMS body.'))

    const res = await postDraft({ purpose: 'introduce_myself', tone: 'warm' })
    expect(res.status).toBe(HttpStatus.CREATED)

    const call = jsonCompletion.mock.calls[0]?.[0]
    const userPrompt = call.messages.find(
      (m: { role: string }) => m.role === 'user',
    )?.content
    expect(userPrompt).toContain(
      'I grew up here and coach little league on weekends.',
    )
    expect(userPrompt).toContain('Housing: Build more affordable units')
    expect(userPrompt).toContain('High turnout among young renters')
    expect(userPrompt).toContain('Low name recognition downtown')
  })

  it('polishes the given body when currentDraft is present', async () => {
    jsonCompletion.mockResolvedValue(llmDraft('A tighter version.'))

    const res = await postDraft({
      purpose: 'custom',
      tone: 'direct',
      currentDraft: 'Town hall is Saturday at noon at the library.',
    })

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({ draft: 'A tighter version.' })

    const call = jsonCompletion.mock.calls[0]?.[0]
    const userPrompt = call.messages.find(
      (m: { role: string }) => m.role === 'user',
    )?.content
    expect(userPrompt).toContain(
      'Town hall is Saturday at noon at the library.',
    )
  })

  it('writes a fresh draft for the list it goes to', async () => {
    jsonCompletion.mockResolvedValue(llmDraft('A note.'))
    const list = await service.prisma.voterFileFilter.create({
      data: {
        name: 'Seniors in Ward 3',
        organizationSlug: orgSlug,
        age65Plus: true,
      },
    })

    const res = await postDraft({
      purpose: 'introduce_myself',
      tone: 'warm',
      listId: list.id,
    })

    expect(res.status).toBe(HttpStatus.CREATED)
    const userPrompt = jsonCompletion.mock.calls[0]?.[0].messages.find(
      (m: { role: string }) => m.role === 'user',
    )?.content
    expect(userPrompt).toContain('"Seniors in Ward 3" (ages 65 and over)')
  })

  it('leaves the list out of a polish', async () => {
    jsonCompletion.mockResolvedValue(llmDraft('A tighter version.'))
    const list = await service.prisma.voterFileFilter.create({
      data: { name: 'Seniors in Ward 3', organizationSlug: orgSlug },
    })

    const res = await postDraft({
      purpose: 'custom',
      tone: 'direct',
      currentDraft: 'Town hall is Saturday at noon at the library.',
      listId: list.id,
    })

    expect(res.status).toBe(HttpStatus.CREATED)
    const userPrompt = jsonCompletion.mock.calls[0]?.[0].messages.find(
      (m: { role: string }) => m.role === 'user',
    )?.content
    expect(userPrompt).not.toContain('Who this text goes to')
  })

  it('never injects a purpose structure into a polish', async () => {
    jsonCompletion.mockResolvedValue(llmDraft('A tighter version.'))

    const res = await postDraft({
      purpose: 'introduce_myself',
      tone: 'warm',
      currentDraft: 'I wrote this myself, in my own shape.',
    })

    expect(res.status).toBe(HttpStatus.CREATED)
    const call = jsonCompletion.mock.calls[0]?.[0]
    const userPrompt = call.messages.find(
      (m: { role: string }) => m.role === 'user',
    )?.content
    expect(userPrompt).not.toContain(
      WIN_SMS_VOICE.purposeStructures.introduce_myself,
    )
  })

  // Nine 502s in the two weeks to 2026-09-22 were polishes the model
  // returned at 860-950 characters against an 850 schema cap, retried four
  // times each with the same prompt. The webapp already counts the composed
  // message and blocks Continue past SMS_COMPOSED_MAX_LENGTH, so the server
  // only needs to refuse a body that could never fit.
  it('accepts a body up to the composed cap, fresh and polished alike', async () => {
    jsonCompletion.mockResolvedValue(llmDraft('A body.'))

    await postDraft({ purpose: 'introduce_myself', tone: 'warm' })
    await postDraft({
      purpose: 'custom',
      tone: 'warm',
      currentDraft: 'A message the candidate wrote.',
    })

    expect(jsonCompletion).toHaveBeenCalledTimes(2)
    for (const call of jsonCompletion.mock.calls) {
      const schema = call[0].schema
      expect(schema.safeParse({ draft: 'x'.repeat(1900) }).success).toBe(true)
      expect(schema.safeParse({ draft: 'x'.repeat(2000) }).success).toBe(true)
      expect(schema.safeParse({ draft: 'x'.repeat(2001) }).success).toBe(false)
    }
  })

  it('asks the model to tighten a draft that already runs long', async () => {
    jsonCompletion.mockResolvedValue(llmDraft('A tighter version.'))

    await postDraft({
      purpose: 'custom',
      tone: 'warm',
      currentDraft: 'x'.repeat(900),
    })

    const longCall = jsonCompletion.mock.calls[0]?.[0]
    const longPrompt = longCall.messages.find(
      (m: { role: string }) => m.role === 'user',
    )?.content
    expect(longPrompt).toContain(
      'The original runs 900 characters; bring it under 800',
    )

    await postDraft({
      purpose: 'custom',
      tone: 'warm',
      currentDraft: 'Short and sweet.',
    })

    const shortCall = jsonCompletion.mock.calls[1]?.[0]
    const shortPrompt = shortCall.messages.find(
      (m: { role: string }) => m.role === 'user',
    )?.content
    expect(shortPrompt).not.toContain('bring it under')
  })

  it('rejects custom purpose without currentDraft, and bad input', async () => {
    const custom = await postDraft({ purpose: 'custom', tone: 'warm' })
    expect(custom.status).toBe(HttpStatus.BAD_REQUEST)

    const badPurpose = await postDraft({
      purpose: 'issue_update',
      tone: 'warm',
    })
    expect(badPurpose.status).toBe(HttpStatus.BAD_REQUEST)

    const oversized = await postDraft({
      purpose: 'introduce_myself',
      tone: 'warm',
      currentDraft: 'x'.repeat(2001),
    })
    expect(oversized.status).toBe(HttpStatus.BAD_REQUEST)

    expect(jsonCompletion).not.toHaveBeenCalled()
  })

  it('writes an event invite with the details the flow sent', async () => {
    jsonCompletion.mockResolvedValue(llmDraft('Join us Saturday.'))

    const res = await postDraft({
      purpose: 'event_invite',
      tone: 'warm',
      event: {
        date: '2026-10-17',
        time: '18:30',
        location: 'Georgetown Public Library',
      },
    })

    expect(res.status).toBe(HttpStatus.CREATED)
    const call = jsonCompletion.mock.calls[0]?.[0]
    const prompts = call.messages
      .map((m: { content: string }) => m.content)
      .join('\n')
    expect(prompts).toContain('Date: Saturday, October 17')
    expect(prompts).toContain('Time: 6:30 PM')
    expect(prompts).toContain('Location: Georgetown Public Library')
    expect(prompts).not.toMatch(/\[(date|time|location|hours)\]/i)
  })

  it('asks for no logistics and no brackets when an invite has no details', async () => {
    jsonCompletion.mockResolvedValue(llmDraft('Join us.'))

    await postDraft({ purpose: 'event_invite', tone: 'warm' })

    const call = jsonCompletion.mock.calls[0]?.[0]
    const prompts = call.messages
      .map((m: { content: string }) => m.content)
      .join('\n')
    expect(prompts).toContain('No event date, time or place was given.')
    expect(prompts).not.toMatch(/\[(date|time|location|hours)\]/i)
  })

  it('rejects event details in a shape it cannot write in', async () => {
    const res = await postDraft({
      purpose: 'event_invite',
      tone: 'warm',
      event: { date: '10/17', time: '6:30 PM', location: '' },
    })

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(jsonCompletion).not.toHaveBeenCalled()
  })

  it('maps an LLM failure to 502', async () => {
    jsonCompletion.mockRejectedValue(new Error('model unavailable'))

    const res = await postDraft({ purpose: 'early_voting', tone: 'urgent' })

    expect(res.status).toBe(HttpStatus.BAD_GATEWAY)
  })
})
