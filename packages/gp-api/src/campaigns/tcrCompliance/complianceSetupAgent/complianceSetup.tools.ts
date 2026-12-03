import { HttpException } from '@nestjs/common'
import { shuffle } from 'es-toolkit'
import { defineTool, type ToolContext } from '@/agents/tools/tool'
import { AnalyticsService } from '@/analytics/analytics.service'
import { PrismaService } from '@/prisma/prisma.service'
import { UsersService } from '@/users/services/users.service'
import { EVENTS } from '@/vendors/segment/segment.types'
import { DomainsService } from '@/websites/services/domains.service'
import { WebsitesService } from '@/websites/services/websites.service'
import { DomainSource } from '@/generated/prisma'
import type { Campaign, User } from '@/generated/prisma'
import { SearchDomainsBodySchema } from '@/websites/schemas/SearchDomains.schema'
import { PurchaseDomainBodySchema } from '@/websites/schemas/PurchaseDomain.schema'
import { ComplianceStateService } from '../services/complianceState.service'
import { PeerlyCvRejectionException } from '@/vendors/peerly/utils/peerlyCvRejection.util'
import {
  CampaignTcrComplianceService,
  ComplianceSubmissionInProgressException,
  IncompleteComplianceProfileException,
} from '../services/campaignTcrCompliance.service'
import { CvPreSubmissionValidationException } from '../utils/cvPreSubmissionValidation.util'
import {
  type ComplianceSetupInput,
  ComplianceSetupInputSchema,
} from './complianceSetup.schema'
import { complianceSetupToolDefinitions } from './complianceSetup.toolDefinitions'

const DOMAIN_PATTERNS = [
  'vote-(4|for)-{last_name}-{month_abbreviation}-{yyyy}',
  'vote(4|for){last_name}{month_abbreviation}{yyyy}',
  'vote-{last_name}-{month_abbreviation}-{yyyy}',
  'vote{last_name}{month_abbreviation}{yyyy}',
]

const CHEAP_DOMAIN_CAP_USD = 10

export type ComplianceToolResult<T> =
  | { status: 'ok'; data: T }
  | { status: 'conflict'; detail: string }
  | { status: 'wait'; reason: WaitReason; detail: string }
  | { status: 'blocked'; reason: BlockedReason; detail: string }

type WaitReason = 'dns_propagation' | 'vercel_verification' | 'transient'

type BlockedReason =
  | 'unexpected_state'
  | 'budget_exceeded'
  | 'domain_purchase_rejected'
  | 'profile_incomplete'
  | 'website_verification_failed'
  | 'filing_review_hold'
  | 'peerly_rejection'

type RunCampaign = Campaign & { user: User }

const wait = (
  reason: WaitReason,
  detail = '',
): ComplianceToolResult<never> => ({
  status: 'wait',
  reason,
  detail,
})

const block = (
  reason: BlockedReason,
  detail = '',
): ComplianceToolResult<never> => ({ status: 'blocked', reason, detail })

const conflict = (detail = ''): ComplianceToolResult<never> => ({
  status: 'conflict',
  detail,
})

const isTransient = (status: number) => status >= 500 || status === 429

const detailOf = (error: Error) => error.message || error.name

const errorCodeOf = (error: HttpException) => {
  const response = error.getResponse()
  if (typeof response !== 'object' || response === null) return null
  if (!('errorCode' in response) || typeof response.errorCode !== 'string') {
    return null
  }
  return response.errorCode
}

// A vendor fault is the only retryable class, so it is the only one that gets
// a `wait`. A 409 is a state conflict the caller must reread; every other
// client error is the verdict named by the caller.
const mapHttpError = (
  error: HttpException,
  clientReason: BlockedReason,
): ComplianceToolResult<never> => {
  if (isTransient(error.getStatus())) return wait('transient', detailOf(error))
  if (error.getStatus() === 409) return conflict(detailOf(error))
  return block(clientReason, detailOf(error))
}

// The publish gate and the domain-status rule are both 400s on the same call,
// and only the first is the candidate's profile being incomplete.
const publishBlockedReason = (error: HttpException): BlockedReason =>
  /missing required fields|no first or last name/.test(detailOf(error))
    ? 'profile_incomplete'
    : 'unexpected_state'

type RunContext = {
  input: ComplianceSetupInput
  campaign: RunCampaign
}

