import { BadGatewayException, HttpStatus } from '@nestjs/common'
import { AxiosError, AxiosHeaders, AxiosResponse } from 'axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useTestService } from '@/test-service'
import { LlmService } from '@/llm/services/llm.service'
import { AreaCodeFromZipService } from '@/ai/util/areaCodeFromZip.util'
import { CallhubHttpService } from '@/vendors/callhub/services/callhubHttp.service'
import { CallhubNumbersService } from '@/vendors/callhub/services/callhubNumbers.service'
import { RobocallComplianceService } from '@/outreach/services/robocallCompliance.service'
import { OutreachNotificationService } from '@/outreach/services/outreachNotification.service'
import { S3Service } from '@/vendors/aws/services/s3.service'
import { Campaign } from '../../generated/prisma'

const service = useTestService()

const jsonCompletion = vi.fn()
const rentNumber = vi.fn()
const listRentedNumbers = vi.fn()
const checkRecording = vi.fn()
const getAreaCodeFromZip = vi.fn()

let campaign: Campaign
let orgSlug: string
let headObjectSpy: ReturnType<typeof vi.spyOn>

beforeEach(async () => {
  const llmSvc = service.app.get(LlmService)
  vi.spyOn(llmSvc, 'jsonCompletion').mockImplementation(jsonCompletion)
  const callhub = service.app.get(CallhubNumbersService)
  vi.spyOn(callhub, 'rentNumber').mockImplementation(rentNumber)
  listRentedNumbers.mockResolvedValue([])
  vi.spyOn(callhub, 'listRentedNumbers').mockImplementation(listRentedNumbers)
  const areaCodeFromZip = service.app.get(AreaCodeFromZipService)
  vi.spyOn(areaCodeFromZip, 'getAreaCodeFromZip').mockImplementation(
    getAreaCodeFromZip,
  )
  const compliance = service.app.get(RobocallComplianceService)
  vi.spyOn(compliance, 'checkRecording').mockImplementation(checkRecording)
  // recordVerdict reads the audio's S3 ETag to bind the verdict to the bytes;
  // mock it so the endpoint doesn't hit real S3 in tests.
  headObjectSpy = vi
    .spyOn(service.app.get(S3Service), 'headObject')
    .mockResolvedValue({
      contentLength: 1,
      etag: '"compliance-etag"',
    })

  const campaignId = 997
  orgSlug = `campaign-${campaignId}`

  await service.prisma.organization.create({
    data: { slug: orgSlug, ownerId: service.user.id, positionId: 'pos-1' },
  })

  campaign = await service.prisma.campaign.create({
    data: {
      id: campaignId,
      organizationSlug: orgSlug,
      userId: service.user.id,
      slug: 'jane-doe',
      isPro: true,
      details: {
        state: 'TX',
        city: 'Georgetown',
        zip: '78634',
        normalizedOffice: 'City Council',
      },
      data: {},
    },
  })
})

const orgHeaders = () => ({ headers: { 'x-organization-slug': orgSlug } })

const postDraft = (body: object) =>
  service.client.post('/v1/outreach/robocall/draft', body, orgHeaders())

const postNumber = () =>
  service.client.post('/v1/outreach/robocall/number', {}, orgHeaders())

const callhubAxiosError = (status: number, data: unknown): AxiosError => {
  const config = { url: '/x', headers: new AxiosHeaders() }
  const response = {
    data,
    status,
    statusText: 'err',
    headers: {},
    config: config as AxiosResponse['config'],
  } as AxiosResponse
  return new AxiosError(
    'failed',
    'ERR',
    config as AxiosError['config'],
    {},
    response,
  )
}

const postCompliance = (body: object) =>
  service.client.post('/v1/outreach/robocall/compliance', body, orgHeaders())

const validCompliancePayload = {
  audioKey: 'robocall/997/clip.webm',
  contentType: 'audio/webm',
}

const mockDraft = (draft: string) =>
  jsonCompletion.mockResolvedValue({
    object: { draft },
    tokens: 50,
    inputTokens: 25,
    outputTokens: 25,
    model: 'claude-test',
  })

