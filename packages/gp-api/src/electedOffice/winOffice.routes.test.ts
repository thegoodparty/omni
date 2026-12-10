import { useTestService } from '@/test-service'
import { CommunityIssueDispatchService } from '@/communityIssues/services/communityIssueDispatch.service'
import { HubspotService } from '@/crm/hubspot.service'
import { MeetingBriefingsService } from '@/meetings/services/meetingBriefings.service'
import { OrdinanceDispatchService } from '@/ordinances/services/ordinanceDispatch.service'
import { OrganizationsService } from '@/organizations/services/organizations.service'
import { LlmService } from '@/llm/services/llm.service'
import {
  WEB_RESEARCH_MODEL,
  WebGroundedCompletionService,
} from '@/llm/services/webGroundedCompletion.service'
import { CampaignsController } from '@/campaigns/campaigns.controller'
import { MarketingRevalidationService } from '@/personProfiles/services/marketing-revalidation.service'
import {
  campaignWasEverPro,
  UpdateCampaignM2MSchema,
} from '@goodparty_org/contracts'
import { addYears, format, subDays, subMonths } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Campaign, Prisma, PrioritySource } from '../generated/prisma'
import {
  AUTH_PROVIDER_TOKEN,
  AuthProvider,
} from '@/authentication/interfaces/auth-provider.interface'
import { WinOfficeService } from './services/winOffice.service'

const service = useTestService({ jobs: true })

const PAST_ELECTION = format(subMonths(new Date(), 1), 'yyyy-MM-dd')
const NEXT_ELECTION = format(addYears(new Date(), 1), 'yyyy-MM-dd')

