import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '@/agents/tools/tool'
import { AnalyticsService } from '@/analytics/analytics.service'
import { PrismaService } from '@/prisma/prisma.service'
import { UsersService } from '@/users/services/users.service'
import { DomainsService } from '@/websites/services/domains.service'
import { WebsitesService } from '@/websites/services/websites.service'
import { DomainSource, DomainStatus, WebsiteStatus } from '@/generated/prisma'
import { ComplianceStateService } from '../services/complianceState.service'
import { PeerlyCvRejectionException } from '@/vendors/peerly/utils/peerlyCvRejection.util'
import {
  CampaignTcrComplianceService,
  ComplianceSubmissionInProgressException,
  IncompleteComplianceProfileException,
  smsComplianceCutoffException,
} from '../services/campaignTcrCompliance.service'
import { CvPreSubmissionValidationException } from '../utils/cvPreSubmissionValidation.util'
import {
  complianceSetupTools,
  purchaseDomain,
  publishWebsite,
  readComplianceState,
  readWebsite,
  searchDomains,
  submitToPeerly,
  verifyWebsiteLive,
} from './complianceSetup.tools'

const ORG = 'org-1'
const TCR_ID = 'ckx000000000000000000001'
const RUN_INPUT = {
  organizationSlug: ORG,
  campaignId: 7,
  tcrComplianceId: TCR_ID,
  candidateLastName: 'Doe',
  electionDate: '2026-11-03',
  domainBudgetCapUsd: 10,
  resumeAttempts: 0,
}

const campaign = { id: 7, organizationSlug: ORG, userId: 11 }
const user = { id: 11, firstName: 'Jane', lastName: 'Doe' }

type Fn = ReturnType<typeof vi.fn>

type ContextOptions = {
  run?: { input: unknown; organizationSlug: string } | null
  tcrComplianceId?: string | null
  campaignFound?: boolean
  userFound?: boolean
  state?: Record<string, unknown>
  website?: unknown
  search?: Fn
  purchase?: Fn
  publish?: Fn
  verify?: Fn
  submit?: Fn
  track?: Fn
}

const toolContext = (options: ContextOptions = {}): ToolContext => {
  const prisma = {
    agentRun: {
      findUnique: vi
        .fn()
        .mockResolvedValue(
          options.run === undefined
            ? { input: RUN_INPUT, organizationSlug: ORG }
            : options.run,
        ),
    },
    tcrCompliance: {
      findUnique: vi
        .fn()
        .mockResolvedValue(
          options.tcrComplianceId === null
            ? null
            : { id: options.tcrComplianceId ?? TCR_ID },
        ),
    },
    campaign: {
      findFirst: vi
        .fn()
        .mockResolvedValue(options.campaignFound === false ? null : campaign),
    },
  }
  const users = {
    findByCampaign: vi
      .fn()
      .mockResolvedValue(options.userFound === false ? null : user),
  }
  const websites = {
    logger: { error: vi.fn() },
    client: {
      website: {
        findUnique: vi.fn().mockResolvedValue(options.website ?? null),
      },
    },
    publishForCompliance: options.publish ?? vi.fn(),
    verifyLive: options.verify ?? vi.fn(),
  }
  const domains = {
    searchDomainsForCampaign: options.search ?? vi.fn(),
    purchaseDomainForCampaign: options.purchase ?? vi.fn(),
  }
  const tcr = { submitToPeerlyForAgent: options.submit ?? vi.fn() }
  const state = {
    findStateForCampaign: vi.fn().mockResolvedValue(options.state),
  }

  const providers = new Map<unknown, unknown>([
    [PrismaService, prisma],
    [UsersService, users],
    [WebsitesService, websites],
    [DomainsService, domains],
    [CampaignTcrComplianceService, tcr],
    [ComplianceStateService, state],
    [AnalyticsService, { track: options.track ?? vi.fn() }],
  ])

  const get = ((type: unknown) =>
    providers.get(type)) as unknown as ToolContext['get']

  return {
    runId: 'run-1',
    stepKey: 'step-1',
    organizationSlug: ORG,
    signal: new AbortController().signal,
    get,
  }
}