// Campaign, owner, budget and the compliance record all come from the run's
// persisted input, read by run id and never from the model. The record match is
// checked for every tool so a stale run cannot act on a replaced filing.
const resolveRunContext = async (
  ctx: ToolContext,
): Promise<RunContext | null> => {
  const prisma = ctx.get(PrismaService)
  const run = await prisma.agentRun.findUnique({
    where: { id: ctx.runId },
    select: { input: true, organizationSlug: true },
  })
  if (!run || run.organizationSlug !== ctx.organizationSlug) return null

  const parsed = ComplianceSetupInputSchema.safeParse(run.input)
  if (!parsed.success) return null

  const tcrCompliance = await prisma.tcrCompliance.findUnique({
    where: { campaignId: parsed.data.campaignId },
    select: { id: true },
  })
  if (tcrCompliance?.id !== parsed.data.tcrComplianceId) return null

  const campaign = await prisma.campaign.findFirst({
    where: {
      id: parsed.data.campaignId,
      organizationSlug: ctx.organizationSlug,
    },
  })
  if (!campaign) return null

  const user = await ctx.get(UsersService).findByCampaign(campaign)
  if (!user) return null

  return { input: parsed.data, campaign: { ...campaign, user } }
}

const domainUrl = (name: string | null | undefined) =>
  name ? `https://${name}/` : null

export const readComplianceState = defineTool({
  ...complianceSetupToolDefinitions.readComplianceState,
  execute: async (_input, ctx) => {
    const context = await resolveRunContext(ctx)
    if (!context) return block('unexpected_state', 'run context unavailable')

    const state = await ctx
      .get(ComplianceStateService)
      .findStateForCampaign(context.campaign.id)
    return {
      status: 'ok',
      data: {
        stage: state.stage,
        domain: state.domain,
        websiteId: state.websiteId,
        peerlyVerificationId: state.peerlyVerificationId,
        internalTestingAt: state.internalTestingAt,
        cvValidationFailedAt: state.cvValidationFailedAt,
        smsCompliance: state.smsCompliance,
      },
    }
  },
})

export const readWebsite = defineTool({
  ...complianceSetupToolDefinitions.readWebsite,
  execute: async (_input, ctx) => {
    const context = await resolveRunContext(ctx)
    if (!context) return block('unexpected_state', 'run context unavailable')

    // The raw client, not the base's passthrough, so `select` narrows.
    const website = await ctx.get(WebsitesService).client.website.findUnique({
      where: { campaignId: context.campaign.id },
      select: {
        id: true,
        status: true,
        vanityPath: true,
        domain: { select: { name: true, status: true } },
      },
    })

    return {
      status: 'ok',
      data: website
        ? {
            id: website.id,
            status: website.status,
            vanityPath: website.vanityPath,
            url: domainUrl(website.domain?.name),
            domainName: website.domain?.name ?? null,
            domainStatus: website.domain?.status ?? null,
          }
        : null,
    }
  },
})

export const searchDomains = defineTool({
  ...complianceSetupToolDefinitions.searchDomains,
  execute: async (_input, ctx) => {
    const context = await resolveRunContext(ctx)
    if (!context) return block('unexpected_state', 'run context unavailable')

    const domains = ctx.get(DomainsService)
    const runCap = context.input.domainBudgetCapUsd
    const caps = [Math.min(CHEAP_DOMAIN_CAP_USD, runCap)]
    if (runCap > CHEAP_DOMAIN_CAP_USD) caps.push(runCap)

    const found: { domain: string; priceUsd: number }[] = []
    const capsTriedUsd: number[] = []

    for (const maxPrice of caps) {
      const body = SearchDomainsBodySchema.schema.safeParse({
        patterns: shuffle(DOMAIN_PATTERNS),
        maxPrice,
      })
      if (!body.success) return block('unexpected_state', body.error.message)
      capsTriedUsd.push(maxPrice)

      try {
        const { candidates } = await domains.searchDomainsForCampaign(
          context.campaign,
          body.data.patterns,
          body.data.maxPrice,
        )
        found.push(
          ...candidates.map(({ domain, price }) => ({
            domain,
            priceUsd: price,
          })),
        )
      } catch (error) {
        if (!(error instanceof HttpException)) throw error
        return mapHttpError(error, 'unexpected_state')
      }
      if (found.length > 0) break
    }

    const candidates = found.sort((a, b) => a.priceUsd - b.priceUsd)
    if (candidates.length === 0) {
      return block(
        'budget_exceeded',
        `no available domain at caps ${capsTriedUsd.join(', ')}`,
      )
    }
    return {
      status: 'ok',
      data: { candidates, cheapest: candidates[0], capsTriedUsd },
    }
  },
})