describe('a win creates a dormant elected office', () => {
  let campaign: Campaign
  let orgSlug: string
  let headers: { 'x-organization-slug': string }
  let scheduleDispatch: ReturnType<typeof vi.spyOn>
  let communityIssueDispatch: ReturnType<typeof vi.spyOn>
  let ordinanceDispatch: ReturnType<typeof vi.spyOn>
  let hooks: ReturnType<typeof vi.spyOn>[]

  const createCampaign = async (
    data: Partial<Prisma.CampaignUncheckedCreateInput> = {},
  ) => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const slug = `campaign-win-${suffix}`
    await service.prisma.organization.create({
      data: { slug, ownerId: service.user.id, customPositionName: 'Mayor' },
    })
    return service.prisma.campaign.create({
      data: {
        userId: service.user.id,
        slug,
        organizationSlug: slug,
        details: { electionDate: PAST_ELECTION, party: 'Green Party' },
        ...data,
      },
    })
  }

  const officesFor = (campaignId: number) =>
    service.prisma.electedOffice.findMany({ where: { campaignId } })

  const saveMine = (details: Record<string, unknown>, slug: string = orgSlug) =>
    service.client.put(
      '/v1/campaigns/mine',
      { details },
      { headers: { 'x-organization-slug': slug } },
    )

  beforeEach(async () => {
    campaign = await createCampaign()
    orgSlug = campaign.organizationSlug
    headers = { 'x-organization-slug': orgSlug }
    scheduleDispatch = vi.spyOn(
      service.app.get(MeetingBriefingsService),
      'onElectedOfficeCreated',
    )
    communityIssueDispatch = vi.spyOn(
      service.app.get(CommunityIssueDispatchService),
      'onElectedOfficeCreated',
    )
    ordinanceDispatch = vi.spyOn(
      service.app.get(OrdinanceDispatchService),
      'onElectedOfficeCreated',
    )
    hooks = [scheduleDispatch, communityIssueDispatch, ordinanceDispatch]
    hooks.forEach((hook) => hook.mockResolvedValue(undefined))
  })

  it('returns the lapsed-Pro markers the result page reads from GET /v1/campaigns/mine', async () => {
    await service.prisma.campaign.update({
      where: { id: campaign.id },
      data: {
        isPro: false,
        details: {
          electionDate: PAST_ELECTION,
          isProUpdatedAt: 1_700_000_000_000,
          subscriptionId: null,
          subscriptionCanceledAt: 1_700_000_100_000,
        },
      },
    })

    const res = await service.client.get('/v1/campaigns/mine', { headers })

    expect(res.status).toBe(200)
    expect(res.data.isPro).toBe(false)
    expect(res.data.details).toMatchObject({
      isProUpdatedAt: 1_700_000_000_000,
      subscriptionId: null,
      subscriptionCanceledAt: 1_700_000_100_000,
    })
    expect(campaignWasEverPro(res.data)).toBe(true)
  })

  describe('self-reported', () => {
    it('creates one unfinished office shaped like the Pro handoff', async () => {
      const res = await saveMine({ wonGeneral: true })
      expect(res.status).toBe(200)

      const [office, ...rest] = await officesFor(campaign.id)
      expect(rest).toHaveLength(0)
      expect(office).toMatchObject({
        userId: service.user.id,
        winSource: 'self_reported',
        onboardingCompletedAt: null,
        onboardingStep: 'confirm',
        party: 'independent',
      })
      const org = await service.prisma.organization.findUniqueOrThrow({
        where: { slug: office?.organizationSlug },
      })
      expect(org.customPositionName).toBe('Mayor')
      hooks.forEach((hook) => expect(hook).not.toHaveBeenCalled())
    })

    it('never adds a second office to a campaign that has one', async () => {
      const handoff = await service.client.post(
        '/v1/elected-office',
        { onboardingStep: 'confirm' },
        { headers },
      )
      expect(handoff.status).toBe(200)

      await saveMine({ wonGeneral: true })
      await saveMine({ wonGeneral: true })

      const offices = await officesFor(campaign.id)
      expect(offices.map((o) => o.id)).toEqual([handoff.data.id])
    })

    it('deletes the dormant office and its org when the win becomes a loss', async () => {
      await saveMine({ wonGeneral: true })
      const [office] = await officesFor(campaign.id)
      await service.prisma.organizationMembership.create({
        data: {
          organizationSlug: office!.organizationSlug,
          userId: service.user.id,
          role: 'owner',
        },
      })

      await saveMine({ wonGeneral: false })

      expect(await officesFor(campaign.id)).toHaveLength(0)
      expect(
        await service.prisma.organization.findUnique({
          where: { slug: office!.organizationSlug },
        }),
      ).toBeNull()
      expect(
        await service.prisma.organizationMembership.count({
          where: { organizationSlug: office!.organizationSlug },
        }),
      ).toBe(0)
      expect(
        await service.prisma.organization.findUnique({
          where: { slug: orgSlug },
        }),
      ).not.toBeNull()
    })

    // The office's priorities go with it, and a published issue would
    // otherwise stay on the owner's public /people page.
    it('refreshes the public profile that published a removed office priority', async () => {
      await saveMine({ wonGeneral: true })
      const [office] = await officesFor(campaign.id)
      const priority = await service.prisma.priority.create({
        data: {
          electedOfficeId: office!.id,
          title: 'Roads',
          description: 'Fix them',
          source: PrioritySource.user_stated,
        },
      })
      const personId = '44444444-4444-4444-8444-444444444444'
      const profile = await service.prisma.personProfile.create({
        data: { personId, userId: service.user.id, publishedAt: new Date() },
      })
      await service.prisma.personProfileIssue.create({
        data: { personProfileId: profile.id, issueId: priority.id },
      })
      const revalidate = vi
        .spyOn(
          service.app.get(MarketingRevalidationService),
          'revalidatePerson',
        )
        .mockResolvedValue(undefined)

      await saveMine({ wonGeneral: false })

      expect(revalidate).toHaveBeenCalledExactlyOnceWith(personId, [])
    })

    it('keeps an office whose holder finished onboarding', async () => {
      await saveMine({ wonGeneral: true })
      const [office] = await officesFor(campaign.id)
      await service.prisma.electedOffice.update({
        where: { id: office!.id },
        data: { onboardingCompletedAt: new Date() },
      })

      await saveMine({ wonGeneral: false })

      expect(await officesFor(campaign.id)).toHaveLength(1)
    })

    it('deletes the dormant office when the candidate runs again', async () => {
      await saveMine({ wonGeneral: true })
      expect(await officesFor(campaign.id)).toHaveLength(1)

      await saveMine({ electionDate: NEXT_ELECTION })

      expect(await officesFor(campaign.id)).toHaveLength(0)
    })

    it('leaves an office a win did not create', async () => {
      await service.prisma.organization.create({
        data: { slug: 'eo-lead-office', ownerId: service.user.id },
      })
      await service.prisma.electedOffice.create({
        data: {
          id: 'lead-office',
          userId: service.user.id,
          campaignId: campaign.id,
          organizationSlug: 'eo-lead-office',
        },
      })

      await saveMine({ wonGeneral: false })

      expect(await officesFor(campaign.id)).toHaveLength(1)
    })
  })

  describe('staff', () => {
    beforeEach(() => {
      // The staff result write is the M2M campaign route.
      vi.spyOn(
        service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
        'verifyM2MToken',
      ).mockResolvedValue({ id: 'mt_test', subject: 'mch_gp_admin' })
    })

    // The staff write is M2M; the candidate reads in this block are not, so
    // the machine bearer goes on the call rather than the client default.
    const asStaff = { headers: { Authorization: 'Bearer mt_test' } }

    it('creates the office when staff records the win, and removes it on a loss', async () => {
      const won = await service.client.put(
        `/v1/campaigns/${campaign.id}`,
        { didWin: true },
        asStaff,
      )
      expect(won.status).toBe(200)
      const [office] = await officesFor(campaign.id)
      expect(office?.winSource).toBe('staff')

      await service.client.put(
        `/v1/campaigns/${campaign.id}`,
        { didWin: false },
        asStaff,
      )
      expect(await officesFor(campaign.id)).toHaveLength(0)
    })

    it('creates the office from the M2M campaign update', async () => {
      await service.app
        .get(CampaignsController)
        .updateCampaign({ id: campaign.id }, { didWin: true })

      const [office] = await officesFor(campaign.id)
      expect(office?.winSource).toBe('staff')
    })

    it("takes the winner's vote count with the result, and clears it for a new race", async () => {
      const campaigns = service.app.get(CampaignsController)
      const body = UpdateCampaignM2MSchema.parse({
        didWin: true,
        votesReceived: 4821,
      })
      await campaigns.updateCampaign({ id: campaign.id }, body)

      const [office] = await officesFor(campaign.id)
      const mine = await service.client.get('/v1/elected-office/mine')
      expect(mine.data).toEqual([
        expect.objectContaining({ id: office?.id, votesReceived: 4821 }),
      ])

      await campaigns.updateCampaign(
        { id: campaign.id },
        {
          details: { electionDate: NEXT_ELECTION },
          resetElectionResults: true,
        },
      )
      expect(
        await service.prisma.campaign.findUniqueOrThrow({
          where: { id: campaign.id },
          select: { didWin: true, votesReceived: true },
        }),
      ).toEqual({ didWin: null, votesReceived: null })
    })

    it('reads a result sent without a vote count as none', () => {
      expect(
        UpdateCampaignM2MSchema.parse({ didWin: true }).votesReceived,
      ).toBeUndefined()
      expect(
        UpdateCampaignM2MSchema.safeParse({ didWin: true, votesReceived: 1.5 })
          .success,
      ).toBe(false)
    })
  })

  describe('sweep (DDHQ write-back and backfill)', () => {
    it('creates offices for wins written outside gp-api, with the inferred source', async () => {
      const ddhq = await createCampaign({ didWin: true })
      const hubSpot = await createCampaign({
        data: { hubSpotUpdates: { election_results: 'Won General' } },
      })
      const self = await createCampaign({
        details: { electionDate: PAST_ELECTION, wonGeneral: true },
      })
      const lost = await createCampaign({
        didWin: false,
        data: { hubSpotUpdates: { election_results: 'Won General' } },
      })
      const rerun = await createCampaign({
        details: { electionDate: NEXT_ELECTION },
        data: { hubSpotUpdates: { election_results: 'Won General' } },
      })
      const testMode = await createCampaign({ didWin: true })
      await service.prisma.organization.update({
        where: { slug: testMode.organizationSlug },
        data: { testModeCreatedAt: new Date() },
      })

      await service.jobs.runSchedule('winOfficeSweep')

      const sources = async (id: number) =>
        (await officesFor(id)).map((o) => o.winSource)
      expect(await sources(ddhq.id)).toEqual(['ddhq'])
      expect(await sources(hubSpot.id)).toEqual(['ddhq'])
      expect(await sources(self.id)).toEqual(['self_reported'])
      expect(await sources(lost.id)).toEqual([])
      expect(await sources(rerun.id)).toEqual([])
      expect(await sources(testMode.id)).toEqual([])
      hooks.forEach((hook) => expect(hook).not.toHaveBeenCalled())

      const offices = await service.prisma.electedOffice.count()
      await service.jobs.runSchedule('winOfficeSweep')
      expect(await service.prisma.electedOffice.count()).toBe(offices)
    })

    it('skips a Pro win whose election is over a year old', async () => {
      const oldPro = await createCampaign({
        isPro: true,
        didWin: true,
        details: { electionDate: '2024-11-05' },
      })
      const recentPro = await createCampaign({ isPro: true, didWin: true })

      await service.jobs.runSchedule('winOfficeSweep')

      expect(await officesFor(oldPro.id)).toHaveLength(0)
      expect(await officesFor(recentPro.id)).toHaveLength(1)
    })

    it('skips an old win whose campaign cancelled Pro, like a Pro one', async () => {
      const oldLapsed = await createCampaign({
        isPro: false,
        didWin: true,
        details: {
          electionDate: '2024-11-05',
          isProUpdatedAt: 1_700_000_000_000,
          subscriptionId: null,
        },
      })
      const oldNeverPro = await createCampaign({
        isPro: false,
        didWin: true,
        details: { electionDate: '2024-11-05', subscriptionId: null },
      })

      await service.jobs.runSchedule('winOfficeSweep')

      expect(await officesFor(oldLapsed.id)).toHaveLength(0)
      expect(await officesFor(oldNeverPro.id)).toHaveLength(1)
    })

    it('creates the other offices when one fails, and dead-letters that one', async () => {
      const failing = await createCampaign({ didWin: true })
      const other = await createCampaign({ didWin: true })
      const winOffices = service.app.get(WinOfficeService)
      const ensureForWin = winOffices.ensureForWin.bind(winOffices)
      const spy = vi
        .spyOn(winOffices, 'ensureForWin')
        .mockImplementation(async (campaignId, source) => {
          if (campaignId === failing.id) throw new Error('HubSpot down')
          return ensureForWin(campaignId, source)
        })

      const { deadLetters } = await service.jobs.runSchedule('winOfficeSweep', {
        allowDeadLetters: true,
      })

      expect(deadLetters).toEqual([
        {
          name: 'winOfficeSync',
          data: { campaignId: failing.id },
          error: 'HubSpot down',
        },
      ])
      expect(await officesFor(failing.id)).toHaveLength(0)
      expect(await officesFor(other.id)).toHaveLength(1)
      spy.mockRestore()
    })

    it('removes a dormant office whose win the pipeline withdrew', async () => {
      await saveMine({ wonGeneral: true })
      await service.prisma.campaign.update({
        where: { id: campaign.id },
        data: { didWin: false },
      })

      await service.jobs.runSchedule('winOfficeSweep')

      expect(await officesFor(campaign.id)).toHaveLength(0)
    })
  })

  describe('prepared offices', () => {
    const DAYS_10_AGO = format(subDays(new Date(), 10), 'yyyy-MM-dd')
    const DAYS_45_AGO = format(subDays(new Date(), 45), 'yyyy-MM-dd')

    // A campaign that was ever Pro and reached its election date with no
    // result on record.
    const createEverProCampaign = async (
      data: Partial<Prisma.CampaignUncheckedCreateInput> = {},
    ) =>
      createCampaign({
        isPro: true,
        details: { electionDate: DAYS_10_AGO, party: 'Green Party' },
        ...data,
      })

    const authorizeBackfill = () => {
      vi.spyOn(
        service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
        'verifyM2MToken',
      ).mockResolvedValue({ id: 'mt_test', subject: 'mch_gp_admin' })
      return { headers: { Authorization: 'Bearer mt_test' } }
    }

    // Turns the office-holder sync on, so the test can see whether a write
    // reaches HubSpot.
    const stubOfficeHolderSync = () => {
      vi.stubEnv('HUBSPOT_OFFICE_HOLDER_SYNC_ENABLED', 'true')
      vi.stubEnv('HUBSPOT_OFFICE_HOLDER_OBJECT_TYPE_ID', '2-66323754')
      vi.stubEnv('HUBSPOT_OFFICE_HOLDER_CONTACT_ASSOCIATION_TYPE_ID', '68')
      vi.stubEnv('HUBSPOT_OFFICE_HOLDER_COMPANY_ASSOCIATION_TYPE_ID', '71')
      const hubspot = service.app.get(HubspotService)
      vi.spyOn(hubspot, 'isConfigured', 'get').mockReturnValue(true)
      const upsert = vi
        .fn()
        .mockResolvedValue({ results: [{ id: 'oh-1', _new: true }] })
      vi.spyOn(hubspot, 'client', 'get').mockReturnValue({
        crm: {
          objects: { batchApi: { upsert } },
          associations: { v4: { batchApi: { create: vi.fn() } } },
        },
      } as never)
      return upsert
    }

    afterEach(() => {
      vi.unstubAllEnvs()
    })

    // The schedule and the ordinances, but not community issues: their run
    // completion emails the holder "your issues are ready", and a campaign
    // with no result yet may have lost.
    it('prepares an office 10 days after an ever-Pro campaign election, and runs the schedule and ordinances but not community issues', async () => {
      const everPro = await createEverProCampaign()

      await service.jobs.runSchedule('winOfficeSweep')

      const [office, ...rest] = await officesFor(everPro.id)
      expect(rest).toHaveLength(0)
      expect(office).toMatchObject({
        winSource: 'pending',
        onboardingCompletedAt: null,
        onboardingStep: 'confirm',
        party: 'independent',
        campaignId: everPro.id,
      })
      const org = await service.prisma.organization.findUniqueOrThrow({
        where: { slug: office!.organizationSlug },
      })
      expect(org.customPositionName).toBe('Mayor')
      expect(scheduleDispatch).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: office!.id }),
      )
      expect(ordinanceDispatch).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: office!.id }),
      )
      expect(communityIssueDispatch).not.toHaveBeenCalled()
      // The schedule run completion chains no briefing for an unpledged
      // office, so no other run follows the dispatch.
      expect(
        await service.prisma.agentRun.count({
          where: {
            organizationSlug: office!.organizationSlug,
            agentName: 'meeting_briefing',
          },
        }),
      ).toBe(0)
    })

    it('retries prepared research and requires an explicit backfill for an older win', async () => {
      vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', 'false')
      const pending = await createEverProCampaign()
      const olderPrepared = await createEverProCampaign()
      const winner = await createEverProCampaign({
        didWin: true,
        details: { electionDate: DAYS_45_AGO, party: 'Green Party' },
      })
      const oldWinner = await createEverProCampaign({ didWin: true })
      await service.jobs.runSchedule('winOfficeSweep')
      const [preparedOffice] = await officesFor(pending.id)
      const [wonOffice] = await officesFor(winner.id)
      const [backfillOffice] = await officesFor(olderPrepared.id)
      const [oldOffice] = await officesFor(oldWinner.id)
      await service.prisma.campaign.update({
        where: { id: olderPrepared.id },
        data: { details: { electionDate: DAYS_45_AGO } },
      })
      await service.prisma.campaign.update({
        where: { id: oldWinner.id },
        data: { details: { electionDate: '2024-11-05' } },
      })
      scheduleDispatch.mockClear()
      vi.stubEnv('MEETINGS_AUTOMATION_ENABLED', 'true')
      vi.spyOn(
        service.app.get(OrganizationsService),
        'resolveServeContext',
      ).mockResolvedValue({
        positionName: 'Maplewood City Council',
        state: 'MN',
      })
      const hearingUrl = 'https://news.example.com/hearing'
      vi.spyOn(
        service.app.get(WebGroundedCompletionService),
        'research',
      ).mockResolvedValue({
        text: 'search results',
        sourceUrls: new Set([hearingUrl]),
        citations: [{ url: hearingUrl, label: 'news.example.com' }],
      })
      const generate = vi
        .spyOn(service.app.get(LlmService), 'jsonCompletion')
        .mockRejectedValueOnce(new Error('Web research unavailable'))
        .mockResolvedValue({
          object: {
            issues: [
              {
                title: 'Route 3 apartment proposal',
                summary: 'Residents attended a hearing on the proposal.',
                category: 'housing_and_development',
                priority: 'high',
                first_win: 'months',
                recap_line: 'the Route 3 proposal',
                sources: [
                  {
                    name: 'Hearing coverage',
                    url: hearingUrl,
                  },
                ],
              },
            ],
          },
          tokens: 10,
          inputTokens: 5,
          outputTokens: 5,
          model: WEB_RESEARCH_MODEL,
        })

      await service.jobs.runSchedule('winOfficeSweep')
      expect(scheduleDispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ id: wonOffice!.id }),
      )
      expect(generate).toHaveBeenCalledTimes(2)

      const path = '/v1/admin/elected-office/welcome-research/backfill'
      const request = { electionDate: DAYS_45_AGO, cohort: 'confirmed' }
      expect((await service.client.post(path, request)).status).toBe(403)
      const machine = authorizeBackfill()
      const preview = await service.client.post(path, request, machine)
      expect(preview.status).toBe(200)
      expect(preview.data).toEqual({ matched: 1, dryRun: true })
      await service.jobs.settle()
      expect(generate).toHaveBeenCalledTimes(2)

      const applied = await service.client.post(
        path,
        { ...request, dryRun: false },
        machine,
      )
      expect(applied.status).toBe(200)
      expect(applied.data).toEqual({ matched: 1, dryRun: false })
      const preparedBackfill = await service.client.post(
        path,
        { ...request, cohort: 'prepared', dryRun: false },
        machine,
      )
      expect(preparedBackfill.status).toBe(200)
      expect(preparedBackfill.data).toEqual({ matched: 1, dryRun: false })
      await service.jobs.settle()

      for (const office of [preparedOffice!, wonOffice!, backfillOffice!]) {
        expect(scheduleDispatch).toHaveBeenCalledWith(
          expect.objectContaining({ id: office.id }),
        )
        const issues = await service.prisma.communityIssue.findMany({
          where: { organizationSlug: office.organizationSlug },
        })
        expect(issues).toEqual([
          expect.objectContaining({
            list: 'top_community',
            title: 'Route 3 apartment proposal',
            lastRefreshedRunId: null,
          }),
        ])
      }
      expect(generate).toHaveBeenCalledTimes(4)
      expect((await officesFor(olderPrepared.id))[0]?.winSource).toBe('pending')
      expect(scheduleDispatch).not.toHaveBeenCalledWith(
        expect.objectContaining({ id: oldOffice!.id }),
      )
      expect(communityIssueDispatch).not.toHaveBeenCalled()
      expect(await officesFor(pending.id)).toHaveLength(1)
      expect(await officesFor(winner.id)).toHaveLength(1)
    })

    it('previews a manual backfill only after 30 days and through 12 months', async () => {
      const [dates] = await service.prisma.$queryRaw<
        {
          day30: string
          day31: string
          year: string
          beforeYear: string
        }[]
      >`WITH utc AS (SELECT (now() AT TIME ZONE 'UTC')::date AS today)
        SELECT (today - 30)::text AS "day30",
          (today - 31)::text AS "day31",
          (today - INTERVAL '12 months')::date::text AS year,
          (today - INTERVAL '12 months' - INTERVAL '1 day')::date::text AS "beforeYear"
        FROM utc`
      const cases = [
        [dates!.day30, 0],
        [dates!.day31, 1],
        [dates!.year, 1],
        [dates!.beforeYear, 0],
      ] as const
      for (const [electionDate] of cases) {
        await createEverProCampaign({ details: { electionDate }, didWin: true })
      }
      const machine = authorizeBackfill()
      for (const [electionDate, matched] of cases) {
        const res = await service.client.post(
          '/v1/admin/elected-office/welcome-research/backfill',
          { electionDate, cohort: 'confirmed' },
          machine,
        )
        expect(res.status).toBe(200)
        expect(res.data).toEqual({ matched, dryRun: true })
      }
    })

    it('does not prepare an office once the prepare window has passed', async () => {
      const old = await createEverProCampaign({
        details: { electionDate: DAYS_45_AGO },
      })

      await service.jobs.runSchedule('winOfficeSweep')

      expect(await officesFor(old.id)).toHaveLength(0)
      hooks.forEach((hook) => expect(hook).not.toHaveBeenCalled())
    })

    it('does not prepare an office for a never-Pro campaign or one still to be decided', async () => {
      const neverPro = await createCampaign({
        details: { electionDate: DAYS_10_AGO },
      })
      const future = await createEverProCampaign({
        details: { electionDate: NEXT_ELECTION },
      })

      await service.jobs.runSchedule('winOfficeSweep')

      expect(await officesFor(neverPro.id)).toHaveLength(0)
      expect(await officesFor(future.id)).toHaveLength(0)
    })

    it('syncs no HubSpot Office Holder record for a prepared office', async () => {
      const upsert = stubOfficeHolderSync()
      const everPro = await createEverProCampaign()

      await service.jobs.runSchedule('winOfficeSweep')

      expect(await officesFor(everPro.id)).toHaveLength(1)
      expect(upsert).not.toHaveBeenCalled()
    })

    it('turns the prepared office into the win’s, and syncs it, when the result lands', async () => {
      const upsert = stubOfficeHolderSync()
      const everPro = await createEverProCampaign()
      await service.jobs.runSchedule('winOfficeSweep')
      const [prepared] = await officesFor(everPro.id)

      await service.prisma.campaign.update({
        where: { id: everPro.id },
        data: { didWin: true },
      })
      await service.jobs.runSchedule('winOfficeSweep')

      const [office, ...rest] = await officesFor(everPro.id)
      expect(rest).toHaveLength(0)
      expect(office).toMatchObject({
        id: prepared!.id,
        winSource: 'ddhq',
        onboardingCompletedAt: null,
      })
      expect(upsert).toHaveBeenCalledExactlyOnceWith(
        '2-66323754',
        expect.objectContaining({
          inputs: [
            expect.objectContaining({
              id: prepared!.id,
              idProperty: 'gp_api_elected_office_id',
              properties: expect.objectContaining({
                position_name: 'Mayor',
                status: 'elected',
              }) as Record<string, string>,
            }),
          ],
        }),
      )
    })

    it('adopts the prepared office when a staff member records the win', async () => {
      const everPro = await createEverProCampaign()
      await service.jobs.runSchedule('winOfficeSweep')
      const [prepared] = await officesFor(everPro.id)
      vi.spyOn(
        service.app.get<AuthProvider>(AUTH_PROVIDER_TOKEN),
        'verifyM2MToken',
      ).mockResolvedValue({ id: 'mt_test', subject: 'mch_gp_admin' })

      await service.client.put(
        `/v1/campaigns/${everPro.id}`,
        { didWin: true },
        { headers: { Authorization: 'Bearer mt_test' } },
      )

      const [office, ...rest] = await officesFor(everPro.id)
      expect(rest).toHaveLength(0)
      expect(office).toMatchObject({ id: prepared!.id, winSource: 'staff' })
    })

    it('adopts the prepared office when the candidate says they won in the app', async () => {
      const everPro = await createEverProCampaign()
      await service.jobs.runSchedule('winOfficeSweep')
      const [prepared] = await officesFor(everPro.id)

      const handoff = await service.client.post(
        '/v1/elected-office',
        { onboardingStep: 'confirm' },
        { headers: { 'x-organization-slug': everPro.organizationSlug } },
      )
      await saveMine({ wonGeneral: true }, everPro.organizationSlug)

      expect(handoff.status).toBe(200)
      expect(handoff.data).toMatchObject({ id: prepared!.id })
      const [office, ...rest] = await officesFor(everPro.id)
      expect(rest).toHaveLength(0)
      expect(office).toMatchObject({
        id: prepared!.id,
        winSource: 'self_reported',
        onboardingCompletedAt: null,
      })
    })

    it('deletes the prepared office when the result is a loss', async () => {
      const everPro = await createEverProCampaign()
      await service.jobs.runSchedule('winOfficeSweep')
      const [prepared] = await officesFor(everPro.id)
      expect(prepared).toBeDefined()

      await service.prisma.campaign.update({
        where: { id: everPro.id },
        data: { didWin: false },
      })
      await service.jobs.runSchedule('winOfficeSweep')

      expect(await officesFor(everPro.id)).toHaveLength(0)
      expect(
        await service.prisma.organization.findUnique({
          where: { slug: prepared!.organizationSlug },
        }),
      ).toBeNull()
    })

    it('leaves a prepared office alone while there is still no result', async () => {
      const everPro = await createEverProCampaign()
      await service.jobs.runSchedule('winOfficeSweep')
      const [prepared] = await officesFor(everPro.id)

      await service.jobs.runSchedule('winOfficeSweep')
      await service.jobs.runSchedule('winOfficeSweep')

      const offices = await officesFor(everPro.id)
      expect(offices.map((o) => o.id)).toEqual([prepared!.id])
      expect(offices[0]?.winSource).toBe('pending')
    })

    // The org picker drives the active org and the `eo-` cookie, so a prepared
    // office must not be in it. /mine still reports the office (flagged) so
    // Serve onboarding can send its holder to report the result.
    it('reports the prepared office as prepared, and leaves it out of the org list', async () => {
      const everPro = await createEverProCampaign()
      await service.jobs.runSchedule('winOfficeSweep')
      const [prepared] = await officesFor(everPro.id)

      const mine = await service.client.get('/v1/elected-office/mine')
      expect(mine.status).toBe(200)
      expect(mine.data).toEqual([
        expect.objectContaining({ id: prepared!.id, prepared: true }),
      ])

      const orgs = await service.client.get('/v1/organizations')
      const slugs = (orgs.data.organizations as { slug: string }[]).map(
        ({ slug }) => slug,
      )
      expect(slugs).toContain(orgSlug)
      expect(slugs).not.toContain(prepared!.organizationSlug)
    })

    // The Bugbot finding's path: onboarding opens the prepared office, records
    // the win on it, and onboarding then resumes the same office.
    it('opens the same office for onboarding once the win is recorded, with no second one', async () => {
      const everPro = await createEverProCampaign()
      await service.jobs.runSchedule('winOfficeSweep')
      const [prepared] = await officesFor(everPro.id)
      const mineBefore = await service.client.get('/v1/elected-office/mine')
      expect(mineBefore.data).toEqual([
        expect.objectContaining({ id: prepared!.id, prepared: true }),
      ])

      await saveMine({ wonGeneral: true }, everPro.organizationSlug)

      const mineAfter = await service.client.get('/v1/elected-office/mine')
      expect(mineAfter.data).toEqual([
        expect.objectContaining({
          id: prepared!.id,
          prepared: false,
          onboardingCompletedAt: null,
        }),
      ])
      expect(await officesFor(everPro.id)).toHaveLength(1)
    })

    it('refuses the pledge on a prepared office', async () => {
      const everPro = await createEverProCampaign()
      await service.jobs.runSchedule('winOfficeSweep')
      const [prepared] = await officesFor(everPro.id)

      const res = await service.client.put(
        `/v1/elected-office/${prepared!.id}`,
        {
          termStartDate: '2026-01-01',
          termEndDate: '2029-01-01',
          onboardingCompletedAt: new Date().toISOString(),
        },
      )

      expect(res.status).toBe(409)
      const [office] = await officesFor(everPro.id)
      expect(office?.onboardingCompletedAt).toBeNull()
      expect(office?.winSource).toBe('pending')
    })

    it('lets the holder supply term dates on a prepared office without pledging it', async () => {
      const everPro = await createEverProCampaign()
      await service.jobs.runSchedule('winOfficeSweep')
      const [prepared] = await officesFor(everPro.id)

      const res = await service.client.put(
        `/v1/elected-office/${prepared!.id}`,
        { termStartDate: '2026-01-01', termEndDate: '2029-01-01' },
      )

      expect(res.status).toBe(200)
      const [office] = await officesFor(everPro.id)
      expect(office?.winSource).toBe('pending')
      expect(office?.onboardingCompletedAt).toBeNull()
    })
  })
})