const userContent = () => {
  const call = jsonCompletion.mock.calls[0]?.[0]
  return call.messages.find((m: { role: string }) => m.role === 'user')
    ?.content as string
}

describe('POST /v1/outreach/robocall/draft', () => {
  it('returns the generated script grounded in office and place', async () => {
    mockDraft('Hi, this is Jane Doe, and I am running for City Council.')

    const res = await postDraft({ purpose: 'introduce_myself', tone: 'warm' })

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({
      draft: 'Hi, this is Jane Doe, and I am running for City Council.',
    })

    expect(jsonCompletion).toHaveBeenCalledTimes(1)
    const call = jsonCompletion.mock.calls[0]?.[0]
    expect(call.temperature).toBe(0.8)
    const userPrompt = userContent()
    expect(userPrompt).toContain('Warm:')
    expect(userPrompt).toContain('City Council')
    expect(userPrompt).toContain(
      'Where the candidate is running: Georgetown, TX.',
    )
  })

  it('feeds campaign story and issues into the prompt', async () => {
    await service.prisma.campaignStory.create({
      data: {
        campaignId: campaign.id,
        background: 'I grew up here and coach little league on weekends.',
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

    mockDraft('A grounded script.')

    const res = await postDraft({ purpose: 'introduce_myself', tone: 'warm' })
    expect(res.status).toBe(HttpStatus.CREATED)

    const userPrompt = userContent()
    expect(userPrompt).toContain(
      'I grew up here and coach little league on weekends.',
    )
    expect(userPrompt).toContain('Housing: Build more affordable units')
  })

  // The app writes "Paid for by" and the callback number and locks them in
  // the script, so the current webapp's draft request carries no number.
  it('never asks the model for the disclosure on a current request', async () => {
    mockDraft('A script.')

    const res = await postDraft({ purpose: 'introduce_myself', tone: 'warm' })
    expect(res.status).toBe(HttpStatus.CREATED)

    expect(userContent()).not.toContain('Callback number')
  })

  // Improve rewrites the whole script, so the disclosure line goes to the
  // model as a marker and comes back exactly as the app wrote it.
  it('hides the disclosure from Improve and puts it back', async () => {
    const disclosure = 'Paid for by Jane Doe for City Council, 202-555-0147.'
    const script = `Hi, this is Jane, running for council.\n\n${disclosure}`
    // A polish that keeps every marker: echo the masked script back.
    jsonCompletion.mockImplementation(
      ({ messages }: { messages: { role: string; content: string }[] }) => {
        const user = messages.find((m) => m.role === 'user')?.content ?? ''
        const masked = user.split('"""')[1]?.trim() ?? ''
        return Promise.resolve({ object: { draft: masked } })
      },
    )

    const res = await postDraft({
      purpose: 'introduce_myself',
      tone: 'warm',
      currentDraft: script,
    })
    expect(res.status).toBe(HttpStatus.CREATED)

    expect(userContent()).not.toContain('Paid for by')
    expect(userContent()).not.toContain('202-555-0147')
    expect(res.data).toEqual({ draft: script })
  })

  // Cutting a long reply to fit would take the closing disclosure off, so a
  // polish over the limit is refused rather than truncated.
  it('refuses an Improve reply over the script limit rather than cutting it', async () => {
    jsonCompletion.mockImplementation(
      ({ messages }: { messages: { role: string; content: string }[] }) => {
        const user = messages.find((m) => m.role === 'user')?.content ?? ''
        const masked = user.split('"""')[1]?.trim() ?? ''
        return Promise.resolve({
          object: { draft: `${'Vote early. '.repeat(170)}${masked}` },
        })
      },
    )

    const res = await postDraft({
      purpose: 'introduce_myself',
      tone: 'warm',
      currentDraft: 'Hi, vote Tuesday.\n\nPaid for by Jane Doe, 202-555-0147.',
    })

    expect(res.status).toBe(HttpStatus.BAD_GATEWAY)
  })

  it('refuses an Improve reply that drops the disclosure', async () => {
    mockDraft('Hi, this is Jane. Vote Tuesday.')

    const res = await postDraft({
      purpose: 'introduce_myself',
      tone: 'warm',
      currentDraft:
        'Hi, vote Tuesday.\n\nPaid for by Jane Doe for City Council, 202-555-0147.',
    })

    expect(res.status).toBe(HttpStatus.BAD_GATEWAY)
    expect(jsonCompletion).toHaveBeenCalledTimes(2)
  })

  it('polishes the given text when currentDraft is present', async () => {
    mockDraft('A clearer version of my own words.')

    const res = await postDraft({
      purpose: 'introduce_myself',
      tone: 'direct',
      currentDraft: 'Hi, this is Jane, running for council.',
    })

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({ draft: 'A clearer version of my own words.' })

    const userPrompt = userContent()
    expect(userPrompt).toContain('Hi, this is Jane, running for council.')
    expect(userPrompt).toContain('Polish the script.')
    expect(userPrompt).not.toContain('Write the robocall script.')
  })

  it('allows improve mode for the custom purpose', async () => {
    mockDraft('Polished custom words.')

    const res = await postDraft({
      purpose: 'custom',
      tone: 'warm',
      currentDraft: 'Entirely my words, roughly phrased.',
    })

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({ draft: 'Polished custom words.' })
  })

  it('rejects fresh generation for the custom purpose without the LLM', async () => {
    const res = await postDraft({ purpose: 'custom', tone: 'warm' })

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(jsonCompletion).not.toHaveBeenCalled()
  })

  it('rejects invalid input without calling the LLM', async () => {
    const badTone = await postDraft({
      purpose: 'persuade_voters',
      tone: 'sarcastic',
    })
    expect(badTone.status).toBe(HttpStatus.BAD_REQUEST)

    const badPurpose = await postDraft({
      purpose: 'world_domination',
      tone: 'warm',
    })
    expect(badPurpose.status).toBe(HttpStatus.BAD_REQUEST)

    expect(jsonCompletion).not.toHaveBeenCalled()
  })

  it('maps an LLM failure to 502', async () => {
    jsonCompletion.mockRejectedValue(new Error('model unavailable'))

    const res = await postDraft({ purpose: 'persuade_voters', tone: 'urgent' })

    expect(res.status).toBe(HttpStatus.BAD_GATEWAY)
  })

  describe('election-day reminder timing', () => {
    beforeEach(async () => {
      await service.prisma.campaign.update({
        where: { id: campaign.id },
        data: { details: { ...campaign.details, electionDate: '2026-11-03' } },
      })
      mockDraft('A script.')
    })

    const expectDateNeutral = (userPrompt: string) => {
      expect(userPrompt).toContain('a reminder to vote on Election Day')
      expect(userPrompt).toContain('"[election date]"')
      expect(userPrompt).not.toContain('today is Election Day')
      expect(userPrompt).not.toContain('tomorrow is Election Day')
      expect(userPrompt).not.toContain('vote today')
    }

    it('says today is Election Day when the call goes out on election day', async () => {
      const res = await postDraft({
        purpose: 'election_day_turnout',
        tone: 'warm',
        scheduledLocalDate: '2026-11-03',
      })

      expect(res.status).toBe(HttpStatus.CREATED)
      expect(userContent()).toContain('a reminder that today is Election Day')
      expect(userContent()).not.toContain('tomorrow is Election Day')
    })

    it('says tomorrow is Election Day when the call goes out the day before', async () => {
      const res = await postDraft({
        purpose: 'election_day_turnout',
        tone: 'warm',
        scheduledLocalDate: '2026-11-02',
      })

      expect(res.status).toBe(HttpStatus.CREATED)
      expect(userContent()).toContain(
        'a reminder that tomorrow is Election Day',
      )
      expect(userContent()).not.toContain('today is Election Day')
    })

    it.each([
      ['an earlier send day', { scheduledLocalDate: '2026-10-30' }],
      ['no send day', {}],
    ])('keeps the wording date-neutral with %s', async (_label, extra) => {
      const res = await postDraft({
        purpose: 'election_day_turnout',
        tone: 'warm',
        ...extra,
      })

      expect(res.status).toBe(HttpStatus.CREATED)
      expectDateNeutral(userContent())
    })

    it('keeps the wording date-neutral when the campaign has no election date', async () => {
      await service.prisma.campaign.update({
        where: { id: campaign.id },
        data: { details: campaign.details },
      })

      const res = await postDraft({
        purpose: 'election_day_turnout',
        tone: 'warm',
        scheduledLocalDate: '2026-11-03',
      })

      expect(res.status).toBe(HttpStatus.CREATED)
      expectDateNeutral(userContent())
    })

    it('rejects a malformed send day without calling the LLM', async () => {
      const res = await postDraft({
        purpose: 'election_day_turnout',
        tone: 'warm',
        scheduledLocalDate: '2026-11-03T09:00:00Z',
      })

      expect(res.status).toBe(HttpStatus.BAD_REQUEST)
      expect(jsonCompletion).not.toHaveBeenCalled()
    })
  })

  // Not Pro-gated: the free build path drafts a
  // script before upgrading, exactly as the sms script draft already does.
  it('allows a non-Pro campaign to draft a script', async () => {
    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: { isPro: false },
    })
    mockDraft('Hi, this is Jane Doe, and I am running for City Council.')

    const res = await postDraft({ purpose: 'introduce_myself', tone: 'warm' })

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({
      draft: 'Hi, this is Jane Doe, and I am running for City Council.',
    })
  })
})

describe('POST /v1/outreach/robocall/number', () => {
  it('rents a number local to the campaign zip', async () => {
    // campaign.details.zip is '78634' (Georgetown, TX)
    getAreaCodeFromZip.mockResolvedValue(['512', '737'])
    rentNumber.mockResolvedValue({
      phone_number: '+15125550143',
      region: 'TX',
      is_active: true,
    })

    const res = await postNumber()

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({ phoneNumber: '+15125550143', region: 'TX' })
    expect(getAreaCodeFromZip).toHaveBeenCalledWith('78634')
    expect(rentNumber).toHaveBeenCalledWith({
      countryIso: 'US',
      areaCodePrefix: '512',
    })
  })

  it('falls back to a national rental when the campaign has no zip', async () => {
    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: { details: { normalizedOffice: 'City Council' } },
    })
    rentNumber.mockResolvedValue({
      phone_number: '+12025550147',
      region: 'DC',
      is_active: true,
    })

    const res = await postNumber()

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({ phoneNumber: '+12025550147', region: 'DC' })
    expect(getAreaCodeFromZip).not.toHaveBeenCalled()
    expect(rentNumber).toHaveBeenCalledWith({
      countryIso: 'US',
      areaCodePrefix: undefined,
    })
  })

  it('falls back to a national rental when the zip has no known area code', async () => {
    getAreaCodeFromZip.mockResolvedValue(null)
    rentNumber.mockResolvedValue({
      phone_number: '+12025550147',
      region: 'DC',
      is_active: true,
    })

    const res = await postNumber()

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({ phoneNumber: '+12025550147', region: 'DC' })
    expect(rentNumber).toHaveBeenCalledWith({
      countryIso: 'US',
      areaCodePrefix: undefined,
    })
  })

  it('still succeeds when CallHub has no inventory for the requested area code', async () => {
    // CallHub 400s for an unserved prefix; CallhubNumbersService retries without
    // it, so the controller receives a national number to surface here.
    getAreaCodeFromZip.mockResolvedValue(['512'])
    rentNumber.mockResolvedValue({
      phone_number: '+12025550147',
      region: 'DC',
      is_active: true,
    })

    const res = await postNumber()

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({ phoneNumber: '+12025550147', region: 'DC' })
  })

  it('allows a non-Pro campaign to rent a number, and holds it', async () => {
    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: { isPro: false },
    })
    getAreaCodeFromZip.mockResolvedValue(['512', '737'])
    rentNumber.mockResolvedValue({
      phone_number: '+15125550143',
      region: 'TX',
      is_active: true,
    })

    const res = await postNumber()

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(rentNumber).toHaveBeenCalledTimes(1)
    const row = await service.prisma.campaign.findUniqueOrThrow({
      where: { id: campaign.id },
    })
    expect(row.details.robocallCallbackNumber).toBe('+15125550143')
  })

  // A rental is a recurring CallHub charge and this route is not Pro-gated,
  // so a free campaign must not be able to rent on every call.
  it('returns the number a non-Pro campaign already holds instead of renting again', async () => {
    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: {
        isPro: false,
        details: { zip: '78634', robocallCallbackNumber: '+15125550143' },
      },
    })
    listRentedNumbers.mockResolvedValue([
      { phone_number: '+15125550143', region: 'TX', is_active: true },
    ])

    const res = await postNumber()

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({ phoneNumber: '+15125550143', region: 'TX' })
    expect(rentNumber).not.toHaveBeenCalled()
  })

  it('rents again for a non-Pro campaign once its held number left CallHub', async () => {
    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: {
        isPro: false,
        details: { zip: '78634', robocallCallbackNumber: '+15125550143' },
      },
    })
    listRentedNumbers.mockResolvedValue([])
    getAreaCodeFromZip.mockResolvedValue(['512'])
    rentNumber.mockResolvedValue({
      phone_number: '+15125550199',
      region: 'TX',
      is_active: true,
    })

    const res = await postNumber()

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({ phoneNumber: '+15125550199', region: 'TX' })
    const row = await service.prisma.campaign.findUniqueOrThrow({
      where: { id: campaign.id },
    })
    expect(row.details.robocallCallbackNumber).toBe('+15125550199')
  })

  it('rents per robocall for a Pro campaign even with a held number', async () => {
    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: {
        details: { zip: '78634', robocallCallbackNumber: '+15125550143' },
      },
    })
    getAreaCodeFromZip.mockResolvedValue(['512'])
    rentNumber.mockResolvedValue({
      phone_number: '+15125550177',
      region: 'TX',
      is_active: true,
    })

    const res = await postNumber()

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({ phoneNumber: '+15125550177', region: 'TX' })
    expect(listRentedNumbers).not.toHaveBeenCalled()
  })

  it('propagates a CallHub rental failure as a 502', async () => {
    // The vendor service maps a CallHub failure to BadGateway; the controller
    // must not swallow or remap it.
    getAreaCodeFromZip.mockResolvedValue(['512'])
    rentNumber.mockRejectedValue(new BadGatewayException('rental failed'))

    const res = await postNumber()

    expect(res.status).toBe(HttpStatus.BAD_GATEWAY)
  })

  // 2026-12-25, ENG-12020: CallHub refused the rental because the shared
  // account had no credit. The candidate gets a clear temporary-unavailable
  // message, CAS gets one low-credit alert, and the rental is not retried.
  it('returns a clear temporary-unavailable response and alerts CAS on a low-credit rental refusal', async () => {
    getAreaCodeFromZip.mockResolvedValue(['512'])
    vi.mocked(service.app.get(CallhubNumbersService).rentNumber).mockRestore()
    vi.spyOn(service.app.get(CallhubHttpService), 'get').mockResolvedValue({
      count: 0,
      next: null,
      previous: null,
      results: [],
    })
    const post = vi
      .spyOn(service.app.get(CallhubHttpService), 'post')
      .mockRejectedValue(
        callhubAxiosError(400, {
          data: {
            error:
              'Error: You do not have enough credits to buy this number. ' +
              'Please add credits to your account now.',
          },
        }),
      )
    const lowCreditSpy = vi
      .spyOn(
        service.app.get(OutreachNotificationService),
        'notifyRobocallLowCredit',
      )
      .mockResolvedValue()

    const res = await postNumber()

    expect(res.status).toBe(HttpStatus.SERVICE_UNAVAILABLE)
    expect(res.data).toMatchObject({
      statusCode: HttpStatus.SERVICE_UNAVAILABLE,
      message:
        "We couldn't get a callback number right now. Try again in a few minutes.",
    })
    expect(post).toHaveBeenCalledTimes(1)
    expect(lowCreditSpy).toHaveBeenCalledTimes(1)
    expect(lowCreditSpy).toHaveBeenCalledWith(campaign.slug)
  })

  // 2026-12-10, ENG-11880: CallHub answered the first rental with its generic
  // "please try again" 400. The vendor service retries once, so the candidate
  // still gets a callback number instead of a 502 on the compose step.
  it('returns the number when CallHub recovers on the retried rental', async () => {
    getAreaCodeFromZip.mockResolvedValue(['512'])
    // Run the real CallhubNumbersService so its retry and the shared
    // classification both execute; only the HTTP call is stubbed.
    vi.mocked(service.app.get(CallhubNumbersService).rentNumber).mockRestore()
    // The retry reads the account's rented numbers before and after the POST;
    // stub it so the read does not leave the test through the mock-mode vendor
    // URL, which would turn the retry into a 502.
    vi.spyOn(service.app.get(CallhubHttpService), 'get').mockResolvedValue({
      count: 0,
      next: null,
      previous: null,
      results: [],
    })
    vi.spyOn(service.app.get(CallhubHttpService), 'post')
      .mockRejectedValueOnce(
        callhubAxiosError(400, {
          data: {
            error:
              'Something went wrong, please try again. If problem persists, please contact support',
          },
        }),
      )
      .mockResolvedValueOnce({
        phone_number: '+15125550143',
        region: 'TX',
        is_active: true,
      })

    const res = await postNumber()

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data).toEqual({ phoneNumber: '+15125550143', region: 'TX' })
  })
})