export const purchaseDomain = defineTool({
  ...complianceSetupToolDefinitions.purchaseDomain,
  execute: async ({ domain, quotedPriceUsd }, ctx) => {
    const context = await resolveRunContext(ctx)
    if (!context) return block('unexpected_state', 'run context unavailable')

    // The cap is the tier the search quoted the name under, never the model's
    // choice: a name quoted inside the cheap tier still buys inside it, so a
    // price rise between search and purchase is a conflict rather than a spend
    // past what was searched.
    const runCap = context.input.domainBudgetCapUsd
    const cheapCap = Math.min(CHEAP_DOMAIN_CAP_USD, runCap)
    const maxPrice = quotedPriceUsd <= cheapCap ? cheapCap : runCap

    const body = PurchaseDomainBodySchema.schema.safeParse({
      domain,
      maxPrice,
    })
    if (!body.success) {
      return block('domain_purchase_rejected', body.error.message)
    }

    try {
      const result = await ctx
        .get(DomainsService)
        .purchaseDomainForCampaign(
          context.campaign,
          body.data.domain,
          body.data.maxPrice,
          DomainSource.agentic,
        )
      return {
        status: 'ok',
        data: {
          ...result.domain,
          priceUsd: result.domain.price,
          alreadyExisted: result.alreadyExisted,
        },
      }
    } catch (error) {
      if (!(error instanceof HttpException)) throw error
      if (errorCodeOf(error) === 'DOMAIN_REGISTRAR_ORDER_REJECTED') {
        return block('domain_purchase_rejected', detailOf(error))
      }
      return mapHttpError(error, 'domain_purchase_rejected')
    }
  },
})

export const publishWebsite = defineTool({
  ...complianceSetupToolDefinitions.publishWebsite,
  execute: async (_input, ctx) => {
    const context = await resolveRunContext(ctx)
    if (!context) return block('unexpected_state', 'run context unavailable')

    const websites = ctx.get(WebsitesService)
    const { campaign } = context
    const user = campaign.user

    let published: Awaited<ReturnType<WebsitesService['publishForCompliance']>>
    try {
      published = await websites.publishForCompliance(user, campaign.id)
    } catch (error) {
      if (!(error instanceof HttpException)) throw error
      if (isTransient(error.getStatus()))
        return wait('transient', detailOf(error))
      return block(publishBlockedReason(error), detailOf(error))
    }

    if (published.firstPublish) {
      try {
        await ctx
          .get(AnalyticsService)
          .track(user.id, EVENTS.CandidateWebsite.Published)
      } catch (err) {
        websites.logger.error(
          { err },
          `Failed to track website published event for user ${user.id}`,
        )
      }
    }

    return {
      status: 'ok',
      data: {
        id: published.id,
        status: published.status,
        vanityPath: published.vanityPath,
        url: domainUrl(published.domain?.name),
        alreadyPublished: !published.publishedNow,
      },
    }
  },
})

export const verifyWebsiteLive = defineTool({
  ...complianceSetupToolDefinitions.verifyWebsiteLive,
  execute: async (_input, ctx) => {
    const context = await resolveRunContext(ctx)
    if (!context) return block('unexpected_state', 'run context unavailable')

    let result: Awaited<ReturnType<WebsitesService['verifyLive']>>
    try {
      result = await ctx.get(WebsitesService).verifyLive(context.campaign.id)
    } catch (error) {
      if (!(error instanceof HttpException)) throw error
      return mapHttpError(error, 'website_verification_failed')
    }

    if (result.verified) {
      return { status: 'ok', data: result }
    }
    switch (result.reason) {
      case 'unreachable':
        return wait('dns_propagation', result.url)
      case 'not_live':
        return wait('vercel_verification', result.url)
      default:
        return block('website_verification_failed', String(result.reason))
    }
  },
})

export const submitToPeerly = defineTool({
  ...complianceSetupToolDefinitions.submitToPeerly,
  execute: async (_input, ctx) => {
    const context = await resolveRunContext(ctx)
    if (!context) return block('unexpected_state', 'run context unavailable')

    try {
      const submitted = await ctx
        .get(CampaignTcrComplianceService)
        .submitToPeerlyForAgent(context.campaign.user, context.campaign)
      return {
        status: 'ok',
        data: {
          tcrComplianceId: submitted.tcrComplianceId,
          peerlyIdentityId: submitted.peerlyIdentityId,
          stage: submitted.stage,
        },
      }
    } catch (error) {
      if (error instanceof CvPreSubmissionValidationException) {
        return block('filing_review_hold', error.reasons.join('; '))
      }
      if (!(error instanceof HttpException)) throw error
      const detail = detailOf(error)
      if (error instanceof ComplianceSubmissionInProgressException) {
        return conflict(detail)
      }
      if (error instanceof IncompleteComplianceProfileException) {
        return block('profile_incomplete', detail)
      }
      if (error instanceof PeerlyCvRejectionException) {
        return block('peerly_rejection', detail)
      }
      if (isTransient(error.getStatus())) return wait('transient', detail)
      return block('unexpected_state', detail)
    }
  },
})

export const complianceSetupTools = {
  readComplianceState,
  readWebsite,
  searchDomains,
  purchaseDomain,
  publishWebsite,
  verifyWebsiteLive,
  submitToPeerly,
}