describe('complianceSetupTools', () => {
  it('exposes the seven compliance tools', () => {
    expect(Object.keys(complianceSetupTools).sort()).toEqual(
      [
        'purchaseDomain',
        'publishWebsite',
        'readComplianceState',
        'readWebsite',
        'searchDomains',
        'submitToPeerly',
        'verifyWebsiteLive',
      ].sort(),
    )
  })

  it('refuses a run whose input belongs to another organization', async () => {
    const ctx = toolContext({
      run: { input: RUN_INPUT, organizationSlug: 'x' },
    })
    await expect(readComplianceState.execute({}, ctx)).resolves.toMatchObject({
      status: 'blocked',
      reason: 'unexpected_state',
    })
  })

  it('refuses a run naming a replaced compliance record', async () => {
    const ctx = toolContext({ tcrComplianceId: 'ckx000000000000000000002' })
    await expect(readComplianceState.execute({}, ctx)).resolves.toMatchObject({
      status: 'blocked',
      reason: 'unexpected_state',
    })
  })

  it('projects compliance state to the fields the agent needs', async () => {
    const ctx = toolContext({
      state: {
        stage: 'pending_domain_purchase',
        domain: null,
        websiteId: 3,
        peerlyVerificationId: null,
        internalTestingAt: null,
        cvValidationFailedAt: null,
        cvValidationFailureReasons: ['internal detail'],
        smsCompliance: { window: 'open' },
      },
    })

    const result = await readComplianceState.execute({}, ctx)

    expect(result).toMatchObject({
      status: 'ok',
      data: { stage: 'pending_domain_purchase', websiteId: 3 },
    })
    expect(JSON.stringify(result)).not.toContain('internal detail')
  })

  describe('readWebsite', () => {
    it('returns the status and domain, never the saved content', async () => {
      const ctx = toolContext({
        website: {
          id: 2,
          status: WebsiteStatus.unpublished,
          vanityPath: 'jane-doe',
          domain: { name: 'voteforjane.run', status: DomainStatus.pending },
        },
      })

      const result = await readWebsite.execute({}, ctx)

      expect(result).toMatchObject({
        status: 'ok',
        data: {
          status: WebsiteStatus.unpublished,
          url: 'https://voteforjane.run/',
          domainStatus: DomainStatus.pending,
        },
      })
      expect(result).not.toHaveProperty('data.content')
    })

    it('returns null when the campaign has no website', async () => {
      await expect(
        readWebsite.execute({}, toolContext()),
      ).resolves.toMatchObject({ status: 'ok', data: null })
    })
  })

  describe('searchDomains', () => {
    it('searches the cheap tier once when it finds a candidate', async () => {
      const search = vi.fn().mockResolvedValue({
        candidates: [{ domain: 'voteforjane.run', price: 9 }],
      })
      const ctx = toolContext({ search })

      const result = await searchDomains.execute({}, ctx)

      expect(search).toHaveBeenCalledTimes(1)
      expect(search.mock.calls[0]?.[2]).toBe(10)
      expect(result).toMatchObject({
        status: 'ok',
        data: { cheapest: { domain: 'voteforjane.run', priceUsd: 9 } },
      })
    })

    it('escalates once to the run budget when the cheap tier finds nothing', async () => {
      const search = vi
        .fn()
        .mockResolvedValueOnce({ candidates: [] })
        .mockResolvedValueOnce({
          candidates: [{ domain: 'voteforjane.run', price: 24 }],
        })
      const ctx = toolContext({
        run: {
          input: { ...RUN_INPUT, domainBudgetCapUsd: 25 },
          organizationSlug: ORG,
        },
        search,
      })

      const result = await searchDomains.execute({}, ctx)

      expect(search.mock.calls.map((call) => call[2])).toEqual([10, 25])
      expect(result).toMatchObject({
        status: 'ok',
        data: { capsTriedUsd: [10, 25] },
      })
    })

    it('does not escalate when the run budget is the cheap tier', async () => {
      const search = vi.fn().mockResolvedValue({ candidates: [] })
      const ctx = toolContext({ search })

      await expect(searchDomains.execute({}, ctx)).resolves.toMatchObject({
        status: 'blocked',
        reason: 'budget_exceeded',
      })
      expect(search).toHaveBeenCalledTimes(1)
    })

    it('treats an incomplete availability check as retryable', async () => {
      const search = vi
        .fn()
        .mockRejectedValue(new BadGatewayException('checks could not complete'))
      const ctx = toolContext({ search })

      await expect(searchDomains.execute({}, ctx)).resolves.toMatchObject({
        status: 'wait',
        reason: 'transient',
      })
    })
  })

  describe('purchaseDomain', () => {
    const purchased = {
      domain: {
        id: 1,
        name: 'voteforjane.run',
        status: DomainStatus.submitted,
        price: 9,
      },
      website: {
        id: 2,
        vanityPath: 'jane',
        status: WebsiteStatus.unpublished,
        campaignId: 7,
      },
      alreadyExisted: false,
      message: 'Domain registration submitted',
    }

    it('caps at the tier the search quoted the name under', async () => {
      const purchase = vi.fn().mockResolvedValue(purchased)
      const ctx = toolContext({ purchase })

      await purchaseDomain.execute(
        { domain: 'voteforjane.run', quotedPriceUsd: 9 },
        ctx,
      )

      expect(purchase).toHaveBeenCalledWith(
        expect.objectContaining({ id: 7 }),
        'voteforjane.run',
        10,
        DomainSource.agentic,
      )
    })

    it('caps at the run budget for a name quoted above the cheap tier', async () => {
      const purchase = vi.fn().mockResolvedValue(purchased)
      const ctx = toolContext({
        run: {
          input: { ...RUN_INPUT, domainBudgetCapUsd: 25 },
          organizationSlug: ORG,
        },
        purchase,
      })

      await purchaseDomain.execute(
        { domain: 'voteforjane.run', quotedPriceUsd: 24 },
        ctx,
      )

      expect(purchase.mock.calls[0]?.[2]).toBe(25)
    })

    it('never spends past the run budget, whatever price it is handed', async () => {
      const purchase = vi.fn().mockResolvedValue(purchased)
      const ctx = toolContext({ purchase })

      await purchaseDomain.execute(
        { domain: 'voteforjane.run', quotedPriceUsd: 90 },
        ctx,
      )

      expect(purchase.mock.calls[0]?.[2]).toBe(10)
    })

    it('reports an in-progress purchase as a conflict', async () => {
      const ctx = toolContext({
        purchase: vi
          .fn()
          .mockRejectedValue(
            new ConflictException('Domain is no longer available'),
          ),
      })

      await expect(
        purchaseDomain.execute(
          { domain: 'voteforjane.run', quotedPriceUsd: 9 },
          ctx,
        ),
      ).resolves.toMatchObject({ status: 'conflict' })
    })

    it('reports a registrar refusal as terminal', async () => {
      const ctx = toolContext({
        purchase: vi.fn().mockRejectedValue(
          new ConflictException({
            message: 'registrar refused',
            errorCode: 'DOMAIN_REGISTRAR_ORDER_REJECTED',
          }),
        ),
      })

      await expect(
        purchaseDomain.execute(
          { domain: 'voteforjane.run', quotedPriceUsd: 9 },
          ctx,
        ),
      ).resolves.toMatchObject({
        status: 'blocked',
        reason: 'domain_purchase_rejected',
      })
    })
  })

  describe('publishWebsite', () => {
    it('reports a profile the publish gate refuses as profile_incomplete', async () => {
      const ctx = toolContext({
        publish: vi
          .fn()
          .mockRejectedValue(
            new BadRequestException(
              'Website content is missing required fields for publishing: about.bio',
            ),
          ),
      })

      await expect(publishWebsite.execute({}, ctx)).resolves.toMatchObject({
        status: 'blocked',
        reason: 'profile_incomplete',
      })
    })

    it('reports a domain that is not publishable yet as unexpected_state', async () => {
      const ctx = toolContext({
        publish: vi
          .fn()
          .mockRejectedValue(
            new BadRequestException(
              'Cannot publish: attached domain is in status "pending".',
            ),
          ),
      })

      await expect(publishWebsite.execute({}, ctx)).resolves.toMatchObject({
        status: 'blocked',
        reason: 'unexpected_state',
      })
    })

    it('tracks the first publish and reports the site as freshly published', async () => {
      const track = vi.fn()
      const ctx = toolContext({
        track,
        publish: vi.fn().mockResolvedValue({
          id: 2,
          status: WebsiteStatus.published,
          vanityPath: 'jane-doe',
          publishedNow: true,
          firstPublish: true,
          domain: { name: 'voteforjane.run', status: DomainStatus.submitted },
        }),
      })

      await expect(publishWebsite.execute({}, ctx)).resolves.toMatchObject({
        status: 'ok',
        data: { url: 'https://voteforjane.run/', alreadyPublished: false },
      })
      expect(track).toHaveBeenCalledTimes(1)
    })

    it('leaves analytics alone for an already-published site', async () => {
      const track = vi.fn()
      const ctx = toolContext({
        track,
        publish: vi.fn().mockResolvedValue({
          id: 2,
          status: WebsiteStatus.published,
          vanityPath: 'jane-doe',
          publishedNow: false,
          firstPublish: false,
          domain: { name: 'voteforjane.run', status: DomainStatus.submitted },
        }),
      })

      await expect(publishWebsite.execute({}, ctx)).resolves.toMatchObject({
        status: 'ok',
        data: { alreadyPublished: true },
      })
      expect(track).not.toHaveBeenCalled()
    })
  })

  describe('verifyWebsiteLive', () => {
    const failed = {
      url: 'https://voteforjane.run/',
      verified: false,
      checks: {
        http_200: false,
        has_privacy_policy: false,
        has_terms: false,
        has_candidate_identity: false,
      },
    }

    it.each([
      ['unreachable', { status: 'wait', reason: 'dns_propagation' }],
      ['not_live', { status: 'wait', reason: 'vercel_verification' }],
      [
        'content_missing',
        { status: 'blocked', reason: 'website_verification_failed' },
      ],
      [
        'redirect_loop',
        { status: 'blocked', reason: 'website_verification_failed' },
      ],
    ])('maps reason %s', async (reason, expected) => {
      const ctx = toolContext({
        verify: vi.fn().mockResolvedValue({ ...failed, reason }),
      })

      await expect(verifyWebsiteLive.execute({}, ctx)).resolves.toMatchObject(
        expected,
      )
    })

    it('returns the verified payload', async () => {
      const ctx = toolContext({
        verify: vi.fn().mockResolvedValue({
          ...failed,
          verified: true,
          reason: null,
          checks: {
            http_200: true,
            has_privacy_policy: true,
            has_terms: true,
            has_candidate_identity: true,
          },
        }),
      })

      await expect(verifyWebsiteLive.execute({}, ctx)).resolves.toMatchObject({
        status: 'ok',
        data: { verified: true },
      })
    })
  })

  describe('submitToPeerly', () => {
    it('returns the identity a successful submission produced', async () => {
      const ctx = toolContext({
        submit: vi.fn().mockResolvedValue({
          tcrComplianceId: TCR_ID,
          peerlyIdentityId: 'peerly-1',
          stage: 'awaiting_pin',
        }),
      })

      await expect(submitToPeerly.execute({}, ctx)).resolves.toMatchObject({
        status: 'ok',
        data: { peerlyIdentityId: 'peerly-1', stage: 'awaiting_pin' },
      })
    })

    it('reports a filing hold with its reasons', async () => {
      const ctx = toolContext({
        submit: vi
          .fn()
          .mockRejectedValue(
            new CvPreSubmissionValidationException(['filing url is junk']),
          ),
      })

      await expect(submitToPeerly.execute({}, ctx)).resolves.toMatchObject({
        status: 'blocked',
        reason: 'filing_review_hold',
        detail: 'filing url is junk',
      })
    })

    it('reports an in-flight submission as a conflict', async () => {
      const ctx = toolContext({
        submit: vi
          .fn()
          .mockRejectedValue(
            new ComplianceSubmissionInProgressException(
              'Registration is already running',
            ),
          ),
      })

      await expect(submitToPeerly.execute({}, ctx)).resolves.toMatchObject({
        status: 'conflict',
      })
    })

    it('reports a Peerly client rejection as terminal', async () => {
      const ctx = toolContext({
        submit: vi
          .fn()
          .mockRejectedValue(
            new PeerlyCvRejectionException('CampaignVerify rejected'),
          ),
      })

      await expect(submitToPeerly.execute({}, ctx)).resolves.toMatchObject({
        status: 'blocked',
        reason: 'peerly_rejection',
      })
    })

    it.each([
      smsComplianceCutoffException(),
      new ConflictException(
        'P2P submission is not available for test organizations',
      ),
      new BadRequestException('FEC Committee ID is required'),
    ])(
      'does not report a local precheck as a Peerly rejection',
      async (error) => {
        const ctx = toolContext({ submit: vi.fn().mockRejectedValue(error) })
        await expect(submitToPeerly.execute({}, ctx)).resolves.toMatchObject({
          status: 'blocked',
          reason: 'unexpected_state',
        })
      },
    )

    it('reports incomplete website content without reading error wording', async () => {
      const ctx = toolContext({
        submit: vi
          .fn()
          .mockRejectedValue(new IncompleteComplianceProfileException()),
      })
      await expect(submitToPeerly.execute({}, ctx)).resolves.toMatchObject({
        status: 'blocked',
        reason: 'profile_incomplete',
      })
    })

    it('waits on a billing hold', async () => {
      const ctx = toolContext({
        submit: vi
          .fn()
          .mockRejectedValue(
            new ServiceUnavailableException('billing on hold'),
          ),
      })

      await expect(submitToPeerly.execute({}, ctx)).resolves.toMatchObject({
        status: 'wait',
        reason: 'transient',
      })
    })
  })
})