describe('POST /v1/outreach/robocall/compliance', () => {
  it('checks the recording and returns a passing verdict', async () => {
    checkRecording.mockResolvedValue({
      passed: true,
      checks: {
        hasSelfIdentification: true,
        hasOrganization: true,
        hasCallbackNumber: true,
      },
      transcript: 'Hi, this is Jane Doe...',
      issues: [],
    })

    // A client-supplied callbackNumber must never reach the check: it is the
    // one value the transcript is verified against, so trusting the client
    // would let a caller pass a number they know is in the audio and bypass the
    // FCC callback-disclosure requirement. The controller forwards only an
    // explicit allowlist to the service, so an extra key never reaches it.
    const res = await postCompliance({
      ...validCompliancePayload,
      callbackNumber: '+12025550147',
    })

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data.passed).toBe(true)
    // Candidate + organization are derived server-side; the client only sends
    // the key and content type.
    const args = checkRecording.mock.calls[0]?.[0]
    expect(args).toMatchObject({
      audioKey: 'robocall/997/clip.webm',
      contentType: 'audio/webm',
    })
    expect(args).not.toHaveProperty('callbackNumber')
    expect(args.organizationName).toContain('City Council')

    // The verdict is persisted keyed by audioKey so createDraft can enforce it.
    const stored =
      await service.prisma.robocallComplianceResult.findUniqueOrThrow({
        where: { audioKey: 'robocall/997/clip.webm' },
      })
    expect(stored.passed).toBe(true)
    // The verdict is bound to the audio's ETag so a later byte-swap is caught.
    expect(stored.audioEtag).toBe('"compliance-etag"')
  })

  it('records a NULL bound ETag when the audio changes mid-check (TOCTOU)', async () => {
    // The bytes are swapped between the pre-check and post-check ETag reads (a
    // re-upload during the transcription window): the transcript passed on the
    // OLD bytes but the object now holds new ones. The before/after ETags differ
    // so the verdict is recorded with NO bound ETag — the create gate then
    // refuses it, so a mid-check swap cannot dial unapproved audio.
    headObjectSpy
      .mockResolvedValueOnce({ contentLength: 1, etag: '"before"' })
      .mockResolvedValueOnce({ contentLength: 1, etag: '"AFTER-swapped"' })

    const res = await postCompliance(validCompliancePayload)

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data.passed).toBe(true)
    const stored =
      await service.prisma.robocallComplianceResult.findUniqueOrThrow({
        where: { audioKey: 'robocall/997/clip.webm' },
      })
    expect(stored.passed).toBe(true)
    expect(stored.audioEtag).toBeNull()
  })

  it('returns a failing verdict with the issues', async () => {
    checkRecording.mockResolvedValue({
      passed: false,
      checks: {
        hasSelfIdentification: true,
        hasOrganization: false,
        hasCallbackNumber: false,
      },
      transcript: 'Hi, this is Jane.',
      issues: ['Name the organization.', 'State the callback number.'],
    })

    const res = await postCompliance(validCompliancePayload)

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(res.data.passed).toBe(false)
    expect(res.data.issues).toHaveLength(2)

    // A failing verdict is persisted too — the create gate reads `passed`, so a
    // failing row is on record and cannot satisfy it.
    const stored =
      await service.prisma.robocallComplianceResult.findUniqueOrThrow({
        where: { audioKey: 'robocall/997/clip.webm' },
      })
    expect(stored.passed).toBe(false)
  })

  it('overwrites the stored verdict when the audio is re-checked', async () => {
    checkRecording.mockResolvedValueOnce({
      passed: false,
      checks: {
        hasSelfIdentification: false,
        hasOrganization: false,
        hasCallbackNumber: false,
      },
      transcript: 'Silence.',
      issues: ['State your name.'],
    })
    const first = await postCompliance(validCompliancePayload)
    expect(first.data.passed).toBe(false)

    // The candidate re-records and re-checks the SAME key: the row is upserted,
    // so the latest verdict is the only one on record for the create gate.
    checkRecording.mockResolvedValueOnce({
      passed: true,
      checks: {
        hasSelfIdentification: true,
        hasOrganization: true,
        hasCallbackNumber: true,
      },
      transcript: 'Hi, this is Jane Doe, running for City Council...',
      issues: [],
    })
    const second = await postCompliance(validCompliancePayload)
    expect(second.data.passed).toBe(true)

    const rows = await service.prisma.robocallComplianceResult.findMany({
      where: { audioKey: 'robocall/997/clip.webm' },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.passed).toBe(true)
  })

  it('rejects an audio key from another campaign without checking', async () => {
    const res = await postCompliance({
      ...validCompliancePayload,
      audioKey: 'robocall/998/someone-elses.webm',
    })

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(checkRecording).not.toHaveBeenCalled()
  })

  it('allows a non-Pro campaign to check the recording', async () => {
    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: { isPro: false },
    })
    checkRecording.mockResolvedValue({
      passed: true,
      checks: {
        hasSelfIdentification: true,
        hasOrganization: true,
        hasCallbackNumber: true,
      },
      transcript: 'Hi, this is Jane Doe...',
      issues: [],
    })

    const res = await postCompliance(validCompliancePayload)

    expect(res.status).toBe(HttpStatus.CREATED)
    expect(checkRecording).toHaveBeenCalled()
  })

  it('rejects a nameless candidate with an actionable 400, not a check', async () => {
    // With no name the self-ID check can never pass; fail fast with a fixable
    // error instead of a misleading verdict the user is stuck behind.
    await service.prisma.user.update({
      where: { id: service.user.id },
      data: { firstName: '', lastName: '' },
    })

    const res = await postCompliance(validCompliancePayload)

    expect(res.status).toBe(HttpStatus.BAD_REQUEST)
    expect(res.data.message).toContain('name')
    expect(checkRecording).not.toHaveBeenCalled()
  })

  it('propagates a fail-closed compliance failure as a 502', async () => {
    // A transcription/LLM failure surfaces from the service as BadGateway; the
    // controller must not swallow it into a silent pass.
    checkRecording.mockRejectedValue(new BadGatewayException('transcribe down'))

    const res = await postCompliance(validCompliancePayload)

    expect(res.status).toBe(HttpStatus.BAD_GATEWAY)
  })
})
